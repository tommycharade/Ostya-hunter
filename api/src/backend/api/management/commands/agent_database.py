"""Install and verify restricted PostgreSQL runtime identities after migrations."""

import os

from django.conf import settings
from django.core.management.base import BaseCommand, CommandError
from django.db import connections, transaction
from psycopg2 import sql

# Identity and scheduler operations already use the "admin" Django alias.
# No provider credentials, findings, agent results or designs belong on that alias.
IDENTITY = {
    "users",
    "memberships",
    "tenants",
    "roles",
    "invitations",
    "role_user_relationship",
    "role_invitation_relationship",
    "api_keys",
    "saml_configurations",
    "saml_tokens",
    "saml_domain_index",
    "token_blacklist_outstandingtoken",
    "token_blacklist_blacklistedtoken",
}
REALTIME_TABLES = {
    "api_monitorissue",
    "api_monitormute",
    "api_monitorobservation",
    "api_realtimeconnection",
    "api_realtimeattempt",
    "api_realtimereceipt",
    "api_realtimewindow",
}
RESTRICTED = {
    *REALTIME_TABLES,
    "api_alertrule",
    "api_alertevaluation",
    "api_alertnotice",
    "agent_jobs",
    "cost_connections",
    "agent_policies",
    "agent_sources",
    "agent_events",
    "architecture_designs",
    "architecture_design_revisions",
    "provider_secrets",
    "findings",
    "api_discoverysource",
    "api_discoverygrant",
    "api_discoveryruntime",
    "api_discoverydetector",
    "api_discoverypolicy",
    "api_discoveryrun",
    "api_discoveryattempt",
    "api_discoveryunit",
    "api_discoveryfinding",
    "api_discoveryevent",
}
FRAMEWORK = (
    "django_celery_",
    "account_",
    "socialaccount_",
    "authtoken_",
    "django_session",
    "django_site",
)


def safe_role(cursor, name):
    cursor.execute(
        """SELECT NOT (rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole OR rolreplication)
      AND NOT EXISTS(SELECT 1 FROM pg_auth_members WHERE member=pg_roles.oid)
      AND NOT EXISTS(SELECT 1 FROM pg_class WHERE relowner=pg_roles.oid AND relnamespace='public'::regnamespace)
      AND NOT has_schema_privilege(rolname,'public','CREATE')
      FROM pg_roles WHERE rolname=%s""",
        [name],
    )
    if cursor.fetchone() != (True,):
        raise CommandError(
            "Runtime identities must exist, be unprivileged and own no application tables."
        )


