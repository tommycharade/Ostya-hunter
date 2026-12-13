"use client";

import { Download, ExternalLink, Wallet } from "lucide-react";
import Link from "next/link";
import { useState, useTransition } from "react";

import { billingAccess } from "@/actions/architecture/billing-access";
import { Button } from "@/components/shadcn/button/button";
import { LIGHTHOUSE_ROUTE } from "@/lib/lighthouse-routes";

const messages = {
  "access-denied":
    "AWS denied the request. Check the account and role, enable Cost Explorer, then retry after IAM changes take effect.",
  "unsafe-trust":
    "The role accepted an incorrect external ID. Restore the trust policy in the downloaded template and verify again.",
  unavailable:
    "Could not verify billing access. Check that Cost Explorer has data for the last complete month and try again.",
  offline:
    "Billing setup is unavailable. Check that this AWS account is connected and Cloud Cost Analyst is configured.",
  stale:
    "This setup has changed. Open billing setup again to get the current settings.",
  forbidden:
    "An administrator with billing and provider permissions must set up access.",
};

type Access = Awaited<ReturnType<typeof billingAccess>>;
type Operation = Parameters<typeof billingAccess>[1];

export function BillingAccess({
  providerId,
  existing = false,
}: {
  providerId: string;
  existing?: boolean;
}) {
  const [result, setResult] = useState<Access | null>(null);
  const [working, startTransition] = useTransition();
  const [confirming, setConfirming] = useState(false);
  const [operation, setOperation] = useState<Operation>();
  const info = result && "state" in result ? result : null;
  const active = info?.state === "enabled";
  const pending = info?.state === "pending";
  const template = info?.template;

  function run(next: Operation) {
    setConfirming(false);
    setOperation(next);
    startTransition(async () => {
      try {
        const response = await billingAccess(
          providerId,
          next,
          next === "verify" || next === "disable" ? info?.setup : undefined,
        );
        setResult(response);
      } catch {
        setResult({ error: "unavailable" });
      }
    });
  }

  return (
    <section
      aria-label="Cloud Cost Analyst"
      className="border-border-neutral-secondary flex min-w-0 flex-col gap-3 rounded-lg border p-4 text-sm"
    >
      <div className="flex flex-wrap items-center gap-2">
        <Wallet aria-hidden="true" className="size-4" />
        <h4 className="font-semibold">Cloud Cost Analyst</h4>
        {!active && (
          <span className="text-text-neutral-secondary text-xs">Optional</span>
        )}
      </div>
      <p className="text-text-neutral-secondary">
        Compare monthly AWS costs in Agents. The separate read-only role can
        read Cost Explorer data visible to this account. Scans work without it.
      </p>
      <div role="status" className="empty:hidden">
        {working
          ? operation === "verify"
            ? "Checking AWS access…"
            : "Updating billing setup…"
          : active
            ? "Billing access verified."
            : info?.state === "managed"
              ? "An administrator manages this billing connection."
              : info?.state === "off"
                ? operation === "disable"
                  ? "Billing access disabled. Delete the billing stack in AWS to remove its role."
                  : "Billing access is off."
                : null}
      </div>
      {result?.error && (
        <p role="alert" className="text-text-error-primary">
          {messages[result.error]}
        </p>
      )}
      {pending && (
        <>
          <ol className="text-text-neutral-secondary list-decimal space-y-1 pl-5">
            <li>Download the template for this account. Keep it private.</li>
            <li>
              In AWS CloudFormation, create or update a stack with the file.
              Review the named IAM role and acknowledge its creation.
            </li>
            <li>
              Once the stack is complete, verify access. AWS may charge for Cost
              Explorer requests.
            </li>
          </ol>
          <div className="flex flex-wrap gap-2">
            {template ? (
              <Button asChild variant="outline" size="sm">
                <a
                  download="ostya-billing.json"
                  href={
                    "data:application/json;charset=utf-8," +
                    encodeURIComponent(JSON.stringify(template, null, 2))
                  }
                >
                  <Download aria-hidden="true" />
                  Download template
                </a>
              </Button>
            ) : (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={working}
                onClick={() => run("prepare")}
              >
                Get template
              </Button>
            )}
            <Button asChild variant="outline" size="sm">
              <a
                href="https://console.aws.amazon.com/cloudformation/home#/stacks/create/template"
                target="_blank"
                rel="noreferrer"
              >
                CloudFormation <ExternalLink aria-hidden="true" />
              </a>
            </Button>
          </div>
        </>
      )}
      {confirming && (
        <p>
          Stop future billing reads and hide reports in Ostya? This leaves the
          AWS role in place.
        </p>
      )}
      {info?.state !== "managed" && (
        <div className="flex flex-wrap gap-2">
          {confirming ? (
            <>
              <Button
                type="button"
                variant="destructive"
                size="sm"
                onClick={() => run("disable")}
              >
                Confirm disable
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setConfirming(false)}
              >
                Cancel
              </Button>
            </>
          ) : active || pending ? (
            <>
              {active && (
                <Button asChild size="sm">
                  <Link href={LIGHTHOUSE_ROUTE.AGENTS}>Open Agents</Link>
                </Button>
              )}
              <Button
                type="button"
                variant={active ? "outline" : "default"}
                size="sm"
                disabled={working}
                onClick={() => run("verify")}
              >
                {active ? "Recheck access" : "Verify access"}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={working}
                onClick={() => setConfirming(true)}
              >
                {active ? "Disable access" : "Cancel setup"}
              </Button>
            </>
          ) : existing && !info ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={working}
              onClick={() => run("status")}
            >
              Check billing access
            </Button>
          ) : (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={working}
              onClick={() => run("prepare")}
            >
              Set up billing access
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
