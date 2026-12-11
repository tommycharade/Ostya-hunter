import type { DesignSnapshot } from "./design-snapshot.ts";

/** Keep the visual starting example out of ordinary model requests. */
export function architectureModelContext(
  snapshot: DesignSnapshot,
  messages: readonly { role: "user" | "assistant"; text: string }[],
) {
  const { revision, provider } = snapshot;
  const design = revision.architecture.design;
  const example = revision.number === 1 && design && revision.title === `Starting example: ${design.graph.title}`;
  const first = messages[0];
  const welcome = first?.role === "assistant" && (
    first.text.startsWith(`Your ${provider} project starts with an example: `) ||
    !design && first.text.startsWith(`Your ${provider} project is ready with a sample starting diagram.`)
  );
  return { design: example ? undefined : design, conversation: welcome ? messages.slice(1) : messages };
}

/** Serialise the visible conversation and bound its model context. */
export function serializeArchitectureHistory(messages: readonly {role: "user" | "assistant"; text: string; points?: readonly string[]}[]) {
  const groups = messages.slice(-24).map(m => {
    const visible = [m.text, ...(m.points || []).map(p => `- ${p}`)].filter(Boolean).join("\n\n");
    const chunks: {role: "user" | "assistant"; text: string}[] = [];
    for (let i=0; i<visible.length; i+=6000) chunks.push({role:m.role, text:visible.slice(i,i+6000)});
    return chunks;
  });
  const selected: typeof groups = [];
  let count = 0;
  for (const group of groups.reverse()) {
    if (count + group.length > 30) {
      if (!count) throw new Error("The latest message exceeds the architecture context limit. Split it into smaller requests.");
      break;
    }
    selected.unshift(group); count += group.length;
  }
  return selected.flat();
}
export function architectureProviderConflict(text: string, provider: "AWS" | "Azure") {
  const directives = text.matchAll(/(?:^|\n)\s*(?:[-*]\s*)?(?:please\s+)?(?:use|build|create|design)\s+(?:(?:a|an|the|new|serverless)\s+)*(AWS|Amazon Web Services|Azure|Microsoft Azure)\s+(?:cloud\s+)?(?:architecture|design|solution)\b/gim);
  const requested = new Set([...directives].map(match => /azure/i.test(match[1]) ? "Azure" : "AWS"));
  if (requested.size !== 1 || requested.has(provider)) return null;
  const other = provider === "Azure" ? "AWS" : "Azure";
  return `This project uses ${provider}; your request specifies ${other}. Create an ${other} project, or ask for ${provider} equivalents. Your design is unchanged.`;
}
