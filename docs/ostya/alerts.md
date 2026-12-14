# Finding alerts

See the [Alerts and Realtime delivery backlog](alerts-realtime-backlog.md) for the milestone gates and remaining verification.

## Using Alerts

Go to **Security → Alerts → Create alert** and choose a name, schedule, recipients and filters. In **Findings**, select a supported recurring criterion such as severity or service and choose **Create Alert** to reuse that selection. The editor shows the criteria that carry over. One-time scans, date ranges, unsupported tags and incompatible status or mute choices appear under **Review omitted filters**. The rule always counts unmuted failures. Cancel or explicitly accept the wider scope. The API binds approval to the user, organisation and normalised selection for an hour. A stale approval requires a new review.

**Test** reads completed scans without creating a rule or sending messages. Interpret coverage before acting on a count.

| Result | Interpretation |
| --- | --- |
| Not evaluated | No eligible completed scan is available. Review the selected accounts and start a suitable scan. |
| Partial coverage | The count reflects observed failures. Check for providers with no usable results, unassessed checks, missing regions or limited scan scope. |
| No matches | The evaluated scope has no matching unmuted failures. The result is limited to the checks and observations available. |
| Matches | Inspect the count and highest severity. Check the last observation and coverage before assuming the result represents current state. |

Preview and digests retain the last eligible complete scan for each provider and combine it with newer targeted evidence in the selected time window. The latest assessed observation for a provider, check and finding UID wins. A narrower scan that omits a resource or returns a denied read cannot clear that resource’s previous failure. After-scan messages evaluate the completing scan only. An older result can be previewed without triggering retrospective delivery.

### Who receives an alert

A personal rule belongs to its author. The author receives eligible inbox entries. Select an active member explicitly to request email, including yourself. Manage Alerts is required to edit a rule or list recipients. Email verification and provider visibility are rechecked before dispatch.

For a shared rule, an organisation owner or account administrator with Manage Alerts opens **Health and ownership** under the rule name. Choose an existing organisation role for **Responsible team**, an active alert manager for **Backup owner** and at least one provider. Choose **Convert to shared rule**. Team members and the backup owner receive inbox alerts within their current access. Existing explicit recipients remain subject to their own visibility. The creator can leave without cancelling a valid organisation grant.

The whole selected provider scope must remain available to the team and backup. A transfer cannot widen it. Refresh after another manager edits the rule. Review **Ownership needs attention** after a role, provider or membership change. Shared evaluation pauses if authority is lost. Restore eligible access or assign another authorised team and backup before resuming.

### Recover missed work

Open **Health and ownership** for the effective start, latest evaluation, last successful processing, next UTC digest and revision history. The worker automatically catches up eligible scans for 48 hours and digests for the previous UTC day. A disabled rule, lack of access, a processing failure and an empty evaluation have separate states.

Managers can use **Recover evaluations** for eligible completed work outside automatic processing. Select up to seven days within the previous 30 days, in UTC. The start is inclusive and the end is exclusive. The current rule version and active grant must still match. A missing digest is identified by the start of its UTC day. Recovery records the operator and may produce notifications. Repeating a completed evaluation produces no additional notices. This action never retries an email with uncertain acceptance or replays a dead-letter queue.

### Review and retire

Open **Alert inbox → View exact matches** for a scan or a digest. Review the original count, applicable filters, time, current mute state and links to authorised findings, 20 per page. Expired rows are identified as unavailable. Earlier notices without saved references retain their summary. Marking an entry as read changes only the recipient’s read state.

**Disable** pauses a rule. **Archive** removes it from active management and prevents new evaluations while retaining evaluation history, matching evidence and existing notifications. Access is checked again on every detail request.

## Processing

Apply API migrations before starting workers. Migration 0119 grants the new permission to existing unrestricted admin roles with account and scan management. Other existing roles start without it. Migration 0120 registers the one-minute Celery beat task `reconcile-ostya-alerts` on the `celery` queue. Use the database scheduler and a worker on that queue. Alternatively run `python manage.py process_alerts --watch` in a long-lived process. Omit `--watch` for one reconciliation. No separate beat service is needed with the watcher.

