import type { ArchitectureEvidenceV1 } from "@/lib/architecture/evidence";

type Edge = ArchitectureEvidenceV1["relationships"][number];

const relationLabels = {
  "sqs-redrive": "SQS redrive",
  "vpc-membership": "Placed in",
  "workflow-start": "Start workflow",
  "attached-security-group": "Attached security group",
  "configured-hostname": "Configured hostname",
  "execution-role": "Configured execution role",
  "resource-group-membership": "Resource group membership",
  "vnet-membership": "Placed in virtual network",
  "subnet-integration": "Integrated with subnet",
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
  if (qualifier.startsWith("behavior/")) return "CloudFront origin";
  if (qualifier.startsWith("viewer/")) return "CloudFront viewer path";
  if (qualifier.startsWith("stage/")) return "Deployed API Gateway integration";
  if (qualifier.startsWith("listener/"))
    return "Configured listener forwarding";
  if (qualifier.startsWith("registration"))
    return "Registered load balancer target";
  if (qualifier === "listener-certificate") return "Listener certificate";
  if (qualifier === "subnet-membership") return "Attached to subnet";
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
          {settings.method && settings.path && (
            <li className="break-all">
              {settings.method} {settings.path}
            </li>
          )}
          {settings.stage && <li>Stage {settings.stage}</li>}
          {settings.origin && (
            <li className="break-all">Origin {settings.origin}</li>
          )}
          {settings.originPath && (
            <li className="break-all">Origin path {settings.originPath}</li>
          )}
          {settings.pattern && (
            <li className="break-all">Path pattern {settings.pattern}</li>
          )}
          {settings.priority !== undefined && (
            <li>Priority {settings.priority}</li>
          )}
          {settings.protocol && <li>{settings.protocol}</li>}
          {settings.port !== undefined && <li>Port {settings.port}</li>}
          {settings.weight !== undefined && (
            <li>
              Target weight {settings.weight}
              {settings.weight === 0 && " · outside normal weighted selection"}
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
