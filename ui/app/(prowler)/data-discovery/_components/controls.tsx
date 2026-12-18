import { useState } from "react";

import { change, evidence } from "@/app/(prowler)/data-discovery/_actions";
import {
  active,
  date,
  entity,
  countLabel,
  readable,
} from "@/app/(prowler)/data-discovery/_lib/assessment";
import type { Run, Source } from "@/app/(prowler)/data-discovery/_lib/schema";
import {
  Button,
  Field,
  FieldLabel,
  Input,
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/shadcn";
import { Checkbox } from "@/components/shadcn/checkbox/checkbox";

import type { Detector } from "../_lib/detectors";

import type { Finding } from "./overview";

export type Submit = (...args: Parameters<typeof change>) => void;
export function Choice({
  id,
  label,
  options,
  value,
  onChange,
  name,
  initial,
}: {
  id?: string;
  label: string;
  options: string[][];
  value?: string;
  onChange?: (v: string) => void;
  name?: string;
  initial?: string;
}) {
  return (
    <Select
      name={name}
      value={value}
      defaultValue={initial}
      onValueChange={onChange}
    >
      <SelectTrigger
        id={id}
        size="sm"
        iconSize="sm"
        aria-label={label}
        className="w-full min-w-0"
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectGroup>
          {options.map(([v, t]) => (
            <SelectItem key={v} value={v}>
              {t}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  );
}

export function ScanForm({
  rows,
  detectors = [],
  submit,
  busy,
  requestKey,
  recheck = false,
  connect,
}: {
  rows: Source[];
  detectors?: Detector[] | null;
  submit: Submit;
  busy: boolean;
  requestKey: string;
  recheck?: boolean;
  connect: boolean;
}) {
  const [id, setId] = useState(rows[0]?.id);
  const [chosen, choose] = useState<string[]>([]);
  const staleSelection = chosen.some(
    (key) => !detectors?.some((item) => item.id === key),
  );
  const [confirmed, confirm] = useState("");
  const [frequency, setFrequency] = useState("0");
  const [limits, setLimits] = useState<Record<string, number>>({
    units: 100,
    bytes: 64,
    seconds: 300,
  });
  const runs = frequency === "1" ? 24 : 1;
  const source = rows.find((r) => r.id === id);
  if (!source)
    return (
      <p className="text-sm">
        No approved source is available. An administrator must register a
        dedicated content role and an inventory resource first.
      </p>
    );
  const { scope, validated, overview } = source.attributes;
  const check = !validated || recheck;
  const recurring = !!scope.setup && frequency !== "0";
  const reference = overview.schedule?.id ?? null;
  const consentId = [id, scope.runtime, reference, frequency, ...chosen].join(
    "/",
  );
  const canSchedule = connect && scope.timer === true;
  const ready =
    !scope.setup ||
    (scope.setup === "approved" &&
      scope.runtime_state === "ready" &&
      !!scope.runtime &&
      scope.handoff !== "required");
  const needsConsent = !!scope.setup && confirmed !== scope.runtime;
  const logs = scope.kind === "logs";
  const postgres = scope.kind === "supabase";
  const running = active(overview.runs[0]?.state);
  return (
    <form
      className="flex min-w-0 flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        const data = Object.fromEntries(new FormData(e.currentTarget));
        if (busy || running || !ready) return;
        if (check) {
          if (!connect || needsConsent) return;
          submit(id, "validate", {
            key: requestKey,
            ...(scope.setup && { runtime: scope.runtime, confirm_probe: true }),
          });
          return;
        }
        if (staleSelection) return;
        if (data.until) data.until = new Date(String(data.until)).toISOString();
        else delete data.until;
        if (recurring && (!canSchedule || confirmed !== consentId)) return;
        submit(id, recurring ? "schedule" : "run", {
          ...(recurring && {
            runtime: scope.runtime,
            previous: reference,
            confirm_schedule: true,
          }),
          ...data,
          ...(chosen.length ? { detectors: chosen } : {}),
          hours: data.hours ?? 1,
          bytes: Number(data.bytes) * 1048576,
          key: requestKey,
        });
      }}
    >
      <Field>
        <FieldLabel>Approved source</FieldLabel>
        <Choice
          label="Approved source"
          value={id}
          onChange={(value) => {
            confirm("");
            choose([]);
            setFrequency("0");
            setLimits({
              units: 100,
              bytes:
                rows.find((r) => r.id === value)?.attributes.scope.kind ===
                "supabase"
                  ? 16
                  : 64,
              seconds: 300,
            });
            setId(value);
          }}
          options={rows.map((r) => [
            r.id,
            r.attributes.scope.name +
              " · " +
              (r.attributes.scope.kind === "supabase"
                ? r.attributes.scope.selection
                : r.attributes.scope.label),
          ])}
        />
      </Field>
      <div className="bg-bg-neutral-tertiary flex flex-col gap-1 rounded-lg p-3 text-sm [overflow-wrap:anywhere]">
        <strong>
          {postgres
            ? "Supabase Postgres"
            : logs
              ? "CloudWatch Logs"
              : "Amazon S3"}{" "}
          · {scope.account}{" "}
          {!postgres && (
            <span className="whitespace-nowrap">· {scope.region}</span>
          )}
        </strong>
        {postgres ? (
          <p>
            Read-only scan of {scope.name} · {scope.selection}. Only column
            counts and data categories leave the scanner. Row policies may limit
            coverage.
          </p>
        ) : (
          <>
            <p>
              {logs
                ? "Read masked events with FilterLogEvents."
                : scope.selection +
                  " objects. List and read access required, plus decrypt access for KMS."}
            </p>
            <p>
              Content is processed transiently in platform account{" "}
              {scope.processing} in {scope.region}. Matches are stored without
              values.
            </p>
          </>
        )}
      </div>
      {running ? (
        <p role="status">A job is active. Check Scan history.</p>
      ) : !ready ? (
        <p role="status">
          Access checks are unavailable. Refresh Sources to check the runtime.
        </p>
      ) : check ? (
        <>
          {scope.setup && connect ? (
            <>
              <p className="text-sm">
                Hunter checks role trust and account identity first. It discards
                the sample and records the result.
              </p>
              <label className="flex items-start gap-2 text-sm">
                <Checkbox
                  checked={!needsConsent}
                  disabled={busy}
                  onCheckedChange={(v) =>
                    confirm(v === true ? (scope.runtime ?? "") : "")
                  }
                />
                {logs
                  ? "I authorise one request for up to one masked event from the last hour."
                  : "I authorise a read of up to one byte from one object in the approved scope."}
              </label>
            </>
          ) : (
            <p className="text-sm">
              {postgres
                ? "Validation checks the reader’s column access without retrieving rows."
                : "Validation reads a bounded sample from the approved scope."}
            </p>
          )}
          {connect ? (
            <Button disabled={busy || needsConsent}>Validate access</Button>
          ) : (
            <p>Ask a provider administrator to validate access.</p>
          )}
        </>
      ) : (
        <>
          {detectors === null && (
            <p role="alert" className="text-sm">
              Custom detectors unavailable. Only built-in checks can run.
            </p>
          )}
          {!!detectors?.length && (
            <fieldset className="grid min-w-0 gap-2">
              <legend className="mb-1 text-sm font-semibold">
                Custom detectors
              </legend>
              <p className="text-text-neutral-secondary text-xs">
                Add up to eight versions alongside the built-in checks. The
                policy applies to all selected identifiers.
              </p>
              {detectors.map((item) => (
                <label
                  key={item.id}
                  className="flex min-w-0 items-center gap-2 text-sm"
                >
                  <Checkbox
                    checked={chosen.includes(item.id)}
                    disabled={
                      busy || (!chosen.includes(item.id) && chosen.length >= 8)
                    }
                    onCheckedChange={(v) => {
                      confirm("");
                      choose((ids) =>
                        v === true
                          ? [...ids, item.id]
                          : ids.filter((id) => id !== item.id),
                      );
                    }}
                  />
                  <span className="[overflow-wrap:anywhere]">
                    {item.name} · v{item.revision} · {item.classification}
                  </span>
                </label>
              ))}
            </fieldset>
          )}
          {staleSelection && (
            <p role="alert">
              A detector changed. Close this form and choose the current
              version.
            </p>
          )}
          <Field>
            <FieldLabel>Policy for detected identifiers</FieldLabel>
            <Choice
              name="rule"
              onChange={() => confirm("")}
              label="Policy"
              initial="clarify"
              options={[
                ["clarify", "Require clarification"],
                ["prohibit", "Prohibit in this scope"],
                ["expected", "Expected in this scope"],
              ]}
            />
          </Field>
          <div className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2">
            <Field>
              <FieldLabel>Inspection</FieldLabel>
              <Choice
                key={id}
                name="mode"
                onChange={() => confirm("")}
                label="Inspection"
                initial="full"
                options={
                  postgres
                    ? [["full", "Full within limits"]]
                    : [
                        ["full", "Full within limits"],
                        ["sample", "Sample about 25%"],
                      ]
                }
              />
            </Field>
            <Field>
              <FieldLabel>Schedule (UTC)</FieldLabel>
              <Choice
                name="frequency"
                label="Schedule"
                value={frequency}
                onChange={(value) => {
                  confirm("");
                  setFrequency(value);
                }}
                options={
                  !postgres && connect && (!scope.setup || canSchedule)
                    ? [
                        ["0", "Once"],
                        ["1", "Hourly"],
                        ["24", "Daily at midnight"],
                      ]
                    : [["0", "Once"]]
                }
              />
            </Field>
            {[
              [
                postgres ? "Row limit" : logs ? "Event limit" : "Object limit",
                "units",
                100,
                1,
                1000,
              ],
              ["Read budget (MiB)", "bytes", 64, 1, postgres ? 16 : 1024],
              ["Runtime (seconds)", "seconds", 300, 120, 1200],
              ...(logs ? [["Previous hours", "hours", 1, 1, 24]] : []),
            ].map(([title, key, initial, min, max]) => (
              <Field key={key}>
                <FieldLabel htmlFor={String(key)}>{title}</FieldLabel>
                <Input
                  key={id}
                  id={String(key)}
                  name={String(key)}
                  type="number"
                  required
                  defaultValue={Math.min(
                    Number(max),
                    Number(limits[String(key)] ?? initial),
                  )}
                  onChange={(event) => {
                    confirm("");
                    const value = Number(event.target.value);
                    setLimits((old) => ({ ...old, [String(key)]: value }));
                  }}
                  min={min}
                  max={max}
                />
              </Field>
            ))}
          </div>
          {logs && frequency === "0" && (
            <Field>
              <FieldLabel htmlFor="until">
                Window end in local time (defaults to now)
              </FieldLabel>
              <Input id="until" name="until" type="datetime-local" />
            </Field>
          )}
          <p className="text-text-neutral-tertiary text-xs">
            UK English pilot · Experimental detectors
            {logs || postgres ? "." : " · 2 MiB per object."}
            {postgres
              ? " One-off scan of rows visible to this reader."
              : scope.setup
                ? recurring
                  ? " The limits above apply to each run."
                  : " This scan leaves saved schedules unchanged."
                : " This saves the policy and replaces any existing schedule for this scope."}
          </p>
          {recurring && (
            <div className="bg-bg-neutral-secondary flex flex-col gap-2 rounded-md p-3 text-sm">
              <p>
                {frequency === "1"
                  ? "Every hour on the hour, up to 24 runs per day."
                  : "Once a day at 00:00 UTC."}{" "}
                Saving does not start a scan.
              </p>
              <p>
                Daily maximum · {(runs * limits.units).toLocaleString("en-GB")}{" "}
                {logs ? "events" : "objects"} ·{" "}
                {(runs * limits.bytes).toLocaleString("en-GB")} MiB ·{" "}
                {(runs * limits.seconds).toLocaleString("en-GB")} seconds. All
                scans share the organisation’s rolling 24-hour budget.
              </p>
              {logs && (limits.hours ?? 1) !== Number(frequency) && (
                <p role="status">
                  {(limits.hours ?? 1) < Number(frequency)
                    ? "This window leaves gaps between runs. Choose 24 previous hours for a full day."
                    : "These windows overlap. Some events may be inspected more than once."}
                </p>
              )}
              <label className="flex items-start gap-2">
                <Checkbox
                  disabled={busy}
                  checked={confirmed === consentId}
                  onCheckedChange={(v) => confirm(v === true ? consentId : "")}
                />
                {reference
                  ? "I approve replacing the saved schedule with this recurring policy."
                  : "I approve recurring scans with these limits."}
              </label>
            </div>
          )}
          <Button
            disabled={
              busy || (recurring && (!canSchedule || confirmed !== consentId))
            }
          >
            {recurring
              ? reference
                ? "Replace schedule"
                : "Save schedule"
              : "Start scan"}
          </Button>
        </>
      )}
    </form>
  );
}

export function ReviewForm({
  finding,
  submit,
  busy,
}: {
  finding: Finding;
  submit: Submit;
  busy: boolean;
}) {
  const [action, setAction] = useState("INVESTIGATING");
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        submit(
          finding.source.id,
          "review",
          { action, ...Object.fromEntries(new FormData(e.currentTarget)) },
          finding.issue.id,
        );
      }}
    >
      <Field>
        <FieldLabel>Review decision</FieldLabel>
        <Choice
          label="Review decision"
          value={action}
          onChange={setAction}
          options={[
            ["INVESTIGATING", "Investigating"],
            ["ASSIGN", "Assign owner"],
            ["EXCEPTION", "Accept exception"],
            ["FALSE_POSITIVE", "False positive"],
            ["OPEN", "Reopen"],
          ]}
        />
      </Field>
      {action === "ASSIGN" && (
        <Field>
          <FieldLabel htmlFor="owner">Team or owner</FieldLabel>
          <Input id="owner" name="owner" maxLength={160} required />
        </Field>
      )}
      {["EXCEPTION", "FALSE_POSITIVE"].includes(action) && (
        <Field>
          <FieldLabel htmlFor="days">Expires in days</FieldLabel>
          <Input
            id="days"
            name="days"
            required
            type="number"
            min={1}
            max={365}
            defaultValue={30}
          />
        </Field>
      )}
      <Field>
        <FieldLabel htmlFor="reason">
          Reason, excluding source values
        </FieldLabel>
        <Input
          id="reason"
          autoComplete="off"
          name="reason"
          minLength={3}
          maxLength={300}
          required
        />
      </Field>
      <Button disabled={busy}>Save review</Button>
    </form>
  );
}

