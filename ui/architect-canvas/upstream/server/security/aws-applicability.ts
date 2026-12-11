import {AWS_FULL_SECURITY_CATALOGUE} from '../../shared/aws-security-catalogue-v3.ts';
import type {FullAwsControl} from '../../shared/aws-security-catalogue-v3.ts';
type Fact={value:string|null;conflict:boolean};
export const AWS_APPLICABILITY_VERSION='ostya-aws-fsbp-applicability-v1';
const resources=new Map<string,Set<string>>();
for(const c of AWS_FULL_SECURITY_CATALOGUE)if(c.scope==='service')for(const s of c.services){const types=resources.get(s)||new Set<string>();c.resourceTypes.forEach(t=>types.add(t));resources.set(s,types);}
export {AWS_APPLICABILITY_FIELDS} from '../../shared/aws-fsbp-fields.ts';
/** Resource inventory and narrow configuration facts determine applicability.
 * Neither an icon, group, absent feature nor an enabled control establishes it.
 * Broad/ambiguous service nodes retain their whole candidate set as unresolved. */
export function awsControlApplicability(c:FullAwsControl,serviceKey:string,text:string,read:(key:string)=>Fact){
 let conflict=false;
 const fact=(key:string)=>{const f=read(key);conflict ||= f.conflict;return f.value?.trim().toLowerCase()||null;};
 const result=(applicability:'Applicable'|'Not applicable'|'Unresolved',reason:string)=>({applicability:conflict?'Unresolved' as const:applicability,reason:conflict?'Conflicting resource or configuration declarations require clarification.':reason,conflict});
 const missing=(name:string)=>result('Unresolved',`Confirm ${name} for ${c.id}. Service presence alone does not establish resource/configuration applicability.`);
 const gate=(key:string,allowed:string[],excluded:string[])=>{const v=fact(key);return v&&allowed.includes(v)?null:v&&excluded.includes(v)?result('Not applicable',`Explicit ${key}: ${v}; this conditional control does not apply.`):missing(key);};
 const subtype=fact('subtype'),declared=read('resource-type');conflict ||= declared.conflict;
 const declaredTypes=declared.value?.split(/[,\s]+/).filter(Boolean).map(t=>t==='AWS::OpenSearchService::Domain'?'AWS::OpenSearch::Domain':t)||[];
 const types=new Set<string>(declaredTypes),inventory=resources.get(serviceKey)||new Set<string>();
 if(declaredTypes.some(t=>!inventory.has(t)))return result('Unresolved','The declared resource type is unsupported by this service mapping; clarify its inventory.');
 const safeText=/\b(?:not|unknown|unresolved|unspecified|should|must|assume|choose|confirm)\b|\?/i.test(text)?'':text;
 const infer=(pattern:RegExp,type:string)=>{if(pattern.test(safeText))types.add(type);};
 if(serviceKey==='s3'){
  const subtypes:Record<string,string>={'general-purpose':'AWS::S3::Bucket',directory:'AWS::S3Express::DirectoryBucket','access-point':'AWS::S3::AccessPoint','multi-region-access-point':'AWS::S3::MultiRegionAccessPoint'};
  if(subtype){if(!subtypes[subtype])return missing('S3 subtype');types.add(subtypes[subtype]);}
  infer(/\bgeneral[- ]purpose(?: S3)? bucket\b/i,'AWS::S3::Bucket');infer(/\bdirectory bucket\b/i,'AWS::S3Express::DirectoryBucket');
  infer(/\bMulti[- ]Region Access Point\b/i,'AWS::S3::MultiRegionAccessPoint');if(!/\bMulti[- ]Region Access Point\b/i.test(safeText))infer(/\bS3 Access Point\b/i,'AWS::S3::AccessPoint');
  if(types.size>1)conflict=true;
 }else if(serviceKey==='cognito'){
  if(subtype==='user-pool')types.add('AWS::Cognito::UserPool');else if(subtype==='identity-pool')types.add('AWS::Cognito::IdentityPool');else if(subtype)return missing('Cognito subtype');
  infer(/\buser pools?\b/i,'AWS::Cognito::UserPool');infer(/\bidentity pools?\b/i,'AWS::Cognito::IdentityPool');if(types.size>1)conflict=true;
 }else if(serviceKey==='dynamodb'){
  if(subtype==='table')types.add('AWS::DynamoDB::Table');else if(subtype==='dax')types.add('AWS::DAX::Cluster');else if(subtype)return missing('DynamoDB subtype');
  infer(/\bDynamoDB table\b/i,'AWS::DynamoDB::Table');infer(/\b(?:DAX|DynamoDB Accelerator)\b/i,'AWS::DAX::Cluster');if(types.size>1)conflict=true;
 }else if(serviceKey==='cloudtrail'){
  if(subtype==='trail')types.add('AWS::CloudTrail::Trail');else if(subtype==='event-data-store')return result('Not applicable','An explicit event data store is not a CloudTrail trail.');
  infer(/\btrails?\b/i,'AWS::CloudTrail::Trail');if(/\bevent data stores?\b/i.test(safeText)){if(types.size)conflict=true;else return result('Not applicable','This control targets trails, not event data stores.');}
 }else if(serviceKey==='api-gateway'){
  const kinds=new Set<string>();if(subtype&&['http','rest','websocket'].includes(subtype))kinds.add(subtype);else if(subtype)return missing('API Gateway subtype');
  if(/\bHTTP API\b/i.test(safeText))kinds.add('http');if(/\bREST API\b/i.test(safeText))kinds.add('rest');if(/\bWebSocket\b/i.test(safeText))kinds.add('websocket');if(kinds.size>1)conflict=true;
  const kind=[...kinds][0];if(!kind)return missing('API Gateway subtype (http, rest or websocket)');
  if(['APIGateway.2','APIGateway.3','APIGateway.4','APIGateway.5'].includes(c.id)&&kind!=='rest')return result('Not applicable',`Explicit ${kind} API; this control targets REST API stages.`);
  if(c.id==='APIGateway.1'&&kind==='http')return result('Not applicable','HTTP APIs use access logging; this execution-logging control targets REST/WebSocket stages.');
  if(['APIGateway.8','APIGateway.9','APIGateway.10'].includes(c.id)&&kind==='rest')return result('Not applicable','This control targets API Gateway V2 HTTP/WebSocket resources, not REST stages.');
  if(c.id==='APIGateway.5'){const g=gate('cache-enabled',['enabled'],['disabled']);if(g)return g;}
  if(c.id==='APIGateway.10'){const g=gate('private-integration',['enabled'],['disabled']);if(g)return g;}
  if(c.id==='APIGateway.11'){const g=gate('custom-domain',['enabled'],['disabled','none']);if(g)return g;}
  if(declaredTypes.length&&!c.resourceTypes.some(t=>types.has(t)))return result('Not applicable','The explicitly declared API resource type is outside this control.');
  return result('Applicable',`The saved ${kind} API and declared feature scope match ${c.id}.`);
 }
 // A single resource family (e.g. Lambda functions, SQS queues, distributions)
 // has an unambiguous type. Multi-resource services require explicit inventory.
 if(!types.size&&inventory.size===1)inventory.forEach(t=>types.add(t));
 if(!types.size)return missing('resource-type ('+c.resourceTypes.join(', ')+')');
 if(!c.resourceTypes.some(t=>types.has(t)))return result('Not applicable','The explicit resource subtype is outside this control: '+[...types].join(', ')+'.');
 if(c.id==='Lambda.2'){const g=gate('package-type',['zip'],['image']);if(g)return g;}
 if(c.id==='Lambda.5'){const g=gate('vpc',['enabled'],['disabled']);if(g)return g;}
 if(c.id==='Cognito.5'){const g=gate('auth-mode',['password','mixed'],['federated','passwordless']);if(g)return g;}
 if(c.id==='Cognito.4'){const g=gate('auth-flow',['custom'],['non-custom']);if(g)return g;}
 if(c.id==='ACM.1'){const g=gate('certificate-source',['imported','amazon-issued'],['private']);if(g)return g;}
 if(c.id==='ACM.2'){const g=gate('key-algorithm',['rsa'],['ecc']);if(g)return g;}
 if(serviceKey==='fargate'){
  const orchestrator=fact('container-orchestrator'),expected=c.id.startsWith('EKS.')?'eks':'ecs';
  if(!orchestrator||!['eks','ecs'].includes(orchestrator))return missing('container-orchestrator (ecs or eks)');
  if(orchestrator!==expected)return result('Not applicable','The declared Fargate orchestrator uses the other control family.');
 }
 if(c.id.startsWith('CloudFront.')){
  const origins:Record<string,[string[],string[]]>={
   'CloudFront.1':[['s3','s3-rest'],['custom','lambda-url','s3-website']],
   'CloudFront.9':[['custom','s3-website'],['s3','s3-rest','lambda-url']],
   'CloudFront.10':[['custom','s3-website'],['s3','s3-rest','lambda-url']],
   'CloudFront.12':[['s3','s3-rest'],['custom','lambda-url','s3-website']],
   'CloudFront.13':[['s3','s3-rest'],['custom','lambda-url','s3-website']],
   'CloudFront.16':[['lambda-url'],['s3','s3-rest','s3-website','custom']],
  };const origin=origins[c.id];if(origin){const g=gate('origin-type',...origin);if(g)return g;}
 }
 // Engine/OS/configuration-specific titles require inventory context as well
 // as a resource type. Unknown variants are never silently excluded.
 const variants=[...c.title.matchAll(/\b(?:Aurora|PostgreSQL|MySQL|MariaDB|Oracle|SQL Server|Windows|ONTAP|Lustre|OpenZFS)\b/gi)].map(m=>m[0].toLowerCase().replace(/\s/g,''));
 if(variants.length){const engine=fact('engine')?.replace(/[ _]/g,'');if(!engine||!['aurora','aurora-postgresql','aurora-mysql','postgresql','mysql','mariadb','oracle','sqlserver','windows','ontap','lustre','openzfs'].includes(engine))return missing('engine / operating-system variant');if(!variants.some(v=>engine.includes(v)))return result('Not applicable','The explicit engine/OS is outside the named control variant.');}
 // Other families remain fully mapped, but complex configuration applicability
 // requires an explicit scoped design confirmation rather than a guess. This
 // declaration is not implementation evidence and cannot waive a known gate.
 const reviewedFamilies=['S3','DynamoDB','Lambda','Cognito','CloudTrail','CloudFront','SQS','SNS','StepFunctions'];
 if(!reviewedFamilies.includes(c.id.split('.')[0])){const g=gate('applicability.'+c.id,['applicable'],[]);if(g)return g;}
 return result('Applicable','The explicit service/resource inventory matches '+c.resourceTypes.join(', ')+'.');
}
