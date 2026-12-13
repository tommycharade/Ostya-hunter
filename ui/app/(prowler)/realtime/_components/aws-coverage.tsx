import { AlertTriangle, CheckCircle2, ChevronRight } from "lucide-react";
import Link from "next/link";

import { getRealtimeCoverage } from "../_actions/realtime";

function stamp(seconds: number | null) {
  return seconds === null
    ? "No successful refresh"
    : new Date(seconds * 1000).toISOString().slice(0, 16).replace("T", " ") +
        " UTC";
}

const services: Record<string, string> = {
  iam: "IAM",
  "s3-account": "S3 account controls",
  signin: "Console sign-in",
  sts: "STS",
  organizations: "AWS Organizations",
  cloudfront: "CloudFront",
  route53: "Route 53",
  "waf-global": "WAF for CloudFront",
};

export async function Coverage() {
  const accounts = await getRealtimeCoverage();
  if (!accounts)
    return (
      <p role="alert">
        Coverage is unavailable. Check your provider access and try again.
      </p>
    );
  if (!accounts.length)
    return <p>No connected AWS accounts are visible to you.</p>;
  return (
    <div className="space-y-8">
      {accounts.map((account, index) => {
        const total = account.regions.reduce(
          (sum, row) => sum + row.required,
          0,
        );
        const missing = account.regions.reduce(
          (sum, row) => sum + row.missing.length,
          0,
        );
        const ready = account.state === "Ready";
        const Icon = ready ? CheckCircle2 : AlertTriangle;
        return (
          <section
            key={index}
            className="bg-bg-neutral-tertiary border-border-neutral-primary min-w-0 rounded-xl border p-4 sm:p-6"
          >
            <header className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-xl font-semibold [overflow-wrap:anywhere]">
                {account.label}
              </h2>
              <span
                className={
                  ready
                    ? "text-text-success-primary"
                    : "text-text-warning-primary"
                }
              >
                <Icon aria-hidden className="mr-1 inline size-4" />
                {account.state}
              </span>
            </header>
            {account.entitled && (
              <p className="text-text-neutral-secondary mt-3 text-sm">
                Monitor only ·{" "}
                {ready ? "Delivery available" : "Waiting for complete coverage"}{" "}
                ·{" "}
                <Link className="underline" href="/alerts/inbox">
                  View alert evidence
                </Link>
              </p>
            )}
            <p className="text-text-neutral-secondary mt-1 text-sm">
              {account.team} · Inventory v{account.revision} ·{" "}
              {stamp(account.refreshed)}
            </p>
            {!ready && (
              <p className="mt-4 text-sm">
                Monitoring is blocked until every required feed and operation
                has current evidence. CloudTrail history alone cannot confirm
                delivery.
              </p>
            )}
            {account.reasons.map((reason) => (
              <p key={reason} className="mt-2 text-sm font-medium">
                {reason}
              </p>
            ))}
            {account.regions.length > 0 && (
              <>
                <h3 className="mt-6 mb-2 font-semibold">Global services</h3>
                <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
                  {account.globals.map((service) => (
                    <li
                      key={service.service}
                      className="border-border-neutral-primary rounded-lg border p-3 text-sm"
                    >
                      <div className="font-medium">
                        {services[service.service] ?? service.service}
                      </div>
                      <div className="text-text-neutral-secondary">
                        {service.regions.length > 1
                          ? service.regions.length + " regions"
                          : service.regions[0]}{" "}
                        · {service.required - service.missing}/
                        {service.required} verified
                      </div>
                    </li>
                  ))}
                </ul>
                <h3 className="mt-6 font-semibold">
                  Enabled regions ({account.regions.length})
                </h3>
                <p className="text-text-neutral-secondary mt-1 mb-3 text-sm">
                  {total - missing} of {total} operation and region pairs
                  verified. Expand a region to see missing evidence.
                </p>
                {account.regions.map((row) => (
                  <details
                    key={row.region}
                    className="group border-border-neutral-primary border-t text-sm"
                  >
                    <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-1 rounded-sm py-3 focus-visible:outline-2 focus-visible:outline-offset-2">
                      <ChevronRight
                        aria-hidden
                        className="size-4 group-open:rotate-90"
                      />
                      <span className="min-w-28 font-medium">{row.region}</span>
                      <span>{row.state}</span>
                      <span className="text-text-neutral-secondary w-full pl-7 sm:ml-auto sm:w-auto">
                        {row.missing.length} missing
                      </span>
                    </summary>
                    <div className="pb-4 pl-2 sm:pl-7">
                      {row.reasons.map((reason) => (
                        <p key={reason} className="mb-1 font-medium">
                          {reason}
                        </p>
                      ))}
                      <p>
                        {row.history
                          ? "Last history lookup " + stamp(row.history)
                          : "No history lookup"}
                        {row.lag !== null
                          ? " · " + Math.ceil(row.lag / 60) + " min behind"
                          : ""}
                      </p>
                      {row.gap && (
                        <p>
                          Unresolved interval from {stamp(row.gap[0])} to{" "}
                          {stamp(row.gap[1])}
                        </p>
                      )}
                      <ul className="mt-2">
                        {row.missing.map((item) => (
                          <li
                            key={item.operation}
                            className="flex flex-col gap-1 py-1.5 sm:flex-row sm:justify-between"
                          >
                            <span className="font-mono text-xs [overflow-wrap:anywhere]">
                              {item.operation}
                            </span>
                            <span className="text-text-neutral-secondary text-xs">
                              {item.reason}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  </details>
                ))}
              </>
            )}
          </section>
        );
      })}
    </div>
  );
}
