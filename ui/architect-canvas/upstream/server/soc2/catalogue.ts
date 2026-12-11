import type { Soc2Category } from "../../shared/soc2-review.ts";

export const soc2CatalogueVersion = "ostya-soc2-design-v4";

export const configurationChecks = {
  s3PublicAccessBlock: {
    id: "s3-public-access-block",
    title: "S3 bucket Block Public Access",
    criteria: ["CC6.1", "CC6.6"],
  },
  s3TransportPolicy: {
    id: "s3-transport-policy",
    title: "S3 bucket transport policy",
    criteria: ["CC6.1", "CC6.6", "CC6.7", "C1.1"],
  },
  cloudtrailLogIntegrity: {
    id: "cloudtrail-log-integrity",
    title: "CloudTrail log file integrity",
    criteria: ["CC4.1", "CC7.1", "CC8.1"],
  },
  cloudwatchLogRetention: {
    id: "cloudwatch-log-retention",
    title: "CloudWatch log retention",
    criteria: ["CC2.1", "CC7.2", "CC7.3", "P4.2", "P6.2", "P6.3"],
  },
  awsConfigRecording: {
    id: "aws-config-recording",
    title: "AWS Config recording",
    criteria: ["CC4.1", "CC7.1"],
  },
} as const;

type Criterion = readonly [id: string, title: string, page: number, owner: string, operatingEvidence: string];

