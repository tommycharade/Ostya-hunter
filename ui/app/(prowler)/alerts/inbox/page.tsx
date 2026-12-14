import { Bell, Inbox } from "lucide-react";
import Link from "next/link";

import { Button } from "@/components/shadcn";
import { ContentLayout } from "@/components/shadcn/content-layout";

import { getInbox } from "../_actions/inbox";
import { MarkRead } from "../_components/mark-read";

export const metadata = { title: "Alert inbox" };
const statuses: Record<string, string> = {
  queued: "Email queued",
  sending: "Sending email",
  accepted: "Email accepted",
  simulated: "SES test accepted",
  retry: "Email retry pending",
  failed: "Email failed",
  suppressed: "Email suppressed",
  unknown: "Email delivery unconfirmed",
  in_app_only: "In app only",
};
interface Props {
  searchParams: Promise<{ page?: string }>;
}
export default async function InboxPage({ searchParams }: Props) {
  const page = Math.max(
    1,
    Number.parseInt((await searchParams).page ?? "1", 10) || 1,
  );
  const result = await getInbox(page);
  const pages = result?.meta?.pagination?.pages ?? 1;
  return (
    <ContentLayout title="Inbox" icon={<Bell aria-hidden="true" />}>
      <section className="flex flex-col gap-6">
        <header className="flex flex-wrap items-center justify-between gap-4">
          <h1 className="text-2xl font-semibold">Alert inbox</h1>
          <Button asChild variant="outline">
            <Link href="/alerts">Alert rules</Link>
          </Button>
        </header>
        {!result ? (
          <p role="alert">
            Could not load alerts.{" "}
            <Link className="underline" href="/alerts/inbox">
              Try again
            </Link>
          </p>
        ) : result.data.length === 0 ? (
          <div className="border-border-neutral-secondary bg-bg-neutral-secondary flex flex-col items-center gap-2 rounded-xl border px-4 py-12 text-center">
            <Inbox size={32} aria-hidden="true" />
            <h2 className="font-semibold">No notifications yet</h2>
            <p className="text-text-neutral-secondary text-sm">
              When a rule matches a scan you can access, it appears here.
            </p>
          </div>
        ) : (
          <ul className="divide-border-neutral-secondary border-border-neutral-secondary bg-bg-neutral-secondary divide-y rounded-xl border shadow-sm">
            {result.data.map(({ id, attributes: n }) => {
              const count = n.summary.finding_count_total;
              const scan = n.event.startsWith("scan/")
                ? n.event.slice(5)
                : null;
              return (
                <li
                  id={"notice-" + id}
                  key={id}
                  className="flex flex-wrap items-center justify-between gap-4 p-5"
                >
                  <div className="flex min-w-0 flex-col gap-1">
                    <div className="flex flex-wrap items-center gap-2">
                      {!n.read_at && (
                        <span className="text-text-primary text-xs font-semibold">
                          Unread
                        </span>
                      )}
                      <h2 className="font-semibold wrap-anywhere">{n.title}</h2>
                    </div>
                    <p className="text-sm">
                      {count} matching {count === 1 ? "failure" : "failures"} ·{" "}
                      {Object.entries(n.summary.counts_by_severity)
                        .map(([severity, total]) => total + " " + severity)
                        .join(", ")}
                    </p>
                    <p className="text-text-neutral-secondary text-xs">
                      {n.summary.sources
                        ? n.summary.sources.join(" + ") +
                          (n.event.startsWith("digest/")
                            ? " · Daily digest"
                            : " · Immediate")
                        : scan
                          ? "After scan"
                          : "Daily digest for " + n.event.slice(6)}{" "}
                      ·{" "}
                      {new Date(n.inserted_at).toLocaleString("en-GB", {
                        dateStyle: "medium",
                        timeStyle: "short",
                        timeZone: "UTC",
                      })}{" "}
                      UTC · {statuses[n.email_status] ?? "In app only"}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-3">
                    <Link
                      className="text-text-primary focus-visible:ring-button-primary rounded-sm text-sm underline underline-offset-4 focus-visible:ring-2 focus-visible:ring-offset-2"
                      href={
                        n.summary.sources
                          ? `/alerts/inbox/${id}?from=${page}`
                          : `/alerts/inbox/${id}`
                      }
                    >
                      View exact matches
                    </Link>
                    {!n.read_at && <MarkRead id={id} />}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        {pages > 1 && (
          <nav className="flex gap-4" aria-label="Alert pages">
            {page > 1 && (
              <Link href={"/alerts/inbox?page=" + (page - 1)}>Previous</Link>
            )}
            <span>
              {page} of {pages}
            </span>
            {page < pages && (
              <Link href={"/alerts/inbox?page=" + (page + 1)}>Next</Link>
            )}
          </nav>
        )}
      </section>
    </ContentLayout>
  );
}
