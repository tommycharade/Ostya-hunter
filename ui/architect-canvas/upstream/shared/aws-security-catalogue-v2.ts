import { SECURITY_CATALOGUE, SECURITY_CATALOGUE_VERSION } from './security-catalogue.ts';
import type { DesignControl } from './security-catalogue.ts';
export const AWS_SECURITY_CATALOGUE_VERSION = 'ostya-aws-design-v2';
export type AwsDesignControl = Omit<DesignControl, 'condition' | 'severity'> & {
  condition: DesignControl['condition'] | 'cognito-user-pool' | 'cognito-password' | 'cloudtrail-trail';
  severity?: DesignControl['severity'];
  mappingKind: 'AWS FSBP control' | 'Ostya product guidance';
  standardControlId?: string;
  requirementVersion?:string;
  coverageNotes: string;
};
const root = 'https://docs.aws.amazon.com/securityhub/latest/userguide/';
const reviewedAt = '2026-11-15';
const fsbp = (id:string,title:string,service:string,resource:string,severity:DesignControl['severity'],requirement:string,page:string,condition:AwsDesignControl['condition']='always'):AwsDesignControl => ({
  id,title,service,resourceTypes:[resource],scope:'service',severity,condition,requirement,
  question:'Document the proposed setting, scope and accountable owner: '+requirement,
  category:'Service configuration',parameters:id === 'Cognito.3' ? 'Default: minLength=8; requireLowercase=true; requireUppercase=true; requireNumbers=true; requireSymbols=true; temporaryPasswordValidity=7 days. Record explicit custom settings separately.' : id === 'StepFunctions.1' ? 'logLevel: ALL, ERROR or FATAL; no default value.' : 'None',
  sourceUrl:root+page+'#'+id.toLowerCase().replace('.','-'),reviewedAt,
  membership:'AWS Foundational Security Best Practices v1.0.0',membershipUrl:root+'fsbp-standard.html',
  regionalLimitations:'Assessment availability varies by Region; no exclusion is inferred.',mappingKind:'AWS FSBP control',standardControlId:id,
  coverageNotes:'Reviewed design-documentation mapping of this control only. Required behaviour is not verified implementation.',
});
const guidance=(id:string,title:string,service:string,requirement:string,sourceUrl:string):AwsDesignControl=>({
  id,title,service,scope:'service',resourceTypes:[],condition:'always',requirement,
  question:'Record the proposed workload contract, owner and remaining decisions: '+requirement,
  category:'Workload product guidance',parameters:'Workload-specific design contract; not an AWS Config evaluation.',
  sourceUrl,reviewedAt,membership:'Ostya product guidance',membershipUrl:sourceUrl,
  regionalLimitations:'Confirm supported regional features and model availability. No availability or residency guarantee is inferred.',mappingKind:'Ostya product guidance',
  coverageNotes:'Ostya-authored design checklist informed by AWS product documentation. No official FSBP ID or complete security coverage is claimed.',
});
export const AWS_SECURITY_CATALOGUE:AwsDesignControl[]=[
  ...SECURITY_CATALOGUE.map(c=>({...c,requirementVersion:SECURITY_CATALOGUE_VERSION,mappingKind:'AWS FSBP control' as const,standardControlId:c.id,coverageNotes:'Reviewed subset of FSBP; design documentation only.'})),
  fsbp('Cognito.3','Password policies for Cognito user pools should have strong configurations','cognito','AWS::Cognito::UserPool','Medium','Document minimum length of at least 8 characters, lowercase/uppercase/numeric/symbol requirements and temporary-password validity of at most 7 days, or explicitly record differing policy parameters. Name the policy owner.','cognito-controls.html','cognito-user-pool'),
  fsbp('Cognito.5','MFA should be enabled for Cognito user pools','cognito','AWS::Cognito::UserPool','Medium','For local password sign-in, document enabled MFA, supported factors, recovery and owner. Federated/passwordless users require a separate identity-provider review; declare auth-mode explicitly.','cognito-controls.html','cognito-password'),
  fsbp('Cognito.6','Cognito user pools should have deletion protection enabled','cognito','AWS::Cognito::UserPool','Medium','Enable user-pool deletion protection and identify the authorised lifecycle owner.','cognito-controls.html','cognito-user-pool'),
  fsbp('SQS.1','Amazon SQS queues should be encrypted at rest','sqs','AWS::SQS::Queue','Medium','Specify SSE-SQS or SSE-KMS encryption and key ownership; no encryption mode is inferred from a queue icon.','sqs-controls.html'),
  fsbp('SQS.3','SQS queue access policies should not allow public access','sqs','AWS::SQS::Queue','Critical','Restrict queue-policy principals, actions, resource scope and applicable source conditions; prohibit public access.','sqs-controls.html'),
  fsbp('StepFunctions.1','Step Functions state machines should have logging turned on','step-functions','AWS::StepFunctions::StateMachine','Medium','Specify logging level ALL, ERROR or FATAL, log destination, execution-data inclusion/redaction and owner.','stepfunctions-controls.html'),
  fsbp('CloudTrail.2','CloudTrail should have encryption at-rest enabled','cloudtrail','AWS::CloudTrail::Trail','Medium','Specify customer-managed KMS encryption for trail log files, key policy and operational owner.','cloudtrail-controls.html','cloudtrail-trail'),
  fsbp('CloudTrail.4','CloudTrail log file validation should be enabled','cloudtrail','AWS::CloudTrail::Trail','Low','Enable log-file integrity validation and assign responsibility for reviewing integrity evidence.','cloudtrail-controls.html','cloudtrail-trail'),
  fsbp('CloudTrail.5','CloudTrail trails should be integrated with Amazon CloudWatch Logs','cloudtrail','AWS::CloudTrail::Trail','Medium','Specify trail delivery to CloudWatch Logs, delivery role, destination and incident owner.','cloudtrail-controls.html','cloudtrail-trail'),
  guidance('Ostya.AWS.Bedrock.Invocation','Bedrock inference identity, model and regional data contract','bedrock','Name the exact model and regional versus cross-Region inference choice; document invoking role, model/action permission scope, sensitive-data handling and invocation-log retention/redaction. Missing model availability or data terms remain unresolved.','https://docs.aws.amazon.com/bedrock/latest/userguide/security.html'),
  guidance('Ostya.AWS.Bedrock.UntrustedInput','Untrusted document content stays separate from model instructions','bedrock','Define instruction/data separation, bounded input, constrained output validation, any guardrail selection and its limitations, no unintended tool authority, adversarial tests and manual-review ownership. A suggested guardrail is not an implemented mitigation.','https://docs.aws.amazon.com/bedrock/latest/userguide/guardrails-prompt-attack.html'),
  guidance('Ostya.AWS.Textract.Data','Textract document protection and retention contract','textract','Document allowed types/size, quarantine release and malware responsibility, source/output encryption and access, processing Region, result retention and deletion, and audit owner. Do not infer that OCR sanitises malicious content.','https://docs.aws.amazon.com/textract/latest/dg/data-protection.html'),
  guidance('Ostya.AWS.Textract.Async','Asynchronous Textract identity, completion and output access','textract','Select Start/Get operations, caller role and S3/KMS permissions, completion notification or polling contract, any SNS publish role with confused-deputy protection, output destination and retry/recovery owner. Missing completion paths remain questions.','https://docs.aws.amazon.com/textract/latest/dg/api-async.html'),
  guidance('Ostya.AWS.CloudWatch.Logs','Application log protection, retention and incident ownership','cloudwatch','Specify log groups and writers, retention/deletion, sensitive-payload redaction, access/key ownership and actionable alerts/on-call response. Management-event trails do not replace application logs.','https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/data-protection.html'),
];
// Pinned after reviewing the sources documented in docs/AWS-SECURITY-CATALOGUE-REVIEW.md.
export const AWS_SECURITY_CATALOGUE_SHA256='43f57de5d17d7fb7fd54bf66826942fbec40cae8a475786c02a893f0756fe0e2';