// Paraphrased from the 2017 AICPA criteria with revised 2022 points of focus.
// Reviewed against the criterion register in the Ostya SOC 2 control mapping.
export const criteria = [
  ["CC1.1", "Ethics and conduct", 14, "Executive sponsor", "Provide the code of conduct, communication and acknowledgements. Sample how misconduct is reported, investigated and corrected."],
  ["CC1.2", "Independent oversight", 15, "Board or oversight body", "Provide the charter, independence and competence records, and minutes showing oversight of the in-scope system and its controls."],
  ["CC1.3", "Authority and accountability", 16, "Security governance", "Approve the system ownership and responsibility matrix. Verify organisational reporting lines, delegated authority and escalation."],
  ["CC1.4", "Personnel competence", 17, "People operations", "Review role competency criteria, recruiting and training records, and coverage arrangements for control-critical roles."],
  ["CC1.5", "Performance and control accountability", 18, "Executive sponsor", "Show how management assigns and assesses control responsibility, addresses failures and balances performance incentives."],
  ["CC2.1", "Reliable information for controls", 19, "Control owner", "Sample source inventories and control reports for accuracy, completeness and timeliness. Reconcile data and event sources to the system boundary."],
  ["CC2.2", "Internal communication of obligations", 21, "Security governance", "Provide published policies, role communications, escalation channels and acknowledgements. Exercise notification to responsible teams."],
  ["CC2.3", "External control communications", 22, "Customer assurance", "Review documented customer and vendor communications, support and reporting channels, and samples of disclosures or escalations."],
  ["CC3.1", "Objectives and risk criteria", 24, "Service owner", "Approve measurable service commitments, processing and privacy objectives, assumptions and thresholds used for risk assessment."],
  ["CC3.2", "Risk identification and evaluation", 27, "Risk owner", "Approve the risk register and treatments for boundary dependencies, likelihood and impact. Review evidence that material risks were evaluated."],
  ["CC3.3", "Fraud risk assessment", 28, "Risk owner", "Review fraud scenarios, incentives and privileged or financial abuse. Approve preventive and detective treatments and responsible owners."],
  ["CC3.4", "Material change risk", 29, "Change management", "Sample changes in technology, service commitments, vendors or organisation for impact reassessment and follow-up."],
  ["CC4.1", "Control monitoring and evaluation", 30, "Security assurance", "Review the control monitoring plan, scope and frequency. Sample evaluations, validate alert coverage and inspect independent reviews where used."],
  ["CC4.2", "Deficiency reporting and remediation", 31, "Security assurance", "Sample findings, owners, escalation, remediation deadlines, retest evidence and management reporting."],
  ["CC5.1", "Risk-based control selection", 31, "Risk owner", "Confirm each selected control treats a documented risk and that manual and technical controls cover residual gaps."],
  ["CC5.2", "Technology control activities", 32, "Platform security", "Approve technical standards. Verify design controls deploy as intended and inspect access, development and operations control records."],
  ["CC5.3", "Policy and procedure implementation", 33, "Security governance", "Verify approved procedures, assigned responsibility, implementation records and periodic review or corrective action."],
  ["CC6.1", "Logical protection of information assets", 34, "IAM and platform security", "Review effective access across identity and resource policies, key grants, network paths and scoped assets. Validate non-AWS controls separately."],
  ["CC6.2", "Registration and access lifecycle", 36, "IAM owner", "Sample registration, entitlement approval and timely revocation for workforce, external, service and other applicable identities."],
  ["CC6.3", "Access changes and segregation of duties", 36, "IAM owner", "Review entitlement matrices and samples of grants, transfers, termination and access reviews. Test effective privileges and separation."],
  ["CC6.4", "Physical access safeguards", 37, "Physical security", "Verify covered AWS services and locations against scoped provider evidence. Inspect customer-managed offices, assets and facilities where applicable."],
  ["CC6.5", "Secure retirement of physical assets", 37, "Asset owner", "Provide custody and media sanitisation or destruction evidence or scoped provider assurance. Confirm backup and replica obligations stay assigned."],
  ["CC6.6", "Protection at external boundaries", 38, "Network security", "Reconcile active routes, firewalls, public entry points, external identities and shared networks. Test effective protection at relevant boundaries."],
  ["CC6.7", "Controlled data movement", 38, "Data security", "Validate approved destinations, cryptography, external disclosures, and actual transfer enforcement. Review destination access and transfer logs."],
  ["CC6.8", "Unauthorised software and malware", 39, "Endpoint and application security", "Validate code, image and endpoint protection coverage, response to findings and approved exceptions. Review scan or detection results."],
  ["CC7.1", "Configuration change and vulnerability detection", 40, "Vulnerability management", "Verify vulnerability and configuration observation coverage, scan outputs, drift handling, remediation timing and exceptions."],
  ["CC7.2", "Anomaly monitoring", 40, "Security operations", "Verify actual event ingestion, detections and alert handling across sources. A configured alarm is evidence for its specific monitored condition."],
  ["CC7.3", "Security event evaluation", 41, "Security operations", "Sample triage records for classification, impact analysis and decisions about incident escalation."],
  ["CC7.4", "Incident response execution", 42, "Incident response", "Review incident plans and exercises or incident records showing containment, remediation, communications and assigned responsibilities."],
  ["CC7.5", "Security incident recovery", 44, "Incident recovery", "Inspect response-to-recovery handoffs, recovery exercises, results, root causes and follow-up improvements."],
  ["CC8.1", "Authorised and tested changes", 45, "Change management", "Sample change tickets, design, approvals, testing, deployment logs and rollback evidence. Correlate infrastructure events with change records."],
  ["CC9.1", "Risk mitigation for disruptions", 47, "Business continuity", "Approve disruption treatments and standalone alternatives. Review continuity and recovery exercises and improvement actions."],
  ["CC9.2", "Vendor and business partner risk", 48, "Vendor risk", "Review vendor inventory, diligence, signed obligations, report scope and period, customer controls, ongoing assessments, incidents and remediation."],
  ["A1.1", "Capacity monitoring and management", 50, "Service reliability", "Review capacity forecasts, utilisation and response to threshold breaches. Validate scaling and quotas against actual performance."],
  ["A1.2", "Availability safeguards and recovery infrastructure", 50, "Service reliability", "Confirm supported design against the objectives. Inspect production backups, capacity, environmental safeguards or scoped provider evidence and recovery arrangements."],
  ["A1.3", "Recovery procedure testing", 52, "Service reliability", "Provide exercises and restoration evidence with measured recovery points and elapsed time against approved objectives. Track unresolved issues."],
  ["C1.1", "Identification and protection of confidential information", 52, "Data owner", "Approve classifications and confidentiality objectives. Reconcile actual copies, access, encryption, sharing and handling."],
  ["C1.2", "Disposal of confidential information", 52, "Data owner", "Verify expired copies and derivatives are disposed of per policy, including historic versions, replicas, snapshots, exports and third parties."],
  ["PI1.1", "Processing specifications and quality information", 53, "Product owner", "Approve measurable input, processing, output and delivery specifications. Verify they are communicated to producers, consumers and control owners."],
  ["PI1.2", "Completeness and accuracy of inputs", 54, "Application owner", "Test validation, rejected and duplicate inputs, reconciliation and handling of late or missing records."],
  ["PI1.3", "Processing according to specifications", 54, "Application owner", "Test correctness, authorisation, timeliness, idempotency, ordering and reconciliation through retries and partial failures."],
  ["PI1.4", "Complete, accurate and timely outputs", 55, "Application owner", "Reconcile produced and delivered outputs to approved recipients, specifications, delivery timings and correction procedures."],
  ["PI1.5", "Controlled storage of processing records", 56, "Application owner", "Reconcile input, work-in-progress and output records against the processing specification. Verify integrity, completeness and recovery."],
  ["P1.1", "Privacy notice and communication", 57, "Privacy owner", "Approve notice language and reach, identify when it is presented, and demonstrate updates and communication."],
  ["P2.1", "Privacy choices and consent", 58, "Privacy owner", "Validate choices, capture and withdrawal, consent evidence and downstream propagation against privacy objectives."],
  ["P3.1", "Collection consistent with privacy objectives", 59, "Privacy owner", "Reconcile collected fields and sources to communicated purposes. Review collection forms, telemetry and minimisation decisions."],
  ["P3.2", "Explicit consent where required", 60, "Privacy owner", "Determine where explicit consent is required and sample its capture before collection, with privacy notice and timestamps."],
  ["P4.1", "Purpose-limited personal information use", 60, "Privacy owner", "Confirm allowed purposes and workflow scope. Review policy enforcement and evidence of actual use, disclosures and exceptions."],
  ["P4.2", "Personal information retention", 60, "Privacy and records owners", "Approve schedules and holds. Confirm active stores, copies, backups and logs are handled consistently with privacy objectives."],
  ["P4.3", "Secure disposal of personal information", 61, "Privacy and records owners", "Trace disposal through primary copies, version history, replicas, backup expiry, restoration workflows and providers. Test completion."],
  ["P5.1", "Access to personal information", 61, "Privacy operations", "Sample identity verification, authorised response, comprehensiveness and timeliness of access requests or reasons for denial."],
  ["P5.2", "Correction of personal information", 62, "Privacy operations", "Test corrections across primary and downstream stores, dispute handling and notification to relevant third parties where applicable."],
  ["P6.1", "Consent before third-party disclosure", 63, "Privacy owner", "Review consent and release conditions against the privacy objectives and sample evidence before applicable disclosure."],
  ["P6.2", "Records of authorised disclosures", 63, "Privacy operations", "Check samples for subject, recipient, purpose, authorisation and timing. Verify record completeness and retention."],
  ["P6.3", "Records of unauthorised disclosures", 64, "Privacy incident owner", "Inspect incident and breach records for reporting, completeness, controlled retention and links to detected events."],
  ["P6.4", "Vendor privacy commitments and oversight", 64, "Vendor risk", "Obtain privacy commitments, assess vendor adherence periodically and when needed, and verify corrective actions for exceptions."],
  ["P6.5", "Vendor notification commitments", 65, "Vendor risk", "Check contracts for notification obligations and demonstrate routing, triage and response of actual or simulated vendor notifications."],
  ["P6.6", "Privacy incident notifications", 65, "Privacy incident owner", "Confirm notification decision makers, recipient classes and deadlines from applicable policy and law. Sample notifications or tabletop exercises."],
  ["P6.7", "Accounting for held and disclosed information", 65, "Privacy operations", "Test that authenticated requests can be fulfilled accurately for held and disclosed personal information, including downstream sources."],
  ["P7.1", "Quality of personal information", 66, "Privacy data steward", "Test accuracy, completeness, currency, relevance and correction propagation against the approved privacy objectives."],
  ["P8.1", "Privacy enquiries, complaints and enforcement", 66, "Privacy governance", "Sample intake, investigation, resolution, response and corrective action. Review monitoring of adherence to privacy practices."],
] as const satisfies readonly Criterion[];

export function categoryFor(id: string): Soc2Category {
  if (id.startsWith("CC")) return "Security";
  if (id.startsWith("A")) return "Availability";
  if (id.startsWith("C")) return "Confidentiality";
  if (id.startsWith("PI")) return "Processing Integrity";
  return "Privacy";
}
