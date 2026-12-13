"use client";

import { Database, Logs, Search } from "lucide-react";
import Link from "next/link";
import { useState, useTransition } from "react";

import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Field,
  FieldLabel,
  Input,
} from "@/components/shadcn";
import { Checkbox } from "@/components/shadcn/checkbox/checkbox";

import type {
  Candidate,
  ChoiceOfScope,
  InventoryPage,
  Review,
  SetupActions,
} from "../_lib/setup";

import { Choice } from "./controls";

interface Props {
  api: SetupActions;
  done: () => void;
}

function focusStep(node: HTMLHeadingElement | null) {
  node?.focus();
}

function ResourceLabel({ item }: { item: Candidate }) {
  const { name, account, region, kind } = item.attributes;
  const Icon = kind === "s3" ? Database : Logs;
  return (
    <span className="flex min-w-0 items-start gap-3 text-left">
      <Icon
        className="text-text-neutral-secondary mt-1 size-4 shrink-0"
        aria-hidden
      />
      <span className="flex min-w-0 flex-col gap-1 whitespace-normal">
        <span className="font-semibold wrap-anywhere">{name}</span>
        <span className="text-text-neutral-secondary text-xs font-normal">
          {kind === "s3" ? "Amazon S3" : "CloudWatch Logs"} · {account} ·{" "}
          {region}
        </span>
      </span>
    </span>
  );
}

function Permissions({
  review,
  fields,
}: {
  review: Review;
  fields: ChoiceOfScope;
}) {
  const { mode, selector, version, kms } = fields;
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <dl className="grid gap-3 sm:grid-cols-2">
        <div>
          <dt className="font-semibold">Read access</dt>
          <dd>
            {mode === "logs"
              ? "Filter events in this group. Masked values stay masked."
              : mode === "version"
                ? "One object version only"
                : "List this folder and read its objects and versions"}
          </dd>
          {selector && <dd className="font-mono break-all">{selector}</dd>}
          {version && <dd className="break-all">Version {version}</dd>}
          {kms && <dd className="break-all">Decrypt through S3 using {kms}</dd>}
        </div>
        <div>
          <dt className="font-semibold">Processing and retention</dt>
          <dd>
            {review.processing} · {review.region}
          </dd>
          <dd>
            {review.retention
              ? "Evidence retention policy of " + review.retention + " days"
              : "No automatic evidence expiry"}
            {review.hold ? " · Retention hold in effect" : ""}
          </dd>
        </div>
      </dl>
      <details className="min-w-0">
        <summary className="cursor-pointer font-medium focus-visible:outline-2">
          Review CloudFormation template
        </summary>
        <pre
          tabIndex={0}
          className="bg-bg-neutral-secondary mt-2 max-h-60 overflow-auto rounded-md p-3 text-xs break-all whitespace-pre-wrap"
        >
          {review.template}
        </pre>
      </details>
      <p className="text-text-neutral-secondary">
        Review expires{" "}
        {new Date(review.expires).toLocaleString("en-GB", { timeZone: "UTC" })}{" "}
        UTC. Approval saves the scope in Hunter. AWS setup and verification are
        still required before any reads.
      </p>
    </div>
  );
}

