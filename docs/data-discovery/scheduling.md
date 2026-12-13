# AWS console setup and managed schedules

**Review build, 13 December 2026.** Both platform switches default off. The following describes the intended workflow once an isolated release is approved. No live timer, stack, permission grant or public change is authorised by this guide. The platform still needs a verified, supervised runtime per approved source.

## Connect a selected resource

1. In **Data Discovery → Sources**, [choose a source and approve its exact scope](onboarding.md). An inventory connection alone grants no content permission. Wait for the platform to verify the signed worker revision. The named worker must exist before AWS can accept the customer trust policy.
2. As the original approver, select **Set up in AWS**. Check the customer account and London region against the decision. **Download template** copies only the reviewed, parameter-free JSON. Treat that file as private. Hunter never requests AWS keys or a backend binding file.
3. Creating the stack grants persistent read access. Proceed only with specific authority for that access and any billable resources. **Open CloudFormation** opens the London create-stack page. Check the signed-in AWS account before uploading. Choose **Upload a template file**, select the downloaded JSON and use the displayed stack name. Check the resource, trust principal, external ID, restrictions and named IAM acknowledgement. Stop on a difference. If the matching stack already exists, verify it and use its output instead of creating a duplicate.
4. After a successful stack creation, paste only the **ContentRole** ARN from **Outputs** into Hunter. Choose **Confirm stack output**. An expired session can be renewed without a second stack. The sealed session lasts 15 minutes and covers one tenant, approver, decision digest, source and runtime. The server accepts only the exact role and account. Repeating the same confirmation records a single return. Delete the local template and handle the AWS copy under the account's retention policy.
5. The output is a user report. Only a [separately confirmed validation](managed-runtime.md) can enable the source. Check the result in **Scan history**. A new runtime needs its own confirmation and access check. If validation fails, review the failure before trying again. Disconnect stops new work and requests revocation. Follow the [retirement steps](runtime-automation.md#retirement-and-evidence) in Sources and wait for verification.

The console link contains no template, ticket, credentials, selector or role. [AWS file upload](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/cfn-console-create-stack.html) stores the template in S3 and may create a regional bucket. Storage charges can apply. [CloudFormation quick-create links](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/cfn-console-create-stacks-quick-create-links.html) need a hosted template. This implementation keeps template distribution in the authenticated session and uses the AWS file picker. The browser tests exercise Hunter up to that boundary.

## Manage recurring scans

In **New scan**, choose a validated source. **Once** starts a manual scan and preserves its managed schedule. A user with both scan and configuration rights can select **Hourly** or **Daily at midnight** on a timer-enabled source. Set the policy, sampling and per-run limits. Check the daily maximum, confirm recurring access and save. Changing limits or cadence clears consent. Saving queues no scan. Replacing a schedule creates an immutable revision. A concurrent change requires a refresh.

- Times are UTC. Hourly runs align to the hour. Daily runs use 00:00 UTC. The first eligible slot is strictly after the revision was saved. A CloudWatch window ends at the scheduled instant, regardless of delivery delay. Use 24 previous hours for continuous daily coverage. A shorter lookback leaves gaps. A longer lookback than the cadence overlaps prior runs. Fixed end times are for one-off scans.
- The API checks that one day of this schedule fits the configured run, unit, byte and runtime limits. Every launch competes for the organisation's rolling 24-hour reservations and active-job capacity. A scan can still be skipped because other jobs used the allowance. These are workload limits. They cannot enforce a monetary cap.
- **Sources** shows the next expected slot and up to eight recent outcomes. **Pause schedule** stops future admissions. Cancel active work separately in **Scan history**. Pausing leaves the AWS timer in place. **Resume schedule** creates a fresh revision under the confirming user's permissions. There is no backfill. Rotation, failed revalidation, loss of runtime verification and offboarding close both active and paused schedule pointers. A new schedule requires fresh consent.
- A slot is unique per tenant and source. The API serialises edits and deliveries against the same source. A replay cannot start a second job, even after the first finishes. The controller records missing active windows for up to 24 hours after recovery. A disabled, invalid or unauthenticated callback has no authority to create history.

| Outcome | Interpretation |
| --- | --- |
| QUEUED | One job was admitted. Check Scan history for completion, coverage or cancellation. |
| PAUSED | The schedule was paused when delivery was handled. |
| MISSED | The 15-minute admission window closed. The controller can record this without receiving a message. |
| STALE | Delivery predates the saved revision or the scope, validation or detector profile changed. |
| DENIED | The schedule owner lost required access. |
| OVERLAP | Another job was active for this source. |
| BUDGET | Admission would exceed an organisation limit. |

## Platform controls and failure recovery

Apply migration 0123 after 0122 in an approved upgrade. It adds nullable pause and occurrence metadata and a partial uniqueness constraint on the existing protected event table. Initial deployment creates no schedules. No new tenancy model or Agent permission is introduced.

The new runtime template defaults TimerState to DISABLED. An enabled plan requires the named worker, both DISCOVERY_MANAGED_EXECUTION and DISCOVERY_MANAGED_SCHEDULING, and an independent signature covering TimerState and the exact template. The prior signed template can serve on-demand work only. Do not change the state in the console behind the controller. Supply a new reviewed revision for any change. Disabling the scheduling flag while an enabled release is in service causes that release to fail verification. Pause and drain first.

For the new template the controller needs scheduler:GetSchedule on its own timer only. Each reconciliation compares the [observed schedule](https://docs.aws.amazon.com/scheduler/latest/APIReference/API_GetSchedule.html) with the signed release and stack outputs. It checks identity, region, UTC cron, state, flexible window, dates, target, execution role, retry settings and [input tokens](https://docs.aws.amazon.com/scheduler/latest/UserGuide/managing-schedule-context-attributes.html). The inline Lambda signs the ARN and scheduled time with a separate versioned key. Its route is in a header. Never log headers, customer templates or tickets. An enabled timer can invoke the adapter every hour even without an active policy. Include controller reads, deliveries, Lambda, secret reads, retries and monitoring in cost review.

Investigate missed slots using the controller heartbeat, Scheduler delivery and Lambda errors. A queued outcome alone gives no proof of worker success. Keep live S01–S10 and MT-012 open. Before activation, independently verify actual IAM permissions, signed callback connectivity, encrypted and denied fixtures, duplicate delivery, missed delivery, cancellation, isolation, costs, revocation and cleanup. Use only approved synthetic content.
