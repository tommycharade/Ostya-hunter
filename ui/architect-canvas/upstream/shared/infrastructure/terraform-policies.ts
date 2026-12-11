// Controller-owned baseline. Bump the ID when rule semantics or applicability change.
export const TERRAFORM_POLICY_SET = {
  id: "gravity-terraform-baseline-v1",
  checkovVersion: "3.4.3",
  checkovImage:
    "bridgecrew/checkov:3.4.3@sha256:bfe9d70bb7f044aba49bd99675813445f106dee6072da583f51008cb667f3a63",
  policies: [
    {
      id: "CKV_AWS_53",
      attribute: "block_public_acls",
      valueKind: "boolean",
      title: "S3 blocks public ACLs",
      types: ["aws_s3_bucket_public_access_block"],
    },
    {
      id: "CKV_AWS_54",
      attribute: "block_public_policy",
      valueKind: "boolean",
      title: "S3 blocks public bucket policies",
      types: ["aws_s3_bucket_public_access_block"],
    },
    {
      id: "CKV_AWS_55",
      attribute: "ignore_public_acls",
      valueKind: "boolean",
      title: "S3 ignores public ACLs",
      types: ["aws_s3_bucket_public_access_block"],
    },
    {
      id: "CKV_AWS_56",
      attribute: "restrict_public_buckets",
      valueKind: "boolean",
      title: "S3 restricts public buckets",
      types: ["aws_s3_bucket_public_access_block"],
    },
    {
      id: "CKV_AZURE_44",
      attribute: "min_tls_version",
      valueKind: "string",
      title: "Azure Storage requires TLS 1.2 or newer",
      types: ["azurerm_storage_account"],
    },
    {
      id: "CKV_AZURE_190",
      attribute: "allow_nested_items_to_be_public",
      valueKind: "boolean",
      title: "Azure Storage disallows public blobs",
      types: ["azurerm_storage_account"],
    },
    {
      id: "CKV_AZURE_70",
      attribute: "https_only",
      valueKind: "boolean",
      title: "Azure Functions require HTTPS",
      types: [
        "azurerm_function_app",
        "azurerm_linux_function_app",
        "azurerm_windows_function_app",
        "azurerm_function_app_slot",
        "azurerm_linux_function_app_slot",
        "azurerm_windows_function_app_slot",
      ],
    },
  ],
  serviceTypes: {
    s3: ["aws_s3_bucket"],
    lambda: ["aws_lambda_function"],
    dynamodb: ["aws_dynamodb_table"],
    cloudfront: ["aws_cloudfront_distribution"],
    cognito: ["aws_cognito_user_pool"],
    "api-gateway": ["aws_apigatewayv2_api", "aws_api_gateway_rest_api"],
    iam: ["aws_iam_role", "aws_iam_policy", "aws_iam_role_policy"],
    cloudwatch: ["aws_cloudwatch_log_group", "aws_cloudwatch_metric_alarm"],
    "azure-storage": ["azurerm_storage_account"],
    "azure-functions": [
      "azurerm_linux_function_app",
      "azurerm_windows_function_app",
      "azurerm_function_app",
    ],
    "azure-static-web-apps": ["azurerm_static_web_app"],
    "azure-cosmos-db": ["azurerm_cosmosdb_account"],
    "azure-application-insights": ["azurerm_application_insights"],
    "azure-monitor": [
      "azurerm_log_analytics_workspace",
      "azurerm_application_insights",
      "azurerm_monitor_metric_alert",
    ],
  },
  contracts: [
    {
      id: "DC_SERVICE_TYPE",
      title:
        "Supported approved service nodes map to the corresponding resource type",
    },
    {
      id: "DC_S3_PRIVATE",
      title:
        "Every S3 bucket has a linked public-access block with all four protections enabled",
    },
    {
      id: "DC_AZURE_STORAGE_HTTPS",
      title: "Azure Storage explicitly enables HTTPS-only traffic",
    },
    {
      id: "DC_EDGE_CDN_STORAGE",
      title:
        "Approved CloudFront-to-S3 connections reference the mapped bucket",
    },
    {
      id: "DC_EDGE_API_FUNCTION",
      title:
        "Approved API-to-Lambda connections have an integration referencing both resources",
    },
    {
      id: "DC_EDGE_FUNCTION_DATA",
      title:
        "Approved function-to-database connections declare the mapped database dependency",
    },
    {
      id: "DC_EDGE_WEB_FUNCTION",
      title:
        "Approved Azure Static Web App-to-Function connections have a linked registration",
    },
    {
      id: "DC_EDGE_AZURE_IDENTITY",
      title:
        "Approved Azure Function-to-Cosmos connections have a matching identity role assignment",
    },
    {
      id: "DC_API_AUTH",
      title:
        "API routes paired with Cognito require a linked authorizer; JWT issuer uses HTTPS and the mapped pool",
    },
  ],
  limits:
    "Direct resource references only. Free-text requirements, application authorization, external identities, region restrictions and other diagram relationships are not assessed. Passing is not a security certification or deployment test.",
} as const;
export interface TerraformFinding {
  id: string;
  title: string;
  scope: string;
  status: "passed" | "failed" | "not_assessed";
  detail: string;
}
export interface TerraformPolicyReport {
  upstreamPolicy?: { id: string; sha256: string };
  policySetId: string;
  policySetSha256: string;
  configurationSha256: string;
  designSha256: string;
  checkedAt: string;
  status: "pending" | "complete";
  checkovVersion: string;
  checkovImage: string;
  checkovReportSha256?: string;
  checkovInputSha256?: string;
  checkovInputScope: string;
  checkov: TerraformFinding[];
  contracts: TerraformFinding[];
  limits: string;
}
