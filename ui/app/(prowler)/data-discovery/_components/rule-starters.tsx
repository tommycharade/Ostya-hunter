import {
  BadgeCheck,
  Contact,
  Hash,
  LayoutGrid,
  Sparkles,
  Tags,
} from "lucide-react";
import { useState } from "react";

import { Button, Field, FieldLabel, Textarea } from "@/components/shadcn";

import { METHODS, type Editor, type Preview } from "../_lib/detectors";

export interface StartingRule extends Preview {
  name?: string;
  classification?: string;
}
const templates = [
  {
    name: "Employee ID",
    classification: "Confidential",
    icon: BadgeCheck,
    summary: "EMP- and 8 digits",
    definition: {
      kind: "pattern",
      value: "EMP-",
      width: 8,
      alphabet: "digits",
    },
    samples: ["Staff ID EMP-12345678", "Staff ID EMP-123"],
  },
  {
    name: "Customer reference",
    classification: "Confidential",
    icon: Contact,
    summary: "CUS- and 6 letters or digits",
    definition: {
      kind: "pattern",
      value: "CUS-",
      width: 6,
      alphabet: "alphanumeric",
    },
    samples: ["Reference CUS-A123BC", "Reference CUS-A123"],
  },
  {
    name: "Account number",
    classification: "Restricted",
    icon: Hash,
    summary: "10 digits near “account”",
    definition: {
      kind: "pattern",
      value: "",
      width: 10,
      alphabet: "digits",
      context: ["account"],
    },
    samples: ["Account 1234567890", "Ticket 1234567890"],
  },
  {
    name: "Project names",
    classification: "Internal",
    icon: Tags,
    summary: "A list of words or phrases",
    definition: { kind: "dictionary", value: "Orchid\nMarigold" },
    samples: ["Orchid and Marigold", "New project"],
  },
] satisfies (StartingRule & {
  icon: typeof Hash;
  summary: string;
  name: string;
})[];

const prompts = [
  'Find payroll IDs starting with "PAY-" followed by eight digits',
  'Find any of "Orchid", "Marigold" or "Cedar"',
  'Find 10 digit numbers near "account"',
];

function DraftSummary({ data }: { data: Preview }) {
  const d = data.definition;
  return (
    <div className="grid min-w-0 gap-1 text-sm [overflow-wrap:anywhere]">
      <strong>{METHODS[d.kind]}</strong>
      <div>
        {d.kind === "pattern" ? (
          <>
            {d.value && (
              <>
                Prefix <code>{d.value}</code> followed by{" "}
              </>
            )}
            {d.width}{" "}
            {d.alphabet === "alphanumeric" ? "letters or digits" : d.alphabet}
            {d.checksum ? " · Luhn check" : ""}
          </>
        ) : (
          <code>{d.value.split("\n").join(" · ")}</code>
        )}
      </div>
      {d.context?.length ? (
        <div>Required context · {d.context.join(", ")}</div>
      ) : null}
      {d.exclude?.length ? <div>Excluded · {d.exclude.join(", ")}</div> : null}
    </div>
  );
}

