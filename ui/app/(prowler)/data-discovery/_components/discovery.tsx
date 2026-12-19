"use client";
import { Database, Plus, RefreshCw, Upload } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";

import { change, exportSources } from "@/app/(prowler)/data-discovery/_actions";
import {
  active,
  assessment,
  coverageLabel,
  date,
  entity,
  countLabel,
  readable,
} from "@/app/(prowler)/data-discovery/_lib/assessment";
import type { Run, Source } from "@/app/(prowler)/data-discovery/_lib/schema";
import { WorkloadLink } from "@/components/architecture/workload-link";
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  Input,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@/components/shadcn";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/shadcn/dialog";
import { useArchitectureJobPolling } from "@/hooks/use-architecture-job-polling";

import { latest, type Editor, type Detector } from "../_lib/detectors";
import type { SetupActions } from "../_lib/setup";

import { ColumnResults } from "./column-results";
import { ConsoleHandoff } from "./console-handoff";
import {
  Choice,
  Locations,
  ReviewForm,
  ScanForm,
  type Submit,
} from "./controls";
import { DetectorLibrary } from "./detectors";
import { Findings, Overview, type Finding } from "./overview";
import { RuntimeProgress } from "./runtime-progress";
import { ScheduleStatus } from "./schedule-status";
import { Setup, Disconnect, SavedApproval } from "./setup";

