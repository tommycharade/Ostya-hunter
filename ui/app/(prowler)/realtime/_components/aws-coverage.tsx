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
        const feeds = account.regions.filter((row) => row.feed === true).length;
        const qualified = account.qualification;
        const ready =
          account.state === "Ready" &&
          Boolean(qualified?.release) &&
          qualified?.qualified === total &&
          feeds === account.regions.length &&
          total > 0 &&
          !missing;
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
                {account.state === "Ready" && !ready
                  ? "Degraded"
                  : account.state}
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
                Delivery requires a recent queue probe in every region, coverage
                for all global services and a qualified release. History lookups
                cannot confirm queue delivery.
              </p>
            )}
            {account.reasons.map((reason) => (
              <p key={reason} className="mt-2 text-sm font-medium">
                {reason}
              </p>
            ))}
            {account.regions.length > 0 && (
              <>
                <dl className="border-border-neutral-primary mt-5 grid gap-4 border-y py-4 text-sm sm:grid-cols-2">
                  <div>
                    <dt className="font-semibold">Live delivery</dt>
                    <dd className="mt-1">
                      {feeds} of {account.regions.length} regional feeds
                      verified
                    </dd>
                    <dd className="text-text-neutral-secondary">
                      Queue probes expire after 15 minutes.
                    </dd>
                  </div>
                  <div>
                    <dt className="font-semibold">Release qualification</dt>
                    <dd className="mt-1">
                      {qualified?.qualified ?? 0} of {total} operation and
                      region pairs qualified
                    </dd>
                    <dd className="text-text-neutral-secondary">
                      {qualified?.release
                        ? "Isolated tests · " + qualified.release.slice(0, 12)
                        : "Test evidence unavailable"}
                    </dd>
                  </div>
                </dl>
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
                        · {service.feed ? "Feed verified" : "Feed pending"}
                        {service.missing > 0 && (
                          <span className="block">
                            {service.missing} operations blocked
                          </span>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
                <h3 className="mt-6 font-semibold">
                  Enabled regions ({account.regions.length})
                </h3>
                <p className="text-text-neutral-secondary mt-1 mb-3 text-sm">
                  Expand a region to review delivery, recovery and blocked
                  operations.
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
                        {row.feed ? "Feed verified" : "Feed pending"} ·{" "}
                        {row.missing.length} blocked
                      </span>
                    </summary>
                    <div className="pb-4 pl-2 sm:pl-7">
                      <p className="mb-1">
                        {row.probe_at
                          ? "Last queue probe " + stamp(row.probe_at)
                          : "No confirmed queue probe"}
                      </p>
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
