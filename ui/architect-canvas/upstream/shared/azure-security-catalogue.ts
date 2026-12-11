import type { DesignControl } from './security-catalogue.ts';

// Reviewed mappings, not Azure Policy definition IDs or live configuration checks.
// MCSB v1 service mappings are checked against current product guidance; no v2
// membership or comprehensive Azure benchmark coverage is claimed.
export const AZURE_SECURITY_CATALOGUE_VERSION = 'ostya-azure-design-v1';
export type AzureControlCondition = 'always' | 'functions-private-link' | 'servicebus-premium' | 'cosmos-nosql' | 'storage-data-identity';
export type AzureDesignControl = Omit<DesignControl, 'severity' | 'condition'> & {
  provider: 'Azure';
  condition: AzureControlCondition;
  standardControlId?: string;
  mappingKind: 'Microsoft service baseline' | 'Ostya product guidance';
  currentGuidanceUrls: string[];
  applicabilityFields: string[];
  coverageNotes: string;
};
const learn = 'https://learn.microsoft.com/en-us/';
const baselineRoot = learn + 'security/benchmark/azure/baselines/';
const anchors: Record<string, string> = {
  'IM-1': 'im-1-use-centralized-identity-and-authentication-system',
  'IM-3': 'im-3-manage-application-identities-securely-and-automatically',
  'DP-3': 'dp-3-encrypt-sensitive-data-in-transit',
  'NS-2': 'ns-2-secure-cloud-services-with-network-controls',
  'LT-4': 'lt-4-enable-logging-for-security-investigation',
  'PA-7': 'pa-7-follow-just-enough-administration-least-privilege-principle',
  'BR-1': 'br-1-ensure-regular-automated-backups',
};
function mapped(product: string, service: string, resourceType: string, key: string,
  title: string, requirement: string, page: string, currentPage: string,
  condition: AzureControlCondition = 'always', coverageNotes = 'Only this documented design requirement is assessed; platform defaults are not evidence.') : AzureDesignControl {
  const fields: Record<AzureControlCondition, string[]> = { always: [], 'functions-private-link': ['hosting-plan'], 'servicebus-premium': ['service-bus-tier'], 'cosmos-nosql': ['cosmos-api'], 'storage-data-identity': ['storage-service'] };
  return {
    id: `Azure.${product}.${key}`, provider: 'Azure', title, service, scope: 'service',
    resourceTypes: [resourceType], condition, category: 'Azure service security',
    standardControlId: key, mappingKind: 'Microsoft service baseline',
    parameters: 'Explicit enabled/disabled design declaration for the full requirement; applicable product/plan details and named ownership remain separate.',
    requirement, question: 'Which settings, affected scope and accountable owner implement this requirement in the saved design? Confirm the applicability limits before recording a decision.',
    sourceUrl: baselineRoot + page + '#' + anchors[key], reviewedAt: '2026-11-15',
    membership: 'Microsoft cloud security benchmark v1.0 service mapping — reviewed subset',
    membershipUrl: baselineRoot + page, currentGuidanceUrls: [learn + currentPage],
    regionalLimitations: 'Public Azure product guidance reviewed. Sovereign-cloud, regional and SKU availability must be confirmed; region names do not establish feature support.',
    applicabilityFields: fields[condition], coverageNotes,
  };
}
export const AZURE_SECURITY_CATALOGUE: AzureDesignControl[] = [
  mapped('Functions', 'azure-functions', 'Microsoft.Web/sites', 'IM-3', 'Use managed workload identities',
    'Document the app managed identity, downstream role scopes and any credential-based integration exceptions; do not infer permissions from an arrow.',
    'functions-security-baseline', 'azure/azure-functions/security-concepts#managed-identities'),
  mapped('Functions', 'azure-functions', 'Microsoft.Web/sites', 'DP-3', 'Require HTTPS and modern TLS',
    'Document HTTPS-only enforcement and minimum TLS 1.2 or later for the Function App. A connector labelled HTTPS does not establish the app setting.',
    'functions-security-baseline', 'azure/azure-functions/security-concepts#require-https'),
  mapped('Functions', 'azure-functions', 'Microsoft.Web/sites', 'LT-4', 'Define function security logging',
    'Specify security/application log categories, destination, sensitive-data redaction, retention and response owner; naming Application Insights alone is insufficient.',
    'functions-security-baseline', 'azure/azure-functions/security-concepts#log-and-monitor'),
  mapped('Functions', 'azure-functions', 'Microsoft.Web/sites', 'NS-2', 'Review plan-specific private networking',
    'For a supported hosting plan, document the private endpoint, public access decision, DNS and outbound integration separately. State any approved public ingress and its controls.',
    'functions-security-baseline', 'azure/azure-functions/functions-networking-options#compare-hosting-options', 'functions-private-link',
    'Flex Consumption, Elastic Premium and Dedicated support native private endpoints. Classic Consumption does not; its alternative ingress controls remain outside this specific feature mapping.'),
  mapped('Storage', 'azure-storage', 'Microsoft.Storage/storageAccounts', 'DP-3', 'Enforce secure transfer and minimum TLS',
    'Document secure-transfer enforcement and minimum TLS 1.2 or later, including supported client protocols. Private storage alone does not establish these decisions.',
    'storage-security-baseline', 'azure/storage/common/secure-storage#network-security'),
  mapped('Storage', 'azure-storage', 'Microsoft.Storage/storageAccounts', 'IM-1', 'Scope identity-based data access',
    'For Blob, Table or Queue data, document Entra/managed-identity data roles and their resource scope, Shared Key policy and any constrained SAS exceptions.',
    'storage-security-baseline', 'azure/storage/common/secure-storage#identity-and-access-management', 'storage-data-identity',
    'This identity mapping is scoped to Blob, Table and Queue. Files/SMB and unspecified data services require separate review.'),
  mapped('Storage', 'azure-storage', 'Microsoft.Storage/storageAccounts', 'NS-2', 'Define storage network exposure',
    'Document public-network policy, private endpoints or constrained firewall exceptions, required service access and the DNS/network owner.',
    'storage-security-baseline', 'azure/storage/common/secure-storage#network-security'),
  mapped('CosmosDB', 'azure-cosmos-db', 'Microsoft.DocumentDB/databaseAccounts', 'IM-1', 'Define NoSQL data-plane authorization',
    'For the NoSQL API, document native data roles, identity and database/container scope, plus the local-authentication decision. Other Cosmos APIs need API-specific review.',
    'azure-cosmos-db-security-baseline', 'azure/cosmos-db/security#identity-management', 'cosmos-nosql'),
  mapped('CosmosDB', 'azure-cosmos-db', 'Microsoft.DocumentDB/databaseAccounts', 'LT-4', 'Specify Cosmos DB security logs',
    'Document diagnostic categories, destination, retention, access controls and investigation owner without assuming defaults collect the needed evidence.',
    'azure-cosmos-db-security-baseline', 'azure/cosmos-db/monitor-resource-logs'),
  mapped('CosmosDB', 'azure-cosmos-db', 'Microsoft.DocumentDB/databaseAccounts', 'BR-1', 'Document native backup and recovery',
    'Specify backup mode, API/tier support, retention, restore objectives and an accountable restore-test owner. Default backup does not establish the workload recovery decision.',
    'azure-cosmos-db-security-baseline', 'azure/cosmos-db/online-backup-and-restore'),
  mapped('ServiceBus', 'azure-service-bus', 'Microsoft.ServiceBus/namespaces', 'IM-1', 'Use scoped message identities',
    'Document Entra/managed-identity Sender and Receiver roles at the required entity scope, local/SAS authentication policy and credential exceptions.',
    'service-bus-security-baseline', 'azure/service-bus-messaging/secure-service-bus'),
  mapped('ServiceBus', 'azure-service-bus', 'Microsoft.ServiceBus/namespaces', 'DP-3', 'Document broker transport protection',
    'Document minimum TLS 1.2 or later and the client transport contract; distinguish encrypted transport from caller identity and authorization.',
    'service-bus-security-baseline', 'azure/service-bus-messaging/secure-service-bus'),
  mapped('ServiceBus', 'azure-service-bus', 'Microsoft.ServiceBus/namespaces', 'NS-2', 'Review Premium namespace isolation',
    'For Premium namespaces document private access, public-network/firewall policy, DNS and trusted-service exceptions. Other tiers require a separate network-risk decision.',
    'service-bus-security-baseline', 'azure/service-bus-messaging/network-security', 'servicebus-premium',
    'Premium-only native network isolation mapping. Basic/Standard feature limitations do not establish that the workload is secure or waive its network requirements.'),
  mapped('KeyVault', 'azure-key-vault', 'Microsoft.KeyVault/vaults', 'PA-7', 'Restrict vault data-plane privileges',
    'Document the vault permission model, least-privilege data-plane roles, assignment scope, privileged administration and named owner.',
    'key-vault-security-baseline', 'azure/key-vault/general/secure-key-vault'),
  mapped('KeyVault', 'azure-key-vault', 'Microsoft.KeyVault/vaults', 'LT-4', 'Define vault audit logging',
    'Document audited key/secret operations, diagnostic destination, retention and investigation ownership.',
    'key-vault-security-baseline', 'azure/key-vault/general/logging'),
  mapped('KeyVault', 'azure-key-vault', 'Microsoft.KeyVault/vaults', 'BR-1', 'Define recoverable vault material',
    'Document native backup of relevant keys, secrets and certificates, protected backup storage, restore constraints and recovery ownership.',
    'key-vault-security-baseline', 'azure/key-vault/general/backup'),
  mapped('ApiManagement', 'azure-api-management', 'Microsoft.ApiManagement/service', 'DP-3', 'Protect gateway and backend transport',
    'Document encrypted API protocols, supported TLS/cipher settings and backend certificate validation. Subscription keys are not caller identity.',
    'api-management-security-baseline', 'azure/api-management/secure-api-management'),
  mapped('ApiManagement', 'azure-api-management', 'Microsoft.ApiManagement/service', 'LT-4', 'Define gateway security diagnostics',
    'Specify supported tier-specific gateway diagnostics, destination, redaction, retention and investigation ownership.',
    'api-management-security-baseline', 'azure/api-management/api-management-howto-use-azure-monitor'),
  mapped('LogAnalytics', 'azure-log-analytics', 'Microsoft.OperationalInsights/workspaces', 'PA-7', 'Restrict access to collected log data',
    'Document workspace/resource-context access, least-privilege workspace and table permissions, sensitive-log access and review ownership.',
    'azure-monitor-security-baseline', 'azure/azure-monitor/fundamentals/best-practices-security#grant-access-to-data-in-the-workspace-based-on-need'),
  {
    id: 'Azure.StaticWebApps.Access.1', provider: 'Azure', service: 'azure-static-web-apps', scope: 'service',
    title: 'Define frontend and API access boundaries', resourceTypes: ['Microsoft.Web/staticSites'], condition: 'always',
    category: 'Azure product security guidance', mappingKind: 'Ostya product guidance',
    membership: 'Ostya-reviewed Microsoft product guidance — not an official benchmark control',
    membershipUrl: learn + 'azure/static-web-apps/authentication-authorization',
    sourceUrl: learn + 'azure/static-web-apps/configuration#securing-routes-with-roles',
    currentGuidanceUrls: [learn + 'azure/static-web-apps/authentication-authorization'],
    reviewedAt: '2026-11-15', applicabilityFields: [], parameters: 'Explicit full-requirement design declaration; no inferred platform pass.',
    requirement: 'Document public versus protected routes, allowed roles and tenant/provider restrictions, plus independent API identity and record-level authorization. Browser routing and sign-in alone do not protect API data.',
    question: 'Which routes are public, which tenant/providers and roles are allowed, and where does the API enforce identity and record ownership?',
    regionalLimitations: 'Static Web Apps plan/provider capabilities must be confirmed for the selected deployment. No residency or availability guarantee is inferred.',
    coverageNotes: 'Ostya-owned qualified identifier for reviewed product guidance; not a Microsoft benchmark or Azure Policy definition ID.',
  },
];
// Recompute only after reviewing the exact catalogue data and applicability rules.
export const AZURE_SECURITY_CATALOGUE_SHA256 = '22ebf69d5590523b0e02eaa5ff26511447216312647cb9efb1beb48ffc275b22';
