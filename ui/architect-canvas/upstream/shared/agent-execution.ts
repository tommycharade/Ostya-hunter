import {z} from "zod";
import {providerRejectionSchema} from "./agent-provider-rejection.ts";

export const executionDiagnosticSchema=z.object({
  version:z.union([z.literal(1),z.literal(2)]),modelAttempted:z.number().int().min(0).max(10),modelCompleted:z.number().int().min(0).max(10),
  events:z.array(z.object({
    stage:z.enum(["retrieval","provider","decode","schema","citation","publication","runtime"]),
    code:z.string().regex(/^[A-Z][A-Z0-9_]{0,79}$/),outcome:z.enum(["started","passed","failed"]),
    exception:z.enum(["AccessDeniedException","ThrottlingException","ValidationException","ModelTimeoutException","ModelNotReadyException","ResourceNotFoundException","ModelErrorException","ServiceUnavailableException","InternalServerException","AbortError","TimeoutError","AuthenticationError","ProviderError"]).optional(),
    httpStatus:z.number().int().min(100).max(599).optional(),requestId:z.string().regex(/^[A-Za-z0-9._:-]{1,160}$/).optional(),
    stopReason:z.string().regex(/^[a-z_]{1,60}$/).optional(),
    usage:z.object({inputTokens:z.number().int().min(0).max(100000000),outputTokens:z.number().int().min(0).max(100000000)}).strict().optional(),
    rejection:providerRejectionSchema.optional(),
    format:z.object({
      version:z.literal(1),textLength:z.number().int().min(0).max(60001),
      classification:z.enum(["empty","unclassified","json_object","json_array","json_scalar","invalid_object_prefix","invalid_array_prefix","fenced_prefix","reasoning_prefix","other_invalid"]),
      channel:z.enum(["converse_text","chat_message_content"]).optional(),separateReasoning:z.boolean().optional(),
      blocks:z.object({total:z.number().int().min(0).max(64),text:z.number().int().min(0).max(64),reasoning:z.number().int().min(0).max(64),other:z.number().int().min(0).max(64),invalid:z.number().int().min(0).max(64)}).strict().optional(),
    }).strict().optional(),
    validation:z.object({version:z.literal(1),contractId:z.enum(["agent-action.v2","cited-answer.v2"]),issues:z.array(z.object({
      path:z.string().regex(/^(?:\/(?:action|type|value|name|argumentsJson|disposition|claims|text|citations|passageId|quote|[0-9]{1,2})){0,12}$/),
      rule:z.enum(["type","required","additionalProperties","enum","minLength","maxUtf16Length","minItems","maxItems","trimmedMinLength","jsonObject","pattern","anyOf"]),
    }).strict()).min(1).max(8)}).strict().optional(),
  }).strict()).max(64),
}).strict().superRefine((v,ctx)=>{if(v.modelCompleted>v.modelAttempted)ctx.addIssue({code:"custom",message:"Completed model calls exceed attempts."});});
export type ExecutionDiagnostic=z.infer<typeof executionDiagnosticSchema>;

/** Bounded, value-free evidence for fix authoring, never raw provider content. */
export function executionDiagnosticSummary(value:ExecutionDiagnostic|undefined){
  if(!value)return "unavailable; precise live cause remains unknown";
  const parsed=executionDiagnosticSchema.parse(value);
  return JSON.stringify({...parsed,events:parsed.events.slice(-12)});
}