interface Props {
  detectors?: Detector[] | null;
  editor?: Editor;
  setup?: SetupActions;
  registerTable?: (binding: string) => Promise<boolean>;
  rows: Source[] | null;
  asset?: string;
  sourceFilter?: string;
  manage: boolean;
  connect: boolean;
  review: boolean;
  inspectEvidence?: boolean;
  download?: boolean;
}
const tabs = [
  "Overview",
  "Findings",
  "Sources",
  "Scan history",
  "Detectors & policies",
];
function exportReport(rows: Source[]) {
  const blob = new Blob(
    [
      JSON.stringify(
        {
          version: 1,
          exportedAt: new Date().toISOString(),
          scope:
            "Selected accounts and sources. Latest 50 runs, 50 policies, 100 issues and 20 events per issue. Counts are occurrences. No conclusion about uninspected content.",
          sources: rows,
        },
        null,
        2,
      ),
    ],
    { type: "application/json" },
  );
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "data-discovery.json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
function RunDetail({ source, run }: { source: Source; run: Run }) {
  const { coverage, summary, context } = run;
  const policy = source.attributes.overview.policies.find(
    (p) => p.revision === run.revision,
  );
  const assessmentAtScan = assessment(
    coverage,
    policy?.rule,
    summary.matches ?? {},
  );
  const verdict =
    run.stale && assessmentAtScan === "Within policy"
      ? "Needs clarification"
      : assessmentAtScan;
  return (
    <div className="flex flex-col gap-2 text-sm">
      <p>
        {date(run.at)} · {readable(run.state)} ·{" "}
        {run.revision ? "Policy v" + run.revision : "Access validation"}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Badge
          variant={
            verdict === "Within policy"
              ? "success"
              : verdict === "Policy violation"
                ? "error"
                : verdict === "Needs clarification"
                  ? "warning"
                  : "outline"
          }
        >
          {verdict}
        </Badge>
        {readable(coverage)} coverage{" "}
        {run.stale && " · Evidence over 24 hours old"}
      </div>
      <p>
        {coverageLabel(coverage, summary.matches ?? {})} ·{" "}
        {countLabel(summary.bytes, "byte")} ·{" "}
        {countLabel(
          summary.selected,
          summary.columns ? "row" : "selected unit",
        )}
        {summary.enumerated ? "" : " · total unknown"}
      </p>
      {run.detector_labels && Object.keys(run.detector_labels).length > 0 && (
        <p className="[overflow-wrap:anywhere]">
          Custom detectors · {Object.values(run.detector_labels).join(", ")}
        </p>
      )}
      {summary.columns && (
        <ColumnResults columns={summary.columns} labels={run.detector_labels} />
      )}
      {summary.usage?.calls !== undefined && (
        <p>
          {countLabel(summary.usage.calls, "source call")} ·{" "}
          {countLabel(summary.usage.retries, "retry", "retries")} ·{" "}
          {countLabel(summary.usage.elapsed, "second")}
          {summary.usage.delivered > 0 &&
            " · " +
              countLabel(summary.usage.delivered, "log byte") +
              " received"}
        </p>
      )}
      {!summary.columns &&
        Object.entries(summary.matches ?? {}).map(([key, val]) => (
          <p key={key}>
            {entity(key, run.detector_labels)} · {val}
          </p>
        ))}
      <p>
        {Object.entries(summary.outcomes ?? {})
          .map(([k, v]) => v + " " + readable(k))
          .join(" · ")}
      </p>
      {summary.reason && (
        <p>
          {summary.reason === "END"
            ? "Enumeration complete"
            : readable(summary.reason)}
          . {summary.limitations?.join(". ")}
        </p>
      )}
      {context.start && context.end && (
        <p>
          Event window from {date(new Date(context.start).toISOString())} to{" "}
          {date(new Date(context.end).toISOString())} (exclusive)
        </p>
      )}
      <p>
        Exposure · {readable(context.exposure)}{" "}
        {context.posture &&
          " · " + context.posture.check + " · " + date(context.posture.at)}
      </p>
      <p>
        {context.application || "Application unknown"} ·{" "}
        {context.owner || "Owner unknown"}
      </p>
      <div className="flex flex-wrap gap-3">
        <Link
          className="text-button-primary underline"
          href={"/resources?resourceId=" + source.attributes.overview.asset}
        >
          Inventory asset
        </Link>
        <WorkloadLink
          resource={source.attributes.overview.asset}
          focus={
            source.attributes.scope.kind === "supabase" ? source.id : undefined
          }
        />
        {context.scan && context.node ? (
          <Link
            className="text-button-primary underline"
            href={"/scans/" + context.scan + "/architecture"}
          >
            Verified node {context.node}
          </Link>
        ) : (
          source.attributes.scope.kind !== "supabase" && (
            <span>No linked scan snapshot</span>
          )
        )}
      </div>
      {Object.entries(summary.checks ?? {}).map(([k, v]) => (
        <p key={k}>
          {readable(k)} · {readable(v)}
        </p>
      ))}
    </div>
  );
}
export function Discovery({
  rows,
  detectors,
  editor,
  asset,
  sourceFilter,
  manage,
  connect,
  setup,
  registerTable,
  review,
  inspectEvidence,
  download,
}: Props) {
  const router = useRouter();
  const [published, setPublished] = useState<Detector[]>([]);
  const library = detectors
    ? [
        ...detectors,
        ...published.filter((item) => !detectors.some((d) => d.id === item.id)),
      ]
    : detectors;
  const options = latest(library ?? []).filter((d) => d.enabled);
  const [tab, go] = useState(asset ? "Sources" : "Overview");
  const [account, setAccount] = useState("all");
  const [region, setRegion] = useState("all");
  const [query, search] = useState("");
  const [filter, setFilter] = useState(asset);
  const [inspect, setInspect] = useState<{
    source: Source;
    run: Run;
    finding?: Finding;
  }>();
  const origin = useRef<HTMLElement | null>(null);
  const [recheck, setRecheck] = useState(false);
  const [scan, setScan] = useState("");
  const [key, requestKey] = useState("");
  const [problem, error] = useState("");
  const [notice, notify] = useState("");
  const [busy, start] = useTransition();
  const refresh = () => start(() => router.refresh());
  const job = rows?.find((s) => active(s.attributes.overview.runs[0]?.state))
    ?.attributes.overview.runs[0].id;
  useArchitectureJobPolling("discovery", job, 7000, async () => {
    router.refresh();
    return true;
  });
  function close() {
    setScan("");
    setInspect(undefined);
    error("");
  }
  function launch(id = "all", check = false) {
    setRecheck(check);
    origin.current = document.activeElement as HTMLElement;
    requestKey(crypto.randomUUID());
    setScan(id);
    notify("");
    error("");
  }
  function open(item: Finding) {
    origin.current = document.activeElement as HTMLElement;
    requestKey(crypto.randomUUID());
    setInspect({ source: item.source, run: item.issue.run, finding: item });
    error("");
  }
  const submit: Submit = (...args) =>
    start(async () => {
      error("");
      notify("");
      if (await change(...args).catch(() => false)) {
        close();
        if (["run", "verify", "validate"].includes(args[1])) go("Scan history");
        if (["schedule", "pause", "resume"].includes(args[1])) go("Sources");
        notify(
          {
            run: "Scan requested",
            schedule: "Schedule saved",
            resume: "Schedule resumed",
            validate: "Validation requested",
            verify: "Verification requested",
            pause: "Schedule paused",
            cancel: "Cancellation requested",
            review: "Review saved",
            posture: "Posture review recorded",
          }[args[1]],
        );
        router.refresh();
      } else
        error(
          "Could not save this request. Check your permissions, source status and limits, then try again.",
        );
    });
  const all = rows ?? [];
  const visible = all.filter(
    ({ id, attributes: { scope: s, overview: o } }) =>
      (!filter ||
        (filter === o.asset && (!sourceFilter || sourceFilter === id))) &&
      (account === "all" || account === s.account) &&
      (region === "all" || region === s.region),
  );
  const issues = visible
    .flatMap((source) =>
      source.attributes.overview.issues.map((issue) => ({ source, issue })),
    )
    .sort(
      (a, b) =>
        Number(b.issue.rule === "prohibit") -
          Number(a.issue.rule === "prohibit") ||
        b.issue.last.localeCompare(a.issue.last),
    );
  const history = visible
    .flatMap((source) =>
      source.attributes.overview.runs.map((run) => ({ source, run })),
    )
    .sort((a, b) => b.run.at.localeCompare(a.run.at));
  const matches = (...values: unknown[]) =>
    JSON.stringify(values).toLowerCase().includes(query.trim().toLowerCase());
  const finding = inspect?.finding;
  const running =
    inspect && active(inspect.source.attributes.overview.runs[0]?.state);
  function eligible({ attributes }: Source) {
    if (attributes.scope.setup && attributes.scope.runtime_state !== "ready")
      return false;
    if (attributes.scope.handoff === "required") return false;
    if (!attributes.enabled)
      return connect && attributes.scope.runtime_state === "ready";
    if (!attributes.validated) return connect;
    return (
      manage &&
      (!!attributes.scope.setup || !attributes.overview.scheduled || connect)
    );
  }
  const selected = visible.filter((source) =>
    recheck
      ? connect && scan === source.id
      : eligible(source) &&
        (scan === "all"
          ? !source.attributes.scope.setup || source.attributes.validated
          : scan === source.id),
  );
  const newScan =
    manage &&
    visible.some(
      (source) =>
        eligible(source) &&
        (!source.attributes.scope.setup || source.attributes.validated),
    );
  const banner = problem && (
    <Alert variant="error">
      <AlertDescription>{problem}</AlertDescription>
    </Alert>
  );
  return (
    <div className="text-text-neutral-primary flex min-w-0 flex-col gap-6 pb-8 [overflow-wrap:anywhere]">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-3">
            <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">
              Data Discovery
            </h1>
            <Badge variant="tag">Preview</Badge>
          </div>
          <p className="text-text-neutral-tertiary mt-2 text-sm">
            Find sensitive data, check coverage and review policy violations.
          </p>
        </div>
        <div className="flex gap-2">
          <Button
            variant="outline"
            disabled={!download || !visible.length || busy}
            onClick={() =>
              start(async () => {
                error("");
                const fresh = await exportSources();
                const ids = new Set(visible.map((source) => source.id));
                const selected = fresh?.filter((source) => ids.has(source.id));
                if (!selected || selected.length !== ids.size) {
                  error(
                    "Export unavailable. Refresh and check your permissions.",
                  );
                  return;
                }
                exportReport(selected);
              })
            }
          >
            <Upload data-icon="inline-start" />
            Export
          </Button>
          <Button disabled={!newScan} onClick={() => launch()}>
            <Plus data-icon="inline-start" />
            New scan
          </Button>
        </div>
      </header>
      <div className="flex flex-wrap items-center gap-2">
        <div className="w-[calc(50%-4px)] min-w-0 sm:w-48 sm:flex-none">
          <Choice
            value={account}
            onChange={setAccount}
            label="Account"
            options={[
              ["all", "All accounts"],
              ...Array.from(
                new Map(
                  all.map(({ attributes: { scope: s, overview: o } }) => [
                    s.account,
                    (o.alias ? o.alias + " · " : "") + s.account,
                  ]),
                ).entries(),
              ),
            ]}
          />
        </div>
        <div className="w-[calc(50%-4px)] min-w-0 sm:w-36 sm:flex-none">
          <Choice
            value={region}
            onChange={setRegion}
            label="Region"
            options={[
              ["all", "All regions"],
              ...Array.from(
                new Set(all.map((r) => r.attributes.scope.region)),
                (r) => [r, r],
              ),
            ]}
          />
        </div>
        {filter && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => setFilter(undefined)}
          >
            Clear asset filter
          </Button>
        )}
        <span className="text-text-neutral-tertiary w-4/5 flex-auto text-xs sm:ml-auto sm:w-auto sm:flex-none">
          {history[0]
            ? "Latest request · " + date(history[0].run.at)
            : rows
              ? "No scans yet"
              : "Scan history unavailable"}
        </span>
        <Button
          variant="ghost"
          size="icon"
          aria-label="Refresh discovery"
          disabled={busy}
          onClick={refresh}
        >
          <RefreshCw />
        </Button>
      </div>
      {notice && (
        <p role="status" className="text-text-success-primary text-sm">
          {notice}
        </p>
      )}
      {!scan && !inspect && banner}
      {!rows ? (
        <Alert variant="error">
          <AlertDescription>
            Discovery data could not be loaded. Refresh to try again.
          </AlertDescription>
        </Alert>
      ) : (
        <>
          {!visible.length && (
            <Card variant="base">
              <CardHeader>
                <h2 className="flex items-center gap-2 font-semibold">
                  <Database className="size-4" />
                  {all.length
                    ? "No sources match this view"
                    : connect
                      ? "Connect an approved source"
                      : "No sources available"}
                </h2>
              </CardHeader>
              <CardContent className="text-text-neutral-secondary text-sm">
                {all.length
                  ? "Clear filters or select another account."
                  : !connect
                    ? "Ask an organisation administrator to connect a source or check your provider access."
                    : "Register an approved Supabase table or choose a bucket or log group from AWS inventory."}
              </CardContent>
            </Card>
          )}
          {connect && registerTable && (!all.length || tab === "Sources") && (
            <details className="border-border-neutral-secondary bg-bg-neutral-primary rounded-xl border p-4">
              <summary className="cursor-pointer font-semibold">
                Connect a Supabase table
              </summary>
              <form
                className="mt-4 flex flex-wrap items-end gap-3"
                onSubmit={(e) => {
                  e.preventDefault();
                  const binding = String(
                    new FormData(e.currentTarget).get("binding"),
                  ).trim();
                  start(async () => {
                    error("");
                    notify("");
                    if (!(await registerTable(binding))) {
                      error(
                        "Could not register the Supabase table. Check the approved binding ID and your provider access.",
                      );
                      return;
                    }
                    setFilter(undefined);
                    setAccount("all");
                    setRegion("all");
                    go("Sources");
                    search("");
                    notify(
                      "Table registered. Validate column access before scanning.",
                    );
                    router.refresh();
                  });
                }}
              >
                <p className="text-text-neutral-secondary basis-full text-sm">
                  Use the binding ID from your scanner operator. Keep database
                  credentials on the worker.
                </p>
                <label className="grid min-w-0 flex-auto gap-2 text-sm">
                  Approved binding ID
                  <Input
                    name="binding"
                    spellCheck={false}
                    pattern="[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}"
                    title="Use the approved UUID from your scanner operator."
                    autoComplete="off"
                    required
                    maxLength={36}
                    minLength={36}
                  />
                </label>
                <Button disabled={busy}>Register table</Button>
              </form>
            </details>
          )}
          {connect && setup && (!all.length || tab === "Sources") && (
            <Setup
              api={setup}
              done={() => {
                notify(
                  "Scope approved. The source stays disabled until AWS setup and verification are complete.",
                );
                setFilter(undefined);
                setAccount("all");
                setRegion("all");
                go("Sources");
                search("");
                router.refresh();
              }}
            />
          )}
          {visible.some((s) => s.attributes.overview.truncated) && (
            <p role="status">
              Showing up to 50 recent scans and policies and 100 recent issues
              per source. Earlier evidence is excluded from these totals.
            </p>
          )}
          <Tabs
            value={tab}
            onValueChange={(v) => {
              go(v);
              search("");
            }}
          >
            <div className="border-border-neutral-secondary overflow-x-auto border-b pb-0.5">
              <TabsList className="w-max" aria-label="Discovery views">
                {tabs.map((t) => (
                  <TabsTrigger
                    key={t}
                    value={t}
                    adornment={
                      ["Findings", "Sources"].includes(t) ? (
                        <Badge variant="tag" size="sm">
                          {t === "Sources" ? visible.length : issues.length}
                        </Badge>
                      ) : undefined
                    }
                  >
                    {t}
                  </TabsTrigger>
                ))}
              </TabsList>
            </div>
            {tab !== "Overview" && (
              <div className="mt-5 max-w-lg">
                <Input
                  name="search"
                  autoComplete="off"
                  type="search"
                  aria-label="Search this view"
                  value={query}
                  placeholder="Search source, entity, owner, policy, date…"
                  onChange={(e) => search(e.target.value)}
                />
              </div>
            )}
            <TabsContent value="Overview" className="pt-4">
              <Overview rows={visible} items={issues} open={open} go={go} />
            </TabsContent>
            <TabsContent value="Findings">
              <Findings
                items={issues.filter(({ source, issue }) =>
                  matches(
                    source.attributes.scope,
                    issue,
                    entity(issue.entity, issue.run.detector_labels),
                  ),
                )}
                open={open}
              />
            </TabsContent>
            <TabsContent value="Sources">
              {query && !visible.some((s) => matches(s)) && (
                <p className="py-5">No sources match your search.</p>
              )}
              {visible
                .filter((s) => matches(s))
                .map(
                  ({
                    id,
                    attributes: { scope: s, overview: o, validated, enabled },
                  }) => {
                    const run = o.runs[0];
                    return (
                      <section
                        key={id}
                        className="border-border-neutral-secondary flex flex-wrap items-center justify-between gap-4 border-b py-5"
                      >
                        <div className="flex min-w-0 flex-1 basis-64 flex-col gap-2 text-sm">
                          <h2 className="font-semibold break-all">
                            {s.name} ·{" "}
                            {s.kind === "supabase"
                              ? s.selection
                              : s.setup
                                ? "Revision " + s.revision
                                : s.label}
                          </h2>
                          <p>
                            {s.kind === "supabase"
                              ? "Supabase Postgres"
                              : s.kind === "logs"
                                ? "CloudWatch Logs"
                                : "S3"}{" "}
                            · {s.kind === "supabase" ? s.account : s.region} ·{" "}
                            {enabled
                              ? validated
                                ? "Connected"
                                : "Validation required"
                              : s.setup === "revoking"
                                ? "Disconnecting"
                                : s.setup === "revoked"
                                  ? "Disconnected"
                                  : s.setup === "approved"
                                    ? s.runtime_state === "expired"
                                      ? "Runtime expired"
                                      : s.runtime_state === "offline"
                                        ? "Controller offline"
                                        : s.runtime_state === "ready"
                                          ? s.handoff === "required"
                                            ? "AWS setup required"
                                            : "Validation required"
                                          : s.transition
                                            ? "Approved"
                                            : "Approved · Awaiting AWS setup"
                                    : "Disabled"}
                          </p>
                          <p>
                            {s.kind === "supabase"
                              ? s.processing
                              : "Processing account " + s.processing}{" "}
                            ·{" "}
                            {s.transition && !enabled
                              ? "Scans disabled"
                              : o.schedule?.paused
                                ? "Schedule paused"
                                : o.scheduled
                                  ? "Scheduled"
                                  : "On demand"}
                          </p>
                          {s.runtime_expires && (
                            <p className="text-text-neutral-secondary">
                              {s.runtime_state === "expired"
                                ? "Expired"
                                : "Runtime expires"}{" "}
                              {date(s.runtime_expires)}
                            </p>
                          )}
                          {setup && s.can_revisit && (
                            <SavedApproval key={id} api={setup} source={id} />
                          )}
                          {o.latest ? (
                            <RunDetail
                              source={visible.find((r) => r.id === id)!}
                              run={o.latest}
                            />
                          ) : (
                            <p>Unassessed</p>
                          )}
                          {run?.intent === "validate" && (
                            <p>
                              Validation · {readable(run.state)} ·{" "}
                              {readable(run.summary.reason ?? "Pending")}
                            </p>
                          )}
                        </div>
                        <div className="flex flex-wrap gap-2">
                          {connect && setup && s.setup === "approved" && (
                            <Disconnect
                              key={id}
                              source={id}
                              api={setup}
                              done={() => {
                                notify(
                                  "Source disabled. Awaiting AWS revocation confirmation.",
                                );
                                router.refresh();
                              }}
                            />
                          )}
                          {manage && o.scheduled && !s.setup && !connect && (
                            <p className="text-text-neutral-secondary text-sm">
                              Replacing a schedule requires source configuration
                              access.
                            </p>
                          )}
                          {s.handoff !== "required" &&
                            (validated ? manage : connect) &&
                            (enabled || s.runtime_state === "ready") && (
                              <Button
                                size="sm"
                                disabled={
                                  active(run?.state) ||
                                  (!s.setup && !!o.scheduled && !connect)
                                }
                                onClick={() => launch(id, !validated)}
                              >
                                {validated ? "New scan" : "Validate access"}
                              </Button>
                            )}
                          {connect && validated && (
                            <Button
                              variant="outline"
                              size="sm"
                              disabled={busy || active(run?.state)}
                              onClick={() => launch(id, true)}
                            >
                              Revalidate
                            </Button>
                          )}
                          {connect && !s.setup && o.scheduled && (
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={busy}
                              onClick={() => submit(id, "pause", {})}
                            >
                              Pause schedule
                            </Button>
                          )}
                        </div>
                        <RuntimeProgress scope={s} connect={connect} />
                        {s.handoff === "required" &&
                          s.runtime_state === "ready" &&
                          s.runtime &&
                          (setup && s.can_revisit ? (
                            <ConsoleHandoff
                              key={s.runtime}
                              source={id}
                              runtime={s.runtime}
                              begin={setup.begin}
                              finish={setup.finish}
                              done={() => {
                                notify(
                                  "Stack output confirmed. Validate access before scanning.",
                                );
                                router.refresh();
                              }}
                            />
                          ) : (
                            <p className="basis-full text-sm">
                              The original approver must complete setup in AWS.
                            </p>
                          ))}
                        {s.runtime &&
                          o.schedule &&
                          (o.schedule.id || o.schedule.recent.length > 0) && (
                            <ScheduleStatus
                              key={s.runtime + "/" + o.schedule.id}
                              source={id}
                              runtime={s.runtime}
                              schedule={o.schedule}
                              connect={connect}
                              canResume={
                                !!s.timer && validated && manage && connect
                              }
                              busy={busy}
                              submit={submit}
                            />
                          )}
                      </section>
                    );
                  },
                )}
            </TabsContent>
            <TabsContent value="Scan history">
              {history
                .filter(({ source, run }) =>
                  matches(source.attributes.scope, run),
                )
                .map(({ source, run }) => (
                  <section
                    key={run.id}
                    className="border-border-neutral-secondary flex flex-wrap items-center justify-between gap-3 border-b py-5 text-sm"
                  >
                    <div className="min-w-0 flex-1 basis-64">
                      <h2 className="font-semibold">
                        {source.attributes.scope.name} · {readable(run.intent)}
                      </h2>
                      <p>
                        {date(run.at)} · {readable(run.state)}
                      </p>
                      <p className="text-text-neutral-tertiary">
                        {readable(run.coverage)} coverage ·{" "}
                        {countLabel(run.summary.selected, "unit")} ·{" "}
                        {countLabel(run.summary.bytes, "byte")}
                      </p>
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={(e) => {
                        origin.current = e.currentTarget;
                        setInspect({ source, run });
                      }}
                    >
                      Details
                    </Button>
                    {manage &&
                      active(run.state) &&
                      run.state !== "CANCEL_REQUESTED" && (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busy}
                          onClick={() =>
                            submit(source.id, "cancel", {}, run.id)
                          }
                        >
                          Cancel scan
                        </Button>
                      )}
                  </section>
                ))}
              {!history.some(({ source, run }) =>
                matches(source.attributes.scope, run),
              ) && (
                <p className="py-5">
                  No scans or access validations in this view.
                </p>
              )}
            </TabsContent>
            <TabsContent
              value="Detectors & policies"
              className="flex flex-col gap-4 pt-4"
            >
              {library !== undefined && (
                <DetectorLibrary
                  items={library}
                  editor={connect ? editor : undefined}
                  query={query}
                  changed={(item) => {
                    setPublished((prev) => [item, ...prev]);
                    search("");
                    router.refresh();
                  }}
                />
              )}
              <Card variant="base">
                <CardHeader>
                  <h2 className="font-semibold">
                    UK English pilot · Experimental
                  </h2>
                </CardHeader>
                <CardContent className="text-sm">
                  Presidio checks email addresses, UK National Insurance
                  numbers, UK postcodes, payment cards and IBANs. Customer
                  references require an approved prefix. Scores describe
                  detector output. Counts represent occurrences, never distinct
                  people.
                </CardContent>
              </Card>
              {visible.flatMap((s) =>
                s.attributes.overview.policies
                  .filter((p) => matches(p))
                  .map((p) => (
                    <div
                      key={p.id}
                      className="border-border-neutral-secondary border-b pb-4 text-sm"
                    >
                      <h3 className="font-semibold">
                        {s.attributes.scope.name} · Policy v{p.revision} ·{" "}
                        {readable(p.rule)}
                      </h3>
                      <p>
                        {p.profile} · {p.parser} · {date(p.at)}
                      </p>
                      <p className="[overflow-wrap:anywhere]">
                        {Object.values(p.detector_labels ?? {}).join(", ")}
                      </p>
                      <p>
                        {readable(p.mode)} · {countLabel(p.units, "unit")} ·{" "}
                        {countLabel(p.bytes, "byte")} ·{" "}
                        {countLabel(p.seconds, "second")} ·{" "}
                        {p.id === s.attributes.overview.scheduled
                          ? p.frequency === 1
                            ? "Hourly"
                            : "Daily"
                          : "Inactive schedule"}
                      </p>
                    </div>
                  )),
              )}
            </TabsContent>
          </Tabs>
        </>
      )}
      <Dialog
        open={!!scan || !!inspect}
        onOpenChange={(v) => {
          if (!v) close();
        }}
      >
        <DialogContent
          onCloseAutoFocus={(e) => {
            if (origin.current?.isConnected) {
              e.preventDefault();
              origin.current.focus();
            }
          }}
          className="max-h-[90dvh] overflow-y-auto overscroll-contain [overflow-wrap:anywhere]"
        >
          <DialogHeader>
            <DialogTitle>
              {scan
                ? recheck
                  ? "Check source access"
                  : "New scan"
                : finding
                  ? entity(
                      finding.issue.entity,
                      finding.issue.run.detector_labels,
                    )
                  : "Scan details"}
            </DialogTitle>
            <DialogDescription>
              {inspect
                ? inspect.source.attributes.scope.name
                : "Choose a registered source and review its processing boundary."}
            </DialogDescription>
          </DialogHeader>
          {scan && (
            <ScanForm
              rows={selected}
              detectors={library === null ? null : options}
              recheck={recheck}
              submit={submit}
              busy={busy}
              requestKey={key}
              connect={connect}
            />
          )}
          {inspect && (
            <>
              <RunDetail source={inspect.source} run={inspect.run} />
              {inspectEvidence &&
                inspect.source.attributes.scope.kind !== "supabase" &&
                inspect.run.intent !== "validate" && (
                  <Locations source={inspect.source} run={inspect.run} />
                )}
            </>
          )}
          {finding && (
            <>
              <p className="text-sm">
                {finding.issue.owner || "Unassigned"} ·{" "}
                {readable(finding.issue.status)}{" "}
                {finding.issue.expires &&
                  "until " + date(finding.issue.expires)}
              </p>
              {manage && (
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="outline"
                    disabled={
                      busy ||
                      running ||
                      finding.issue.run.coverage === "SAMPLED"
                    }
                    onClick={() =>
                      submit(
                        finding.source.id,
                        "verify",
                        { key },
                        finding.issue.id,
                      )
                    }
                  >
                    Verify content
                  </Button>
                  {finding.source.attributes.scope.kind !== "supabase" && (
                    <Button
                      variant="outline"
                      disabled={busy}
                      onClick={() =>
                        submit(
                          finding.source.id,
                          "posture",
                          {},
                          finding.issue.id,
                        )
                      }
                    >
                      Check latest posture
                    </Button>
                  )}
                </div>
              )}
              {review && (
                <ReviewForm finding={finding} submit={submit} busy={busy} />
              )}
              <h3 className="font-semibold">Evidence history</h3>
              {finding.issue.history.map((e, index) => (
                <p key={index} className="text-sm">
                  {date(e.at)} · {readable(e.action)} {e.reason}
                </p>
              ))}
            </>
          )}
          {banner}
        </DialogContent>
      </Dialog>
    </div>
  );
}
