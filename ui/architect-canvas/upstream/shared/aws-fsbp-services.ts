import snapshot from './aws-fsbp-snapshot-v1.json' with {type:'json'};
export const AWS_FSBP_MAPPING_VERSION='ostya-aws-fsbp-service-map-v1';
// Reviewed product associations, not artwork mappings. Shared control families
// retain resource applicability; association never establishes a control pass.
export const AWS_FSBP_FAMILIES:Record<string,readonly string[]>={
 account:['account'],acm:['acm'],apigateway:['api-gateway'],appsync:['appsync'],athena:['athena'],autoscaling:['ec2-auto-scaling','auto-scaling'],backup:['backup'],bedrockagentcore:['bedrock-agentcore'],cloudformation:['cloudformation'],cloudfront:['cloudfront'],cloudtrail:['cloudtrail'],codebuild:['codebuild'],cognito:['cognito'],config:['config'],connect:['connect'],datafirehose:['data-firehose'],datasync:['datasync'],dms:['database-migration-service'],documentdb:['documentdb'],dynamodb:['dynamodb'],ec2:['ec2','virtual-private-cloud','elastic-block-store','client-vpn','site-to-site-vpn','transit-gateway','privatelink'],ecr:['elastic-container-registry'],ecs:['ecs','fargate','ecs-anywhere'],efs:['efs'],eks:['elastic-kubernetes-service','fargate'],elasticache:['elasticache'],elasticbeanstalk:['elastic-beanstalk'],elb:['elb'],emr:['emr'],es:['opensearch-service'],eventbridge:['eventbridge'],fsx:['fsx','fsx-for-wfs','fsx-for-openzfs','fsx-for-netapp-ontap','fsx-for-lustre'],glue:['glue'],guardduty:['guardduty'],iam:['iam'],inspector:['inspector'],kinesis:['kinesis','kinesis-data-streams'],kms:['kms'],lambda:['lambda'],macie:['macie'],mq:['mq'],msk:['managed-streaming-for-apache-kafka'],neptune:['neptune'],networkfirewall:['network-firewall'],opensearch:['opensearch-service'],pca:['private-certificate-authority'],route53:['route53'],rds:['rds','aurora'],redshift:['redshift'],redshiftserverless:['redshift'],s3:['s3'],sagemaker:['sagemaker','sagemaker-ai','sagemaker-ground-truth'],secretsmanager:['secrets-manager'],servicecatalog:['service-catalog'],ses:['ses','simple-email-service'],sns:['sns'],sqs:['sqs'],ssm:['systems-manager'],stepfunctions:['step-functions','express-workflows'],transfer:['transfer-family'],waf:['waf'],workspaces:['workspaces'],
};
const resourceAliases:Record<string,readonly string[]>={
 'elastic-block-store':['AWS::EC2::Volume','AWS::EC2::SnapshotBlockPublicAccess','AWS::::Account'],
 'client-vpn':['AWS::EC2::ClientVpnEndpoint'], 'site-to-site-vpn':['AWS::EC2::VPNConnection'], 'transit-gateway':['AWS::EC2::TransitGateway'],privatelink:['AWS::EC2::VPCEndpoint'],
 'virtual-private-cloud':['AWS::EC2::VPC','AWS::EC2::Subnet','AWS::EC2::NetworkAcl','AWS::EC2::NetworkInterface','AWS::EC2::SecurityGroup','AWS::EC2::VPCBlockPublicAccessOptions','AWS::EC2::VPCEndpoint','AWS::::Account'],
};
export function awsFsbpServices(id:string,resourceTypes:readonly string[]){
 const family=id.split('.')[0].toLowerCase(),services=AWS_FSBP_FAMILIES[family];
 if(!services)throw Error('FSBP family has no reviewed service association: '+family);
 const related=id==='SSM.1'?['ec2']:['KMS.1','KMS.2'].includes(id)?['iam']:['RDS.1','RDS.4'].includes(id)?['neptune','documentdb']:[];
 return [...new Set([...services.filter(s=>!resourceAliases[s]||resourceTypes.some(t=>resourceAliases[s].includes(t))),...related])];
}
export const awsRegistryKeys=()=>[...new Set([...Object.keys(snapshot.serviceRegistry),'ses','account'])].sort();
export type AwsServiceCoverage={serviceKey:string;name:string;state:'Mapped'|'No dedicated FSBP controls in snapshot';controlIds:string[]};
export type AwsCoverageSnapshot={version:string;membershipUrl:string;membershipSha256:string;reviewedAt:string;controlCount:number;services:AwsServiceCoverage[]};
