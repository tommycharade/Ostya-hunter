import { Bell } from "lucide-react";
import Link from "next/link";

import { Button } from "@/components/shadcn";

import { getInbox } from "../_actions/inbox";
export async function AlertBell() {
  const result = await getInbox(1, true);
  const count = result?.meta?.pagination?.count ?? result?.data.length ?? 0;
  const label = count ? `Alert inbox, ${count} unread` : "Alert inbox";
  return (
    <Button variant="ghost" size="icon-sm" asChild>
      <Link
        className="relative"
        href="/alerts/inbox"
        aria-label={label}
        title={label}
      >
        <Bell size={20} aria-hidden="true" />
        {count > 0 && (
          <span
            aria-hidden="true"
            className="bg-button-primary absolute top-1 right-1 size-2 rounded-full"
          />
        )}
      </Link>
    </Button>
  );
}
