import { useEffect, useId, useRef, useState } from "react";
import { ArrowUpRight, ChevronDown, CircleCheck, CircleHelp, ClipboardCheck, Search, TriangleAlert } from "lucide-react";
import { snapshotForProject } from "../../shared/design-snapshot";
import { soc2Categories, soc2Source } from "../../shared/soc2-review";
import type { Soc2Evidence, Soc2Finding, Soc2Report, Soc2Status } from "../../shared/soc2-review";
import { cloudApi, cloudMode, currentIdentity } from "@/lib/cloud-client";
import type { Project, Revision } from "@/lib/demo";
import { Alert, AlertDescription, AlertTitle } from "./ui/alert";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "./ui/empty";
import { InputGroup, InputGroupAddon, InputGroupInput } from "./ui/input-group";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "./ui/select";
import "./soc2-review.css";

const statusStyles = {
  supported: { label: "Supported by design", variant: "success", icon: CircleCheck },
  change: { label: "Design change needed", variant: "destructive", icon: TriangleAlert },
  evidence: { label: "Design details needed", variant: "warning", icon: CircleHelp },
  review: { label: "Reviewer needed", variant: "secondary", icon: ClipboardCheck },
} as const;
const statuses: Soc2Status[] = ["supported", "change", "evidence", "review"];
const count = new Intl.NumberFormat("en-GB");

function StatusBadge({ status }: { status: Soc2Status }) {
  const { icon: Icon, label, variant } = statusStyles[status];
  return <Badge variant={variant}><Icon data-icon="inline-start" aria-hidden="true" />{label}</Badge>;
}

type ReviewActions = {
  onDiagram: (evidence: Soc2Evidence) => void;
  onDiscuss?: (text: string) => void;
};

function Finding({ finding, open, onToggle, onDiagram, onDiscuss }: ReviewActions & {
  finding: Soc2Finding; open: boolean; onToggle: () => void;
}) {
  const detailsId = useId();
  return (
    <li className="soc2-finding" data-open={open}>
      <button type="button" className="soc2-finding-trigger" aria-expanded={open} aria-controls={detailsId} onClick={onToggle}>
        <span className="soc2-criterion" translate="no">{finding.id}</span>
        <span className="soc2-finding-title"><strong>{finding.title}</strong><small>{finding.subject}</small></span>
        <StatusBadge status={finding.status} />
        <ChevronDown className="soc2-finding-chevron" aria-hidden="true" />
      </button>
      <div className="soc2-finding-evidence" id={detailsId} hidden={!open}>
        {open && <>
          <p>{finding.applicability}{" "}
            <a className="soc2-control-source" href={`${soc2Source.url}#page=${finding.sourcePage}`} target="_blank" rel="noreferrer"
              aria-label={`AICPA source for ${finding.id} (opens in a new tab)`}>
              AICPA criterion <ArrowUpRight aria-hidden="true" />
            </a>
          </p>
          {finding.checks.length > 0 ? <ul className="soc2-checks" aria-label="Automated design checks">
            {finding.checks.map(check => <li key={check.id}>
              <div className="soc2-check-title"><strong>{check.title} · {check.subject}</strong><StatusBadge status={check.status} /></div>
              <dl>
                {check.gap && <div><dt>Design gap</dt><dd>{check.gap}</dd></div>}
                {check.status !== "supported" && <div><dt>How to fix it</dt><dd>{check.nextStep}</dd></div>}
                <div>
                  <dt>Saved design evidence</dt>
                  <dd><ul className="soc2-evidence-list">
                    {check.evidence.map((evidence, index) => <li key={`${evidence.path}-${index}`}>
                      <span className="soc2-evidence-quote">{evidence.quote}</span>
                      <code dir="ltr" translate="no">{evidence.path}</code>
                    </li>)}
                  </ul></dd>
                </div>
              </dl>
              <div className="soc2-check-actions">
                {check.evidence[0]?.nodeId && <Button size="sm" variant="outline" onClick={() => {
                  onDiagram(check.evidence.find(item => item.edgeIndex !== undefined) ?? check.evidence[0]);
                }}>Show in diagram</Button>}
                {onDiscuss && check.status !== "supported" && <Button size="sm" variant="ghost" onClick={() => onDiscuss(
                  `Review the SOC 2 design finding ${finding.id} (${check.title}) for ${check.subject}. ${check.nextStep} Propose a change or explain which design details are needed, based on the saved revision.`,
                )}>Discuss in chat</Button>}
              </div>
            </li>)}
          </ul> : <dl>
            <div><dt>Design review</dt><dd>A reviewer can decide whether this criterion has requirements for this design.</dd></div>
            <div><dt>Next step</dt><dd>{finding.nextStep}</dd></div>
          </dl>}
        </>}
      </div>
    </li>
  );
}

