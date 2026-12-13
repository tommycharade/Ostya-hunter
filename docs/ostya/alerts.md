# Finding alerts

## Using Alerts

In **Security → Alerts**, select **Create alert**. A second entry point in Findings carries supported filters into the editor. Choose a name, a schedule and filters. **Test** uses the latest completed scan per visible provider without saving or sending anything. The count covers unmuted failures. A first scan establishes the first results.

Authors always get an inbox entry when a rule matches. Selecting other active members adds a separate inbox entry for each member who can see a match. Select yourself explicitly to request email as well. Only people with **Manage Alerts** can manage their own rules or list member addresses. An administrator can grant this in Roles. After a role change, refresh the authenticated session.

The bell opens **Alert inbox**. Use **Mark as read** to clear an unread item and **View scan findings** to inspect that scan's unmuted failures. The link includes the full scan's failed checks, which can exceed the rule count. A digest links to Findings. Deleting a rule removes its notifications. Disable a rule to retain its history.

## Processing

Apply API migrations before starting workers. Migration 0119 grants the new permission to existing unrestricted admin roles with account and scan management. Other existing roles start without it. Migration 0120 registers the one-minute Celery beat task `reconcile-ostya-alerts` on the `celery` queue. Use the database scheduler and a worker on that queue. Alternatively run `python manage.py process_alerts --watch` in a long-lived process. Omit `--watch` for one reconciliation. No separate beat service is needed with the watcher.

- After-scan rules consider completed scans for 48 hours after completion. A scan completed before the last rule edit is ineligible.
- Daily digests select the most recent eligible scan per provider from the preceding UTC calendar day. The worker catches up during the following day. Both schedules produce separate notifications.
- Each evaluation is keyed by organisation, rule and scan or digest date. Row locks and database uniqueness prevent a repeated run from delivering twice. Empty results do not notify.
- The condition is a count of at least one. Values within a filter are alternatives. Filters across fields intersect. Supported criteria are severity, provider type or ID, service, region, category, resource type, group or UID, check ID and change status. Use a check ID for a grouped finding. Scan selection and displayed dates are not recurring criteria.

## Isolation and delivery

Runtime transactions set one organisation per transaction. Use the restricted runtime roles and run the existing database grants verification after migration. Keep privileged migration credentials out of application and worker containers. The author must retain rule-management permission. Each recipient sees a count limited to the intersection of their current provider access and the author's. The inbox checks recipient ID, membership and visibility of all contributing providers on every read. Email checks those grants again, the saved user ID and address, verification, and the current rule version.

Email is off by default. Configure only the worker with the following settings.

| Variable | Value |
| --- | --- |
| `OSTYA_ALERT_EMAIL_MODE` | `disabled` for inbox only, `simulator` for a generic SES test, or `ses` for verified member addresses |
| `OSTYA_ALERT_FROM` | An authorised sending identity in the selected SES region |
| `OSTYA_ALERT_SES_REGION` | SES region for the sender |
| `OSTYA_ALERT_ORIGIN` | HTTPS origin of the authenticated UI for member email |

Use a workload role scoped to the sender and `ses:SendEmail`. Constrain simulator sessions to `success@simulator.amazonses.com`. Simulator mode always overrides the destination and sends a fixed message without customer data. Member email has only a count, top severity and sign-in link. Avoid placing sensitive data in rule names, which appear in the inbox.

An SES message ID indicates acceptance. Mailbox delivery and handling of bounces are outside this scope. Throttling and connection failures retry at two and four minutes, up to three attempts. Timeouts with uncertain acceptance are recorded as unknown. An interrupted send becomes unknown after 15 minutes. Investigate these events before any manual replay. Suppressed messages require an access, verification or rule review. Enabling email does not replay old inbox-only alerts.

## Verification

Run the Django test module `api/tests/test_alerts.py` against disposable PostgreSQL with the restricted test role. Run the Alerts Vitest unit and Chromium integration projects, then test on the authenticated preview using an isolated provider. Verify no pre-existing notification, a scoped scan, dry-run count, inbox entry, SES simulator receipt, idempotent reconciliation, read state, and denial from other organisations. Use a controlled clock for the previous UTC day and roll back that verification. Keep independent live customer acceptance separate.
