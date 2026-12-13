"use client";

import { ChartNoAxesCombined, Shield, Wrench } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/shadcn/button/button";
import { Card } from "@/components/shadcn/card/card";
import { Checkbox } from "@/components/shadcn/checkbox/checkbox";
import { Field, FieldLabel } from "@/components/shadcn/field/field";
import { Input } from "@/components/shadcn/input/input";
import { Switch } from "@/components/shadcn/switch/switch";

import {
  agentNames,
  type PolicyAgent,
  type Rule,
  type Save,
  type Settings,
} from "./policy";

const icons = {
  architecture_threat_modeller: Shield,
  remediation_engineer: Wrench,
  cloud_cost_analyst: ChartNoAxesCombined,
};
const permissions = {
  read_roles: "Read",
  run_roles: "Run",
  download_roles: "Download",
} as const;
const status = {
  editing: "editing",
  saving: "saving",
  saved: "saved",
  failed: "failed",
} as const;
type Status = (typeof status)[keyof typeof status];
type Permission = keyof typeof permissions;

interface EditorProps {
  settings: Settings;
  save: Save;
}

function AgentRule({
  settings,
  save,
  agent,
}: EditorProps & { agent: PolicyAgent }) {
  const name = agentNames[agent];
  const Icon = icons[agent];
  const initial = settings.rules[agent] ?? {
    enabled: false,
    monthly_limit: 0,
    read_roles: [],
    run_roles: [],
    download_roles: [],
  };
  const [rule, setRule] = useState<Rule>(initial);
  const [limit, setLimit] = useState(String(initial.monthly_limit));
  const [state, setState] = useState<Status>(status.editing);
  const busy = state === status.saving;

  function edit(change: Partial<Rule>) {
    setState(status.editing);
    setRule({ ...rule, ...change });
  }
  function grant(id: string, permission: Permission, checked: boolean) {
    const update = (field: Permission) =>
      checked
        ? Array.from(new Set([...rule[field], id]))
        : rule[field].filter((value) => value !== id);
    const next: Partial<Rule> = { [permission]: update(permission) };
    if (checked) next.read_roles = update("read_roles");
    if (!checked && permission === "read_roles") {
      next.run_roles = update("run_roles");
      next.download_roles = update("download_roles");
    }
    edit(next);
  }

  async function commit() {
    setState(status.saving);
    try {
      const saved = await save(agent, {
        ...rule,
        monthly_limit: Number(limit),
      });
      setState(saved ? status.saved : status.failed);
    } catch {
      setState(status.failed);
    }
  }
  return (
    <Card variant="base" padding="lg">
      <form
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void commit();
        }}
      >
        <div className="flex items-center justify-between gap-3">
          <h2 className="flex items-center gap-2 font-semibold">
            <Icon size={19} aria-hidden="true" />
            {name}
          </h2>
          <Switch
            aria-label={"Enable " + name}
            checked={rule.enabled}
            disabled={busy}
            onCheckedChange={(enabled) => edit({ enabled })}
          />
        </div>
        <p className="text-text-neutral-secondary text-sm">
          {agent === "cloud_cost_analyst"
            ? "Billing permission is required for all cost access."
            : "Running this agent requires scan management permission."}
          {agent === "remediation_engineer"
            ? " Patches also require an approved repository."
            : ""}
        </p>
        <table className="w-full table-fixed text-sm">
          <thead className="text-text-neutral-secondary text-xs">
            <tr>
              <th scope="col" className="pb-2 text-left font-medium">
                Role
              </th>
              {Object.values(permissions).map((title) => (
                <th
                  scope="col"
                  key={title}
                  className="w-16 pb-2 text-center font-medium sm:w-24"
                >
                  {title}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {settings.roles.map((role) => (
              <tr
                key={role.id}
                className="border-border-neutral-secondary border-t"
              >
                <th
                  scope="row"
                  className="py-3 pr-2 text-left font-medium wrap-anywhere"
                >
                  {role.name}
                </th>
                {(Object.keys(permissions) as Permission[]).map((field) => {
                  const eligible =
                    agent === "cloud_cost_analyst"
                      ? role.manage_billing
                      : field !== "run_roles" || role.manage_scans;
                  return (
                    <td key={field} className="text-center align-middle">
                      <Checkbox
                        aria-label={
                          role.name +
                          " can " +
                          permissions[field].toLowerCase() +
                          " " +
                          name
                        }
                        disabled={busy || !rule.enabled || !eligible}
                        checked={eligible && rule[field].includes(role.id)}
                        onCheckedChange={(value) =>
                          grant(role.id, field, value === true)
                        }
                      />
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <Field>
            <FieldLabel htmlFor={agent}>Monthly run limit</FieldLabel>
            <div className="flex items-center gap-3">
              <Input
                id={agent}
                aria-label={"Monthly run limit for " + name}
                type="number"
                inputMode="numeric"
                required
                min={0}
                max={10000}
                value={limit}
                disabled={busy || !rule.enabled}
                className="w-28"
                onChange={(event) => {
                  setLimit(event.target.value);
                  setState(status.editing);
                }}
              />
              <span className="text-text-neutral-secondary text-sm">
                {settings.used[agent] ?? 0} used
              </span>
            </div>
          </Field>
          <Button type="submit" disabled={busy} aria-label={"Save " + name}>
            {busy ? "Saving…" : "Save changes"}
          </Button>
        </div>
        {state === status.saved && (
          <p role="status" className="text-sm">
            Access saved.
          </p>
        )}
        {state === status.failed && (
          <p role="alert" className="text-sm">
            Could not save access. Check your permissions and reload this page.
          </p>
        )}
      </form>
    </Card>
  );
}

export function PolicyEditor({ settings, save }: EditorProps) {
  if (settings.lifecycle !== "active")
    return <p role="status">Agent access is closed for this organisation.</p>;
  return (
    <div className="flex max-w-3xl flex-col gap-5">
      <p className="text-text-neutral-secondary text-sm">
        Choose which roles can use each agent. Read access is required to run an
        agent or download its reports. A limit of zero pauses new runs.
      </p>
      <p className="text-sm font-medium">
        {settings.monthly_used} of{" "}
        {settings.monthly_ceiling.toLocaleString("en-GB")} organisation runs
        used this month
      </p>
      {(Object.keys(agentNames) as PolicyAgent[]).map((agent) => (
        <AgentRule key={agent} agent={agent} settings={settings} save={save} />
      ))}
    </div>
  );
}
