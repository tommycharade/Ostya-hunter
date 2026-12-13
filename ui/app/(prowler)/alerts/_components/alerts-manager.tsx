"use client";

import { Inbox, Plus } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useState, useTransition } from "react";

import {
  createAlert,
  deleteAlert,
  disableAlert,
  enableAlert,
  updateAlert,
} from "@/app/(prowler)/alerts/_actions";
import {
  ALERT_TRIGGER_KINDS,
  type AlertRule,
} from "@/app/(prowler)/alerts/_types";
import { Button, useToast } from "@/components/shadcn";
import { Modal } from "@/components/shadcn/modal";
import { isCloud } from "@/lib/shared/env";
import type { MetaDataProps, ScanEntity } from "@/types";
import type { ProviderProps } from "@/types/providers";

import { toAlertPayload } from "../_lib/alert-adapter";
import { getAlertMutationError } from "../_lib/alert-errors";
import type {
  AlertFormSubmitResult,
  AlertFormValues,
} from "../_types/alert-form";

import { AlertFormModal } from "./alert-form-modal";
import { AlertsEmptyState } from "./alerts-empty-state";
import { AlertsTable } from "./alerts-table";

interface AlertsManagerProps {
  alerts: AlertRule[];
  meta?: MetaDataProps;
  loadError: string | null;
  providers: ProviderProps[];
  completedScanIds: string[];
  scanDetails: { [key: string]: ScanEntity }[];
  uniqueRegions: string[];
  uniqueServices: string[];
  uniqueResourceTypes: string[];
  uniqueCategories: string[];
  uniqueGroups: string[];
  initialEditingAlert?: AlertRule | null;
}

const ALERTS_FINDINGS_HREF =
  "/findings?filter[muted]=false&filter[status__in]=FAIL";

export const AlertsManager = ({
  alerts,
  meta,
  loadError,
  providers,
  completedScanIds,
  scanDetails,
  uniqueRegions,
  uniqueServices,
  uniqueResourceTypes,
  uniqueCategories,
  uniqueGroups,
  initialEditingAlert = null,
}: AlertsManagerProps) => {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { toast } = useToast();
  const [, startTransition] = useTransition();
  const [modalOpen, setModalOpen] = useState(Boolean(initialEditingAlert));
  const [editingAlert, setEditingRule] = useState<AlertRule | null>(
    initialEditingAlert,
  );
  const [mutatingId, setMutatingId] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<AlertRule | null>(null);

  const refresh = () => startTransition(() => router.refresh());

  const replaceEditParam = (alertId: string | null) => {
    const params = new URLSearchParams(searchParams.toString());
    if (alertId) {
      params.set("edit", alertId);
    } else {
      params.delete("edit");
    }

    const queryString = params.toString();
    router.replace(queryString ? `${pathname}?${queryString}` : pathname, {
      scroll: false,
    });
  };

  const closeModal = (open: boolean) => {
    setModalOpen(open);
    if (!open) {
      setEditingRule(null);
      replaceEditParam(null);
    }
  };

  const submitAlert = async (
    values: AlertFormValues,
  ): Promise<AlertFormSubmitResult> => {
    const payload = toAlertPayload(values);
    if (editingAlert?.attributes.team_id)
      payload.version = editingAlert.attributes.updated_at;
    const result = editingAlert
      ? await updateAlert(editingAlert.id, payload)
      : await createAlert(payload);
    if (result?.error) {
      return {
        ok: false,
        error: getAlertMutationError(result),
      };
    }
    toast({
      title: editingAlert ? "Alert updated" : "Alert created",
      description: result.data.attributes.name,
    });
    refresh();
    return { ok: true, alertId: result.data.id };
  };

  const toggleAlert = async (alert: AlertRule) => {
    setMutatingId(alert.id);
    const result = alert.attributes.enabled
      ? await disableAlert(alert.id, alert.attributes.updated_at)
      : await enableAlert(alert.id, alert.attributes.updated_at);
    setMutatingId(null);
    if (result?.error) {
      toast({
        variant: "destructive",
        title: "Alert update failed",
        description: getAlertMutationError(result),
      });
      return;
    }
    toast({
      title: alert.attributes.enabled ? "Alert disabled" : "Alert enabled",
      description: result.data.attributes.name,
    });
    refresh();
  };

  const confirmDelete = async () => {
    if (!pendingDelete) return;
    setMutatingId(pendingDelete.id);
    const result = await deleteAlert(
      pendingDelete.id,
      pendingDelete.attributes.updated_at,
    );
    setMutatingId(null);
    if (result?.error) {
      toast({
        variant: "destructive",
        title: "Archive failed",
        description: getAlertMutationError(result),
      });
      return;
    }
    setPendingDelete(null);
    refresh();
  };

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 flex-col gap-1">
          <h1 className="text-2xl font-semibold">Alert rules</h1>
          <p className="text-text-neutral-secondary text-sm">
            Monitor unmuted failures after each scan or in a daily digest.
          </p>
          <Link
            className="text-text-primary text-sm underline underline-offset-4"
            href={ALERTS_FINDINGS_HREF}
          >
            Create an alert from Findings
          </Link>
        </div>
        <div className="flex flex-wrap gap-2">
          {!isCloud() && (
            <Button variant="outline" asChild>
              <Link href="/alerts/inbox">
                <Inbox aria-hidden="true" size={16} />
                Inbox
              </Link>
            </Button>
          )}
          <Button
            onClick={() => {
              setEditingRule(null);
              setModalOpen(true);
            }}
          >
            <Plus aria-hidden="true" size={16} />
            Create alert
          </Button>
        </div>
      </div>
      {loadError && (
        <div className="border-destructive/40 bg-destructive/10 text-destructive rounded-md border p-4 text-sm">
          Failed to load alerts: {loadError}
        </div>
      )}

      {alerts.length === 0 && !loadError ? (
        <AlertsEmptyState />
      ) : (
        <AlertsTable
          alerts={alerts}
          meta={meta}
          mutatingId={mutatingId}
          onEdit={(alert) => {
            setEditingRule(alert);
            setModalOpen(true);
            replaceEditParam(alert.id);
          }}
          onToggleEnabled={toggleAlert}
          onDelete={setPendingDelete}
        />
      )}

      <AlertFormModal
        key={editingAlert?.id ?? (modalOpen ? "new" : "closed")}
        defaultName=""
        open={modalOpen}
        defaultFrequency={ALERT_TRIGGER_KINDS.AFTER_SCAN}
        providers={providers}
        completedScanIds={completedScanIds}
        scanDetails={scanDetails}
        uniqueRegions={uniqueRegions}
        uniqueServices={uniqueServices}
        uniqueResourceTypes={uniqueResourceTypes}
        uniqueCategories={uniqueCategories}
        uniqueGroups={uniqueGroups}
        editingAlert={editingAlert}
        onOpenChange={closeModal}
        onSubmit={submitAlert}
      />

      <Modal
        open={Boolean(pendingDelete)}
        onOpenChange={(open) => !open && setPendingDelete(null)}
        title="Archive alert"
        description={
          pendingDelete
            ? `Archive "${pendingDelete.attributes.name}"? Future evaluations will stop. Existing notifications and evidence will remain available.`
            : ""
        }
        size="md"
      >
        <div className="flex justify-end gap-2 pt-4">
          <Button variant="outline" onClick={() => setPendingDelete(null)}>
            Cancel
          </Button>
          <Button
            variant="destructive"
            disabled={mutatingId === pendingDelete?.id}
            onClick={confirmDelete}
          >
            Archive alert
          </Button>
        </div>
      </Modal>
    </div>
  );
};
