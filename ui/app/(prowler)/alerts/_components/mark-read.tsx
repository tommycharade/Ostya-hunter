"use client";
import { Check } from "lucide-react";
import { useTransition } from "react";

import { Button, useToast } from "@/components/shadcn";

import { markRead } from "../_actions/inbox";

export function MarkRead({ id }: { id: string }) {
  const [pending, startTransition] = useTransition();
  const { toast } = useToast();
  return (
    <Button
      size="sm"
      variant="outline"
      className="focus-visible:ring-button-primary focus-visible:ring-2 focus-visible:ring-offset-2"
      disabled={pending}
      onClick={() =>
        startTransition(async () => {
          if (!(await markRead(id)))
            toast({
              variant: "destructive",
              title: "Could not mark this alert as read. Try again.",
            });
        })
      }
    >
      <Check size={16} aria-hidden="true" />
      {pending ? "Saving…" : "Mark as read"}
    </Button>
  );
}
