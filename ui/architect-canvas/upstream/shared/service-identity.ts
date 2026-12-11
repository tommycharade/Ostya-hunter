import { AWS_SERVICES } from "./infrastructure/aws-services.ts";
import { AZURE_SERVICES } from "./infrastructure/azure-services.ts";

export const SERVICE_IDENTITY_RULES_VERSION = "ostya-service-identity-rules-v6";
// The frozen wire contract stays compatible; recognition rules are separately versioned.
export const SERVICE_IDENTITY_VERSION = "ostya-service-identity-v1";
export const SERVICE_IDENTITY_INSTRUCTIONS = `Service identity and ownership come from the controller-frozen serviceDefinitions and capabilityPreflight nodes. Icons are presentation only: a null or unrelated icon does not make a cloud service external or change its resource type. Provision each cloud-service according to its serviceKey/resourceTypes. Keep explicitly external/custom dependencies and human actors external with no replacement resources. Unknown/conflicting definitions require clarification, never a guess from artwork. Historical approvals without serviceDefinitions use their archived component subjects.\n`;
export type ServiceSubject = {nodeId:string;label:string;role:string;description:string;customService?:boolean};
export type ServiceIdentity = {serviceKey:string|null;provider:"AWS"|"Azure"|null;classification:"cloud-service"|"external"|"actor"|"unresolved";reason:string};
export type FrozenServiceDefinitions = {version:typeof SERVICE_IDENTITY_VERSION;services:ServiceSubject[]};
// Stable service keys name products, never artwork. The same resolver is used
// for saved JSON, approved source, pricing and detail-assessment applicability.
const aliases:Record<string,RegExp>={
  lambda:/\bLambda\b/i,s3:/\bS3\b/i,"api-gateway":/\bAPI Gateway\b/i,dynamodb:/\bDynamoDB\b/i,
  cloudfront:/\bCloudFront\b/i,cloudwatch:/\bCloudWatch\b/i,cognito:/\bCognito\b/i,
  "step-functions":/\b(?:AWS )?Step Functions\b/i,
  "kinesis-data-streams":/\b(?:Amazon )?Kinesis Data Streams\b/i,
  "data-firehose":/\b(?:Amazon )?(?:Kinesis )?(?:Data )?Firehose\b/i,
  iam:/\bIAM(?: role| policy)?\b/i,kms:/\bKMS\b/i,sqs:/\bSQS\b/i,sns:/\bSNS\b/i,
  ecs:/\bECS\b/i,fargate:/\bFargate\b/i,rds:/\bRDS\b/i,ec2:/\bEC2\b/i,
  "elastic-kubernetes-service":/\bEKS\b/i,elasticache:/\bElastiCache\b/i,
  waf:/\bAWS WAF\b/i,acm:/\bACM\b/i,route53:/\bRoute\s?53\b/i,ses:/\bSES\b/i,
  "azure-aks":/\bAKS\b/i,
  "azure-virtual-machine":/\bAzure (?:Virtual Machines?|VMs?)\b/i,
  "azure-container-apps":/\bAzure Container Apps?\b/i,
  "azure-functions":/\b(?:Azure Functions?|Function Apps?|Flex Consumption)\b/i,
  "azure-storage":/\b(?:(?:Azure )?(?:Blob|Table) Storage|Azure (?:Blobs?|Tables?|Storage)|Storage Accounts?)\b/i,
  "azure-cosmos-db":/\bCosmos(?: DB)?\b/i,"azure-managed-identities":/\bmanaged identit(?:y|ies)\b/i,
  "azure-static-web-apps":/\bStatic Web Apps?\b/i,"azure-service-bus":/\bService Bus\b/i,
  "azure-api-management":/\bAPI Management\b|\bAPIM\b/i,"azure-log-analytics":/\bLog Analytics\b/i,
  "azure-app-service":/\bApp Service\b/i,"azure-front-door":/\bFront Door\b/i,
  "azure-virtual-network":/\bVirtual Network\b|\bVNet\b/i,"azure-postgresql":/\bAzure (?:Database for )?PostgreSQL\b/i,
  "azure-application-insights":/\bApplication Insights\b/i,"azure-key-vault":/\bKey Vault\b/i,
  "azure-sql-database":/\bAzure SQL\b/i,elb:/\bApplication Load Balancer\b|\bALB\b/i,
};
const catalogue=[{key:"azure-virtual-machine",name:"Azure Virtual Machines",provider:"Azure" as const},{key:"azure-container-apps",name:"Azure Container Apps",provider:"Azure" as const},...Object.entries(AWS_SERVICES).map(([key,name])=>({key:key==="simple-email-service"?"ses":key,name,provider:"AWS" as const})),...Object.entries(AZURE_SERVICES).map(([key,name])=>({key,name,provider:"Azure" as const}))];
const subject=(value:string)=>value.split(/\b(?:connects? to|calls?|consumes?|sends? to|reads? from|writes? to|using credentials for)\b/i)[0];
function matches(text:string,description=false){
  const rows=catalogue.map(entry=>{
    const {key,name}=entry;
    const literal=new RegExp("\\b"+name.replace(/[.*+?^${}()|[\]\\]/g,"\\$&")+"\\b","i");
    const spans=[aliases[key],literal].flatMap(re=>re?[...text.matchAll(new RegExp(re.source,re.flags+'g'))]:[]).filter(match=>!description||/^(?:(?:the|an?|private|public|regional|existing|linux|AWS|Amazon|Azure|Microsoft)\s+)*(?:(?:runs? on|implemented (?:with|using)|hosted (?:as|on)|powered by)\s+)?$/i.test(text.slice(0,match.index))).map(m=>({start:m.index,end:m.index+m[0].length}));
    return {entry,spans};
  });
  // A parent word inside one explicit product name is not a second product.
  // Distinct mentions outside that span still remain ambiguous (e.g. Bedrock
  // AND Bedrock AgentCore); role/description contradictions remain checked.
  return rows.filter(row=>row.spans.some(span=>!rows.some(other=>other.entry.key!==row.entry.key&&other.spans.some(o=>o.start<=span.start&&o.end>=span.end&&(o.end-o.start)>(span.end-span.start))))).map(row=>row.entry);
}
export function resolveServiceIdentity(input:ServiceSubject,provider:"AWS"|"Azure"):ServiceIdentity {
  const text=[input.label,input.role];
  if(input.customService||text.some(t=>/^(?:existing\b|external(?:\s|$))/i.test(t.trim()) || /(?:^|[—–:-]\s*)external\s+(?:shared\s+)?(?:capability|dependency|reference)\b/i.test(t.trim()) || /^non-owned\s+(?:(?:shared|security)\s+)*(?:reference|dependency|capability)$/i.test(t.trim())))
    return {serviceKey:null,provider:null,classification:"external",reason:"Explicit existing/external dependency; do not provision a replacement."};
  let found=[...new Map([...matches(subject(input.label)),...matches(subject(input.role),true)].map(v=>[v.key,v])).values()];
  const firstSentence = input.description.split(/[.!?]/)[0].trim();
  // Only explicit ownership/people declarations can resolve unnamed external
  // subjects. Do not turn an identified cloud product into an external service,
  // or read an external-facing endpoint as external ownership.
  const externalAccount = !matches(subject(input.label)).length && /\baccount\b/i.test(input.label) && /^external\s+(?:workload\s+)?account\b/i.test(firstSentence);
  if (externalAccount || !found.length && /^external\s+(?:workload\s+account|account|dependency|service|system|platform|provider|frontend|party|actor)\b/i.test(firstSentence))
    return {serviceKey:null,provider:null,classification:"external",reason:"Saved description explicitly declares an external dependency."};
  if (!found.length && /^human\s+(?:(?:operating|operations|security)\s+)?(?:team|actors?|users?|operators?|staff)\b/i.test(firstSentence))
    return {serviceKey:null,provider:null,classification:"actor",reason:"Saved description explicitly declares human actors."};
  if(!found.length)found=matches(subject(input.description.split(/[.!?]/)[0]),true);
  // ECS Fargate and workspace-based Azure Monitor are names of one service in
  // these definitions, rather than independent products to infer from an icon.
  if(found.some(v=>v.key==="fargate"))found=found.filter(v=>v.key!=="ecs");
  if(found.some(v=>v.key==="azure-log-analytics"))found=found.filter(v=>v.key!=="azure-monitor");
  if(found.length===1){
    const own=found[0],stated=matches(subject(input.description.split(/[.!?]/)[0]),true);
    if(own.provider!==provider||stated.some(s=>s.key!==own.key&&!(own.key==="fargate"&&s.key==="ecs")&&!(own.key==="azure-log-analytics"&&s.key==="azure-monitor")))
      return {serviceKey:null,provider:own.provider,classification:"unresolved",reason:"The service definition conflicts with its provider or identifies different products."};
    return {serviceKey:own.key,provider:own.provider,classification:"cloud-service",reason:"Product identified from the saved service subject."};
  }
  // Named groups (for example Atlas employees) are actors only when their
  // textual role independently describes people. Product matches above win.
  const namedPeople = /\b(?:staff|employees|end users|human users|operators|customers)(?:\s+users)?\s*$/i.test(input.label.trim()) && /\b(?:users?|humans?|staff|employees?|submitters?|requesters?|viewers?|operators?|team)\b/i.test(input.role) && !/\b(?:service|application|API|server|database|bot|agent)\b/i.test(input.role);
  if(!found.length&&(namedPeople||/^(?:human (?:actors?|users?)(?:\s*:\s*.+)?|actors?|end users?)$/i.test(input.role.trim())||/^(?:users?|employees|operators|human(?: actors?| users?)?|customers?(?: and clients)?|clients?|browser|facilities staff|settlement operators|settlement operations team|operations team|visitors|internet|employees and facilities staff|corporate application)$/i.test(input.label.trim())))
    return {serviceKey:null,provider:null,classification:"actor",reason:"Human actor or conceptual entry point; no cloud resource to provision."};
  return {serviceKey:null,provider:null,classification:"unresolved",reason:found.length?"Several products are named in this service subject; resolve its identity.":"The saved service definition does not identify a cloud product or explicit external/actor ownership."};
}