export function Locations({ source, run }: { source: Source; run: Run }) {
  const [result, setResult] = useState<Awaited<ReturnType<typeof evidence>>>();
  const [busy, setBusy] = useState(false);
  const [page, setPage] = useState(0);
  async function load(n: number) {
    setBusy(true);
    setResult(await evidence(source.id, run.id, n));
    setPage(n);
    setBusy(false);
  }
  return (
    <div className="flex flex-col gap-3 text-sm">
      {result === null && (
        <p role="alert">Evidence unavailable. Check your scan permissions.</p>
      )}
      {result?.rows.map(({ id, attributes: { result: r, inserted_at } }) => (
        <details
          key={id}
          className="border-border-neutral-secondary rounded-lg border p-3"
        >
          <summary className="cursor-pointer">
            {readable(r.outcome)} ·{" "}
            {countLabel(r.hits.length, "match", "matches")} ·{" "}
            {r.locator.slice(0, 12)}
          </summary>
          <p className="mt-2">
            {date(inserted_at)} · {countLabel(r.bytes, "byte")}
          </p>
          <p>Location {r.locator}</p>
          <p>Version {r.version}</p>
          {r.hits.map((h, i) => (
            <p key={i}>
              {entity(h.entity, run.detector_labels)} · path{" "}
              {h.position.join(".")} · offset {h.offset} · score {h.score}
            </p>
          ))}
        </details>
      ))}
      {result?.rows.length === 0 && <p>No committed units.</p>}
      <div className="flex gap-2">
        {page > 1 && (
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => load(page - 1)}
          >
            Previous
          </Button>
        )}
        {(!result || result.next) && (
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => load(result ? page + 1 : 1)}
          >
            {busy ? "Loading…" : result ? "Next" : "Inspect locations"}
          </Button>
        )}
      </div>
    </div>
  );
}
