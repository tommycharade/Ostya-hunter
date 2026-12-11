import { assessDesignSecurity } from "./upstream/server/security/assessment";
import { evaluateSoc2Design } from "./upstream/server/soc2/review";
import { evaluateAwsTechnicalReview } from "./upstream/server/technical-review/review";
import {
  emptyAccountSecurity,
  emptySecurityAnnotations,
  freezeSecurityPolicy,
  type SecurityReport,
} from "./upstream/shared/design-security";
import { snapshotForProject } from "./upstream/shared/design-snapshot";
import {
  groupSecurityFindings,
  securityEvidenceLabel,
  securityStatusLabel,
} from "./upstream/shared/security-reporting";
import { AwsTechnicalReview } from "./upstream/src/components/aws-technical-review";
import { Soc2Review } from "./upstream/src/components/soc2-review";
import { Alert, AlertDescription, AlertTitle } from "./upstream/src/components/ui/alert";
import { Badge } from "./upstream/src/components/ui/badge";
import { Button } from "./upstream/src/components/ui/button";
import type { Project, Revision } from "./upstream/src/lib/demo";

interface ReviewProps {
  tab: "security" | "soc2" | "technical";
  project: Project;
  revision: Revision;
  historical: boolean;
  onLatest: () => void;
  onDiagram: (subject?: string, edgeIndex?: number) => void;
}

function SecurityReview({ report, revision, onDiagram }: Pick<ReviewProps, "revision" | "onDiagram"> & {
  report: SecurityReport;
}) {
  const graph = revision.architecture.design?.graph;
  const nodes = new Set(graph?.nodes.map(node => node.id));
  return (
    <section className="flex min-w-0 flex-col gap-4 p-3 sm:p-4" aria-label="Design security review">
      <header>
        <h3 className="text-base font-semibold">Design security review</h3>
        <p className="text-sm text-muted-foreground">Saved revision {report.revisionNumber}. Implementation requires separate evidence.</p>
      </header>
      {report.findings.length === 0 && <Alert>
        <AlertTitle>No design security findings</AlertTitle>
        <AlertDescription>See the Prowler source for the saved scan results.</AlertDescription>
      </Alert>}
      {groupSecurityFindings(report.findings).map(findings => (
        <details key={findings[0].subject} className="min-w-0 rounded-lg border border-border">
          <summary className="cursor-pointer rounded-lg p-3 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-ring">
            {findings[0].subjectLabel} ({findings.length})
          </summary>
          <ul className="flex min-w-0 flex-col gap-2 p-2 pt-0">
            {findings.map(finding => {
              const edge = finding.subject.startsWith("edge:") ? finding.subject.split(":") : [];
              const index = edge.length ? Number(edge[1]) : -1;
              const connection = graph?.edges[index];
              const target = connection?.to ?? finding.subject;
              return (
                <li key={finding.id} className="min-w-0 rounded-md border border-border">
                  <details>
                    <summary className="cursor-pointer rounded-md p-3 text-sm focus-visible:outline-2 focus-visible:outline-ring">
                      <span className="break-words font-medium">{finding.title}</span>{" "}
                      <Badge variant="outline" className="whitespace-normal">{securityStatusLabel(finding)}</Badge>
                      <span className="block break-words text-xs text-muted-foreground">{finding.subjectLabel}</span>
                    </summary>
                    <div className="flex min-w-0 flex-col gap-2 border-t border-border p-3 text-sm">
                      <p>{finding.requiredBehaviour}</p>
                      {finding.question && <p>{finding.question}</p>}
                      {finding.evidence.length > 0 && <ul className="flex flex-col gap-1 text-xs text-muted-foreground">
                        {finding.evidence.map((item, number) => (
                          <li key={number} className="break-words">{securityEvidenceLabel(item, report)}. {item.quote}</li>
                        ))}
                      </ul>}
                      {nodes.has(target) && <div><Button variant="outline" size="sm" onClick={() => onDiagram(target, connection ? index : undefined)}>Show on diagram</Button></div>}
                    </div>
                  </details>
                </li>
              );
            })}
          </ul>
        </details>
      ))}
    </section>
  );
}

export function HunterCanvasReview({ tab, project, revision, historical, onLatest, onDiagram }: ReviewProps) {
  try {
    const snapshot = snapshotForProject(project, revision);
    if (tab === "security") {
      const policy = freezeSecurityPolicy(emptyAccountSecurity(), project, null);
      const report = assessDesignSecurity(
        snapshot,
        policy,
        emptySecurityAnnotations(),
        "Current selection assessment",
        null,
        revision.createdAt,
      );
      return <SecurityReview report={report} revision={revision} onDiagram={onDiagram} />;
    }
    if (tab === "soc2") {
      return <Soc2Review project={project} revision={revision} savedReport={evaluateSoc2Design(snapshot)}
        onDiagram={({ nodeId, edgeIndex }) => onDiagram(nodeId, edgeIndex)} />;
    }
    const report = evaluateAwsTechnicalReview(snapshot);
    return <AwsTechnicalReview project={project} revision={revision} historical={historical} pending={false}
      onLatest={onLatest} onDiagram={finding => onDiagram(finding.to ?? finding.from, finding.edgeIndex)}
      savedReview={{ report, currentCatalogueSha256: report.catalogueSha256, reports: [], sources: [] }} />;
  } catch {
    return <Alert><AlertTitle>Review unavailable for this revision</AlertTitle>
      <AlertDescription>Open the Prowler source evidence to inspect the saved scan.</AlertDescription></Alert>;
  }
}
