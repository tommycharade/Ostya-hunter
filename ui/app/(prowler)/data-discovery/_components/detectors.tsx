import { ChevronDown, Plus } from "lucide-react";
import { useRef, useState } from "react";

import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  Field,
  FieldLabel,
  Input,
  Textarea,
} from "@/components/shadcn";
import { Checkbox } from "@/components/shadcn/checkbox/checkbox";

import { date } from "../_lib/assessment";
import {
  alphabet,
  latest,
  method,
  METHODS,
  preview,
  publication,
  type Definition,
  type Detector,
  type Editor,
  type Method,
  type TestResult,
} from "../_lib/detectors";

import { Choice } from "./controls";
import { MatchPreview } from "./match-preview";
import { RuleStarters, type StartingRule } from "./rule-starters";

const validLabel = new RegExp(
  String.raw`^[\p{L}\p{N}_][\p{L}\p{N}_ .()-]+$`,
  "u",
);
const defaults: Record<Method, string> = {
  pattern: "EMP-",
  exact: "Project Orchid",
  dictionary: "Orchid\nMarigold",
  prefix: "EMP-",
  suffix: "@example.test",
  regex: "[A-Z]{3}-[0-9]{8}",
};
const examples: Record<Method, string> = {
  pattern: "EMP-12345678\nEMP-123",
  exact: "Project Orchid\nProject Orchids",
  dictionary: "Orchid\nLily",
  prefix: "EMP-190\nREF-190",
  suffix: "demo@example.test\ndemo@example.org",
  regex: "XYZ-12345678\nX-123",
};
const hints: Record<Method, string> = {
  pattern:
    "Match a prefix followed by a fixed number of characters. Leave the prefix blank for a format with no prefix.",
  exact:
    "Find this complete word or phrase anywhere in the field. Matching ignores case.",
  dictionary:
    "Enter one word or phrase per line. Use up to 32 entries of 2–64 characters. Matching ignores case.",
  prefix:
    "Match the start of a token with 1–64 additional letters, digits or common identifier characters.",
  suffix:
    "Match the end of a token with 1–64 preceding letters, digits or common identifier characters.",
  regex:
    "Case-sensitive, 3–64 characters per match. Use letters, digits, hyphens, [A-Z], [a-z], [0-9] and exact counts such as {8}. No groups, wildcards or variable repeats.",
};
const captions: Record<Method, string> = {
  pattern: "Prefix",
  prefix: "Prefix",
  suffix: "Suffix",
  exact: "Word or phrase",
  dictionary: "Words or phrases",
  regex: "Fixed-width expression",
};
const initial: Definition = {
  kind: "pattern",
  value: defaults.pattern,
  width: 8,
  alphabet: "digits",
};
function lines(text: string) {
  return text.split("\n").filter((line) => line.trim().length > 0);
}
function words(text: string) {
  return text
    .split(",")
    .map((term) => term.trim())
    .filter(Boolean);
}

