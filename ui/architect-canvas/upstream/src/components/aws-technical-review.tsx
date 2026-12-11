import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, CheckCircle2, ChevronDown, LoaderCircle, Route } from "lucide-react";
import type { TechnicalFinding, TechnicalReviewView, TechnicalSourceStatus } from "../../shared/aws-technical-review";
import { snapshotForProject } from "../../shared/design-snapshot";
import { cloudApi, cloudMode, currentIdentity } from "@/lib/cloud-client";
import type { Project, Revision } from "@/lib/demo";
import { Alert, AlertDescription, AlertTitle } from "./ui/alert";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "./ui/empty";

const statuses = {
  incompatible: { label: "Incompatible", variant: "destructive" },
  missing: { label: "Missing detail", variant: "warning" },
  supported: { label: "Supported", variant: "success" },
  unchecked: { label: "Not checked", variant: "outline" },
} as const;
const date = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short" });

async function reviewRequest<T>(path: string, signal: AbortSignal, body?: unknown): Promise<T> {
  if (cloudMode) return cloudApi<T>(path, body, body === undefined ? "GET" : "POST", signal);
  const response = await fetch(path, {
    method: body === undefined ? "GET" : "POST",
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) throw Error(result?.error || "The technical review is unavailable. Try again shortly.");
  return result;
}

export function AwsTechnicalReview({ project, revision, historical, pending, onLatest, onDiagram, onAsk, savedReview }: {
  project: Project;
  revision: Revision;
  historical: boolean;
  pending: boolean;
  onLatest: () => void;
  onDiagram: (finding: TechnicalFinding) => void;
  onAsk?: (text: string) => void;
  savedReview?: TechnicalReviewView;
}) {
  const [view, setView] = useState<TechnicalReviewView>();
  const [completedLoad, setCompletedLoad] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState<string>();
  const [selected, setSelected] = useState<string>();
  const [retry, setRetry] = useState(0);
  const request = useRef<AbortController | null>(null);
  const design = revision.architecture.design;
  const path = `/api/projects/${project.id}/aws-technical-review`;
  const body = design && !savedReview ? JSON.stringify(cloudMode ? { revisionId: revision.id } : { snapshot: snapshotForProject(project, revision) }) : "";
  const loadKey = `${selected ?? "current"}:${retry}:${body}`;
  const loading = !!body && completedLoad !== loadKey;

  useEffect(() => {
    if (!body) return;
    const controller = new AbortController(), owner = currentIdentity()?.owner;
    request.current = controller;
    const endpoint = selected ? `${path}/reports/${selected}?revisionId=${revision.id}` : path;
    void reviewRequest<TechnicalReviewView>(endpoint, controller.signal, selected ? undefined : JSON.parse(body))
      .then(result => {
        if (!controller.signal.aborted && owner === currentIdentity()?.owner && result.report.revisionId === revision.id) setView(result);
      })
      .catch(error => { if (!controller.signal.aborted) setError(error.message); })
      .finally(() => { if (!controller.signal.aborted) setCompletedLoad(loadKey); });
    return () => controller.abort();
  }, [body, loadKey, path, revision.id, selected]);
  useEffect(() => () => request.current?.abort(), []);

  if (!design) return <Empty><EmptyHeader><EmptyTitle>No AWS design to review</EmptyTitle>
    <EmptyDescription>Save a design through architecture chat to see its compatibility checks here.</EmptyDescription>
  </EmptyHeader></Empty>;

  const active = savedReview ?? (!loading && view?.report.revisionId === revision.id ? view : undefined);
  const report = active?.report;
  const isCurrent = active && report?.catalogueSha256 === active.currentCatalogueSha256;
  const names = new Map(design.graph.nodes.map(node => [node.id, node.label]));
  function subject(finding: TechnicalFinding) {
    const from = names.get(finding.from) || finding.from;
    return finding.to ? `${from} → ${names.get(finding.to) || finding.to}` : from;
  }
  function reload() {
    setError("");
    setNotice("");
    setSelected(undefined);
    setRetry(value => value + 1);
  }

  async function refresh(finding: TechnicalFinding) {
    if (!report || !active || !finding.rule || busy) return;
    const controller = new AbortController(), owner = currentIdentity()?.owner;
    request.current?.abort();
    request.current = controller;
    const current = () => !controller.signal.aborted && owner === currentIdentity()?.owner;
    setBusy(finding.id);
    setError("");
    setNotice("Checking the AWS documentation…");
    const sourceId = finding.rule.source.id;
    const previous = active.sources.find(source => source.id === sourceId)?.checkedAt;
    try {
      const result = await reviewRequest<{ queued: boolean; sources: TechnicalSourceStatus[] }>(path + "/sources", controller.signal,
        { reportId: report.id, revisionId: report.revisionId, findingId: finding.id });
      let sources = result.sources;
      for (let attempt = 0; result.queued && attempt < 8 && sources.find(s => s.id === sourceId)?.checkedAt === previous; attempt++) {
        await new Promise(resolve => window.setTimeout(resolve, 2000));
        controller.signal.throwIfAborted();
        sources = (await reviewRequest<TechnicalReviewView>(
          `${path}/reports/${report.id}?revisionId=${report.revisionId}`, controller.signal,
        )).sources;
      }
      if (!current()) return;
      setView(value => value?.report.id === report.id ? { ...value, sources } : value);
      const latest = sources.find(source => source.id === sourceId);
      setNotice(latest?.state === "changed" ? "AWS guidance changed. The rule is under review."
        : result.queued && latest?.checkedAt === previous ? "The source check is queued. Reopen the review to see its result."
          : latest?.state === "unavailable" ? "The AWS source is unavailable. The saved findings are unchanged." : "The checked guidance matches the published rule.");
    } catch (error) {
      if (current()) { setError((error as Error).message); setNotice(""); }
    } finally {
      if (current()) setBusy(undefined);
    }
  }

  function findingDetail(finding: TechnicalFinding) {
    const source = active?.sources.find(value => value.id === finding.rule?.source.id);
    const underReview = isCurrent && source?.state === "changed";
    return <li key={finding.id} className="rounded-lg border border-border bg-card">
      <details className="group">
        <summary className="grid cursor-pointer grid-cols-[minmax(0,1fr)_auto] items-start gap-2 rounded-lg p-3 focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
          <span className="min-w-0">
            <span className="block break-words text-sm font-semibold">{finding.title}</span>
            <span className="block break-words text-xs text-muted-foreground">{subject(finding)}</span>
          </span>
          <span className="flex shrink-0 items-center gap-2">
            <Badge variant={underReview ? "warning" : statuses[finding.status].variant}>
              {underReview ? "Rule under review" : statuses[finding.status].label}
            </Badge>
            <ChevronDown className="size-4 text-muted-foreground group-open:rotate-180" aria-hidden="true" />
          </span>
        </summary>
        <div className="flex min-w-0 flex-col gap-3 border-t border-border px-3 py-3 text-sm">
          {underReview && <p className="text-muted-foreground">Previous result: {statuses[finding.status].label}. A reviewed rule release is needed to update this result.</p>}
          <p>{finding.detail}</p>
          {finding.evidence.length > 0 && <ul className="flex flex-col gap-1 rounded-md bg-muted/60 p-2 text-xs break-words text-muted-foreground">
            {finding.evidence.map(evidence => <li key={evidence}>{evidence}</li>)}
          </ul>}
          {finding.rule && <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-xs text-muted-foreground">
            <a className="inline-flex items-center gap-1 font-medium text-foreground underline underline-offset-3 focus-visible:ring-2 focus-visible:ring-ring"
              href={finding.rule.source.url} target="_blank" rel="noreferrer">AWS documentation <ArrowUpRight className="size-3" aria-hidden="true" /></a>
            <span>Rule v{finding.rule.version}</span>
            {source?.state === "unavailable" && <span>AWS source check unavailable</span>}
            {source?.checkedAt && <span>Source checked {date.format(new Date(source.checkedAt))}</span>}
          </div>}
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => onDiagram(finding)}>
              <Route data-icon="inline-start" aria-hidden="true" /> Show on diagram
            </Button>
            {!savedReview && isCurrent && finding.rule && <Button type="button" variant="ghost" size="sm" disabled={!!busy} onClick={() => void refresh(finding)}>
              Check for AWS updates
            </Button>}
            {onAsk && !historical && isCurrent && !underReview && (finding.status === "missing" || finding.status === "incompatible") &&
              <Button type="button" variant="outline" size="sm" disabled={pending}
                onClick={() => onAsk(`Review the AWS technical finding “${finding.title}” for ${subject(finding)} in revision ${revision.number}. ${finding.detail} Explain the requirement and propose a focused fix. Preserve unrelated services, connections, and decisions.`)}>
                Ask architect
              </Button>}
          </div>
        </div>
      </details>
    </li>;
  }

  const findings = report?.findings || [];
  const flagged = findings.filter(f => f.status === "incompatible" || f.status === "missing" ||
    (isCurrent && !!f.rule && active.sources.some(source => source.id === f.rule!.source.id && source.state === "changed")));
  const remaining = findings.filter(f => !flagged.includes(f));
  const groups = ["supported", "unchecked"] as const;
  return <section className="flex min-w-0 flex-col gap-4 p-3 sm:p-4" aria-label="AWS technical review report">
    <header className="flex min-w-0 flex-wrap items-start justify-between gap-2">
      <div>
        <h3 className="text-base font-semibold">AWS technical review</h3>
        <p className="text-sm text-muted-foreground">Saved revision {revision.number} · {report?.region ?? revision.architecture.region ?? project.region}</p>
      </div>
      {historical && <Button type="button" variant="outline" size="sm" onClick={onLatest}>Open latest design</Button>}
    </header>
    {notice && <p role="status" className="text-sm text-muted-foreground">{notice}</p>}
    {error && <Alert variant="destructive"><AlertTitle>Review request failed</AlertTitle>
      <AlertDescription>{error}</AlertDescription><Button type="button" size="sm" variant="outline" onClick={reload}>Retry review</Button>
    </Alert>}
    {loading && <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
      <LoaderCircle className="size-4 motion-safe:animate-spin" aria-hidden="true" /> Checking saved design…
    </p>}
    {active && report && <>
      {!isCurrent && <Alert><AlertTitle>Newer rules available</AlertTitle><AlertDescription>This saved report uses {report.catalogueVersion}.</AlertDescription>
        <Button type="button" variant="outline" size="sm" disabled={!!busy} onClick={reload}>Run current rules</Button>
      </Alert>}
      <p className="text-sm text-muted-foreground">{report.catalogueVersion === "aws-technical-v1" ? "CloudFront and S3 origin checks." : "CloudFront origin checks for S3 and Application Load Balancers in a VPC."} Results describe the documented design.</p>
      {isCurrent && findings.some(finding => finding.rule) && active.sources.some(source => source.state === "unavailable") &&
        <Alert><AlertTitle>AWS source check unavailable</AlertTitle>
          <AlertDescription>The saved findings use the last reviewed rule. Open a finding to retry its source check.</AlertDescription>
        </Alert>}
      {flagged.length > 0
        ? <ul className="flex min-w-0 flex-col gap-2" aria-label="Findings to review">{flagged.map(findingDetail)}</ul>
        : findings.some(f => f.status === "supported") && <Alert><CheckCircle2 aria-hidden="true" /><AlertTitle>Reviewed checks passed</AlertTitle>
          <AlertDescription>Open individual checks for their evidence and AWS sources.</AlertDescription>
        </Alert>}
      {groups.map(group => {
        const items = remaining.filter(f => f.status === group);
        return items.length > 0 && <details key={group} className="rounded-lg border border-border">
          <summary className="cursor-pointer rounded-lg p-3 text-sm font-medium focus-visible:outline-2 focus-visible:outline-ring">{statuses[group].label} ({items.length})</summary>
          <ul className="flex min-w-0 flex-col gap-2 p-2 pt-0">{items.map(findingDetail)}</ul>
        </details>;
      })}
      {active.reports.length > 1 && <details>
        <summary className="cursor-pointer rounded text-sm text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring">Report history</summary>
        <ul className="mt-2 flex flex-wrap gap-2" aria-label="Saved technical reports">
          {active.reports.map(entry => <li key={entry.id}>
            <Button type="button" size="sm" variant="outline" disabled={!!busy || report.id === entry.id} onClick={() => {
              setError("");
              setNotice("");
              setSelected(entry.id);
            }}>
              {entry.catalogueVersion} · {date.format(new Date(entry.createdAt))}
            </Button>
          </li>)}
        </ul>
      </details>}
      <footer className="text-xs text-muted-foreground">{report.catalogueVersion} · Account settings and runtime behaviour require separate checks.</footer>
    </>}
  </section>;
}
