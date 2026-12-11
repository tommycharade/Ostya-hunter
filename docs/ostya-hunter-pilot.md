# Ostya-hunter architecture pilot

The AWS release gate is the order fulfilment pilot in [OH-021](https://github.com/tommycharade/Ostya-hunter/issues/21). The Azure pilot has its own acceptance criteria in [OH-024](https://github.com/tommycharade/Ostya-hunter/issues/24) and [OH-025](https://github.com/tommycharade/Ostya-hunter/issues/25). Record the outcomes against the commit and image digests under review.

## AWS scope

Use a test account and a controlled fixture with an HTTP API deployed to a named stage, an intake Lambda, an EventBridge bus with two enabled targets, an SQS queue with a separate consumer Lambda and a configured dead-letter queue. Exercise CloudFront in a separate fixture with two ordered path behaviours. Use X-Ray only for a fixture that is instrumented for the sample.

| Evidence | Read access used by the pilot | Independent proof |
| --- | --- | --- |
| Network placement | EC2 `DescribeVpcs` and `DescribeSubnets` | VPC, Region, subnet and Availability Zone attachment for the selected resources. |
| HTTP request path | API Gateway stage and API export, CloudFront distribution configuration and S3 `HeadBucket` | A deployed route and qualified Lambda integration. For CloudFront, record the behaviour priority, exact path and origin. For a static S3 behaviour, verify the target bucket owner and Region. |
| Event and failure paths | EventBridge list buses, rules and targets. Lambda list functions, event source mappings and asynchronous invocation configuration. SQS list queues and get queue attributes. | Enabled rule targets, queue event source mapping, redrive target and threshold. Record an independently configured Lambda asynchronous destination if the fixture uses one. |
| Optional workload grouping | `tag:GetResources` for the known resource ARNs | Explicit equal application tag values or CloudFormation stack membership. Record the proof using synthetic tag values. |
| Optional sampled runtime calls | `xray:GetTraceSummaries` and `xray:BatchGetTraces` | A bounded sample showing a matched parent and child. Record the time window, sample count, unmatched spans and collection status. |

The scanner runs with its normal Prowler permissions. Additional reads follow the same provider connection. Use the snapshot's collection log to identify permission gaps. Record actual API or console observations independently of the generated views. [AWS Resource Groups Tagging API](https://docs.aws.amazon.com/resourcegroupstagging/latest/APIReference/API_GetResources.html)

## Acceptance procedure

1. Record the fork commit and tested UI, API and MCP image digests. Start an isolated stack with its own data directory. Sign in, onboard the approved test account and confirm the worker can connect and run the intended scan scope.
2. Run the workload scan. Record the completed scan ID, snapshot ID, digest, collection window and coverage gaps. Compare the HTTP, event and failure paths against the independent proof in the table. Open a resource finding and confirm its scan, provider and resource match the diagram.
3. Generate the view using the approved hosted route. Record the model, provider, route and contract versions. Verify reload resumes the job and a cancelled job preserves the latest saved view. Inspect the diagram at desktop and mobile sizes, use the inspector by keyboard, and save both screenshots and the SVG.
4. Create an editable design. Record the original view and design revision. Add owner-confirmed statements for `PutEvents`, the HTTP `202` condition, DynamoDB's conditional claim and replay approval where the owner can substantiate them. The design records confirmation metadata and shows unresolved application behaviour as a review item.
5. Have the fixture owner approve a specific reversible change, such as a queue redrive threshold. Capture the independent before-and-after values and run another scan. Verify the new snapshot reports the change and the original snapshot, SVG reference and design remain reproducible. Restore the fixture and record the result of the restore.
6. Repeat a relevant read with a test role that lacks one optional permission. Verify the coverage outcome appears and the difference view preserves the earlier evidence. With two tenants and two provider visibility scopes, check direct scan, evidence version, generation job, design revision, stream, findings and observation links.
7. Record each criterion as passed, failed or awaiting evidence. Attach the screenshots and SVG from the same commit. Include the controlled fixture change, owner confirmations and model-route evidence before marking the AWS pilot passed.

## Azure scope

Use a controlled subscription with two resource groups and a Region that supports the chosen services. Use an Application Gateway with a direct backend rule to an App Service or Function App, VNet integration across the resource groups and a private endpoint to a supported target. Read through the same Azure provider connection. Azure Resource Manager supplies the relationship detail. Azure Resource Graph remains an option for a later broad-inventory pass.

| Source | Supported relationship | Coverage limit |
| --- | --- | --- |
| Resource groups and resource inventory | Exact ARM subscription and resource-group membership. Storage, Key Vault, Service Bus, Event Grid, API Management, virtual machine and AKS identities when inventoried. | Subscription and selected resource-group scope. Resource IDs are matched case-insensitively. |
| Virtual Networks | VNet and subnet containment, plus explicit same-Region subnet references on supported resources. | An unknown or inaccessible subnet is a gap. The resource group is a separate management scope. |
| App Service | Web and Function App identity, declared VNet integration, and default hostname match for routing. | Ambiguous hostnames or unsupported backends remain unresolved. |
| Application Gateway | Basic routing-rule targets when the gateway's configured backend FQDN matches one inventoried App Service. | Path maps, IP backends and ambiguous destinations remain coverage gaps. |
| Private Endpoints | Scoped target ARM ID, selected service group and collected approval state. | Targets outside the authorised subscription or unavailable inventory remain coverage gaps. |

Confirm the scan opens the Azure diagram and inspector, with management and network boundaries, then create and revise an Azure design against a cloud-specific profile. Repeat with an omitted permission or a restricted resource group and record the coverage effect. [Azure Resource Manager overview](https://learn.microsoft.com/en-us/azure/azure-resource-manager/management/overview)

## Current verification status

The read-only `p1` exercise verified connection onboarding, a scoped London Prowler worker scan and saved network evidence containing 17 resources and 12 placement links. Separate bounded reads verified AWS event and request configuration. The supporting configuration read found 30 execution-role associations, 13 security-group attachments and four configured hostnames. Explicit application tags and stack membership grouped 30 resources into six groups.

The EC2 pilot ran the temporary Paris order-fulfilment fixture through the normal Prowler worker. The baseline and redrive-change scans each saved 14 resources and 10 relationships. The denied Lambda event-source mapping read saved 14 resources and nine relationships and appeared as a coverage difference. Independent AWS reads confirmed the SQS redrive threshold changed from 3 to 5 and returned to 3 before cleanup. The signed REST API fixture exercised the intake, two event targets, SQS consumer and the consumer's conditional DynamoDB claim. CloudFormation deleted all 20 temporary stack resources.

The pilot saved three design revisions. Two source-verified application statements record the intake and consumer behaviour. The original source, revision and SVG reopened after the rescan and cleanup. The pinned EC2 preview verified 11 protected API and web paths for the owner and a scoped reader, with access denied for another tenant and a restricted provider. The scoped reader was denied generation retries, cancellation, design edits and observation creation. Revoking provider access closed an already-open design stream. A temporary disconnect hid the saved architecture links, and reconnecting restored the original digest. The Designs breadcrumb reopened the current and historical source at desktop, tablet and mobile widths.

A scheduled EC2 worker scan ran after Celery Beat loaded a test daily schedule. The Paris read-only session saved a VPC, three subnets, three placement links and eight denied reads. The original manual snapshot kept its digest. The authenticated browser opened the scheduled snapshot, and the normal report worker returned a verified ZIP on retry. The test schedule was disabled and the short-lived provider credentials were removed. The scheduled scan also gained a second immutable evidence version when Cartography corroborated four resource identities. A later live rescan verified three subnet-to-VPC links independently against AWS. Each link kept its original ID and carried both sources in the enriched snapshot. The browser reopened each version and the earlier scheduled snapshot kept its digest.

A separate read-only CloudFront check independently matched two ordered behaviours in the existing staging distribution. The collector confirmed one static viewer path through the deployed HTTP API stage to its Lambda integration. The default behaviour has edge functions and appears as a coverage gap. Fixtures verify that dynamic behaviours retain their path priority and that static siblings remain available. A read-only ELBv2 inventory of all 17 enabled `p1` Regions found no load balancers. A controlled fixture verifies weighted target groups, including the separate configured zero-weight associations and their exclusion from the Architect's primary paths. A separate isolated Ireland fixture verified a sampled Lambda-to-SQS call and an AWS-denied trace read.

The synthetic EC2 pilot used GPT-6 Luna through a dedicated Bedrock Mantle project in Northern Virginia with effective project retention `default`. The approved model call saved a view for seven resources and five relationships. A second request returned a successful Bedrock result after cancellation. The worker discarded that result and the browser preserved the first view after reload. Desktop and mobile screenshots and a standalone SVG were saved on EC2. A separate hosted design request saved a proposed SQS queue in Paris and preserved the original revision and source snapshot. The temporary inference session was limited to the named project and the pinned model. The pilot owner requires explicit operator approval for dead-letter queue replay. Publication of the selected release remains open.

An isolated retention check verified that deleting a disposable scan removes both snapshots, its saved view and runtime sample while retaining a frozen design. The provider deletion worker then removed the design and revision.

The Azure collector has fixtures for cross-group network attachment, ambiguous routing, denied reads and foreign-subscription rejection. Azure pilot acceptance still requires a live authorised subscription and release-image evidence.

## Controlled ELB forwarding

A temporary internal Application Load Balancer in the London Region of `p1` exposed two synthetic rules to the EC2 verification runner. The 100/0 rule sent all 24 sampled requests to the primary Lambda. The 60/40 rule reached both registered Lambdas. AWS returned the four configured weights and both registrations, and the Prowler collector recorded the same associations. The native canvas linked the load balancer to both recorded subnets and kept the zero-weight association under Operational links. CloudFormation confirmed deletion of all 14 fixture resources. The saved source and design digests still matched after cleanup.

## Dead-letter queue replay decision

The pilot owner confirmed on 11 December 2026 that replay requires explicit operator approval. The sequence view records replay as an operator decision.
