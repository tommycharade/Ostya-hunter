import { Activity } from "lucide-react";
import Link from "next/link";

import { ContentLayout } from "@/components/shadcn/content-layout";

import { getHealth } from "../_actions/operations";
import { RuleOperations } from "../_components/rule-operations";

export const metadata = { title: "Rule health and ownership" };
const states: Record<string, string> = {
  matched: "Matched",
  disabled: "Disabled",
  degraded: "Ownership needs attention",
  no_access: "Access lost",
  worker_error: "Worker failed",
  missed: "Missed evaluations",
  not_evaluated: "Not evaluated",
  partial: "Partial coverage",
  no_match: "No matches",
};
const time = (date: string | null) =>
  date ? new Date(date).toUTCString() : "None recorded";

export default async function RulePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const rule = await getHealth(id);
  return (
    <ContentLayout
      title="Health and ownership"
      icon={<Activity aria-hidden="true" />}
    >
      <section className="mx-auto flex w-full max-w-5xl flex-col gap-5">
        <Link
          className="text-text-primary w-fit text-sm underline"
          href="/alerts"
        >
          Back to alert rules
        </Link>
        {!rule ? (
          <p role="alert">
            Unable to load this rule. It may be archived or outside your access.
          </p>
        ) : (
          <>
            <h1 className="text-2xl font-semibold wrap-anywhere">
              {rule.name}
            </h1>
            <div className="border-border-neutral-secondary bg-bg-neutral-secondary flex flex-col gap-4 rounded-xl border p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-lg font-semibold">
                  {states[rule.state] ?? "Review needed"}
                </h2>
                <span className="text-text-neutral-secondary text-sm">
                  {rule.team_id ? "Organisation rule" : "Personal rule"}
                </span>
              </div>
              {rule.state === "degraded" && (
                <p role="alert">
                  Evaluation is paused. Review the team, backup owner and
                  provider access.
                </p>
              )}
              <dl className="grid gap-4 text-sm sm:grid-cols-2">
                {[
                  ["Effective from", time(rule.effective_since)],
                  ["Last evaluation", time(rule.last_evaluation)],
                  ["Last successful processing", time(rule.last_success)],
                  [
                    "Next digest",
                    rule.next_digest ? time(rule.next_digest) : "Not scheduled",
                  ],
                ].map(([k, v]) => (
                  <div key={k}>
                    <dt className="text-text-neutral-secondary">{k}</dt>
                    <dd>{v}</dd>
                  </div>
                ))}
              </dl>
            </div>
            <RuleOperations id={id} key={rule.version} rule={rule} />
            <h2 className="text-lg font-semibold">Rule history</h2>
            <ul className="divide-border-neutral-secondary divide-y text-sm">
              {rule.revisions
                .slice()
                .reverse()
                .map((r) => (
                  <li
                    className="flex flex-wrap justify-between gap-2 py-3"
                    key={r.version}
                  >
                    <span className="capitalize">
                      {r.action} · {r.team_id ? "Shared" : "Personal"}
                    </span>
                    <time>{time(r.version)}</time>
                  </li>
                ))}
            </ul>
          </>
        )}
      </section>
    </ContentLayout>
  );
}