def install(cursor, app, identity):
    if app == identity:
        raise CommandError("Separate identities are required.")
    for name in (app, identity):
        safe_role(cursor, name)
    cursor.execute(
        "SELECT relname,relrowsecurity FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind IN ('r','p')"
    )
    tables = dict(cursor.fetchall())
    if not RESTRICTED.issubset(tables):
        raise CommandError("Apply the agent migrations first.")
    for name in tables:
        if name not in IDENTITY and not name.startswith(FRAMEWORK):
            continue
        table = sql.Identifier("public", name)
        role = sql.Identifier(identity)
        cursor.execute(
            sql.SQL("GRANT SELECT,INSERT,UPDATE,DELETE ON {} TO {}").format(table, role)
        )
        if tables[name]:
            cursor.execute(
                sql.SQL("DROP POLICY IF EXISTS ostya_identity ON {}").format(table)
            )
            cursor.execute(
                sql.SQL(
                    "CREATE POLICY ostya_identity ON {} FOR ALL TO {} USING (true) WITH CHECK (true)"
                ).format(table, role)
            )
        cursor.execute(
            "SELECT pg_get_serial_sequence(%s,'id') FROM pg_attribute WHERE attrelid=%s::regclass AND attname='id'",
            [name, name],
        )
        row = cursor.fetchone()
        if row and row[0]:
            cursor.execute(
                sql.SQL("GRANT USAGE,SELECT ON SEQUENCE {} TO {}").format(
                    sql.Identifier(*row[0].split(".")), role
                )
            )
    # Django's account deletion collector removes admin log rows by user_id
    # and clears a nullable authorship reference. It does not need rule contents.
    for table, field in (
        ("django_admin_log", "user_id"),
        ("drf_simple_apikey_apikey", "entity_id"),
    ):
        cursor.execute(
            sql.SQL("GRANT SELECT({}), DELETE ON {} TO {}").format(
                sql.Identifier(field), sql.Identifier(table), sql.Identifier(identity)
            )
        )
    cursor.execute(
        sql.SQL(
            "GRANT SELECT(created_by_id), UPDATE(created_by_id) ON mute_rules TO {}"
        ).format(sql.Identifier(identity))
    )
    for action, clause in (
        ("SELECT", "USING (true)"),
        ("UPDATE", "USING (true) WITH CHECK (created_by_id IS NULL)"),
    ):
        name = sql.Identifier("ostya_user_cleanup_" + action.lower())
        cursor.execute(sql.SQL("DROP POLICY IF EXISTS {} ON mute_rules").format(name))
        cursor.execute(
            sql.SQL("CREATE POLICY {} ON mute_rules FOR {} TO {} {}").format(
                name, sql.SQL(action), sql.Identifier(identity), sql.SQL(clause)
            )
        )
    cursor.execute(
        sql.SQL("REVOKE INSERT,UPDATE,DELETE ON users,memberships FROM {}").format(
            sql.Identifier(app)
        )
    )
    cursor.execute(
        sql.SQL("REVOKE UPDATE,DELETE ON agent_events FROM {}").format(
            sql.Identifier(app)
        )
    )
    cursor.execute("ALTER TABLE users ENABLE ROW LEVEL SECURITY")
    cursor.execute("ALTER TABLE users FORCE ROW LEVEL SECURITY")
    cursor.execute("DROP POLICY IF EXISTS ostya_identity ON users")
    cursor.execute(
        sql.SQL(
            "CREATE POLICY ostya_identity ON users TO {} USING (true) WITH CHECK (true)"
        ).format(sql.Identifier(identity))
    )
    cursor.execute("DROP POLICY IF EXISTS ostya_users ON users")
    cursor.execute(
        sql.SQL("""CREATE POLICY ostya_users ON users FOR SELECT TO {}
        USING (id=nullif(current_setting('api.user_id',true),'')::uuid OR EXISTS
        (SELECT 1 FROM memberships m WHERE m.user_id=users.id AND
         m.tenant_id=nullif(current_setting('api.tenant_id',true),'')::uuid))""").format(
            sql.Identifier(app)
        )
    )
    # The membership catalogue is needed for sign-in and organisation switching.
    # Ordinary tenant requests may only read the current tenant's members.
    cursor.execute("ALTER TABLE memberships ENABLE ROW LEVEL SECURITY")
    cursor.execute("ALTER TABLE memberships FORCE ROW LEVEL SECURITY")
    cursor.execute("DROP POLICY IF EXISTS ostya_identity ON memberships")
    cursor.execute(
        sql.SQL(
            "CREATE POLICY ostya_identity ON memberships TO {} USING (true) WITH CHECK (true)"
        ).format(sql.Identifier(identity))
    )
    cursor.execute("DROP POLICY IF EXISTS ostya_members ON memberships")
    cursor.execute(
        sql.SQL("""CREATE POLICY ostya_members ON memberships FOR SELECT TO {}
        USING (tenant_id=nullif(current_setting('api.tenant_id',true),'')::uuid
        OR user_id=nullif(current_setting('api.user_id',true),'')::uuid)""").format(
            sql.Identifier(app)
        )
    )

    # A pooled connection can retain an empty custom setting after SET LOCAL.
    # Guard each cast, including casts in subqueries optimised before the CASE.
    for operation in ("select", "update", "delete"):
        cursor.execute(
            sql.SQL("""ALTER POLICY {} ON tenants USING (
                CASE WHEN nullif(current_setting('api.user_id',true),'') IS NOT NULL THEN
                    EXISTS (SELECT 1 FROM memberships m WHERE m.tenant_id = tenants.id
                        AND m.user_id = nullif(current_setting('api.user_id',true),'')::uuid)
                ELSE tenants.id = nullif(current_setting('api.tenant_id',true),'')::uuid END
            )""").format(sql.Identifier(f"{app}_tenants_{operation}"))
        )


