// Modified for Ostya-hunter. See NOTICE.
"use client";

import { useRef } from "react";

import type { ScanErrorDetails } from "@/actions/task/task.adapter";
import { Button, Card, CardContent } from "@/components/shadcn";
import { Modal } from "@/components/shadcn/modal";
import { LoadingState } from "@/components/shadcn/spinner/loading-state";

import { ScanErrorDetailsView } from "./scan-error-details-view";

export type ScanErrorDetailsState =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "loaded"; details: ScanErrorDetails };

interface ScanErrorDetailsModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  state: ScanErrorDetailsState;
}

function LoadingView() {
  return <LoadingState label="Loading error details..." />;
}

function ErrorView({ message }: { message: string }) {
  return (
    <Card variant="danger">
      <CardContent>
        <p className="text-text-error-primary text-sm">{message}</p>
      </CardContent>
    </Card>
  );
}

export function ScanErrorDetailsModal({
  open,
  onOpenChange,
  state,
}: ScanErrorDetailsModalProps) {
  const dialogRef = useRef<HTMLDivElement>(null);

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Scan Error Details"
      description="Failure details returned by the scan task."
      size="2xl"
      scrollable
      ref={dialogRef}
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        dialogRef.current?.focus();
      }}
    >
      {state.kind === "loading" && <LoadingView />}
      {state.kind === "error" && <ErrorView message={state.message} />}
      {state.kind === "loaded" && (
        <ScanErrorDetailsView details={state.details} />
      )}

      <div className="flex w-full justify-end gap-4">
        <Button
          type="button"
          variant="ghost"
          size="lg"
          onClick={() => onOpenChange(false)}
        >
          Close
        </Button>
      </div>
    </Modal>
  );
}
