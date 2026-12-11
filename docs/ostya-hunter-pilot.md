# Ostya-hunter architecture pilot

The AWS release gate is the order fulfilment pilot in [OH-021](https://github.com/tommycharade/Ostya-hunter/issues/21). The Azure pilot has its own acceptance criteria in [OH-024](https://github.com/tommycharade/Ostya-hunter/issues/24) and [OH-025](https://github.com/tommycharade/Ostya-hunter/issues/25). Record the outcomes against the commit and image digests under review.

## AWS scope

Use a test account and a controlled fixture with an HTTP API deployed to a named stage, an intake Lambda, an EventBridge bus with two enabled targets, an SQS queue with a separate consumer Lambda and a configured dead-letter queue. Exercise CloudFront in a separate fixture with two ordered path behaviours. Use X-Ray only for a fixture that is instrumented for the sample.

| Evidence | Read access used by the pilot | Independent proof |
| --- | --- | --- |
| Network placement | EC2 `DescribeVpcs` and `DescribeSubnets` | VPC, Region, subnet and Availability Zone attachment for the selected resources. |
| HTTP request path | API Gateway stage and API export, and CloudFront distribution configuration | A deployed route and qualified Lambda integration. For CloudFront, record the behaviour priority, exact path and origin. |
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

The London ELBv2 read returned no load balancers. The selected 15-minute X-Ray window returned zero samples. Synthetic verification covers ELB forwarding, sampled call projection, cross-tenant access and generated-view persistence. The AWS release gate still requires the known order fixture, owner-confirmed application behaviour, an authorised configuration change and rescan, and an approved hosted-model run against the release images.

The Azure collector has fixtures for cross-group network attachment, ambiguous routing, denied reads and foreign-subscription rejection. Azure pilot acceptance still requires a live authorised subscription and release-image evidence.
