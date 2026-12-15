"use client";

import { Network } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { matchingWorkloads } from "@/actions/architecture/workloads";
import { Button } from "@/components/shadcn";
import {
  diagramLink,
  memberships,
  membershipState,
} from "@/lib/architecture/workload-map";

export function WorkloadLink({
  resource,
  focus = resource,
}: {
  resource: string;
  focus?: string;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [options, setOptions] = useState<ReturnType<typeof memberships>>([]);
  const [message, setMessage] = useState("");
  function open() {
    if (options.length) {
      setOptions([]);
      return;
    }
    start(async () => {
      setMessage("");
      const rows = await matchingWorkloads(resource);
      if (!rows) {
        setMessage("Could not check workloads. Try again.");
        return;
      }
      const matches = memberships(rows);
      switch (membershipState(matches.length)) {
        case "unavailable":
          setMessage("No matching workload is available.");
          break;
        case "open":
          router.push(diagramLink(matches[0].id, matches[0].key, focus));
          break;
        case "choose":
          setOptions(matches);
          break;
      }
    });
  }
  return (
    <div className="flex min-w-0 flex-col items-start gap-1 text-sm">
      <Button
        variant="link"
        size="link-sm"
        onClick={open}
        type="button"
        disabled={pending}
        aria-expanded={options.length > 0}
      >
        <Network aria-hidden="true" />
        {pending ? "Checking workloads…" : "View architecture"}
      </Button>
      {message && (
        <span role="status" className="text-text-neutral-secondary">
          {message}
        </span>
      )}
      {options.length > 0 && (
        <nav
          aria-label="Choose a workload"
          className="bg-bg-neutral-primary border-border-neutral-secondary flex w-full flex-col divide-y rounded-lg border"
        >
          {options.map((o) => (
            <Link
              className="hover:bg-bg-neutral-tertiary flex flex-wrap items-center justify-between gap-2 p-3"
              href={diagramLink(o.id, o.key, focus)}
              key={o.key}
              prefetch={false}
            >
              <span>
                {o.name} · {o.title}
              </span>
              <span className="text-text-neutral-secondary text-xs capitalize">
                {o.match}
              </span>
            </Link>
          ))}
        </nav>
      )}
    </div>
  );
}
