import {z} from "zod";

// Legacy metadata stays readable; current captures contain redacted provider text.
export const BEDROCK_REQUEST_FIELDS=[
 "modelId","system","messages","inferenceConfig","inferenceConfig.maxTokens",
 "inferenceConfig.temperature","inferenceConfig.topP","outputConfig","outputConfig.textFormat",
 "outputConfig.textFormat.type","outputConfig.textFormat.structure","outputConfig.textFormat.structure.jsonSchema",
 "outputConfig.textFormat.structure.jsonSchema.name","outputConfig.textFormat.structure.jsonSchema.schema",
 "additionalModelRequestFields","additionalModelRequestFields.text.format.strict","additionalModelRequestFields.reasoning_effort",
 "toolConfig","toolConfig.tools","toolConfig.toolChoice","guardrailConfig",
 "response_format","response_format.type","response_format.json_schema","response_format.json_schema.schema",
 "response_format.json_schema.strict","output_config.format","reasoning_effort","max_completion_tokens","stream",
] as const;
export const BEDROCK_REJECTION_RULES=[
 "unsupported_parameter","invalid_parameter","required_parameter","unsupported_schema_keyword",
 "unsupported_regex","schema_complexity","invalid_schema","additional_properties_false_required",
] as const;
export const BEDROCK_REJECTION_TEMPLATES=[
 "unsupported_parameter","unsupported_parameter_list","model_unsupported_parameter","invalid_parameter","required_parameter",
 "unsupported_schema_keyword","schema_pointer_keyword","invalid_regex","schema_complexity","invalid_schema","additional_properties",
] as const;
export const BEDROCK_SCHEMA_KEYWORDS=["type","properties","required","additionalProperties","enum","const","anyOf","allOf","oneOf","items","minItems","maxItems","minLength","maxLength","pattern","minimum","maximum","multipleOf","format","$ref","$defs","definitions"] as const;
export const BEDROCK_SCHEMA_PATH=/^#(?:\/(?:properties|items|anyOf|allOf|oneOf|action|type|value|name|argumentsJson|disposition|claims|text|citations|passageId|quote|additionalProperties|required|enum|minItems|maxItems|minLength|maxLength|pattern|[0-9]{1,2})){0,32}$/;
export const legacyProviderRejectionSchema=z.object({
 version:z.literal(1),source:z.literal("bedrock-validation-exception"),
 status:z.enum(["identified","partial","unrecognized","message_limit","unavailable"]),
 messageLength:z.number().int().min(0).max(8193),
 issues:z.array(z.object({
  rule:z.enum(BEDROCK_REJECTION_RULES),template:z.enum(BEDROCK_REJECTION_TEMPLATES),
  field:z.enum(BEDROCK_REQUEST_FIELDS).optional(),schemaPath:z.string().max(400).regex(BEDROCK_SCHEMA_PATH).optional(),
  keyword:z.enum(BEDROCK_SCHEMA_KEYWORDS).optional(),
 }).strict()).max(4),
 // Mentions are not assertions about the field that caused the failure.
 mentionedFields:z.array(z.enum(BEDROCK_REQUEST_FIELDS)).max(8),mentionedKeywords:z.array(z.enum(BEDROCK_SCHEMA_KEYWORDS)).max(8),
}).strict().superRefine((v,ctx)=>{
 if(v.status==="identified"&&(!v.issues.length||!v.issues.every(i=>i.field||i.schemaPath)))ctx.addIssue({code:"custom",message:"Identified rejection requires provider-reported locations."});
 if(v.status==="partial"&&(!v.issues.length||v.issues.every(i=>i.field||i.schemaPath)))ctx.addIssue({code:"custom",message:"Partial rejection requires an unresolved location."});
 if(["unrecognized","message_limit","unavailable"].includes(v.status)&&v.issues.length)ctx.addIssue({code:"custom",message:"Unclassified rejection cannot claim a cause."});
});


export const redactedProviderRejectionSchema=z.object({
 version:z.literal(2),source:z.literal("bedrock-validation-exception"),redactionVersion:z.literal(1),
 status:z.enum(["captured","truncated","omitted","unavailable"]),
 originalLength:z.number().int().min(0).max(262145),redactedMessage:z.string().max(16384),
 redactionCount:z.number().int().min(0).max(10000),
 omissionReason:z.enum(["input_limit","context_limit","redaction_failed","aggregate_limit"]).optional(),
}).strict().superRefine((v,ctx)=>{
 if(["unavailable","omitted"].includes(v.status)&&v.redactedMessage!=="")ctx.addIssue({code:"custom",message:"Unavailable captures cannot contain text."});
 if((v.status==="omitted")!==Boolean(v.omissionReason))ctx.addIssue({code:"custom",message:"Omitted captures require an explicit reason."});
});
export const providerRejectionSchema=z.union([legacyProviderRejectionSchema,redactedProviderRejectionSchema]);
