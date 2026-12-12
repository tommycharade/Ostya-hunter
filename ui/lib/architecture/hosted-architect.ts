import { requestApprovedBedrockModel } from "./approved-bedrock";
import {
  type buildDeployedPresentation,
  deployedPlannerInstructions,
  deployedPlannerVersion,
} from "./deployed-planner";

export { ArchitectRouteUnavailable, readBoundedJson } from "./approved-bedrock";

export async function requestApprovedArchitectureModel(
  input: Parameters<typeof requestApprovedBedrockModel>[0],
  { signal }: { signal: AbortSignal },
) {
  const { usage: _usage, ...result } = await requestApprovedBedrockModel(
    input,
    {
      signal,
      region: process.env.OSTYA_ARCHITECT_BEDROCK_REGION,
      projectId: process.env.OSTYA_ARCHITECT_BEDROCK_PROJECT_ID,
      retentionMode: process.env.OSTYA_ARCHITECT_BEDROCK_RETENTION_MODE,
    },
  );
  return result;
}

export async function requestHostedPresentation(
  presentation: ReturnType<typeof buildDeployedPresentation>,
  options: Parameters<typeof requestApprovedArchitectureModel>[1],
) {
  const result = await requestApprovedArchitectureModel(
    {
      instructions: deployedPlannerInstructions,
      payload: presentation.modelInput,
      schema: presentation.modelSchema,
      name: "ostya_deployed",
    },
    options,
  );
  presentation.apply(result.plan);
  return { ...result, plannerVersion: deployedPlannerVersion };
}
