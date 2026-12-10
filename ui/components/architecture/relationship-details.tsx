import type { ArchitectureEvidenceV1 } from "@/lib/architecture/evidence";

type Edge = ArchitectureEvidenceV1["relationships"][number];

const relationLabels = {
  "sqs-redrive": "SQS redrive",
  "vpc-membership": "Placed in",
  "workflow-start": "Start workflow",
  next: "Next workflow state",
} as const;

function description(qualifier: string) {
  if (Object.hasOwn(relationLabels, qualifier)) {
    return relationLabels[qualifier as keyof typeof relationLabels];
  }
  if (qualifier.startsWith("lambda-async-failure/")) {
    return "Lambda asynchronous failure destination";
  }
  if (qualifier.startsWith("mapping/")) return "Lambda event source mapping";
  if (qualifier.endsWith("/delivery-failure"))
    return "EventBridge delivery failure";
  if (qualifier.startsWith("rule/")) return "EventBridge rule target";
  if (qualifier.startsWith("choice/")) return "Workflow choice";
  if (qualifier.startsWith("catch/")) return "Workflow catch branch";
  if (qualifier.startsWith("task/")) return "Workflow task";
  return qualifier;
}

export function RelationshipDetails({
  edge,
  target,
}: {
  edge: Edge;
  target?: string;
}) {
  const { qualifier, settings } = edge;
  return (
    <div className="text-text-neutral-secondary flex min-w-0 flex-col gap-1">
      <p className="break-all">
        {description(qualifier)} {target}
      </p>
      {settings && (
        <ul
          aria-label="Configured settings"
          className="flex flex-wrap gap-x-3 gap-y-1"
        >
          {settings.state && (
            <li>
              {settings.state === "enabled"
                ? "Enabled"
                : settings.state === "disabled"
                  ? "Disabled"
                  : "Transitional or unknown state"}
            </li>
          )}
          {settings.maxReceiveCount !== undefined && (
            <li>Redrive threshold {settings.maxReceiveCount}</li>
          )}
          {settings.maxAttempts !== undefined && (
            <li>Max retry attempts {settings.maxAttempts}</li>
          )}
          {settings.sourceQualifier && (
            <li className="break-all">
              Source qualifier {settings.sourceQualifier}
            </li>
          )}
          {settings.targetQualifier && (
            <li className="break-all">
              Target qualifier {settings.targetQualifier}
            </li>
          )}
        </ul>
      )}
      {description(qualifier) !== qualifier &&
        qualifier !== "vpc-membership" && (
          <p className="text-xs break-all">{qualifier}</p>
        )}
    </div>
  );
}
