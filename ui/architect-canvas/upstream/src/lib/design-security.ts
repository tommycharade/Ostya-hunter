import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { cloudMode, cloudApi, currentIdentity } from "./cloud-client";
import { snapshotForProject } from "../../shared/design-snapshot";
import { SECURITY_REPORT_RULES_VERSION } from "../../shared/security-reporting";
import type { Project, Revision } from "./demo";
import type {
  SecurityPolicy,
  SecurityReport,
} from "../../shared/design-security";
export async function securityApi<T>(
  path: string,
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  if (cloudMode)
    return cloudApi<T>(path, body, body === undefined ? "GET" : "POST", signal);
  const r = await fetch(path, {
    method: body === undefined ? "GET" : "POST",
    headers:
      body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  });
  const value = await r.json();
  if (!r.ok)
    throw Error(
      value.error ||
        "The design security service is unavailable. Retry without changing the saved design.",
    );
  return value;
}
/** Stable across server hydration; a fresh object is not a new saved design. */
export const securitySourceKey = (project: Project, revision: Revision) => JSON.stringify(snapshotForProject(project, revision));
export type ReportEntry = { id: string; revisionId: string; createdAt: string };
export function useDesignSecurity(
  project: Project,
  revision: Revision,
  policy: SecurityPolicy,
) {
  const [report, setReport] = useState<SecurityReport | null>(null),
    [reports, setReports] = useState<ReportEntry[]>([]),
    [state, setState] = useState<
      "loading" | "ready" | "needs-context" | "failed" | "cancelled"
    >("loading"),
    [error, setError] = useState("");
  const request = useRef<AbortController | null>(null),
    sequence = useRef(0),
    context = useRef<"frozen" | "current">(
      revision.architecture.securityPolicy ? "frozen" : "current",
    ),
    inputs = useRef({ project, revision, policy });
  const [completedSource, setCompletedSource] = useState<string | null>(null),
    [completedOwner, setCompletedOwner] = useState("");
  useLayoutEffect(() => {
    inputs.current = { project, revision, policy };
  }, [project, revision, policy]);
  const start = useCallback(
    async (
      kind: "load" | "frozen" | "current",
      reportId?: string,
      compareReportId?: string,
    ) => {
      const seq = ++sequence.current;
      request.current?.abort();
      const abort = new AbortController();
      request.current = abort;
      setState("loading");
      setError("");
      const ownerAtStart = currentIdentity()?.owner || "local",
        p = inputs.current,
        base = "/api/projects/" + p.project.id + "/security";
      try {
        const all = await securityApi<ReportEntry[]>(
          base + "/reports?revisionId=" + p.revision.id,
          undefined,
          abort.signal,
        );
        if (
          seq !== sequence.current ||
          abort.signal.aborted ||
          (currentIdentity()?.owner || "local") !== ownerAtStart
        )
          return;
        setReports(all);
        let result: SecurityReport;
        const selected =
          reportId ||
          all
            .filter((r) => r.revisionId === p.revision.id)
            .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]?.id;
        if (kind === "load" && selected) {
          result = await securityApi(
            base + "/reports/" + selected,
            undefined,
            abort.signal,
          );
          if (
            !reportId &&
            ((result.versions.rules !== SECURITY_REPORT_RULES_VERSION &&
              p.project.revisions.at(-1)?.id === p.revision.id &&
              result.assessmentContext === "Frozen revision policy") ||
            result.annotations.exceptions.length &&
            result.createdAt.slice(0, 10) !==
              new Date().toISOString().slice(0, 10))
          )
            result = await securityApi(
              base,
              {
                revisionId: p.revision.id,
                context:
                  result.assessmentContext === "Frozen revision policy"
                    ? "frozen"
                    : "current",
                ...(result.versions.rules !== SECURITY_REPORT_RULES_VERSION
                  ? { previousReportId: result.id }
                  : result.comparison.previousReportId
                  ? { previousReportId: result.comparison.previousReportId }
                  : {}),
                ...(!cloudMode
                  ? {
                      snapshot: snapshotForProject(p.project, p.revision),
                      policy: p.policy,
                    }
                  : {}),
              },
              abort.signal,
            );
        } else {
          if (kind === "load" && !p.revision.architecture.securityPolicy) {
            setState("needs-context");
            return;
          }
          context.current = kind === "load" ? "frozen" : kind;
          const previousId =
            compareReportId ||
            all
              .filter(
                (r) =>
                  (p.project.revisions.find((v) => v.id === r.revisionId)
                    ?.number || Infinity) < p.revision.number,
              )
              .sort(
                (a, b) =>
                  (p.project.revisions.find((v) => v.id === b.revisionId)
                    ?.number || 0) -
                    (p.project.revisions.find((v) => v.id === a.revisionId)
                      ?.number || 0) || b.createdAt.localeCompare(a.createdAt),
              )[0]?.id;
          result = await securityApi(
            base,
            {
              revisionId: p.revision.id,
              context: context.current,
              ...(previousId ? { previousReportId: previousId } : {}),
              ...(!cloudMode
                ? {
                    snapshot: snapshotForProject(p.project, p.revision),
                    policy: p.policy,
                  }
                : {}),
            },
            abort.signal,
          );
        }
        if (
          seq !== sequence.current ||
          abort.signal.aborted ||
          (currentIdentity()?.owner || "local") !== ownerAtStart
        )
          return;
        if (
          result.projectId !== p.project.id ||
          result.revisionId !== p.revision.id
        )
          throw Error("The security report belongs to another saved revision.");
        context.current =
          result.assessmentContext === "Frozen revision policy"
            ? "frozen"
            : "current";
        setReport(result);
        setCompletedSource(securitySourceKey(p.project, p.revision));
        setCompletedOwner(ownerAtStart);
        setReports((previous) => [
          {
            id: result.id,
            revisionId: result.revisionId,
            createdAt: result.createdAt,
          },
          ...previous.filter((r) => r.id !== result.id),
        ]);
        setState("ready");
      } catch (e) {
        if (
          seq !== sequence.current ||
          abort.signal.aborted ||
          (currentIdentity()?.owner || "local") !== ownerAtStart
        )
          return;
        setError((e as Error).message);
        setState("failed");
      }
    },
    [],
  );
  const sourceKey = securitySourceKey(project, revision);
  const eligible = !!revision.architecture.design && !revision.architecture.design.agent && project.kind !== "agent";
  const owner = currentIdentity()?.owner || "local";
  const invalidate = useCallback(() => {
    sequence.current++;
    request.current?.abort();
  }, []);
  useEffect(() => {
    if (!eligible) return;
    let ignored = false;
    queueMicrotask(() => {
      if (!ignored) void start("load");
    });
    return () => {
      ignored = true;
      invalidate();
    };
  }, [
    project.id,
    revision.id,
    owner,
    start,
    project.kind,
    sourceKey,
    eligible,
    invalidate,
  ]);
  const cancel = () => {
    sequence.current++;
    request.current?.abort();
    setState("cancelled");
    setError("Review cancelled. Earlier completed reports are preserved.");
  };
  const mutate = async (action: unknown) => {
    if (
      !report ||
      report.projectId !== project.id ||
      report.revisionId !== revision.id
    )
      throw Error(
        "Open the current revision report before recording evidence.",
      );
    await securityApi("/api/projects/" + project.id + "/security/annotations", {
      reportId: report.id,
      revisionId: revision.id,
      expectedVersion: report.annotations.version,
      action,
    });
    await start(context.current);
  };
  return {
    report: completedOwner === owner ? report : null,
    reports,
    state:
      !revision.architecture.design || project.kind === "agent"
        ? ("needs-context" as const)
        : state,
    error,
    start,
    cancel,
    mutate,
    sourceCurrent: completedSource === sourceKey && completedOwner === owner,
  };
}
