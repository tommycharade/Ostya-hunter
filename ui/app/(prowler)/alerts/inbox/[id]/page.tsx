import { FileSearch } from "lucide-react";
import Link from "next/link";

import { ContentLayout } from "@/components/shadcn/content-layout";

import { getTimeline, getMatches } from "../../_actions/operations";
import { DetectionTimeline } from "../../_components/detection-timeline";

export const metadata = { title: "Alert evidence" };

interface Props {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ page?: string; from?: string }>;
}
export default async function AlertEvidence({ params, searchParams }: Props) {
  const { id } = await params;
  const page = Number((await searchParams).page ?? 1);
  const origin = Math.max(
    1,
    Number.parseInt((await searchParams).from ?? "1", 10) || 1,
  );
  const timeline = await getTimeline(id);
  if (timeline && timeline.state !== "legacy")
    return (
      <ContentLayout title="Evidence" icon={<FileSearch aria-hidden="true" />}>
        <section className="mx-auto flex w-full max-w-5xl min-w-0 flex-col gap-4">
          <Link
            className="text-text-primary w-fit text-sm underline"
            href={`/alerts/inbox?page=${origin}#notice-${id}`}
          >
            Back to inbox
          </Link>
          <DetectionTimeline data={timeline} id={id} from={origin} />
        </section>
      </ContentLayout>
    );
  const data = timeline ? await getMatches(id, page) : null;
  return (
    <ContentLayout title="Evidence" icon={<FileSearch aria-hidden="true" />}>
      <section className="mx-auto flex w-full max-w-5xl flex-col gap-5">
        <Link
          href="/alerts/inbox"
          className="text-text-primary w-fit text-sm underline"
        >
          Back to inbox
        </Link>
        {!data ? (
          <p role="alert">
            Evidence unavailable. Check your organisation and access, then try
            again.
          </p>
        ) : (
          <>
            <h1 className="text-2xl font-semibold wrap-anywhere">
              {data.title}
            </h1>
            <div className="border-border-neutral-secondary bg-bg-neutral-secondary flex flex-col gap-3 rounded-xl border p-5 text-sm">
              <h2 className="text-lg font-semibold">Original evaluation</h2>
              <p>
                {data.summary.finding_count_total} matching{" "}
                {data.summary.finding_count_total === 1
                  ? "failure"
                  : "failures"}{" "}
                ·{" "}
                {data.event.startsWith("daily/")
                  ? "Digest for " + data.event.slice(6)
                  : "After scan"}{" "}
                · {new Date(data.matched_at).toUTCString()}
              </p>
              {data.archived && <p>Archived rule · history retained</p>}
              {data.snapshot.condition ? (
                <>
                  <p>Unmuted failures matching all of these criteria</p>
                  <dl className="grid gap-2">
                    {Object.entries(data.snapshot.condition.filter).map(
                      ([k, v]) => (
                        <div className="flex flex-wrap gap-x-3" key={k}>
                          <dt className="font-semibold capitalize">
                            {k.replaceAll("_", " ").replace(/\bid\b/g, "ID")}
                          </dt>
                          <dd className="wrap-anywhere">{v.join(", ")}</dd>
                        </div>
                      ),
                    )}
                  </dl>
                </>
              ) : (
                <p>Original filters are unavailable for this earlier alert.</p>
              )}
            </div>
            <h2 className="text-lg font-semibold">Exact matches</h2>
            {data.availability === "legacy" ? (
              <p>
                This notification predates saved match references. Its original
                summary is preserved.
              </p>
            ) : (
              <>
                {data.availability === "incomplete" && (
                  <p role="status">
                    Some evidence has expired or is no longer available.
                  </p>
                )}
                <ul className="border-border-neutral-secondary divide-border-neutral-secondary bg-bg-neutral-secondary divide-y rounded-xl border">
                  {data.matches.map((m) => (
                    <li
                      className="flex flex-wrap items-center justify-between gap-4 p-4"
                      key={m.id}
                    >
                      <div className="flex min-w-0 flex-col gap-1">
                        <strong className="wrap-anywhere">{m.check_id}</strong>
                        <span className="text-text-neutral-secondary text-xs wrap-anywhere">
                          Finding <code>{m.id}</code>
                        </span>
                        <p className="text-text-neutral-secondary text-sm wrap-anywhere">
                          {m.severity} · {m.status}
                          {m.muted ? " · Muted" : ""} ·{" "}
                          {m.regions.join(", ") || "Region unspecified"}
                        </p>
                        <time
                          className="text-text-neutral-secondary text-xs"
                          dateTime={m.observed_at}
                        >
                          Observed {new Date(m.observed_at).toUTCString()}
                        </time>
                      </div>
                      <Link
                        className="text-text-primary text-sm underline"
                        href={`/findings/${m.id}`}
                        aria-label={`View finding ${m.id}`}
                      >
                        View finding
                      </Link>
                    </li>
                  ))}
                </ul>
                {data.pages > 1 && (
                  <nav className="flex gap-4" aria-label="Evidence pages">
                    {page > 1 && (
                      <Link href={`/alerts/inbox/${id}?page=${page - 1}`}>
                        Previous
                      </Link>
                    )}
                    <span>
                      {page} of {data.pages}
                    </span>
                    {page < data.pages && (
                      <Link href={`/alerts/inbox/${id}?page=${page + 1}`}>
                        Next
                      </Link>
                    )}
                  </nav>
                )}
              </>
            )}
          </>
        )}
      </section>
    </ContentLayout>
  );
}
