import { Fragment } from "react";

import type { TestResult } from "../_lib/detectors";

export function MatchPreview({
  samples,
  result,
}: {
  samples: string[];
  result: TestResult;
}) {
  return (
    <ol className="divide-border-neutral-secondary min-w-0 divide-y text-sm">
      {result.spans.map((row, index) => {
        // The API uses Unicode code points. JS slices on strings would split emoji.
        const chars = Array.from(samples[index]);
        const count = result.counts[index];
        return (
          <li className="grid min-w-0 gap-1.5 py-3" key={index}>
            <div className="flex flex-wrap items-center justify-between gap-1">
              <span className="text-text-neutral-secondary text-xs">
                Example {index + 1}
              </span>
              <strong className="text-xs">
                {count === 0
                  ? "No match"
                  : count === 1
                    ? "1 match"
                    : count + " matches"}
              </strong>
            </div>
            <code className="min-w-0 text-sm leading-6 [overflow-wrap:anywhere] whitespace-pre-wrap">
              {row.map(([start, end], i) => (
                <Fragment key={start}>
                  {chars.slice(i ? row[i - 1][1] : 0, start).join("")}
                  <mark className="bg-button-primary text-button-primary-foreground inline-block max-w-full rounded-sm align-bottom font-semibold underline underline-offset-2">
                    {chars.slice(start, end).join("")}
                  </mark>
                </Fragment>
              ))}
              {chars.slice(row.length ? row[row.length - 1][1] : 0).join("")}
            </code>
          </li>
        );
      })}
    </ol>
  );
}
