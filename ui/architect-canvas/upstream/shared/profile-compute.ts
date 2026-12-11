import { resolveServiceIdentity } from "./service-identity.ts";
import type { ArchitecturalProfile } from "./architectural-profiles.ts";
import type { ArchitectDesign } from "./architecture.ts";

export const PROFILE_COMPUTE_VERSION = "ostya-profile-compute-v3";
export type ProfileComputeContext = {
  nodes: {id:string;label:string;icon?:string|null}[];
  services?: ArchitectDesign["services"];
  customServiceBindings?: ArchitectDesign["customServiceBindings"];
};
const targets:Record<string,string[]>={serverless:["lambda","azure-functions"],eks:["elastic-kubernetes-service","eks-distro","eks-anywhere"],ecs:["ecs","ecs-anywhere","fargate"],aks:["azure-aks"]};
const blocked:Record<string,string[]>={
  any:[], serverless:["ec2","ec2-auto-scaling","ecs","ecs-anywhere","fargate","elastic-kubernetes-service","eks-distro","eks-anywhere","azure-aks","azure-app-service","azure-virtual-machine","azure-container-apps","lightsail","lightsail-for-research","elastic-beanstalk","elastic-vmware-service","batch","app-runner"],
  eks:["ecs","ecs-anywhere","fargate"],ecs:["elastic-kubernetes-service","eks-distro","eks-anywhere"],aks:[],
};
/** Shared by publication guards and read-only reviews. Artwork is never evidence.
 * External/custom services are outside the project's provisioned compute scope.
 * Unresolved definitions cannot establish a pass, even beside a valid function. */
export function profileComputeEvidence(profile:ArchitecturalProfile, context:ProfileComputeContext) {
  return context.nodes.map(node=>{
    const services=context.services?.filter(s=>s.nodeId===node.id),service=services?.length===1?services[0]:undefined;
    const identity=resolveServiceIdentity({nodeId:node.id,label:node.label,role:service?.role||"",description:service?.description||"",customService:!!context.customServiceBindings?.some(b=>b.nodeId===node.id)},profile.provider);
    const malformed=!!context.services && services?.length!==1;
    const supportingPlan=identity.serviceKey==="azure-functions" && /\b(?:service|hosting|compute) plan\b/i.test(`${node.label}. ${service?.role||""}`) && !/\bFunction App\b/i.test(service?.role||"");
    return {node,identity,conflict:!malformed&&identity.classification==="cloud-service"&&blocked[profile.compute].includes(identity.serviceKey!),
      uncertain:malformed||identity.classification==="unresolved",
      found:!malformed&&!supportingPlan&&identity.classification==="cloud-service"&&!!targets[profile.compute]?.includes(identity.serviceKey!),
      evidence:{sourceId:service?`definition:${node.id}`:`node:${node.id}`,quote:service?`${node.label}. ${service.role}. ${service.description}`.slice(0,1000):node.label}};
  });
}