export function Setup({ api, done }: Props) {
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState<InventoryPage | null>(null);
  const [page, setPage] = useState(1);
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [item, setItem] = useState<Candidate>();
  const [mode, setMode] = useState<ChoiceOfScope["mode"]>("prefix");
  const [proposal, setProposal] = useState<{
    fields: ChoiceOfScope;
    review: Review;
  }>();
  const [draft, setDraft] = useState<ChoiceOfScope>();
  const [consent, setConsent] = useState(false);
  const [error, setError] = useState("");
  const [pending, start] = useTransition();

  function clearReview() {
    setConsent(false);
    setError("");
    setProposal(undefined);
  }
  function reset() {
    clearReview();
    setOpen(false);
    setItem(undefined);
    setDraft(undefined);
    setResult(null);
    setSearch("");
    setQuery("");
    setPage(1);
  }
  function load(q: string, n: number) {
    setOpen(true);
    setError("");
    setResult(null);
    setPage(n);
    setQuery(q);
    start(async () => {
      const items = await api.list(q, n);
      if (!items)
        setError(
          "Inventory unavailable. Check your organisation access and try again.",
        );
      setResult(items);
    });
  }
  function choose(candidate: Candidate) {
    setItem(candidate);
    setDraft(undefined);
    setMode(candidate.attributes.kind === "logs" ? "logs" : "prefix");
    clearReview();
  }
  function prepare(data: FormData, selected: Candidate) {
    const fields = {
      asset: selected.id,
      mode,
      selector: String(data.get("selector") ?? ""),
      version: String(data.get("version") ?? ""),
      kms: String(data.get("kms") ?? ""),
    };
    clearReview();
    setDraft(fields);
    start(async () => {
      const review = await api.prepare(fields);
      const expected = selected.attributes;
      if (
        !review ||
        review.account !== expected.account ||
        review.name !== expected.name ||
        review.region !== expected.region
      ) {
        setError(
          "Could not prepare this scope. Check inventory, the selector and existing approvals.",
        );
        return;
      }
      setProposal({ review, fields });
    });
  }
  function save(review: Review) {
    setError("");
    start(async () => {
      if (
        !(await api.approve({
          ticket: review.ticket,
          digest: review.digest,
          consent: true,
        }))
      ) {
        setConsent(false);
        setError(
          "Approval could not be confirmed. Refresh Sources before retrying or review the scope again.",
        );
        return;
      }
      reset();
      done();
    });
  }

  if (!open)
    return (
      <div className="flex flex-wrap items-center gap-3">
        <Button onClick={() => load("", 1)}>Choose source</Button>
        <Link
          href="/providers"
          className="text-sm underline underline-offset-4"
        >
          Connect an AWS account
        </Link>
      </div>
    );

  return (
    <section
      aria-label="Source setup"
      aria-busy={pending}
      className="border-border-neutral-secondary flex min-w-0 flex-col gap-4 rounded-lg border p-4 text-sm sm:p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2
          key={proposal ? "review" : item ? "scope" : "inventory"}
          tabIndex={-1}
          ref={focusStep}
          className="font-semibold focus-visible:outline-2"
          aria-live="polite"
        >
          {proposal
            ? "Review access"
            : item
              ? "Define read access"
              : "AWS inventory"}
        </h2>
        <Button variant="outline" size="sm" disabled={pending} onClick={reset}>
          Cancel setup
        </Button>
      </div>
      {error && (
        <Alert variant="error" role="alert">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {!item ? (
        <>
          <p className="text-text-neutral-secondary">
            Choose a bucket or log group from Hunter’s latest inventory.
            Refreshing reloads saved inventory without reading objects or log
            messages.
          </p>
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              load(search.trim(), 1);
            }}
          >
            <Field className="min-w-0 flex-1 basis-56">
              <FieldLabel htmlFor="inventory-query">
                Resource, account or region
              </FieldLabel>
              <Input
                type="search"
                name="inventory"
                autoComplete="off"
                spellCheck={false}
                maxLength={100}
                id="inventory-query"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                disabled={pending}
              />
            </Field>
            <Button variant="outline" disabled={pending}>
              <Search aria-hidden />
              Search
            </Button>
          </form>
          {pending && <p role="status">Loading inventory…</p>}
          {result?.data.length === 0 && (
            <p role="status">
              {query
                ? "No matching resources."
                : "No inventory yet. Connect an AWS account and refresh after the next Hunter scan."}
            </p>
          )}
          {result && result.data.length > 0 && (
            <ul className="divide-border-neutral-secondary divide-y">
              {result.data.map((candidate) => (
                <li
                  key={candidate.id}
                  className="flex flex-wrap items-center justify-between gap-2 py-2"
                >
                  <Button
                    variant="outline"
                    className="h-auto min-w-0 flex-1 basis-60 justify-start px-3 py-3"
                    disabled={!!candidate.attributes.reason || pending}
                    onClick={() => choose(candidate)}
                  >
                    <ResourceLabel item={candidate} />
                  </Button>
                  {candidate.attributes.reason ? (
                    <span className="text-text-neutral-secondary">
                      {candidate.attributes.reason}
                    </span>
                  ) : candidate.attributes.registered ? (
                    <Badge>Previously registered</Badge>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          <div className="flex flex-wrap items-center gap-3">
            <Button
              variant="outline"
              size="sm"
              disabled={pending}
              onClick={() => load(search.trim(), 1)}
            >
              Refresh inventory
            </Button>
            <Link href="/providers" className="underline underline-offset-4">
              Manage accounts
            </Link>
            {(page > 1 || result?.meta.next) && (
              <>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={pending || page === 1}
                  onClick={() => load(query, page - 1)}
                >
                  Previous
                </Button>
                <span>Page {page}</span>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={pending || !result?.meta.next}
                  onClick={() => load(query, page + 1)}
                >
                  Next
                </Button>
              </>
            )}
          </div>
        </>
      ) : (
        <>
          <ResourceLabel item={item} />
          {!proposal ? (
            <form
              className="flex min-w-0 flex-col gap-4"
              onSubmit={(e) => {
                e.preventDefault();
                prepare(new FormData(e.currentTarget), item);
              }}
            >
              {mode === "logs" ? (
                <p>
                  Access covers this log group only. Each scan will also require
                  a time window.
                </p>
              ) : (
                <fieldset
                  disabled={pending}
                  className="grid min-w-0 gap-4 sm:grid-cols-2"
                >
                  <Field>
                    <FieldLabel htmlFor="scope-mode">Scope</FieldLabel>
                    <Choice
                      id="scope-mode"
                      label="Scope"
                      value={mode}
                      onChange={(v) =>
                        setMode(v === "version" ? "version" : "prefix")
                      }
                      options={[
                        ["prefix", "Folder prefix"],
                        ["version", "Exact object version"],
                      ]}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor="selector">
                      {mode === "version" ? "Object key" : "Folder prefix"}
                    </FieldLabel>
                    <Input
                      key={mode}
                      id="selector"
                      name="selector"
                      defaultValue={draft?.mode === mode ? draft.selector : ""}
                      autoComplete="off"
                      spellCheck={false}
                      required
                      maxLength={1024}
                      placeholder={
                        mode === "prefix" ? "invoices/" : "invoices/test.csv"
                      }
                    />
                  </Field>
                  {mode === "version" && (
                    <Field>
                      <FieldLabel htmlFor="version">Version ID</FieldLabel>
                      <Input
                        name="version"
                        defaultValue={draft?.version}
                        id="version"
                        spellCheck={false}
                        autoComplete="off"
                        required
                        maxLength={256}
                      />
                    </Field>
                  )}
                  <Field>
                    <FieldLabel htmlFor="kms">
                      KMS key ARN (optional)
                    </FieldLabel>
                    <Input
                      name="kms"
                      defaultValue={draft?.kms}
                      id="kms"
                      spellCheck={false}
                      autoComplete="off"
                      maxLength={160}
                    />
                  </Field>
                  <p className="text-text-neutral-secondary self-center">
                    {mode === "prefix"
                      ? "End the folder path with a slash (/)."
                      : "Use the full key and a specific version."}{" "}
                    Avoid wildcards and leading slashes. Keep personal data out
                    of names.
                  </p>
                </fieldset>
              )}
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="outline"
                  disabled={pending}
                  onClick={() => {
                    clearReview();
                    setItem(undefined);
                  }}
                >
                  Back
                </Button>
                <Button disabled={pending}>
                  {pending ? "Preparing…" : "Review access"}
                </Button>
              </div>
            </form>
          ) : (
            <>
              <Permissions review={proposal.review} fields={proposal.fields} />
              <label className="flex items-start gap-2">
                <Checkbox
                  checked={consent}
                  disabled={pending}
                  onCheckedChange={(v) => setConsent(v === true)}
                />
                I approve this scope and its processing and retention terms.
              </label>
              <div className="flex flex-wrap gap-2">
                <Button
                  variant="outline"
                  disabled={pending}
                  onClick={clearReview}
                >
                  Edit scope
                </Button>
                <Button
                  disabled={!consent || pending}
                  onClick={() => save(proposal.review)}
                >
                  {pending ? "Saving…" : "Approve scope"}
                </Button>
              </div>
            </>
          )}
        </>
      )}
    </section>
  );
}

export function Disconnect({ api, source, done }: Props & { source: string }) {
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState(false);
  const [pending, start] = useTransition();
  if (!confirm)
    return (
      <Button size="sm" variant="outline" onClick={() => setConfirm(true)}>
        Disconnect
      </Button>
    );
  return (
    <div className="flex max-w-sm flex-col gap-2 text-sm">
      <p>
        Stop scans and disable this approval? AWS role removal must be confirmed
        separately.
      </p>
      {error && (
        <p role="alert">
          Could not confirm disconnection. Refresh and try again.
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={pending}
          onClick={() => {
            setConfirm(false);
            setError(false);
          }}
        >
          Keep source
        </Button>
        <Button
          size="sm"
          variant="destructive"
          disabled={pending}
          onClick={() =>
            start(async () => {
              if (await api.disconnect(source)) {
                setConfirm(false);
                done();
              } else setError(true);
            })
          }
        >
          Confirm disconnect
        </Button>
      </div>
    </div>
  );
}

export function SavedApproval({
  api,
  source,
}: {
  api: SetupActions;
  source: string;
}) {
  const [saved, setSaved] = useState<{
    digest: string;
    template: string;
  } | null>();
  const [pending, start] = useTransition();
  return (
    <div className="flex min-w-0 flex-col items-start gap-2">
      <Button
        size="sm"
        variant="outline"
        disabled={pending}
        onClick={() => {
          if (saved) {
            setSaved(undefined);
            return;
          }
          start(async () => setSaved(await api.revisit(source)));
        }}
      >
        {pending ? "Loading…" : saved ? "Hide approval" : "View approval"}
      </Button>
      {saved === null && (
        <p role="alert">
          Approval unavailable. Refresh Sources to check its status.
        </p>
      )}
      {saved && (
        <>
          <p className="break-all">
            Approved template · SHA-256 decision digest {saved.digest}
          </p>
          <pre
            tabIndex={0}
            className="bg-bg-neutral-secondary max-h-72 w-full overflow-auto rounded-md p-3 text-xs break-all whitespace-pre-wrap"
          >
            {saved.template}
          </pre>
        </>
      )}
    </div>
  );
}
