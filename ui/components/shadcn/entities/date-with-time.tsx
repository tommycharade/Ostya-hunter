"use client";

import { useSyncExternalStore } from "react";

import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/shadcn/tooltip";
import { formatTimestampInTimeZone, getLocalTimeZone } from "@/lib/date-utils";
import { cn } from "@/lib/utils";

const subscribe = () => () => {};
const getServerTimeZone = () => "UTC";

interface DateWithTimeProps {
  dateTime: string | null; // e.g., "2024-07-17T09:55:14.191475Z"
  showTime?: boolean;
  inline?: boolean;
}

export const DateWithTime = ({
  dateTime,
  showTime = true,
  inline = false,
}: DateWithTimeProps) => {
  // Use the same UTC snapshot until the browser can display its local time.
  const timeZone = useSyncExternalStore(
    subscribe,
    getLocalTimeZone,
    getServerTimeZone,
  );
  const timestamp = formatTimestampInTimeZone(dateTime, timeZone);
  if (!timestamp) return <span>-</span>;

  const { date: formattedDate, time: timeWithZone } = timestamp;
  const fullText =
    showTime && timeWithZone
      ? `${formattedDate} ${timeWithZone}`
      : formattedDate;

  const content = (
    <div
      className={cn(
        "gap-1",
        inline
          ? "inline-flex flex-row items-center overflow-hidden"
          : "flex flex-col",
      )}
    >
      <span
        className={cn(
          "text-text-neutral-primary text-sm whitespace-nowrap",
          inline && "truncate",
        )}
      >
        {formattedDate}
      </span>
      {showTime && timeWithZone && (
        <span
          className={cn(
            "text-text-neutral-tertiary text-xs font-medium whitespace-nowrap",
            inline && "truncate",
          )}
        >
          {timeWithZone}
        </span>
      )}
    </div>
  );

  if (inline) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <div className="min-w-0 overflow-hidden">{content}</div>
        </TooltipTrigger>
        <TooltipContent>{fullText}</TooltipContent>
      </Tooltip>
    );
  }

  return content;
};
