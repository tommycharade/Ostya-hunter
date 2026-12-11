import { useId, useState } from "react";
import { Input } from "@/components/ui/input";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";

export function QuantityField({ label, value, unit, onChange, hint, min = 0, max = 1e12, optional = false }: { label: string; value: number | undefined; unit: string; onChange: (value: number) => void; hint?: string; min?: number; max?: number; optional?: boolean }) {
  const id = useId(), [draft, setDraft] = useState({ value, text: value === undefined ? "" : String(value) });
  const text = draft.value === value ? draft.text : value === undefined ? "" : String(value);
  const valid = text.trim() !== "" && Number.isFinite(Number(text)) && Number(text) >= min && Number(text) <= max;
  const invalid = !valid && !(optional && value === undefined && text.trim() === "");
  return <Field data-invalid={invalid}>
    <FieldLabel htmlFor={id}>{label}</FieldLabel>
    <div className="cost-quantity"><Input id={id} name={id} autoComplete="off" type="number" min={min} max={max} step="any" inputMode="decimal" value={text} placeholder={optional ? "Not specified" : undefined} aria-invalid={invalid} aria-describedby={`${id}-hint`}
      onChange={e => { const t = e.target.value, ok = t.trim() !== "" && Number.isFinite(Number(t)) && Number(t) >= min && Number(t) <= max; setDraft({ text: t, value: ok ? Number(t) : value }); if (ok) onChange(Number(t)); }} />
      <span>{unit}</span></div>
    <FieldDescription id={`${id}-hint`} aria-live="polite">{invalid ? `Enter a number from ${min} to ${max.toLocaleString("en-GB")}. ${value === undefined ? "No value is included yet." : "The last valid value remains in use."}` : hint || (unit === "GB-seconds" ? "Invocations × seconds per invocation × allocated memory in GB." : "Per month, for this service.")}</FieldDescription>
  </Field>;
}
