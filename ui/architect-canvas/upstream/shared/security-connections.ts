export const connectionFields: Record<string, readonly string[]> = {
  identity: ["caller", "receiver"],
  authentication: ["mechanism", "owner", "lifecycle"],
  permissions: ["actions", "scope", "enforcement"],
  data: ["classification", "direction", "retention", "residency"],
  transport: ["protocol", "encryption", "exposure"],
  trust: ["source", "destination", "boundary"],
  operations: ["logging", "owner", "failure"],
  mitigation: ["preventive", "detective", "response", "owner"],
};
export function namedSecurityValues(
  value: string | null,
  keys: readonly string[],
): Record<string, string> {
  if (!value) return {};
  try {
    const parsed = JSON.parse(value);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
      return Object.fromEntries(
        keys
          .filter((k) => typeof parsed[k] === "string")
          .map((k) => [k, parsed[k]]),
      );
  } catch {
    /* Saved text may use the reviewed field=value syntax. */
  }
  return Object.fromEntries(
    keys.flatMap((key) => {
      const match = value.match(
        new RegExp("(?:^|,)\\s*" + key + "\\s*=\\s*([^,]+)", "i"),
      );
      return match ? [[key, match[1].trim()]] : [];
    }),
  );
}
export function connectionDetailMissing(topic: string, value: string | null) {
  if (
    topic === "authentication" &&
    ["none", "unauthenticated"].includes(value?.toLowerCase() || "")
  )
    return [];
  const keys = connectionFields[topic] || [],
    fields = namedSecurityValues(value, keys);
  return keys.filter(
    (key) =>
      !fields[key]?.trim() ||
      /\b(?:unknown|tbd|unspecified|unresolved|not documented)\b/i.test(
        fields[key],
      ),
  );
}