interface StarterProps {
  suggest: Editor["suggest"];
  dirty: boolean;
  disabled: boolean;
  apply: (data: StartingRule) => void;
  open: (active: boolean) => void;
}
export function RuleStarters({
  suggest,
  dirty,
  disabled,
  apply,
  open,
}: StarterProps) {
  const [panel, setPanel] = useState<"templates" | "ai">();
  const [prompt, setPrompt] = useState("");
  const [pending, setPending] = useState<StartingRule>();
  const [thinking, setThinking] = useState(false);
  const [error, setError] = useState(false);
  function show(next?: typeof panel) {
    if (!next) setPrompt("");
    setPending(undefined);
    setError(false);
    setPanel(next);
    open(!!next);
  }
  function update(text: string) {
    setPrompt(text);
    setPending(undefined);
    setError(false);
  }
  function applySelection(data: StartingRule) {
    show();
    apply(data);
  }
  async function generate() {
    if (thinking || prompt.trim().length < 4) return;
    setThinking(true);
    setPending(undefined);
    setError(false);
    try {
      const draft = await suggest(prompt.trim());
      if (draft) setPending(draft);
      else setError(true);
    } catch {
      setError(true);
    } finally {
      setThinking(false);
    }
  }
  return (
    <div className="grid min-w-0 gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          variant={panel === "templates" ? "default" : "outline"}
          disabled={disabled || thinking}
          aria-expanded={panel === "templates"}
          aria-controls="rule-starter"
          onClick={() => show(panel === "templates" ? undefined : "templates")}
        >
          <LayoutGrid aria-hidden="true" />
          Templates
        </Button>
        <Button
          type="button"
          size="sm"
          variant={panel === "ai" ? "default" : "outline"}
          disabled={disabled || thinking}
          aria-expanded={panel === "ai"}
          aria-controls="rule-starter"
          onClick={() => show(panel === "ai" ? undefined : "ai")}
        >
          <Sparkles aria-hidden="true" />
          Describe with AI
        </Button>
        {!panel && (
          <span className="text-text-neutral-secondary text-xs">
            Or enter your rule below.
          </span>
        )}
      </div>
      <div
        id="rule-starter"
        hidden={!panel}
        className="bg-bg-neutral-tertiary min-w-0 rounded-lg p-4"
      >
        {panel === "templates" && (
          <div className="grid min-w-0 gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {templates.map(({ icon: Icon, summary, ...item }) => (
              <button
                key={item.name}
                type="button"
                aria-pressed={pending?.name === item.name}
                className="bg-bg-neutral-secondary border-border-neutral-secondary hover:border-button-primary focus-visible:ring-button-primary aria-pressed:border-button-primary grid min-w-0 content-start gap-2 rounded-lg border p-3 text-left text-sm focus-visible:ring-2"
                onClick={() =>
                  dirty ? setPending(item) : applySelection(item)
                }
              >
                <Icon className="size-4" aria-hidden="true" />
                <strong>{item.name}</strong>
                <span className="text-text-neutral-secondary text-xs">
                  {summary}
                </span>
              </button>
            ))}
          </div>
        )}
        {panel === "ai" && (
          <div className="grid min-w-0 gap-3">
            <Field>
              <FieldLabel htmlFor="rule-description">
                Describe what to find
              </FieldLabel>
              <Textarea
                id="rule-description"
                name="rule-description"
                rows={2}
                spellCheck={false}
                autoComplete="off"
                maxLength={360}
                value={prompt}
                disabled={thinking}
                placeholder={prompts[0]}
                onChange={(e) => update(e.target.value)}
              />
              <p className="text-text-neutral-secondary text-xs">
                Use fictional formats and quote words or prefixes. Hunter’s
                local model drafts one rule at a time. Descriptions are
                discarded.
              </p>
            </Field>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                onClick={generate}
                disabled={thinking || prompt.trim().length < 4}
              >
                {thinking ? "Drafting…" : "Draft rule"}
              </Button>
              <span className="text-text-neutral-secondary text-xs">Try</span>
              {["Payroll IDs", "Project names", "Account numbers"].map(
                (label, i) => (
                  <Button
                    key={label}
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={thinking}
                    onClick={() => update(prompts[i])}
                  >
                    {label}
                  </Button>
                ),
              )}
            </div>
            {error && (
              <p role="alert" className="text-sm">
                Could not draft this rule. Try a single format such as{" "}
                {prompts[0]}, or enter the rule manually.
              </p>
            )}
          </div>
        )}
        {pending && (
          <div className="border-border-neutral-secondary mt-3 grid min-w-0 gap-2 border-t pt-3">
            <div role="status">
              <DraftSummary data={pending} />
            </div>
            <p className="text-text-neutral-secondary text-sm">
              {dirty ? "This will replace the unsaved rule and examples. " : ""}
              Review the fields and test the examples before publishing.
            </p>
          </div>
        )}
        {panel && (
          <div className="mt-3 flex flex-wrap gap-2">
            {pending && (
              <Button
                size="sm"
                type="button"
                onClick={() => applySelection(pending)}
              >
                {panel === "ai" ? "Use draft" : "Use template"}
              </Button>
            )}
            <Button
              size="sm"
              type="button"
              variant="ghost"
              disabled={thinking}
              onClick={() => show()}
            >
              Back to manual entry
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
