import {z} from "zod";
import {workflowId} from "./agent-workflow.ts";
const hash=z.string().regex(/^[a-f0-9]{64}$/);
export const documentBindingSchema=z.object({
  version:z.literal(1),id:workflowId,kind:z.literal("bundled-documents"),
  searchToolId:workflowId,validationToolId:workflowId,dataSourceId:workflowId,hostingServiceId:workflowId,
  collectionId:z.string().uuid(),collectionSha256:hash,
}).strict();
export type DocumentBinding=z.infer<typeof documentBindingSchema>;
export const DOCUMENT_HOST_ICONS=["lambda","fargate","ecs","ec2","elastic-kubernetes-service","elastic-beanstalk","azure-functions","azure-app-service","azure-aks"];