def verify(cursor, identity):
    cursor.execute("SELECT current_user")
    name = cursor.fetchone()[0]
    safe_role(cursor, name)
    for table in RESTRICTED:
        if identity:
            cursor.execute(
                "SELECT has_table_privilege(current_user,%s,'SELECT,INSERT,UPDATE,DELETE')",
                [table],
            )
            if cursor.fetchone()[0]:
                raise CommandError(
                    "Identity connection has access to customer evidence."
                )
        else:
            cursor.execute("SELECT row_security_active(%s::regclass)", [table])
            if not cursor.fetchone()[0]:
                raise CommandError("Missing enforced row security.")
    if not identity:
        cursor.execute(
            "SELECT has_table_privilege(current_user,'api_discoveryruntime','UPDATE')"
        )
        if cursor.fetchone()[0]:
            raise CommandError("Runtime revisions must be append-only.")
        cursor.execute(
            "SELECT has_table_privilege(current_user,'api_discoverydetector','UPDATE')"
        )
        if cursor.fetchone()[0]:
            raise CommandError("Detector revisions must be append-only.")
        for table in REALTIME_TABLES:
            cursor.execute(
                """SELECT bool_and(has_table_privilege(current_user,%s,operation))
                   FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE']) AS operation""",
                [table],
            )
            if not cursor.fetchone()[0]:
                raise CommandError("Missing tenant-scoped Realtime runtime grants.")
        for table in ("users", "memberships", "agent_events"):
            cursor.execute("SELECT row_security_active(%s::regclass)", [table])
            if not cursor.fetchone()[0]:
                raise CommandError("Runtime role lacks identity isolation.")
            cursor.execute(
                "SELECT has_table_privilege(current_user,%s,'UPDATE,DELETE')", [table]
            )
            if cursor.fetchone()[0]:
                raise CommandError("Runtime role has excessive write permissions.")
    return name


class Command(BaseCommand):
    help = "Validate the deployed roles, or install grants using the isolated migration job."

    def add_arguments(self, parser):
        parser.add_argument("--install", action="store_true")

    def handle(self, *args, **options):
        if options["install"]:
            if os.getenv("OSTYA_DB_PHASE") != "migrate":
                raise CommandError("Grant installation requires the migration job.")
            with (
                transaction.atomic(using="admin"),
                connections["admin"].cursor() as cursor,
            ):
                identity = os.environ["POSTGRES_IDENTITY_USER"]
                cursor.execute("SELECT 1 FROM pg_roles WHERE rolname=%s", [identity])
                if not cursor.fetchone():
                    password = os.environ["POSTGRES_IDENTITY_PASSWORD"]
                    if len(password) < 32:
                        raise CommandError(
                            "Provide a strong dedicated identity password."
                        )
                    cursor.execute(
                        sql.SQL(
                            "CREATE ROLE {} LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD %s"
                        ).format(sql.Identifier(identity)),
                        [password],
                    )
                install(
                    cursor,
                    settings.DATABASES["default"]["USER"],
                    os.environ["POSTGRES_IDENTITY_USER"],
                )
            return "Runtime grants installed"
        for alias in ("default", "replica", "admin", "admin_replica"):
            with connections[alias].cursor() as cursor:
                verify(cursor, alias.startswith("admin"))
        return "Runtime identity checks passed"
