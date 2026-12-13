"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";

import {
  Button,
  Checkbox,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/shadcn";

import { recoverRule, transferRule } from "../_actions/operations";
import type { Health } from "../_types/operations";

const dateInput = (value: string, offset: number) =>
  new Date(Date.parse(value) + offset).toISOString().slice(0, 16);

export function RuleOperations({ id, rule }: { id: string; rule: Health }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [selectedTeam, setTeam] = useState(rule.team_id ?? "");
  const [selectedBackup, setBackup] = useState(rule.backup_id ?? "");
  const [scope, setScope] = useState(rule.provider_scope);
  // Membership can change independently of the alert version.
  const team = rule.teams.some((t) => t.id === selectedTeam)
    ? selectedTeam
    : "";
  const backup = rule.backups.some((b) => b.id === selectedBackup)
    ? selectedBackup
    : "";
  const allowedProviders = new Set(rule.providers.map((p) => p.id));
  const scopeValid =
    scope.length > 0 && scope.every((id) => allowedProviders.has(id));
  const first = rule.missing[0]?.at;
  const [start, setStart] = useState(first ? dateInput(first, 0) : "");
  const [end, setEnd] = useState(first ? dateInput(first, 60000) : "");

  async function perform(
    operation: () => Promise<{ error?: string; message?: string }>,
  ) {
    setPending(true);
    setError("");
    setMessage("");
    try {
      const result = await operation();
      if (result.error) setError(result.error);
      else {
        setMessage(result.message ?? "Saved");
        router.refresh();
      }
    } catch {
      setError("Unable to confirm the update. Refresh before retrying.");
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <section className="border-border-neutral-secondary bg-bg-neutral-secondary flex flex-col gap-3 rounded-xl border p-5">
        <h2 className="text-lg font-semibold">
          Missed evaluations · {rule.missing_count}
        </h2>
        <p className="text-text-neutral-secondary text-sm">
          Scans catch up automatically for 48 hours. This list covers the last
          30 days of eligible work outside automatic processing.
        </p>
        {rule.missing_count > 0 && (
          <>
            <ul className="max-h-48 overflow-auto text-sm">
              {rule.missing.map((m) => (
                <li className="py-1 wrap-anywhere" key={m.event}>
                  {m.event.startsWith("daily/") ? "Digest" : "Scan"} ·{" "}
                  {new Date(m.at).toUTCString()}
                </li>
              ))}
            </ul>
            <p className="text-sm">
              Recover a window of up to seven days. The end time is excluded.
              This can create new notifications for eligible recipients.
            </p>
            <form
              className="flex flex-wrap items-end gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                if (!start || !end || start >= end) {
                  setError("Choose an end after the start.");
                  return;
                }
                void perform(() =>
                  recoverRule(id, rule.version, start + ":00Z", end + ":00Z"),
                );
              }}
            >
              <label className="flex min-w-0 flex-col gap-2 text-sm">
                Start (UTC)
                <Input
                  type="datetime-local"
                  required
                  value={start}
                  onChange={(e) => setStart(e.target.value)}
                />
              </label>
              <label className="flex min-w-0 flex-col gap-2 text-sm">
                End (UTC)
                <Input
                  type="datetime-local"
                  required
                  value={end}
                  onChange={(e) => setEnd(e.target.value)}
                />
              </label>
              <Button type="submit" disabled={pending}>
                Recover evaluations
              </Button>
            </form>
          </>
        )}
      </section>
      {rule.can_assign && (
        <section className="border-border-neutral-secondary bg-bg-neutral-secondary flex flex-col gap-4 rounded-xl border p-5">
          <h2 className="text-lg font-semibold">Organisation ownership</h2>
          <p className="text-text-neutral-secondary text-sm">
            Choose an existing role as the responsible team. The team and backup
            receive inbox alerts within the selected providers. A transfer
            cannot expand the original scope.
          </p>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="flex min-w-0 flex-col gap-2 text-sm">
              <label htmlFor="team">Responsible team</label>
              <Select value={team} onValueChange={setTeam}>
                <SelectTrigger id="team" aria-label="Responsible team">
                  <SelectValue placeholder="Choose a team" />
                </SelectTrigger>
                <SelectContent>
                  {rule.teams.map((t) => (
                    <SelectItem key={t.id} value={t.id}>
                      {t.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex min-w-0 flex-col gap-2 text-sm">
              <label htmlFor="backup">Backup owner</label>
              <Select value={backup} onValueChange={setBackup}>
                <SelectTrigger id="backup" aria-label="Backup owner">
                  <SelectValue placeholder="Choose an alert manager" />
                </SelectTrigger>
                <SelectContent>
                  {rule.backups.map((b) => (
                    <SelectItem key={b.id} value={b.id}>
                      {b.email}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <fieldset className="flex flex-col gap-2 text-sm">
            <legend className="mb-2 font-medium">Provider scope</legend>
            {rule.providers.map((p) => (
              <label
                key={p.id}
                className="flex items-center gap-2 wrap-anywhere"
              >
                <Checkbox
                  checked={scope.includes(p.id)}
                  disabled={
                    Boolean(rule.team_id) && !rule.provider_scope.includes(p.id)
                  }
                  onCheckedChange={(v) =>
                    setScope(
                      v === true
                        ? [...scope, p.id]
                        : scope.filter((s) => s !== p.id),
                    )
                  }
                />
                {p.name}
              </label>
            ))}
          </fieldset>
          <Button
            className="w-fit"
            disabled={pending || !team || !backup || !scopeValid}
            onClick={() =>
              void perform(() =>
                transferRule(id, rule.version, team, backup, scope),
              )
            }
          >
            {rule.team_id ? "Update ownership" : "Convert to shared rule"}
          </Button>
        </section>
      )}
      {error && (
        <p role="alert" className="text-text-error-primary">
          {error}
        </p>
      )}
      <p role="status">{pending ? "Saving…" : message}</p>
    </>
  );
}
