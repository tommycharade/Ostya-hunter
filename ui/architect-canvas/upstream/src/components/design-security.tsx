import { controlApplicabilityKeys } from '../../shared/security-catalogues';
import { connectionFields } from "../../shared/security-connections";
import {
  sameSecurityPolicy, securityNotApplicable, securityContextPrompt, securityNeedsAction,
  securityReportCounts, securityStatusLabel, securitySubjectOptions, groupSecurityFindings,
  uniqueSecurityEvidence, securityEvidenceLabel, readableSecurityValue, SECURITY_REPORT_RULES_VERSION, securityPlatformGap, securityFindingGuidance, securityDocumented, securityReviewFirst,
} from '../../shared/security-reporting';
import { useState } from "react";
import {
  Download,
  MessageSquare,
  ShieldCheck,
  ExternalLink,
  RefreshCw,
  Plus,
  Info,
  LoaderCircle,
} from "lucide-react";
import { ToggleGroup, ToggleGroupItem } from "./ui/toggle-group";
import { toast } from "sonner";
import { Button } from "./ui/button";
import { Badge } from "./ui/badge";
import { Input } from "./ui/input";
import { Textarea } from "./ui/textarea";
import { Field, FieldGroup, FieldLabel, FieldDescription } from "./ui/field";
import { Alert, AlertTitle, AlertDescription } from "./ui/alert";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "./ui/dialog";
import {
  Select,
  SelectTrigger,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectValue,
} from "./ui/select";
import { useDesignSecurity } from "@/lib/design-security";
import type { Project, Revision } from "@/lib/demo";
import {
  freezeSecurityPolicy,
  currentBaselines,
  baselineSelectionKey,
  securityResolvePrompt,
  securityMarkdown,
  emptySecurityScope,
} from "../../shared/design-security";
import type {
  AccountSecuritySettings,
  SecurityFinding,
  SecurityReport,
} from "../../shared/design-security";
import type { ArchitecturalProfile } from "../../shared/architectural-profiles";
const sections = [
  "Service controls",
  "Account and organisation",
  "Connections",
  "Workload threats",
] as const;
export function SecuritySelect({
  label,
  value,
  onChange,
  items,
  disabled = false,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  items: { value: string; label: string }[];
  disabled?: boolean;
}) {
  return (
    <Select value={value} onValueChange={onChange} disabled={disabled}>
      <SelectTrigger aria-label={label}>
        <SelectValue placeholder={label} />
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          {items.map((i) => (
            <SelectItem key={i.value} value={i.value}>
              {i.label}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  );
}
function download(report: SecurityReport, format: "json" | "md") {
  const url = URL.createObjectURL(
      new Blob(
        [
          format === "json"
            ? JSON.stringify(report, null, 2)
            : securityMarkdown(report),
        ],
        { type: format === "json" ? "application/json" : "text/markdown" },
      ),
    ),
    a = document.createElement("a");
  a.href = url;
  a.download = `security-v${report.revisionNumber}-${report.id.slice(0, 8)}.${format}`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function SecurityValue({ value }: { value: string }) {
  const fields = readableSecurityValue(value);
  return fields?.length ? <dl className="security-readable-value">{fields.map((f, i) => <div key={i}><dt>{f.label}</dt><dd>{f.value}</dd></div>)}</dl> : <p>{value || 'Not documented'}</p>;
}
export function DesignSecurity({
  project,
  revision,
  settings,
  profile,
  onSelection,
  onSettings,
  onResolve,
  onDiagram,
  historical,
  pending,
}: {
  project: Project;
  revision: Revision;
  settings: AccountSecuritySettings;
  profile: ArchitecturalProfile | null;
  onSelection: (id: string | null, scope?: Project["securityScope"]) => void;
  onSettings: () => void;
  onResolve: (
    text: string,
    ref: { reportId: string; findingId: string },
  ) => void;
  onDiagram: (subject: string) => void;
  historical: boolean;
  pending: boolean;
}) {
  const policy = freezeSecurityPolicy(settings, project, profile),
    review = useDesignSecurity(project, revision, policy),
    r = review.report,
    current =
      review.sourceCurrent &&
      !!r &&
      r.projectId === project.id &&
      r.revisionId === revision.id,
    ready = current && review.state === "ready";
  const [reviewView, setReviewView] = useState("summary");
  const [limits, setLimits] = useState<Record<string, number>>({});
  const [section, setSection] = useState("all"),
    [subject, setSubject] = useState("all"),
    [status, setStatus] = useState("open"),
    [category, setCategory] = useState("all"),
    [dialog, setDialog] = useState<{
      kind: "fact" | "exception" | "threat";
      finding?: SecurityFinding;
    } | null>(null),
    [saving, setSaving] = useState(false),
    [error, setError] = useState("");
  const [connectionParts, setConnectionParts] = useState<
    Record<string, string>
  >({});
  const [fact, setFact] = useState({
      key: "",
      value: "",
      state: "Documented",
      rationale: "",
    }),
    [exception, setException] = useState({
      status: "Requested",
      rationale: "",
      scope: "",
      reviewDate: "",
      expiresAt: "",
    }),
    [threat, setThreat] = useState({
      title: "",
      subject: "",
      scenario: "",
      impact: "",
      actorAssumptions: "",
      preventive: "",
      detective: "",
      response: "",
      owner: "",
      priority: "Unknown",
      priorityRationale: "",
      disposition: "Needs review",
    });
  const [scope, setScope] = useState(
    project.securityScope || emptySecurityScope(),
  );
  const rows = r?.findings || [],
    open = rows.filter(securityNeedsAction),
    counts = securityReportCounts(rows),
    newer = !!r && !sameSecurityPolicy(policy, r.policy);
  const filtered = rows.filter(
    (f) =>
      (section === "all" || f.section === section) &&
      (subject === "all" || f.subject === subject) &&
      (category === "all" || f.category === category) &&
      (status === "all" || status === "open" || (status === 'not-applicable' ? securityNotApplicable(f) : !securityNotApplicable(f) && status === f.documentation)),
  );
  const showDialog = (
    kind: "fact" | "exception" | "threat",
    finding?: SecurityFinding,
  ) => {
    setError("");
    setConnectionParts({});
    setDialog({ kind, finding });
    setFact({
      key: finding?.threat
        ? "mitigation." + finding.id.split("/").at(-1)
        : finding?.controlId || finding?.id.split("/").at(-1) || "",
      value: "",
      state: "Documented",
      rationale: "",
    });
    setException({
      status: "Requested",
      rationale: "",
      scope: finding?.subjectLabel || "",
      reviewDate: "",
      expiresAt: "",
    });
    const existing = finding?.id.startsWith("user-threat/")
      ? r?.annotations.threats.find((t) => finding.id === "user-threat/" + t.id)
      : undefined;
    setThreat(
      existing
        ? { ...existing }
        : {
            title: "",
            subject:
              finding?.subject ||
              (subject !== "all"
                ? subject
                : rows.find((f) => f.subject !== "account")?.subject) ||
              "account",
            scenario: "",
            impact: "",
            actorAssumptions: "",
            preventive: "",
            detective: "",
            response: "",
            owner: "",
            priority: "Unknown",
            priorityRationale: "",
            disposition: "Needs review",
          },
    );
  };
  const save = async () => {
    if (!dialog) return;
    setSaving(true);
    setError("");
    try {
      const action =
        dialog.kind === "fact"
          ? {
              kind: "fact",
              findingId: dialog.finding!.id,
              key: fact.key,
              value: {
                value:
                  (dialog.finding?.section === "Connections" ||
                    (dialog.finding?.threat &&
                      fact.key.startsWith("mitigation."))) &&
                  fact.state === "Documented"
                    ? JSON.stringify(
                        Object.fromEntries(
                          (
                            connectionFields[
                              fact.key.startsWith("mitigation.")
                                ? "mitigation"
                                : fact.key
                            ] || []
                          ).map((k) => [k, connectionParts[k]]),
                        ),
                      )
                    : fact.value,
                state: fact.state,
                rationale: fact.rationale,
              },
            }
          : dialog.kind === "exception"
            ? {
                kind: "exception",
                findingId: dialog.finding!.id,
                confirmed: true,
                value: {
                  ...exception,
                  expiresAt: new Date(
                    exception.expiresAt + "T23:59:59Z",
                  ).toISOString(),
                },
              }
            : {
                kind: "threat",
                ...(dialog.finding?.id.startsWith("user-threat/")
                  ? { threatId: dialog.finding.id.slice(12) }
                  : {}),
                value: Object.fromEntries(
                  Object.entries(threat).filter(
                    ([k]) => !["id", "actor", "at"].includes(k),
                  ),
                ),
              };
      await review.mutate(action);
      setDialog(null);
      toast.success("Security record saved. Earlier reports are unchanged.");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };
  const finding = (f: SecurityFinding) => (
    <article
      className="security-finding"
      id={"security-finding-"+f.id}
      tabIndex={-1}
      key={f.id}
      data-status={f.documentation}
    >
      <div className="security-row-heading">
        <div>
          <p>
            {f.subjectLabel}
            {f.controlId ? " · " + f.controlId : ""}
          </p>
          <h4>{f.title}</h4>
        </div>
        <Badge variant="outline">{securityStatusLabel(f)}</Badge>
      </div>
      <div className="security-dimensions">
        {f.controlReference?.mapping === "Ostya product guidance" && <span>Product guidance · {project.provider === "AWS" ? "not an FSBP control" : "not an official benchmark control"}</span>}
        <span>Applies: {f.applicability}</span>
        <span>Provision: {f.provision === "Unknown" ? "Not declared" : f.provision}</span>
        {f.owner && <span>Owner: {f.owner}</span>}
        {f.threat && <span>{f.threat.disposition}</span>}
        {f.exception !== "None" && <span>Exception: {f.exception}</span>}
        {f.threat && <span>{f.threat.context}</span>}
      </div>
      <p>{f.requiredBehaviour}</p>
      <p className="security-question">{securityFindingGuidance(f)}</p>
      {f.ownershipIssue && <p className="security-question">{f.ownershipIssue}</p>}
      <details>
        <summary>Evidence and responsibility</summary>
        <dl>
          <dt>Applicability</dt>
          <dd>{f.applicabilityReason}</dd>
          <dt>Decision</dt>
          <dd><SecurityValue value={f.decision} /></dd>
          <dt>Responsibility</dt>
          <dd>
            {f.responsibility}; {f.owner || "owner unresolved"}
          </dd>
          <dt>Implementation</dt>
          <dd>{f.implementation}</dd>
          {f.awsSeverity && (
            <>
              <dt>AWS severity</dt>
              <dd>{f.awsSeverity} — separate from workload priority</dd>
            </>
          )}
          {f.controlReference && <>
            <dt>Control source</dt><dd>{f.controlReference.standard}{f.controlReference.id ? ' · ' + f.controlReference.id : ''}</dd>
            <dt>Mapping review</dt><dd>{f.controlReference.mapping} · Reviewed {f.controlReference.reviewedAt}. {f.controlReference.coverageNotes}</dd>
          </>}
        </dl>
        {f.threat && (
          <dl>
            {Object.entries(f.threat).map(([k, v]) => (
              <div key={k}>
                <dt>
                  {k
                    .replace(/([a-z])([A-Z])/g, "$1 $2")
                    .replace(/^./, (c) => c.toUpperCase())}
                </dt>
                <dd>{Array.isArray(v) ? v.join(", ") : v}</dd>
              </div>
            ))}
          </dl>
        )}
        {uniqueSecurityEvidence(f.evidence).map((e, i) => (
          <blockquote key={i}>
            <strong>{securityEvidenceLabel(e, r)}</strong>
            <SecurityValue value={e.quote} />
            <details className="security-technical"><summary>Technical evidence</summary><pre>{JSON.stringify({ revisionId: e.revisionId, ...(e.sourceVersion ? { sourceVersion: e.sourceVersion } : {}), field: e.field, quote: e.quote }, null, 2)}</pre></details>
          </blockquote>
        ))}
        {f.exceptionRecord && (
          <p>
            {f.exceptionReason && <><strong>{f.exceptionReason}</strong><br /></>}
            Workspace decision record: {f.exceptionRecord.rationale}. Scope:{" "}
            {f.exceptionRecord.scope}. Actor: {f.exceptionRecord.actor}. Review:{" "}
            {f.exceptionRecord.reviewDate}. Expiry:{" "}
            {f.exceptionRecord.expiresAt}. This does not establish
            organisational approval or change the finding.
          </p>
        )}
        {f.guidance.map((url) => (
          <a href={url} key={url} target="_blank" rel="noreferrer">
            {url.includes("fsbp-standard.html")
              ? "FSBP standard membership"
              : url.startsWith("https://docs.aws.amazon.com/")
                ? "Official control guidance"
                : url.startsWith("https://learn.microsoft.com/") ? "Microsoft security guidance"
                : "Policy reference"}{" "}
            <ExternalLink aria-hidden="true" />
          </a>
        ))}
      </details>
      <div className="security-actions">
        {!securityNotApplicable(f) && !securityPlatformGap(f) && <>
        <Button
          size="sm"
          variant="outline"
          disabled={!ready || pending}
          onClick={() =>
            onResolve(securityResolvePrompt(r!, f), {
              reportId: r!.id,
              findingId: f.id,
            })
          }
        >
          <MessageSquare data-icon="inline-start" aria-hidden="true" />
          {historical ? "Ask about this finding on latest" : "Resolve in chat"}
        </Button>
        </>}
        {f.subject !== "account" && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => onDiagram(f.subject)}
          >
            Show in diagram
          </Button>
        )}
        {f.section === "Account and organisation" && (
          <Button size="sm" variant="ghost" onClick={onSettings}>
            Edit account and organisation security
          </Button>
        )}
        {!securityNotApplicable(f) && !securityPlatformGap(f) && <><Button
          size="sm"
          variant="ghost"
          disabled={!ready}
          onClick={() => showDialog("fact", f)}
        >
          Record design detail
        </Button>
        {f.id.startsWith("user-threat/") && (
          <Button
            variant="ghost"
            size="sm"
            disabled={!ready}
            onClick={() => showDialog("threat", f)}
          >
            Edit threat
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          disabled={!ready}
          onClick={() => showDialog("exception", f)}
        >
          Record exception
        </Button>
        </>}
      </div>
    </article>
  );
  const groupedFindings = (items: SecurityFinding[], group: boolean, limitKey: string) => {
    const groups = group ? groupSecurityFindings(items) : items.map(f => [f]);
    return <>
      {groups.slice(0, limits[limitKey] || 6).map(g => group ? <details className="security-subject-group" key={g[0].subject}>
        <summary><strong>{g[0].subjectLabel}</strong><span>{g.length} {g[0].section === 'Connections' ? 'connection details' : 'context prompts'} · {g.map(f => f.title).join(', ')}</span></summary>
        {g.map(finding)}
      </details> : finding(g[0]))}
      {groups.length > (limits[limitKey] || 6) && <Button size="sm" variant="outline" onClick={() => setLimits({ ...limits, [limitKey]: (limits[limitKey] || 6) + 6 })}>Show more {group ? 'interactions' : 'findings'}</Button>}
    </>;
  };
  return (
    <div className="design-security">
      <header className="security-register-header">
        <div>
          <ShieldCheck aria-hidden="true" />
          <div>
            <h3>Design security register</h3>
            <p>
              {project.provider} · {project.name} · selected design v
              {revision.number}
            </p>
          </div>
        </div>
        <Badge variant="outline">Design documentation</Badge>
      </header>
      <p className="security-scope-label">
        Design documentation — implementation not assessed
        <small>{r?.awsCoverage ? "Full published FSBP mappings; resource applicability and implementation are separate." : "Limited reviewed catalogue; not a complete compliance assessment."}</small>
      </p>
      <details className="security-policy">
        <summary>Account baseline and project context</summary>
        <p>
          This configures cloud environment requirements. Ostya sign-in security
          is managed separately.
        </p>
        <FieldGroup>
          <Field>
            <FieldLabel>Account baseline</FieldLabel>
            <SecuritySelect
              label="Project account baseline"
              value={baselineSelectionKey(project)}
              disabled={pending || historical}
              onChange={(v) => onSelection(v === "none" ? null : v)}
              items={[
                {
                  value: "default",
                  label:
                    "Use workspace default" +
                    (policy.baseline ? " · " + policy.baseline.name : ""),
                },
                { value: "none", label: "No account baseline" },
                ...(project.accountSecurityBaselineId &&
                project.accountSecurityBaselineId !== "default" &&
                !currentBaselines(settings).some(
                  (b) =>
                    b.id === project.accountSecurityBaselineId && !b.archived,
                )
                  ? [
                      {
                        value: project.accountSecurityBaselineId,
                        label:
                          "Selected baseline unavailable — choose or opt out",
                      },
                    ]
                  : []),
                ...currentBaselines(settings)
                  .filter((b) => b.provider === project.provider && !b.archived)
                  .map((b) => ({
                    value: b.id,
                    label: b.name + " v" + b.version,
                  })),
              ]}
            />
          </Field>
          {(["organisation", "account", "environment"] as const).map((key) => (
            <Field key={key}>
              <FieldLabel htmlFor={"security-scope-" + key}>
                {key[0].toUpperCase() + key.slice(1)} scope
              </FieldLabel>
              <Input
                id={"security-scope-" + key}
                name={"security-scope-" + key}
                autoComplete="off"
                disabled={historical}
                value={scope[key]}
                onChange={(e) => setScope({ ...scope, [key]: e.target.value })}
              />
            </Field>
          ))}
          <Button
            variant="outline"
            disabled={historical || pending}
            onClick={() =>
              onSelection(
                project.accountSecurityBaselineId === undefined
                  ? "default"
                  : project.accountSecurityBaselineId,
                scope,
              )
            }
          >
            Save project context
          </Button>
        </FieldGroup>
        <Button variant="link" onClick={onSettings}>
          Manage account and organisation security
        </Button>
        <p>
          Selections affect future architecture requests. Existing revisions and
          reports keep their frozen policy.
        </p>
      </details>
      {!revision.architecture.design || project.kind === "agent" ? (
        <Alert>
          <Info aria-hidden="true" />
          <AlertTitle>Create a saved cloud design</AlertTitle>
          <AlertDescription>
            This register requires an AWS or Azure architecture revision. Agent
            behaviour and infrastructure implementation are outside this
            release.
          </AlertDescription>
        </Alert>
      ) : (
        <>
          {review.state === "loading" && (
            <div className="security-loading" role="status">
              <LoaderCircle className="animate-spin" aria-hidden="true" />
              Reading saved design requirements…
              <Button variant="ghost" size="sm" onClick={review.cancel}>
                Cancel review
              </Button>
            </div>
          )}
          {review.state === "needs-context" && (
            <Alert>
              <Info aria-hidden="true" />
              <AlertTitle>No historical account selection recorded</AlertTitle>
              <AlertDescription>
                This saved design predates security policy snapshots. Explicitly
                assess it using today’s selected baseline; this will be labelled
                as a current-selection assessment.
                <Button
                  variant="outline"
                  onClick={() => void review.start("current", undefined, r?.id)}
                >
                  Assess current selection
                </Button>
              </AlertDescription>
            </Alert>
          )}
          {(review.state === "failed" || review.state === "cancelled") && (
            <Alert>
              <AlertTitle>
                {review.state === "cancelled"
                  ? "Review cancelled"
                  : "Security report unavailable"}
              </AlertTitle>
              <AlertDescription>
                {review.error}
                <Button
                  variant="outline"
                  onClick={() =>
                    void review.start(
                      revision.architecture.securityPolicy
                        ? "frozen"
                        : "current",
                    )
                  }
                >
                  Retry review
                </Button>
                <Button
                  variant="ghost"
                  onClick={() => void review.start("current", undefined, r?.id)}
                >
                  Assess current selection
                </Button>
              </AlertDescription>
            </Alert>
          )}
          {r && (
            <>
              {(!current || review.state !== "ready") && (
                <p role="status">
                  Last completed report: design v{r.revisionNumber}. This is not
                  a current result.
                </p>
              )}
              <div
                className="security-report-context"
                role="status"
                aria-live="polite"
              >
                <details className="security-report-policy">
                  <summary>Report for <strong>v{r.revisionNumber}</strong> · {r.assessmentContext}</summary>
                  <p>Baseline:{" "}
                  {r.policy.baseline
                    ? r.policy.baseline.name + " v" + r.policy.baseline.version
                    : "None"}{" "}
                  · Profile:{" "}
                  {r.policy.profile
                    ? r.policy.profile.name + " v" + r.policy.profile.version
                    : "None"}
                  </p>
                </details>
                <div className="security-actions">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => download(r, "md")}
                  >
                    <Download data-icon="inline-start" aria-hidden="true" />
                    Markdown
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => download(r, "json")}
                  >
                    JSON
                  </Button>
                </div>
              </div>
              {newer && (
                <Alert>
                  <AlertTitle>Newer assessment context available</AlertTitle>
                  <AlertDescription>
                    This report retains its original baseline, profile and catalogue.{" "}
                    <Button
                      variant="outline"
                      onClick={() =>
                        void review.start("current", undefined, r?.id)
                      }
                    >
                      Assess current selection
                    </Button>
                  </AlertDescription>
                </Alert>
              )}
              {r.versions.rules !== SECURITY_REPORT_RULES_VERSION && <Alert>
                <AlertTitle>Updated assessment rules available</AlertTitle>
                <AlertDescription>This saved report stays unchanged. Create a separate report using the updated reporting rules.
                  <Button variant="outline" onClick={() => void review.start(r.assessmentContext === 'Frozen revision policy' ? 'frozen' : 'current', undefined, r.id)}>Review with updated rules</Button>
                </AlertDescription>
              </Alert>}
              <details className="security-count-disclosure"><summary>Documentation summary · {counts.conflicts} conflicts · {counts.unsupported} unsupported subjects</summary><div
                className="security-counts"
                aria-label="Security documentation counts"
              >
                <span>
                  <strong>
                    {counts.unresolved}
                  </strong>{" "}
                  applicability unresolved
                </span>
                <span>
                  <strong>
                    {counts.decisions}
                  </strong>{" "}
                  decisions to clarify
                </span>
                <span>
                  <strong>
                    {counts.conflicts}
                  </strong>{" "}
                  conflicts
                </span>
                <span>
                  <strong>{counts.unsupported}</strong>{" "}
                  unsupported subjects
                </span>
              </div>
              <p className="security-count-note">{counts.missing} checklist details are grouped into the decisions above. {counts.context} threat context prompts are separate; {counts.notApplicable} {counts.notApplicable === 1 ? 'control is' : 'controls are'} not applicable. These overlapping counts describe documentation, not vulnerabilities or a security score. They may increase as new context is documented.</p></details>
              <ToggleGroup type="single" value={reviewView} onValueChange={v=>v&&setReviewView(v)} aria-label="Security review view">
                <ToggleGroupItem value="summary">Start here</ToggleGroupItem><ToggleGroupItem value="register">Full register</ToggleGroupItem>
              </ToggleGroup>
              {reviewView === 'summary' && <section className="security-review-first" aria-label="Review first">
                <h3>Review first</h3><p>Start with conflicts, coverage limits and workload-specific decisions. This is a documentation checklist, not a risk ranking. Every finding remains in Full register.</p>
                {securityReviewFirst(rows).map(f=><Button key={f.id} variant="outline" className="security-priority-link" onClick={()=>{setReviewView('register');setSection(f.section);setSubject(f.subject);setStatus('all');setCategory('all');requestAnimationFrame(()=>{const element=document.getElementById('security-finding-'+f.id);element?.scrollIntoView({block:'start'});element?.focus()})}}><span><strong>{f.title}</strong><span>{f.subjectLabel}</span></span><Badge variant="outline">{securityStatusLabel(f)}</Badge></Button>)}
                {!securityReviewFirst(rows).length && <p>No priority documentation questions remain. Review the full register and its coverage limits; implementation is not assessed.</p>}
              </section>}
              {reviewView === 'register' && <div className="security-filters">
                <SecuritySelect
                  label="Security section"
                  value={section}
                  onChange={v=>{setSection(v);setReviewView("register")}}
                  items={[
                    { value: "all", label: "All sections" },
                    ...sections.map((v) => ({ value: v, label: v })),
                  ]}
                />
                <SecuritySelect
                  label="Service or connection"
                  value={subject}
                  onChange={v=>{setSubject(v);setReviewView("register")}}
                  items={[
                    { value: "all", label: "All services and connections" },
                    ...securitySubjectOptions(rows),
                  ]}
                />
                <SecuritySelect
                  label="Security status"
                  value={status}
                  onChange={v=>{setStatus(v);setReviewView("register")}}
                  items={[
                    "open",
                    "all",
                    "Documented",
                    "Needs clarification",
                    "Conflict",
                    "not-applicable",
                  ].map((v) => ({
                    value: v,
                    label:
                      v === "open"
                        ? "Unresolved first"
                        : v === "all"
                          ? "All statuses"
                          : v === 'not-applicable' ? 'Not applicable' : v,
                  }))}
                />
                <SecuritySelect
                  label="Security category"
                  value={category}
                  onChange={v=>{setCategory(v);setReviewView("register")}}
                  items={[
                    { value: "all", label: "All categories" },
                    ...[...new Set(rows.map((f) => f.category))].map((v) => ({
                      value: v,
                      label: v,
                    })),
                  ]}
                />
              </div>}
              <div className="security-actions">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={!ready}
                  onClick={() => showDialog("threat")}
                >
                  <Plus data-icon="inline-start" aria-hidden="true" />
                  Add workload threat
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() =>
                    void review.start(
                      r.assessmentContext === "Frozen revision policy"
                        ? "frozen"
                        : "current",
                    )
                  }
                >
                  <RefreshCw data-icon="inline-start" aria-hidden="true" />
                  Review same context
                </Button>
              </div>
              {reviewView === 'register' && sections
                .filter((s) => section === "all" || s === section)
                .map((s) => (
                  <section className="security-register-section" key={s}>
                    <h3>
                      {s}
                      <Badge variant="secondary">
                        {filtered.filter((f) => f.section === s).length}
                      </Badge>
                    </h3>
                    {s === 'Account and organisation' && <p className="security-question">Architectural principles here describe security documentation obligations, separately from the Principles coverage metric. A principle marked Met there does not verify these security decisions.</p>}
                    {s === 'Account and organisation' && filtered.some(f=>f.id.startsWith('principle/')) && <details className="security-profile-context"><summary>Architectural requirements — separate security evidence</summary>{filtered.filter(f=>f.id.startsWith('principle/')).map(finding)}</details>}
                    {groupedFindings(filtered.filter(f => f.section === s && !f.id.startsWith('principle/') && securityNeedsAction(f) && !securityContextPrompt(f)), s === 'Connections', s)}
                    {filtered.some(f => f.section === s && securityContextPrompt(f)) && <details className="security-context-prompts" open={status === 'Needs clarification' || subject !== 'all'}>
                      <summary>Threat context prompts ({filtered.filter(f => f.section === s && securityContextPrompt(f)).length})</summary>
                      <p>These questions identify missing context, not proven exposure. Start with the connection details for the affected interaction, then review the relevant scenarios and mitigations.</p>
                      {s === 'Account and organisation' && <p className="security-question">Architectural principles here describe security documentation obligations, separately from the Principles coverage metric. A principle marked Met there does not verify these security decisions.</p>}
                    {groupedFindings(filtered.filter(f => f.section === s && securityContextPrompt(f)), true, s + '/context')}
                    </details>}
                    {filtered.some(
                      (f) =>
                        f.section === s && securityDocumented(f),
                    ) && (
                      <details open={status === 'all' || status === 'Documented'}>
                        <summary>Documented items</summary>
                        {filtered
                          .filter(
                            (f) =>
                              f.section === s &&
                              securityDocumented(f),
                          )
                          .map(finding)}
                      </details>
                    )}
                    {filtered.some(f => f.section === s && securityNotApplicable(f)) && <details className="security-not-applicable" open={status === 'not-applicable' || status === 'all' || subject !== 'all'}>
                      <summary>Not applicable ({filtered.filter(f => f.section === s && securityNotApplicable(f)).length})</summary>
                      {filtered.filter(f => f.section === s && securityNotApplicable(f)).map(finding)}
                    </details>}
                    {!filtered.some((f) => f.section === s) && (
                      <p>No items match these filters.</p>
                    )}
                  </section>
                ))}
              <details className="security-coverage">
                <summary>Catalogue, comparisons and coverage limits</summary>
                <p>
                  {r.versions.catalogue} · {r.versions.rules} ·{" "}
                  {r.versions.threats}
                </p>
                <p>
                  Finding changes: {r.comparison.addedFindingIds?.length || 0}{" "}
                  added, {r.comparison.changedFindingIds?.length || 0} changed,{" "}
                  {r.comparison.removedFindingIds?.length || 0} removed. New
                  threats: {r.comparison.newThreatIds.length}; changed:{" "}
                  {r.comparison.changedThreatIds.length}; removed contexts:{" "}
                  {r.comparison.removedThreatIds.length}. Earlier reports retain
                  removed contexts.
                </p>
                <ul>
                  {r.limitations.map((l) => (
                    <li key={l}>{l}</li>
                  ))}
                </ul>
              </details>
              <Field>
                <FieldLabel>Saved reports for this revision</FieldLabel>
                <SecuritySelect
                  label="Saved security report"
                  value={r.id}
                  onChange={(id) => void review.start("load", id)}
                  items={review.reports
                    .filter((e) => e.revisionId === revision.id)
                    .map((e) => ({
                      value: e.id,
                      label:
                        new Date(e.createdAt).toLocaleString() +
                        " · " +
                        e.id.slice(0, 8),
                    }))}
                />
              </Field>
            </>
          )}
          {!r && review.state === "ready" && (
            <p>No security register is available.</p>
          )}
          {open.length > 0 && (
            <p className="sr-only">
              {open.length} unresolved documentation items.
            </p>
          )}
        </>
      )}
      <Dialog
        open={!!dialog}
        onOpenChange={(v) => {
          if (!v && !saving) setDialog(null);
        }}
      >
        <DialogContent className="security-record-dialog">
          <DialogHeader>
            <DialogTitle>
              {dialog?.kind === "exception"
                ? "Record a workspace exception"
                : dialog?.kind === "threat"
                  ? dialog.finding
                    ? "Edit workload threat"
                    : "Add workload threat"
                  : "Record an explicit design detail"}
            </DialogTitle>
            <DialogDescription>
              {dialog?.kind === "exception"
                ? "This records your explicit workspace decision, not organisational approval. It does not waive the requirement or verify implementation."
                : "Your declaration supplements this saved revision. Earlier reports stay unchanged; implementation is not assessed."}
            </DialogDescription>
          </DialogHeader>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <FieldGroup>
              {dialog?.kind === "fact" && (
                <>
                  <Field>
                    <FieldLabel>Detail</FieldLabel>
                    <SecuritySelect
                      label="Security detail key"
                      value={fact.key}
                      onChange={(key) => setFact({ ...fact, key })}
                      items={[
                        ...new Set([
                          ...(dialog.finding!.threat
                            ? []
                            : [
                                dialog.finding!.controlId ||
                                  dialog.finding!.id.split("/").at(-1)!,
                              ]),
                          ...(dialog.finding!.section === "Service controls"
                            ? controlApplicabilityKeys(r!.provider, dialog.finding!.controlId)
                            : []),
                          ...(dialog.finding!.threat
                            ? [
                                "mitigation." +
                                  dialog.finding!.id.split("/").at(-1),
                                "owner",
                              ]
                            : []),
                        ]),
                      ].map((v) => ({
                        value: v,
                        label: v.startsWith("mitigation.")
                          ? "Mitigations and owner"
                          : v === "subtype"
                            ? "Service subtype"
                            : v === "vpc"
                              ? "VPC attachment"
                              : v === "owner"
                                ? "Accountable owner"
                                : ({'hosting-plan':'Functions hosting plan','cosmos-api':'Cosmos DB API','service-bus-tier':'Service Bus tier','storage-service':'Storage data service'} as Record<string,string>)[v] || v,
                      }))}
                    />
                  </Field>
                  <Field>
                    <FieldLabel>Documentation state</FieldLabel>
                    <SecuritySelect
                      label="Documentation state"
                      value={fact.state}
                      onChange={(state) => setFact({ ...fact, state })}
                      items={(dialog.finding?.section === "Connections"
                        ? ["Documented", "Unknown", "Not applicable"]
                        : ["Documented", "Unknown"]
                      ).map((v) => ({ value: v, label: v }))}
                    />
                  </Field>
                  {(dialog.finding?.section === "Connections" ||
                    (dialog.finding?.threat &&
                      fact.key.startsWith("mitigation."))) &&
                  fact.state === "Documented" ? (
                    (
                      connectionFields[
                        fact.key.startsWith("mitigation.")
                          ? "mitigation"
                          : fact.key
                      ] || []
                    ).map((k) => (
                      <Field key={k}>
                        <FieldLabel htmlFor={"connection-detail-" + k}>
                          {k[0].toUpperCase() + k.slice(1)}
                        </FieldLabel>
                        <Input
                          id={"connection-detail-" + k}
                          name={"connection-detail-" + k}
                          autoComplete="off"
                          required
                          maxLength={400}
                          value={connectionParts[k] || ""}
                          onChange={(e) =>
                            setConnectionParts({
                              ...connectionParts,
                              [k]: e.target.value,
                            })
                          }
                        />
                      </Field>
                    ))
                  ) : (
                    <Field>
                      <FieldLabel htmlFor="security-fact-value">
                        Explicit decision
                      </FieldLabel>
                      <Textarea
                        id="security-fact-value"
                        name="security-fact-value"
                        autoComplete="off"
                        required
                        maxLength={4000}
                        value={fact.value}
                        onChange={(e) =>
                          setFact({ ...fact, value: e.target.value })
                        }
                      />
                      <FieldDescription>
                        For a control, “enabled” confirms its required behaviour
                        is designed; “disabled” records a conflict. This is not
                        proof of implementation. {fact.key === 'hosting-plan' ? 'For hosting plan use flex-consumption, premium, dedicated or consumption.'
                          : fact.key === 'service-bus-tier' ? 'For Service Bus tier use premium, standard or basic.'
                          : fact.key === 'cosmos-api' ? 'For Cosmos DB API use nosql or name the actual API; other APIs need separate review.'
                          : fact.key === 'storage-service' ? 'For Storage data service use blob, table or queue; Files needs separate review.'
                          : r?.provider === 'AWS' ? 'For subtype use general-purpose, directory, http, rest or websocket. For auth-mode use password, mixed, federated or passwordless.' : ''}
                        Record connection-specific details in full.
                      </FieldDescription>
                    </Field>
                  )}
                  <Field>
                    <FieldLabel htmlFor="security-fact-rationale">
                      Scope, owner and rationale
                    </FieldLabel>
                    <Textarea
                      id="security-fact-rationale"
                      name="security-fact-rationale"
                      autoComplete="off"
                      required
                      value={fact.rationale}
                      onChange={(e) =>
                        setFact({ ...fact, rationale: e.target.value })
                      }
                    />
                  </Field>
                </>
              )}
              {dialog?.kind === "exception" && (
                <>
                  <Field>
                    <FieldLabel>Exception action</FieldLabel>
                    <SecuritySelect
                      label="Exception action"
                      value={exception.status}
                      onChange={(status) =>
                        setException({ ...exception, status })
                      }
                      items={["Requested", "Accepted record"].map((v) => ({
                        value: v,
                        label:
                          v === "Accepted record"
                            ? "Explicitly record acceptance"
                            : "Request exception",
                      }))}
                    />
                  </Field>
                  {(
                    ["rationale", "scope", "reviewDate", "expiresAt"] as const
                  ).map((k) => (
                    <Field key={k}>
                      <FieldLabel htmlFor={"exception-" + k}>
                        {k === "reviewDate"
                          ? "Review date"
                          : k === "expiresAt"
                            ? "Expiry date"
                            : k[0].toUpperCase() + k.slice(1)}
                      </FieldLabel>
                      <Input
                        id={"exception-" + k}
                        name={"exception-" + k}
                        autoComplete="off"
                        required
                        type={
                          k.endsWith("Date") || k === "expiresAt"
                            ? "date"
                            : "text"
                        }
                        value={exception[k]}
                        onChange={(e) =>
                          setException({ ...exception, [k]: e.target.value })
                        }
                      />
                    </Field>
                  ))}
                </>
              )}
              {dialog?.kind === "threat" && (
                <>
                  {(
                    [
                      "title",
                      "scenario",
                      "impact",
                      "actorAssumptions",
                      "preventive",
                      "detective",
                      "response",
                      "owner",
                      "priorityRationale",
                    ] as const
                  ).map((k) => (
                    <Field key={k}>
                      <FieldLabel htmlFor={"threat-" + k}>
                        {
                          {
                            title: "Title",
                            scenario: "Attack or failure scenario",
                            impact: "Potential business/data impact",
                            actorAssumptions: "Actor and access assumptions",
                            preventive: "Preventive mitigation",
                            detective: "Detective mitigation",
                            response: "Response mitigation",
                            owner: "Owner",
                            priorityRationale: "Priority rationale",
                          }[k]
                        }
                      </FieldLabel>
                      <Textarea
                        id={"threat-" + k}
                        name={"threat-" + k}
                        autoComplete="off"
                        required={[
                          "title",
                          "scenario",
                          "impact",
                          "actorAssumptions",
                        ].includes(k)}
                        value={threat[k]}
                        onChange={(e) =>
                          setThreat({ ...threat, [k]: e.target.value })
                        }
                      />
                    </Field>
                  ))}
                  <SecuritySelect
                    label="Threat subject"
                    value={threat.subject}
                    onChange={(subject) => setThreat({ ...threat, subject })}
                    items={[
                      ...new Map(
                        rows.map((f) => [f.subject, f.subjectLabel]),
                      ).entries(),
                    ].map(([value, label]) => ({ value, label }))}
                  />
                  <SecuritySelect
                    label="Workload priority"
                    value={threat.priority}
                    onChange={(priority) => setThreat({ ...threat, priority })}
                    items={["Unknown", "Low", "Medium", "High"].map((v) => ({
                      value: v,
                      label: v,
                    }))}
                  />
                  <SecuritySelect
                    label="Threat disposition"
                    value={threat.disposition}
                    onChange={(disposition) =>
                      setThreat({ ...threat, disposition })
                    }
                    items={[
                      "Needs review",
                      "Mitigation proposed",
                      "Mitigation documented",
                    ].map((v) => ({ value: v, label: v }))}
                  />
                </>
              )}
              {error && <p role="alert">{error}</p>}
              <div className="security-actions security-dialog-actions">
                <Button
                  type="button"
                  variant="outline"
                  disabled={saving}
                  onClick={() => setDialog(null)}
                >
                  Cancel
                </Button>
                <Button type="submit" disabled={saving}>
                  {saving
                    ? "Saving…"
                    : dialog?.kind === "exception" &&
                        exception.status === "Accepted record"
                      ? "Record my explicit acceptance"
                      : "Save security record"}
                </Button>
              </div>
            </FieldGroup>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
