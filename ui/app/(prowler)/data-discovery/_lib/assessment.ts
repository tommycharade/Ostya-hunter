export function countLabel(
  value: number | undefined,
  singular: string,
  plural = singular + "s",
) {
  if (value === undefined) return "Unknown " + singular + " count";
  return (
    value.toLocaleString("en-GB") + " " + (value === 1 ? singular : plural)
  );
}

export function coverageLabel(
  coverage: string,
  matches: Record<string, number>,
) {
  const count = Object.values(matches).reduce((n, x) => n + x, 0);
  if (count) return countLabel(count, "occurrence");
  return ["FULL", "SAMPLED"].includes(coverage)
    ? "No matches in inspected content"
    : "Unassessed";
}
export function assessment(
  coverage: string,
  rule: string | undefined,
  matches: Record<string, number>,
) {
  if (!rule) return "Unassessed";
  const observed = Object.values(matches).some((n) => n > 0);
  if (observed && rule === "prohibit") return "Policy violation";
  if (observed && rule === "clarify") return "Needs clarification";
  return coverage === "FULL" ? "Within policy" : "Unassessed";
}
export function readable(value: string) {
  return value
    .replaceAll("_", " ")
    .toLowerCase()
    .replace(/^./, (x) => x.toUpperCase());
}
const entities: Record<string, string> = {
  UK_NINO: "National Insurance numbers",
  UK_POSTCODE: "UK postcodes",
  IBAN_CODE: "International bank account numbers",
  CREDIT_CARD: "Payment card numbers",
  EMAIL_ADDRESS: "Email addresses",
  CUSTOMER_ID: "Customer references",
};
export function entity(key: string, labels?: Record<string, string>) {
  return (
    labels?.[key] ??
    entities[key] ??
    (key.startsWith("CUSTOM_") ? "Custom detector" : readable(key))
  );
}
export function date(value: string) {
  return (
    new Intl.DateTimeFormat("en-GB", {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: "UTC",
    }).format(new Date(value)) + " UTC"
  );
}
export function active(state?: string) {
  return !!state && !["CANCELLED", "FAILED", "COMPLETED"].includes(state);
}
