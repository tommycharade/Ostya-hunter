# Supabase Data Discovery

Hunter can scan selected columns of a Supabase Postgres table and show the results on a Vercel or AWS workload. This preview uses the native Hunter detector worker. The separate Supabase configuration plug-in is optional.

## Choose the scope

Obtain approval for the project, reader, data processing location, tables, columns, metadata retention and application connection. Start with fictional records. Use an existing connected Hunter inventory resource in the same tenant. For Vercel choose a project resource. For AWS choose the exact resource in the workload that uses the database.

Each binding names one table, one to sixteen columns and one consuming resource. The relationship is declared by an operator. Hunter does not infer database use from a project name or an environment variable. The table appears in each visible workload containing that resource. An approved Vercel project creates a read-only workload. Viewing Supabase nodes, counts and history requires current Data Discovery read permission and visibility of the consuming provider.

Use a dedicated database login. Give it schema usage and column-level SELECT only on approved tables. Keep it out of privileged roles and apply appropriate row policies. Check the effective grants, including inherited access. The worker refuses superusers and roles with BYPASSRLS. It uses a read-only transaction. Full coverage refers only to the selected columns and rows visible to this reader.

This worker uses the direct database endpoint on port 5432 with certificate and hostname verification. It needs network access to that endpoint and to the Hunter HTTPS API. Poolers, other PostgreSQL hosts, Supabase Storage and scheduled database scans are outside this preview.

## Register one table

1. Create a UUID for the binding and a unique random worker key of at least 32 characters. Keep the key out of source control, browser forms and shell history.
2. Add an entry to the API's existing `DISCOVERY_BINDINGS_FILE`. Preserve other bindings. Replace all example IDs and secrets before use. The project reference is the 20-character Supabase project ID. The optional project name is a non-sensitive label.

```json
{
  "<binding-uuid>": {
    "kind": "supabase",
    "tenant": "<hunter-tenant-uuid>",
    "resource": "<hunter-inventory-resource-uuid>",
    "project": "<project-reference>",
    "project_name": "Commerce",
    "schema": "shop",
    "table": "order_notes",
    "columns": ["note"],
    "worker_key": "<unique-random-key-for-this-binding>"
  }
}
```

3. On the isolated scanner host, create the following JSON array in a secret file. Use the same binding ID, key, project, schema, table and ordered column list. Only the worker needs the login password and the project's trusted root certificate. Mount these files read-only and restrict access to the worker user.

```json
[
  {
    "binding": "<binding-uuid>",
    "worker_key": "<unique-random-key-for-this-binding>",
    "api": "https://hunter.example.org/api/v1",
    "project": "<project-reference>",
    "schema": "shop",
    "table": "order_notes",
    "columns": ["note"],
    "reader": "hunter_reader",
    "password_file": "/run/secrets/reader-password",
    "ca_file": "/run/secrets/supabase-root.crt"
  }
]
```

4. Build the scanner from `services/data-scanner` using its Dockerfile and locked dependencies. Set `SUPABASE_WORKER_FILE` to the mounted array file. Override the image entrypoint with `/app/.venv/bin/python -m scanner.supabase`. Run it separately from the AWS scanner. Allow outbound HTTPS to the Hunter callback route under `/api/v1/internal/data-discovery/<binding-uuid>`. Keep the API and worker clocks synchronised.
5. With Data Discovery configuration rights, open **Data Discovery → Sources → Connect a Supabase table**. Enter the binding UUID, register the table and select **Validate access**. An administrator can also register the binding with `python manage.py discovery register --binding <binding-uuid>`. Validation checks column access with a zero-row query. A validation success does not establish that any rows are visible.
6. With scan rights, choose **New scan**, select the registered table, set the expected data policy and review the limits. Choose **Start scan**. The worker polls every ten seconds between passes. Review progress under **Scan history** and results under **Overview**. Use **View architecture** on the source to open the table inspector.

## Interpret results

Hunter counts matching rows separately from occurrences. A note with one email and one postcode contributes one matching row and two occurrences. Only approved column names, category counts, coverage and operational metadata are returned. The worker processes values transiently. It never sends excerpts, primary keys or matched values to Hunter.

Each one-off scan inspects at most 1,000 rows, with a maximum 16 MiB inspection budget. The cursor checks for one additional row to detect truncation. Limited scans do not establish full coverage. Values over 65,536 characters cause a read error. Empty results, blank fields, partial reads and failed attempts cannot prove that sensitive data is absent. A later complete, non-empty verification of the same approved policy is required to resolve a finding automatically.

If a run remains pending, check worker connectivity, clock skew, the configured target and the signed binding. Cancel stale runs in Scan history. A worker must claim jobs within ten minutes. Lost or timed-out attempts fail on the next poll. Changes to a project's approved scope require a new binding ID. Cancel active work, stop the worker, retire the old binding and revoke its database permissions and secret. Remove its API manifest entry and follow the [offboarding guide](foundation.md) before confirming revocation.
