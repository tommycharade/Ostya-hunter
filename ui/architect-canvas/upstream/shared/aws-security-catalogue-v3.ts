import snapshot from './aws-fsbp-snapshot-v1.json' with {type:'json'};
import {AWS_SECURITY_CATALOGUE as previous} from './aws-security-catalogue-v2.ts';
import type {AwsDesignControl} from './aws-security-catalogue-v2.ts';
import {awsFsbpServices,awsRegistryKeys,AWS_FSBP_MAPPING_VERSION} from './aws-fsbp-services.ts';
import type {AwsCoverageSnapshot} from './aws-fsbp-services.ts';
export const AWS_FULL_SECURITY_CATALOGUE_VERSION='ostya-aws-fsbp-design-v3';
export type FullAwsControl=Omit<AwsDesignControl,'condition'> & {condition:'always';services:string[];fsbpSnapshot:string;sourceSha256:string;membershipId:string};
export const AWS_FULL_SECURITY_CATALOGUE:FullAwsControl[]=snapshot.controls.map(c=>{
 const services=awsFsbpServices(c.id,c.resourceTypes),account=c.resourceTypes.includes('AWS::::Account');
 return {...c,severity:c.severity as 'Low'|'Medium'|'High'|'Critical',service:services[0],services,scope:account?'account':'service',condition:'always',requirement:c.title+'. Document the proposed setting, applicable resources, parameter values and accountable owner. '+(c.parameters==='None'?'':'Published parameters: '+c.parameters),question:'Confirm this control’s resource applicability, explicit design decision, parameters and owner; unknown information remains unresolved.',membership:snapshot.standard,membershipUrl:snapshot.membershipUrl,regionalLimitations:'Regional evaluation availability does not waive a design requirement; no regional exclusion is inferred.',mappingKind:'AWS FSBP control',standardControlId:c.id,requirementVersion:AWS_FULL_SECURITY_CATALOGUE_VERSION,coverageNotes:'Complete membership mapping for this published FSBP snapshot. Resource/configuration applicability is assessed separately; no Security Hub evaluation or deployed security is claimed.',fsbpSnapshot:snapshot.version};
});
// Guidance remains clearly separate from official membership and its counts.
export const AWS_CURRENT_SECURITY_CATALOGUE=[...AWS_FULL_SECURITY_CATALOGUE,...previous.filter(c=>c.mappingKind==='Ostya product guidance')];
export const AWS_FULL_SECURITY_CATALOGUE_SHA256="5b6d89be3840f038b6941aca44eb4b46ab2ee3beddd5a22b5e51f4df76596b54";
export const AWS_FSBP_COVERAGE:AwsCoverageSnapshot={version:AWS_FSBP_MAPPING_VERSION,membershipUrl:snapshot.membershipUrl,membershipSha256:snapshot.membershipSha256,reviewedAt:snapshot.reviewedAt,controlCount:snapshot.controls.length,services:awsRegistryKeys().map(serviceKey=>{
 const controlIds=AWS_FULL_SECURITY_CATALOGUE.filter(c=>c.services.includes(serviceKey)).map(c=>c.id).sort();
 return {serviceKey,name:serviceKey==='account'?'Cloud account':serviceKey==='ses'?'Amazon Simple Email Service':snapshot.serviceRegistry[serviceKey as keyof typeof snapshot.serviceRegistry],state:controlIds.length?'Mapped':'No dedicated FSBP controls in snapshot',controlIds};
})};
export const fullAwsControl=(c:unknown):c is FullAwsControl=>!!c&&typeof c==='object'&&'fsbpSnapshot'in c;
export const securityControlMatchesService=(c:{service:string},serviceKey:string|null)=>c.service===serviceKey||(fullAwsControl(c)&&c.services.includes(serviceKey||''));
