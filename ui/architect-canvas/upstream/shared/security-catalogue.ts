// Reviewed subset only. Membership is pinned from the AWS FSBP v1.0.0 list;
// service reference pages include other standards and must not imply membership.
export const SECURITY_CATALOGUE_VERSION = "ostya-aws-fsbp-design-v1";
const root = "https://docs.aws.amazon.com/securityhub/latest/userguide/";
export type DesignControl = {
  id: string;
  title: string;
  service: string;
  scope: "service" | "account";
  resourceTypes: string[];
  severity: "Critical" | "High" | "Medium" | "Low";
  category: string;
  condition: "always" | "s3-general" | "rest-websocket" | "vpc";
  parameters: string;
  requirement: string;
  question: string;
  sourceUrl: string;
  reviewedAt: string;
  membership: string;
  membershipUrl: string;
  regionalLimitations: string;
};
function control(
  id: string,
  title: string,
  service: string,
  resourceTypes: string[],
  severity: DesignControl["severity"],
  condition: DesignControl["condition"],
  requirement: string,
  page: string,
  scope: DesignControl["scope"] = "service",
  parameters = "None",
): DesignControl {
  return {
    id,
    title,
    service,
    resourceTypes,
    severity,
    condition,
    scope,
    requirement,
    question:
      "Document the explicit design setting, its scope and accountable owner: " +
      requirement,
    category:
      scope === "account"
        ? "Cloud account governance"
        : "Service configuration",
    parameters,
    sourceUrl: root + page + "#" + id.toLowerCase().replace(".", "-"),
    reviewedAt: "2026-11-14",
    membership: "AWS Foundational Security Best Practices v1.0.0",
    membershipUrl: root + "fsbp-standard.html",
    regionalLimitations:
      "Security Hub assessment availability varies by Region. No regional exclusion is inferred; the design requirement remains visible. Account controls also require an explicit account scope.",
  };
}
export const SECURITY_CATALOGUE: DesignControl[] = [
  control(
    "Account.1",
    "Security contact information should be provided for an AWS account",
    "account",
    ["AWS::::Account"],
    "Medium",
    "always",
    "Name the cloud account security contact and incident escalation owner.",
    "account-controls.html",
    "account",
  ),
  control(
    "CloudTrail.1",
    "CloudTrail should be enabled and configured with at least one multi-Region trail that includes read and write management events",
    "cloudtrail",
    ["AWS::::Account"],
    "High",
    "always",
    "Document the multi-Region trail, read/write management-event coverage, log destination and operational owner.",
    "cloudtrail-controls.html",
    "account",
    "readWriteType=ALL; includeManagementEvents=true",
  ),
  control(
    "IAM.4",
    "IAM root user access key should not exist",
    "iam",
    ["AWS::IAM::User"],
    "Critical",
    "always",
    "Document the account requirement that root access keys do not exist, and its accountable owner.",
    "iam-controls.html",
    "account",
  ),
  control(
    "S3.1",
    "S3 general purpose buckets should have block public access settings enabled",
    "s3",
    ["AWS::S3::AccountPublicAccessBlock"],
    "Medium",
    "always",
    "Document all four account-level S3 public-access-block settings, their account scope and owner.",
    "s3-controls.html",
    "account",
  ),
  control(
    "S3.5",
    "S3 general purpose buckets should require requests to use TLS",
    "s3",
    ["AWS::S3::Bucket"],
    "Medium",
    "s3-general",
    "Require the bucket policy to deny insecure transport; private access alone does not establish TLS enforcement.",
    "s3-controls.html",
  ),
  control(
    "S3.8",
    "S3 general purpose buckets should block public access",
    "s3",
    ["AWS::S3::Bucket"],
    "High",
    "s3-general",
    "Enable all four bucket-level public-access-block settings. Account policy is a separate requirement.",
    "s3-controls.html",
  ),
  control(
    "S3.12",
    "ACLs should not be used to manage user access to S3 general purpose buckets",
    "s3",
    ["AWS::S3::Bucket"],
    "Medium",
    "s3-general",
    "Use Bucket owner enforced Object Ownership with ACLs disabled.",
    "s3-controls.html",
  ),
  control(
    "Lambda.1",
    "Lambda function policies should prohibit public access",
    "lambda",
    ["AWS::Lambda::Function"],
    "Critical",
    "always",
    "Restrict function resource-policy principals and source conditions; do not permit unrestricted public invocation.",
    "lambda-controls.html",
  ),
  control(
    "Lambda.2",
    "Lambda functions should use supported runtimes",
    "lambda",
    ["AWS::Lambda::Function"],
    "Medium",
    "always",
    "Name the runtime and define responsibility for maintaining an AWS-supported runtime.",
    "lambda-controls.html",
  ),
  control(
    "Lambda.5",
    "VPC Lambda functions should operate in multiple Availability Zones",
    "lambda",
    ["AWS::Lambda::Function"],
    "Medium",
    "vpc",
    "For a VPC-attached function, document subnets in at least two Availability Zones.",
    "lambda-controls.html",
  ),
  control(
    "DynamoDB.2",
    "DynamoDB tables should have point-in-time recovery enabled",
    "dynamodb",
    ["AWS::DynamoDB::Table"],
    "Medium",
    "always",
    "Enable point-in-time recovery and document restore ownership.",
    "dynamodb-controls.html",
  ),
  control(
    "DynamoDB.6",
    "DynamoDB tables should have deletion protection enabled",
    "dynamodb",
    ["AWS::DynamoDB::Table"],
    "Medium",
    "always",
    "Enable table deletion protection and define the authorised deletion workflow.",
    "dynamodb-controls.html",
  ),
  control(
    "APIGateway.1",
    "API Gateway REST and WebSocket API execution logging should be enabled",
    "api-gateway",
    ["AWS::ApiGateway::Stage", "AWS::ApiGatewayV2::Stage"],
    "Medium",
    "rest-websocket",
    "Enable ERROR or INFO execution logging for all REST or WebSocket stages; HTTP API access logging is a separate requirement.",
    "apigateway-controls.html",
    "service",
    "loggingLevel=ERROR or INFO",
  ),
];
export const THREAT_RULES_VERSION = "ostya-design-threats-v1";
export const THREAT_PATTERNS = [
  {
    id: "entry",
    title: "Unauthenticated entry",
    topic: "authentication",
    scenario:
      "An untrusted caller may reach an operation without an established identity.",
    mitigation:
      "Define caller authentication and enforcement points; separate permitted anonymous operations.",
  },
  {
    id: "permissions",
    title: "Excessive permissions",
    topic: "permissions",
    scenario:
      "A compromised caller may access actions or data outside its intended responsibility.",
    mitigation:
      "Define permitted actions, resource/data scope and the authorisation enforcement point.",
  },
  {
    id: "boundary",
    title: "Trust boundary crossing",
    topic: "trust",
    scenario:
      "An interaction may cross an account, tenant, network or external-system boundary without an agreed trust contract.",
    mitigation:
      "Document both trust zones and cross-boundary identity, validation and ownership.",
  },
  {
    id: "disclosure",
    title: "Sensitive-data disclosure",
    topic: "data",
    scenario:
      "Sensitive information may be disclosed through a request, response, log or downstream copy.",
    mitigation:
      "Classify the transferred data and specify access, encryption, minimisation and retention.",
  },
  {
    id: "input",
    title: "Untrusted input",
    topic: "identity",
    scenario:
      "Caller-controlled content may reach a trusted service without validation.",
    mitigation:
      "Define input validation, schema/size constraints and the component responsible.",
  },
  {
    id: "audit",
    title: "Missing audit accountability",
    topic: "operations",
    scenario:
      "A security-relevant action may lack attributable audit records and an incident owner.",
    mitigation:
      "Specify audit events, principal correlation, retention, alerting and response ownership.",
  },
  {
    id: "credentials",
    title: "Credential exposure",
    topic: "authentication",
    scenario:
      "Credentials or tokens may be disclosed or remain usable beyond their intended lifetime.",
    mitigation:
      "Specify credential custody, rotation, expiry, revocation and log redaction.",
  },
  {
    id: "abuse",
    title: "Abuse or availability exhaustion",
    topic: "operations",
    scenario:
      "Unexpected traffic or repeated failures may exhaust capacity or downstream dependencies.",
    mitigation:
      "Define limits, backpressure, retries and recovery ownership with a workload-specific impact assessment.",
  },
] as const;

// Pinned reviewed content; catalogue changes require a new version and review.
export const SECURITY_CATALOGUE_SHA256 =
  "a9a402e7c9415f9b3ac11f8f1a37a8bf2420a4bcdfa08561f4a7577f16a55122";
