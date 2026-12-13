import os
import sys

from config.django.base import *  # noqa
from config.env import env
from django.core.exceptions import ImproperlyConfigured

DEBUG = env.bool("DJANGO_DEBUG", default=False)
ALLOWED_HOSTS = env.list("DJANGO_ALLOWED_HOSTS", default=["localhost", "127.0.0.1"])
CORS_ALLOWED_ORIGINS = env.list(
    "DJANGO_CORS_ALLOWED_ORIGINS",
    default=["http://localhost", "http://127.0.0.1"],
)

# Database
# TODO Use Django database routers https://docs.djangoproject.com/en/5.0/topics/db/multi-db/#automatic-database-routing
default_db_name = env("POSTGRES_DB")
default_db_user = env("POSTGRES_USER")
default_db_password = env("POSTGRES_PASSWORD")
default_db_host = env("POSTGRES_HOST")
default_db_port = env("POSTGRES_PORT")

# Only the one-shot schema job may receive a migration credential. The legacy
# "admin" alias is retained for identity services and never points to the migrator at runtime.
schema_job = os.environ.get("OSTYA_DB_PHASE") == "migrate"
if schema_job:
    if len(sys.argv) < 2 or sys.argv[1] not in {
        "migrate",
        "agent_database",
        "pgpartition",
        "check_and_fix_socialaccount_sites_migration",
    }:
        raise ImproperlyConfigured(
            "Migration credentials cannot be used for application traffic."
        )
    identity_user = env("POSTGRES_ADMIN_USER")
    identity_password = env("POSTGRES_ADMIN_PASSWORD")
else:
    if any(
        os.environ.get(name)
        for name in ("POSTGRES_ADMIN_USER", "POSTGRES_ADMIN_PASSWORD")
    ):
        raise ImproperlyConfigured(
            "Remove migration credentials from the runtime environment."
        )
    identity_user = env("POSTGRES_IDENTITY_USER")
    identity_password = env("POSTGRES_IDENTITY_PASSWORD")
    if identity_user == default_db_user:
        raise ImproperlyConfigured("A separate runtime identity is required.")

DATABASES = {
    "prowler_user": {
        "ENGINE": "psqlextra.backend",
        "NAME": default_db_name,
        "USER": default_db_user,
        "PASSWORD": default_db_password,
        "HOST": default_db_host,
        "PORT": default_db_port,
    },
    "admin": {
        "ENGINE": "psqlextra.backend",
        "NAME": default_db_name,
        "USER": identity_user,
        "PASSWORD": identity_password,
        "HOST": default_db_host,
        "PORT": default_db_port,
    },
    "replica": {
        "ENGINE": "psqlextra.backend",
        "NAME": env("POSTGRES_REPLICA_DB", default=default_db_name),
        "USER": env("POSTGRES_REPLICA_USER", default=default_db_user),
        "PASSWORD": env("POSTGRES_REPLICA_PASSWORD", default=default_db_password),
        "HOST": env("POSTGRES_REPLICA_HOST", default=default_db_host),
        "PORT": env("POSTGRES_REPLICA_PORT", default=default_db_port),
    },
    "admin_replica": {
        "ENGINE": "psqlextra.backend",
        "NAME": env("POSTGRES_REPLICA_DB", default=default_db_name),
        "USER": identity_user,
        "PASSWORD": identity_password,
        "HOST": env("POSTGRES_REPLICA_HOST", default=default_db_host),
        "PORT": env("POSTGRES_REPLICA_PORT", default=default_db_port),
    },
    # TODO: drop after Neptune cutover just loosen defaults to `""`
    "neo4j": {
        "HOST": env.str("NEO4J_HOST"),
        "PORT": env.str("NEO4J_PORT"),
        "USER": env.str("NEO4J_USER"),
        "PASSWORD": env.str("NEO4J_PASSWORD"),
    },
    "neptune": {
        "WRITER_ENDPOINT": env.str("NEPTUNE_WRITER_ENDPOINT", default=""),
        "READER_ENDPOINT": env.str("NEPTUNE_READER_ENDPOINT", default=""),
        "PORT": env.str("NEPTUNE_PORT", default="8182"),
        "REGION": env.str("AWS_REGION", default=""),
    },
}

DATABASES["default"] = DATABASES["prowler_user"]

label_postgres_connections(DATABASES)  # noqa: F405