async function loadReview(project: Project, revision: Revision, signal: AbortSignal) {
  const path = `/api/projects/${encodeURIComponent(project.id)}/soc2-review`;
  const report = await (cloudMode
    ? cloudApi<Soc2Report>(path, { revisionId: revision.id }, "POST", signal)
    : fetch(path, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ snapshot: snapshotForProject(project, revision) }), signal,
    }).then(async response => {
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data?.error || "The review could not run. Try again.");
      return data as Soc2Report;
    }));
  if (report.projectId !== project.id || report.revisionId !== revision.id || report.revisionNumber !== revision.number || !Array.isArray(report.findings))
    throw new Error("The report does not match the selected design revision. Try again.");
  return report;
}

type ReviewResult = { key: string; report: Soc2Report } | { key: string; error: string };

type Soc2ReviewProps = ReviewActions & { project: Project; revision: Revision; savedReport?: Soc2Report };

export function Soc2Review({ project, revision, savedReport, ...actions }: Soc2ReviewProps) {
  const [result, setResult] = useState<ReviewResult>();
  const [attempt, setAttempt] = useState(0);
  const titleId = useId();
  const title = useRef<HTMLHeadingElement>(null);
  const design = revision.architecture.design;
  const owner = cloudMode ? currentIdentity()?.owner : undefined;
  const latest = useRef({ project, revision });
  useEffect(() => { latest.current = { project, revision }; }, [project, revision]);
  const key = JSON.stringify([owner, project.id, revision.id, attempt]);
  const selected = result?.key === key ? result : undefined;
  const report = savedReport ?? (selected && "report" in selected ? selected.report : undefined);
  const error = selected && "error" in selected ? selected.error : "";
  const available = !!design && !design.agent;
  const loading = available && !report && !error;

  useEffect(() => {
    if (!available || savedReport) return;
    const controller = new AbortController();
    const current = () => !controller.signal.aborted && (!cloudMode || currentIdentity()?.owner === owner);
    const { project, revision } = latest.current;
    void loadReview(project, revision, controller.signal).then(report => {
      if (current()) setResult({ key, report });
    }).catch((error: unknown) => {
      if (current()) setResult({ key, error: error instanceof Error && error.message
        ? error.message : "The review could not run. Try again." });
    });
    return () => controller.abort();
  }, [available, key, owner, savedReport]);

  return (
    <section className="soc2-review" aria-labelledby={titleId} aria-busy={loading}>
      <header className="soc2-header">
        <div>
          <div className="soc2-heading">
            <h3 id={titleId} ref={title} tabIndex={-1}><span translate="no">SOC 2</span> design review</h3>
            {!report && <Badge variant="untested">{loading ? "Reviewing" : "Not assessed"}</Badge>}
          </div>
          <p>Saved revision v{count.format(revision.number)}{report && ` · ${report.region}`}</p>
        </div>
      </header>
      {report ? <ReportBody key={report.id} report={report} {...actions} /> : error ? (
        <Alert variant="destructive">
          <TriangleAlert aria-hidden="true" />
          <AlertTitle>SOC 2 review unavailable</AlertTitle>
          <AlertDescription><p>{error}</p>
            <Button variant="outline" size="sm" onClick={() => {
              setAttempt(value => value + 1);
              title.current?.focus({ preventScroll: true });
            }}>Retry review</Button>
          </AlertDescription>
        </Alert>
      ) : (
        <Empty className="soc2-empty" role={loading ? "status" : undefined}>
          <EmptyHeader>
            <EmptyMedia variant="icon"><ClipboardCheck aria-hidden="true" /></EmptyMedia>
            <EmptyTitle>{loading ? "Reviewing the saved design…" : "No saved AWS design to review"}</EmptyTitle>
            <EmptyDescription>{loading ? "Checking the revision for evidence and design changes."
              : "Generate and save an AWS architecture to review its design evidence."}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
    </section>
  );
}

function ReportBody({ report, ...actions }: ReviewActions & { report: Soc2Report }) {
  const priority: Record<Soc2Status, number> = { change: 0, evidence: 1, supported: 2, review: 3 };
  const findings = report.findings.toSorted((a, b) => priority[a.status] - priority[b.status]);
  const [category, setCategory] = useState("all");
  const [status, setStatus] = useState<Soc2Status>();
  const [search, setSearch] = useState("");
  const [expanded, setExpanded] = useState<string | undefined>(findings[0]?.id);
  const searchInput = useRef<HTMLInputElement>(null);
  const overviewId = useId();
  const findingsId = useId();
  const listTitleId = useId();
  const query = search.trim().toLowerCase();

  const matching = findings.filter(finding => (
    (category === "all" || finding.category === category) &&
    (!status || finding.status === status) &&
    [finding.id, finding.title, finding.subject, ...finding.checks.flatMap(check => [check.subject, check.title, check.gap ?? ""])]
      .some(value => value.toLowerCase().includes(query))
  ));
  const filtered = category !== "all" || status !== undefined || query !== "";
  const visibleCount = count.format(matching.length);

  function resetFilters() {
    setCategory("all");
    setStatus(undefined);
    setSearch("");
    searchInput.current?.focus({ preventScroll: true });
  }

  return (
    <>
      <section className="soc2-overview" aria-labelledby={overviewId}>
        <div className="soc2-section-heading">
          <h4 id={overviewId}>Design evidence by category</h4>
          <span>{count.format(findings.length)} mapped criteria</span>
        </div>
        <ul className="soc2-categories">
          {soc2Categories.map(name => {
            const rows = findings.filter(finding => finding.category === name);
            const segments = statuses.map(key => ({ key, total: rows.filter(finding => finding.status === key).length }));
            const breakdown = segments.filter(({ total }) => total > 0).map(({ key, total }) => `${count.format(total)} ${statusStyles[key].label.toLowerCase()}`).join(", ");
            return (
              <li key={name} className="soc2-category">
                <span>{name}</span>
                <span className="soc2-category-bar" aria-hidden="true">
                  {segments.filter(({ total }) => total > 0).map(({ key, total }) => {
                    const { icon: Icon } = statusStyles[key];
                    return <span key={key} data-status={key} style={{ flexGrow: total }}>
                      <Icon aria-hidden="true" />{count.format(total)}
                    </span>;
                  })}
                </span>
                <span className="sr-only">{breakdown}</span>
              </li>
            );
          })}
        </ul>
        <div className="soc2-status-filters" role="group" aria-label="Filter by design status">
          {statuses.map(key => {
            const { icon: Icon, label } = statusStyles[key];
            const total = findings.filter(finding => finding.status === key).length;
            return (
              <Button key={key} size="sm" variant={status === key ? "secondary" : "ghost"}
                aria-pressed={status === key} aria-controls={findingsId} data-status={key}
                onClick={() => setStatus(value => value === key ? undefined : key)}>
                <Icon data-icon="inline-start" aria-hidden="true" />
                {label}<span className="soc2-filter-count">{count.format(total)}</span>
              </Button>
            );
          })}
        </div>
      </section>
      <section className="soc2-findings" aria-labelledby={listTitleId}>
        <div className="soc2-section-heading">
          <h4 id={listTitleId}>Control findings</h4>
          <span role="status">{visibleCount} {matching.length === 1 ? "finding" : "findings"}</span>
        </div>
        <div className="soc2-findings-toolbar">
          <InputGroup>
            <InputGroupAddon><Search aria-hidden="true" /></InputGroupAddon>
            <InputGroupInput ref={searchInput} type="search" name="soc2-criteria" autoComplete="off" spellCheck={false}
              aria-label="Search control findings" placeholder="Find a control…" value={search}
              onChange={event => setSearch(event.target.value)} />
          </InputGroup>
          <Select value={category} onValueChange={setCategory}>
            <SelectTrigger aria-label="Filter by category"><SelectValue /></SelectTrigger>
            <SelectContent><SelectGroup>
              <SelectItem value="all">All categories</SelectItem>
              {soc2Categories.map(name => <SelectItem key={name} value={name}>{name}</SelectItem>)}
            </SelectGroup></SelectContent>
          </Select>
          {filtered && <Button size="sm" variant="ghost" onClick={resetFilters}>Clear filters</Button>}
        </div>
        <div id={findingsId}>
          {matching.length ? <ul className="soc2-finding-list">
            {matching.map(finding => <Finding key={finding.id} finding={finding} open={expanded === finding.id} {...actions}
              onToggle={() => setExpanded(value => value === finding.id ? undefined : finding.id)} />)}
          </ul> : (
            <Empty className="soc2-empty">
              <EmptyHeader><EmptyTitle>No matching findings</EmptyTitle>
                <EmptyDescription>Change your search or clear the filters to see more controls.</EmptyDescription>
              </EmptyHeader>
            </Empty>
          )}
        </div>
      </section>
      <footer className="soc2-report-footer">
        {report.catalogueVersion} · Design SHA-256 <code title={report.designSha256}>{report.designSha256.slice(0, 12)}</code>
      </footer>
    </>
  );
}