- After-scan rules consider completed scans for 48 hours after completion. A scan completed before activation or the last material rule change is ineligible. Editing only the name or description, or reordering equivalent filter values, preserves the original eligibility time. Changing enabled state, schedule, filter meaning or recipients invalidates older queued jobs.
- Daily digests use eligible observations from the preceding UTC calendar day. The worker catches up during the following day. Both schedules produce separate notifications.
- Each evaluation is keyed by organisation, rule and scan or digest date. Row locks and database uniqueness prevent a repeated run from delivering twice. Empty results do not notify.
- The condition is a count of at least one. Values within a filter are alternatives. Filters across fields intersect. Supported criteria are severity, provider type or ID, service, region, category, resource type, group or UID, check ID and change status. Use a check ID for a grouped finding. Scan selection and displayed dates are not recurring criteria.

## Isolation and delivery

Runtime transactions set one organisation per transaction. Use the restricted runtime roles and run the existing database grants verification after migration. Keep privileged migration credentials out of application and worker containers. For personal rules the author must retain rule-management permission. Recipient counts are limited to the intersection of current recipient access and the effective personal or shared grant. The inbox checks recipient ID, membership and visibility of all contributing providers on every read. Email checks those grants again, the saved user ID and address, verification, and the current rule version.

The recipient list shows **Confirmed** only when the current address is verified for that member. **Pending** still allows an authorised inbox notice. Selecting a pending member does not bypass the verification check at dispatch.

Before each email attempt the worker checks the original matches again within the authorised scope. A muted, missing or ineligible finding cannot be replaced by a later match. The worker recalculates the outbound count and highest severity from the remaining matches. If none remain, it suppresses the email. The original inbox summary stays intact. A mute after the final dispatch check cannot recall a message already in transit.

### Upgrading from the original Alerts worker

Pause the scheduler and sending workers before upgrading the API and workers together. Review pending delivery counts by organisation. Migration 0121 separates policy timing from label edits. Migration 0122 adds private finding references to email jobs. Migrations 0123 to 0125 add ownership and processing history, evaluation snapshots and coverage, and match references for inbox-only delivery. Earlier rules use their previous update time until the next material change. Earlier queued and retrying messages have no provable match list. The upgraded worker suppresses these sends and retains the inbox records. Do not automatically replay them.

Restart processing only with workers that enforce the new checks. Review suppressed and uncertain jobs before any manual intervention. If rollback is necessary, keep sending paused. Reversing these migrations drops the new policy times, ownership, delivery and audit details. Preserve a recovery point before any rollback.

### Delivery configuration

Email is off by default. Configure only the worker with the following settings.

| Variable | Value |
| --- | --- |
| `OSTYA_ALERT_EMAIL_MODE` | `disabled` for inbox only, `simulator` for a generic SES test, or `ses` for verified member addresses |
| `OSTYA_ALERT_FROM` | An authorised sending identity in the selected SES region |
| `OSTYA_ALERT_SES_REGION` | SES region for the sender |
| `OSTYA_ALERT_ORIGIN` | HTTPS origin of the authenticated UI for member email |

Use a workload role scoped to the sender and `ses:SendEmail`. Constrain simulator sessions to `success@simulator.amazonses.com`. Simulator mode always overrides the destination and sends a fixed message without customer data. Member email has only a count, top severity and sign-in link. Avoid placing sensitive data in rule names, which appear in the inbox.

An SES message ID indicates acceptance. Mailbox delivery and handling of bounces are outside this scope. Throttling and connection failures retry at two and four minutes, up to three attempts. Timeouts with uncertain acceptance are recorded as unknown. An interrupted send becomes unknown after 15 minutes. Investigate these events before any manual replay. For suppressed messages check access, verification, rule changes, mute state and evidence availability. Enabling email does not replay old inbox-only alerts.

## Verification

Run the Django test modules `api/tests/test_alerts.py`, `api/tests/test_alert_milestone.py` and `api/tests/test_alert_review.py` against disposable PostgreSQL with the restricted test role. Run the Alerts Vitest unit and Chromium integration projects, then test on the authenticated preview using an isolated provider. Verify no pre-existing notification, a scoped scan, dry-run count, inbox entry, SES simulator receipt, idempotent reconciliation, read state, and denial from other organisations. Use a controlled clock for the previous UTC day and roll back that verification. Keep independent live customer acceptance separate.
