import type { SecurityFinding } from "../../shared/design-security.ts";
import type { EnterpriseReport } from "../../shared/enterprise.ts";
export function applyInheritedDocumentation(
  findings: SecurityFinding[],
  report: EnterpriseReport | null,
) {
  if (!report) return;
  for (const row of report.findings) {
    if (row.status !== "Documented" || !row.publication) continue;
    for (const claim of row.publication.definition.claims) {
      const finding = findings.find(
        (f) =>
          f.id === "baseline/" + claim.requirementId &&
          f.requirementVersion === claim.requirementVersion &&
          f.requiredBehaviour.trim() === claim.requirementText.trim(),
      );
      if (
        !finding ||
        finding.applicability !== "Applicable" ||
        finding.documentation === "Conflict" ||
        finding.exception !== "None"
      )
        continue;
      finding.documentation = "Documented";
      finding.provision = "Centrally provided declaration";
      finding.decision = claim.statement || claim.requirementText;
      finding.owner = row.publication.definition.owner;
      finding.question =
        "Inherited documentation from a reviewed publication. Workload obligations are documented; implementation, effective permissions and deployed protection remain unassessed.";
      for (const e of claim.evidence)
        finding.evidence.push({
          revisionId: row.publication.source.revisionId,
          subject: e.nodeId || "account",
          field: `enterprise.${row.capabilityId}.publication.${row.publication.version}.${e.field}`,
          quote: e.quote,
          kind: "Published capability",
          sourceVersion: `${row.publication.id}:${row.publication.version}; source ${row.publication.source.revisionId}`,
        });
      finding.evidence.push({
        revisionId: report.binding.revisionId,
        subject: "account",
        field: "enterprise.consumer-obligations",
        quote: JSON.stringify(
          report.context.dependencies.find(
            (d) => d.capabilityId === row.capabilityId,
          )?.decisions || [],
        ),
        kind: "User confirmation",
        sourceVersion: report.context.id,
      });
    }
  }
}
