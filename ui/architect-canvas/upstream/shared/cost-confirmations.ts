import {z} from "zod";
export const costUsageConfirmationSchema=z.object({
  key:z.string().regex(/^(?:workload:[a-zA-Z]+|[a-z][a-z0-9_]{0,31}:[a-z_]+)$/),
  value:z.number().finite().min(0).max(1e12),
  sourceQuote:z.string().min(1).max(6000),scopeSha256:z.string().regex(/^[a-f0-9]{64}$/),
}).strict();
export const costUsageConfirmationsSchema=z.array(costUsageConfirmationSchema).max(100);
export type CostUsageConfirmation=z.infer<typeof costUsageConfirmationSchema>;
export const isQualityQuestion=(text:string)=>/^Help me improve (?:Principles|Terraform details|CloudFormation details|Cost details) for design v\d+:/.test(text);