interface RuleFormProps {
  editor: Editor;
  current?: Detector;
  template?: Detector;
  close: () => void;
  saved: (item: Detector) => void;
}
function RuleForm({ editor, current, template, close, saved }: RuleFormProps) {
  const prior = template?.definition ?? initial;
  const [name, setName] = useState(template?.name ?? "");
  const [classification, setClassification] = useState(
    template?.classification ?? "Confidential",
  );
  const [kind, setKind] = useState(prior.kind);
  const [value, setValue] = useState(prior.value);
  const [length, setLength] = useState(String(prior.width ?? 8));
  const [chars, setChars] = useState(prior.alphabet ?? "digits");
  const [checksum, setChecksum] = useState(!!prior.checksum);
  const [context, setContext] = useState(prior.context?.join(", ") ?? "");
  const [exclude, setExclude] = useState(prior.exclude?.join(", ") ?? "");
  const [samples, setSamples] = useState(template ? "" : examples.pattern);
  const [enabled, setEnabled] = useState(
    template && current && template.id !== current.id
      ? template.enabled
      : (current?.enabled ?? true),
  );
  const [result, setResult] = useState<TestResult>();
  const counts = result?.counts;
  const [starterOpen, setStarterOpen] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [advanced, setAdvanced] = useState(
    !!(prior.checksum || prior.context?.length || prior.exclude?.length),
  );
  const nameInput = useRef<HTMLInputElement>(null);
  const activeOptions =
    Number(!!words(context).length) +
    Number(!!words(exclude).length) +
    Number(kind === "pattern" && chars === "digits" && checksum);
  const [approved, setApproved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  function invalidate() {
    setResult(undefined);
    setDirty(true);
    setApproved(false);
    setError("");
  }
  function applyStarter(data: StartingRule) {
    invalidate();
    const d = data.definition;
    if (data.name) setName(data.name);
    if (data.classification) setClassification(data.classification);
    setKind(d.kind);
    setValue(d.value);
    setChars(d.alphabet ?? "digits");
    setLength(String(d.width ?? 8));
    setChecksum(!!d.checksum);
    setContext(d.context?.join(", ") ?? "");
    setExclude(d.exclude?.join(", ") ?? "");
    setSamples(data.samples.join("\n"));
    setAdvanced(!!(d.checksum || d.context?.length || d.exclude?.length));
    requestAnimationFrame(() => nameInput.current?.focus());
  }
  const definition: Definition = {
    kind,
    value,
    ...(kind === "pattern" && {
      alphabet: chars,
      width: Number(length),
      ...(chars === "digits" && checksum && { checksum: true }),
    }),
    ...(words(context).length > 0 && { context: words(context) }),
    ...(words(exclude).length > 0 && { exclude: words(exclude) }),
  };
  const input = { definition, samples: lines(samples) };
  const ready = !!counts?.includes(0) && counts.some((n) => n > 0);
  const disable = !!current && !enabled;
  async function check() {
    invalidate();
    if (
      kind === "pattern" &&
      (value.length + Number(length) < 3 ||
        (definition.checksum && Number(length) < 2))
    ) {
      setError(
        "Use at least three characters in total and at least two digits for a Luhn check.",
      );
      return;
    }
    if (["exact", "prefix", "suffix", "dictionary"].includes(kind)) {
      const entries = value.split("\n");
      if (
        entries.length > 32 ||
        entries.some(
          (word) => word.length < 2 || word.length > 64 || word.trim() !== word,
        )
      ) {
        setError(
          "Use 2–64 characters per entry with no spaces at the start or end. A list can have up to 32 entries.",
        );
        return;
      }
    }
    const data = preview.safeParse(input);
    if (!data.success) {
      setError(
        "Check the field limits and include 1–12 synthetic examples of up to 512 characters each.",
      );
      return;
    }
    setBusy(true);
    try {
      const result = await editor.test(data.data);
      if (!result) {
        setError(
          "Could not test this format. Check the pattern, term lengths and your permissions.",
        );
        return;
      }
      setResult(result);
    } catch {
      setError("Test unavailable. Try again.");
    } finally {
      setBusy(false);
    }
  }
  async function save() {
    if (starterOpen || !approved || busy || (!ready && !disable)) return;
    if (
      !disable &&
      [name, classification].some((label) => !validLabel.test(label.trim()))
    ) {
      setError(
        "Use at least two characters for each label. Start with a letter, digit or underscore. Only spaces, full stops, hyphens and brackets are also allowed.",
      );
      return;
    }
    const parsed = publication.safeParse({
      ...input,
      name,
      classification,
      enabled,
      confirm: true,
      ...(current && { previous: current.id }),
      ...(disable &&
        current?.definition && {
          definition: current.definition,
          samples: ["disabled"],
          name: current.name,
          classification: current.classification,
        }),
    });
    if (!parsed.success) {
      setError("Check the name, classification and rule fields.");
      return;
    }
    setBusy(true);
    try {
      const result = await editor.publish(parsed.data);
      if (!result) {
        setError(
          "Could not publish. Check for a duplicate name, changed version or lost access. Refresh before retrying.",
        );
        return;
      }
      saved(result);
    } catch {
      setError("Publication failed. Refresh before retrying.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <form
      className="grid min-w-0 gap-4"
      autoComplete="off"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="min-w-0 font-semibold [overflow-wrap:anywhere]">
          {current ? "New revision of " + current.name : "New custom detector"}
        </h3>
        {current && (
          <label className="flex items-center gap-2 text-sm">
            <Checkbox
              disabled={busy}
              checked={enabled}
              onCheckedChange={(v) => {
                invalidate();
                setEnabled(v === true);
              }}
            />
            Enabled
          </label>
        )}
      </div>
      {!current && (
        <RuleStarters
          suggest={editor.suggest}
          dirty={dirty}
          disabled={busy}
          apply={applyStarter}
          open={setStarterOpen}
        />
      )}
      {!starterOpen && (
        <>
          {disable ? (
            <p className="text-sm">
              Disabling blocks new scans and scheduled runs using this detector.
              Existing findings and versions stay visible. Unsaved edits will be
              discarded.
            </p>
          ) : (
            <fieldset
              disabled={busy}
              className="grid min-w-0 gap-5 lg:grid-cols-2"
            >
              <div className="grid min-w-0 content-start gap-4">
                <Field>
                  <FieldLabel htmlFor="detector-name">Detector name</FieldLabel>
                  <Input
                    ref={nameInput}
                    id="detector-name"
                    name="detector-name"
                    required
                    minLength={2}
                    maxLength={64}
                    value={name}
                    placeholder="Employee reference"
                    onChange={(e) => {
                      invalidate();
                      setName(e.target.value);
                    }}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="detector-label">
                    Classification
                  </FieldLabel>
                  <Input
                    id="detector-label"
                    name="detector-label"
                    required
                    minLength={2}
                    maxLength={48}
                    value={classification}
                    onChange={(e) => {
                      invalidate();
                      setClassification(e.target.value);
                    }}
                  />
                  <p className="text-text-neutral-secondary text-xs">
                    Names and classifications appear in findings. Use
                    descriptive labels without sensitive values.
                  </p>
                </Field>
                <Field>
                  <FieldLabel htmlFor="method">Matching method</FieldLabel>
                  <Choice
                    id="method"
                    name="method"
                    label="Matching method"
                    value={kind}
                    options={Object.entries(METHODS)}
                    onChange={(v) => {
                      if (busy) return;
                      const next = method.parse(v);
                      invalidate();
                      setKind(next);
                      setValue(defaults[next]);
                      setSamples(examples[next]);
                      setChecksum(false);
                      setChars("digits");
                      setLength("8");
                    }}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor="expression">{captions[kind]}</FieldLabel>
                  {kind === "dictionary" ? (
                    <Textarea
                      id="expression"
                      name="expression"
                      spellCheck={false}
                      rows={4}
                      value={value}
                      required
                      maxLength={2080}
                      onChange={(e) => {
                        invalidate();
                        setValue(e.target.value);
                      }}
                    />
                  ) : (
                    <Input
                      id="expression"
                      name="expression"
                      value={value}
                      required={kind !== "pattern"}
                      maxLength={
                        kind === "regex" ? 160 : kind === "exact" ? 64 : 32
                      }
                      spellCheck={false}
                      onChange={(e) => {
                        invalidate();
                        setValue(e.target.value);
                      }}
                    />
                  )}
                  <p className="text-text-neutral-secondary text-xs">
                    {hints[kind]}
                  </p>
                </Field>
                {kind === "pattern" && (
                  <>
                    <div className="grid min-w-0 grid-cols-[1fr_6rem] gap-3">
                      <Field>
                        <FieldLabel htmlFor="alphabet">Characters</FieldLabel>
                        <Choice
                          id="alphabet"
                          name="alphabet"
                          label="Characters"
                          value={chars}
                          options={[
                            ["digits", "Digits"],
                            ["letters", "Letters"],
                            ["alphanumeric", "Letters and digits"],
                          ]}
                          onChange={(v) => {
                            if (!busy) {
                              invalidate();
                              setChars(alphabet.parse(v));
                              setChecksum(false);
                            }
                          }}
                        />
                      </Field>
                      <Field>
                        <FieldLabel htmlFor="length">Length</FieldLabel>
                        <Input
                          id="length"
                          name="length"
                          spellCheck={false}
                          inputMode="numeric"
                          type="number"
                          min={1}
                          max={32}
                          required
                          value={length}
                          onChange={(e) => {
                            invalidate();
                            setLength(e.target.value);
                          }}
                        />
                      </Field>
                    </div>
                  </>
                )}
                <div className="border-border-neutral-secondary grid min-w-0 gap-3 border-t pt-3">
                  <button
                    type="button"
                    disabled={busy}
                    aria-expanded={advanced}
                    aria-controls="rule-advanced"
                    onClick={() => setAdvanced(!advanced)}
                    className="focus-visible:ring-button-primary flex min-w-0 items-center justify-between gap-2 rounded text-left text-sm font-semibold focus-visible:ring-2"
                  >
                    <span>Advanced options</span>
                    {activeOptions > 0 && (
                      <Badge variant="tag">{activeOptions} active</Badge>
                    )}
                    <ChevronDown
                      aria-hidden="true"
                      className={advanced ? "size-4 rotate-180" : "size-4"}
                    />
                  </button>
                  {!advanced && (
                    <p className="text-text-neutral-secondary text-xs">
                      Context, exclusions
                      {kind === "pattern" && chars === "digits"
                        ? " and Luhn checksum"
                        : ""}
                    </p>
                  )}
                  <div id="rule-advanced" hidden={!advanced}>
                    <div className="grid min-w-0 gap-4">
                      {kind === "pattern" && chars === "digits" && (
                        <label className="flex items-center gap-2 text-sm">
                          <Checkbox
                            checked={checksum}
                            disabled={busy}
                            onCheckedChange={(v) => {
                              invalidate();
                              setChecksum(v === true);
                            }}
                          />
                          Require a valid Luhn checksum on the digits
                        </label>
                      )}
                      <Field>
                        <FieldLabel htmlFor="context">
                          Context words (optional)
                        </FieldLabel>
                        <Input
                          id="context"
                          name="context"
                          spellCheck={false}
                          maxLength={1054}
                          value={context}
                          placeholder="Payroll, staff"
                          onChange={(e) => {
                            invalidate();
                            setContext(e.target.value);
                          }}
                        />
                        <p className="text-text-neutral-secondary text-xs">
                          Match only when a term appears within 64 characters or
                          matches the field name. Separate up to 16 terms with
                          commas.
                        </p>
                      </Field>
                      <Field>
                        <FieldLabel htmlFor="exclude">
                          Exclude exact matches (optional)
                        </FieldLabel>
                        <Input
                          id="exclude"
                          name="exclude"
                          spellCheck={false}
                          maxLength={1054}
                          value={exclude}
                          placeholder="EMP-00000000"
                          onChange={(e) => {
                            invalidate();
                            setExclude(e.target.value);
                          }}
                        />
                      </Field>
                    </div>
                  </div>
                </div>
              </div>
              <div className="bg-bg-neutral-tertiary flex min-w-0 flex-col gap-4 self-start rounded-lg p-4">
                <Field>
                  <FieldLabel htmlFor="rule-examples">
                    Synthetic examples
                  </FieldLabel>
                  <p className="text-text-neutral-secondary text-sm">
                    Use fictional data only. Enter one example per line,
                    including a match and a non-match. Tests run without reading
                    a connected source. Examples are discarded.
                  </p>
                  <Textarea
                    id="rule-examples"
                    name="rule-examples"
                    value={samples}
                    rows={5}
                    spellCheck={false}
                    placeholder="Enter fictional examples"
                    maxLength={6156}
                    onChange={(e) => {
                      invalidate();
                      setSamples(e.target.value);
                    }}
                  />
                </Field>
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy || !samples.trim()}
                  onClick={check}
                >
                  Test rule
                </Button>
                <div role="status">
                  {result ? (
                    <>
                      <MatchPreview result={result} samples={input.samples} />
                      <p className="mt-3 text-sm">
                        {ready
                          ? "Review the results before publishing."
                          : "Include both a matching example and a non-match to publish."}
                      </p>
                    </>
                  ) : (
                    <p className="text-text-neutral-secondary text-sm">
                      {busy ? "Testing…" : "Test results will appear here."}
                    </p>
                  )}
                </div>
              </div>
            </fieldset>
          )}
          {error && (
            <p role="alert" className="text-sm">
              {error}
            </p>
          )}
          <label className="flex items-center gap-2 text-sm">
            <Checkbox
              checked={approved}
              disabled={busy || (!ready && !disable)}
              onCheckedChange={(v) => setApproved(v === true)}
            />
            {disable
              ? "I approve disabling this detector for this organisation."
              : "I approve these results and this detector for this organisation."}
          </label>
          <div className="flex flex-wrap gap-2">
            <Button
              disabled={busy || !approved || (!ready && !disable)}
              type="submit"
            >
              {disable
                ? "Disable detector"
                : current
                  ? "Publish revision"
                  : "Publish detector"}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={close}
            >
              Cancel
            </Button>
          </div>
        </>
      )}
    </form>
  );
}
interface LibraryProps {
  items: Detector[] | null;
  editor?: Editor;
  changed: (item: Detector) => void;
  query?: string;
}
interface Draft {
  current?: Detector;
  template?: Detector;
}
export function DetectorLibrary({
  items,
  editor,
  changed,
  query = "",
}: LibraryProps) {
  const [draft, setDraft] = useState<Draft>();
  const [message, setMessage] = useState("");
  const list = latest(items ?? []).filter((item) =>
    (item.name + " " + item.classification)
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  function edit(data: Draft) {
    setDraft(data);
    setMessage("");
  }
  return (
    <Card variant="base">
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold">Custom detectors</h2>
          {items && editor && !draft && (
            <Button type="button" onClick={() => edit({})}>
              <Plus aria-hidden="true" />
              Create detector
            </Button>
          )}
        </div>
      </CardHeader>
      <CardContent className="grid min-w-0 gap-3">
        {message && (
          <p role="status" className="[overflow-wrap:anywhere]">
            {message}
          </p>
        )}
        {!items ? (
          <p role="alert">
            Detector library unavailable. Refresh before selecting custom rules.
          </p>
        ) : draft && editor ? (
          <RuleForm
            editor={editor}
            current={draft.current}
            template={draft.template}
            close={() => setDraft(undefined)}
            saved={(item) => {
              changed(item);
              setMessage(
                item.name +
                  " v" +
                  item.revision +
                  (item.enabled
                    ? " published. Select it in New scan."
                    : " disabled."),
              );
              setDraft(undefined);
            }}
          />
        ) : (
          <>
            <p className="text-text-neutral-secondary text-sm">
              Select detectors when starting a scan. Existing policies keep
              their selected versions.
            </p>
            {!list.length && (
              <p className="text-sm">
                {items.length
                  ? "No custom detectors match this search."
                  : "No custom detectors yet."}
              </p>
            )}
            {list.map((item) => (
              <div
                key={item.id}
                className="border-border-neutral-secondary flex min-w-0 flex-col gap-2 border-t pt-3 text-sm"
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0 [overflow-wrap:anywhere]">
                    <strong>{item.name}</strong> · v{item.revision} ·{" "}
                    {item.classification}{" "}
                    <Badge variant="tag">
                      {item.enabled ? "Enabled" : "Disabled"}
                    </Badge>
                  </div>
                  {editor && (
                    <Button
                      type="button"
                      variant="outline"
                      aria-label={"Edit detector " + item.name}
                      onClick={() => edit({ current: item, template: item })}
                    >
                      Edit detector
                    </Button>
                  )}
                </div>
                {editor && item.revision > 1 && (
                  <details>
                    <summary className="cursor-pointer">
                      Version history
                    </summary>
                    {items
                      .filter((p) => p.family === item.family)
                      .map((p) => (
                        <div
                          key={p.id}
                          className="flex flex-wrap items-center justify-between gap-2 py-2"
                        >
                          <span className="min-w-0 [overflow-wrap:anywhere]">
                            v{p.revision} · {p.name} ·{" "}
                            {p.enabled ? "Enabled" : "Disabled"}{" "}
                            {p.at && date(p.at)}
                          </span>
                          {p.enabled && p.id !== item.id && (
                            <Button
                              variant="outline"
                              type="button"
                              onClick={() =>
                                edit({ current: item, template: p })
                              }
                            >
                              Restore v{p.revision}
                            </Button>
                          )}
                        </div>
                      ))}
                  </details>
                )}
              </div>
            ))}
          </>
        )}
      </CardContent>
    </Card>
  );
}
