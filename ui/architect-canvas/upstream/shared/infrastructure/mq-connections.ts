import { z } from "zod";
import { customServiceSchema, type CustomService, type CustomServiceBinding } from "../custom-services.ts";

const contextSchema = customServiceSchema.omit({ iconDataUrl: true });
type Context = z.infer<typeof contextSchema>;
export const mqConnectionSchema = z.object({
  kind: z.literal("ibm-mq"), nodeId: z.string().regex(/^[a-z][a-z0-9_]{0,31}$/).nullable(),
  serviceId: z.string().min(1).max(100), serviceVersion: z.number().int().min(1),
  settings: z.record(z.string().regex(/^[A-Z][A-Z0-9_]*$/), z.string().max(240)),
  issues: z.array(z.string().max(300)).max(10),
}).strict();
export type MqConnectionRequirement = z.infer<typeof mqConnectionSchema>;
const isMq = (s: Context) => /\b(?:IBM\s+MQ|MQSeries)\b/i.test(s.protocol);
const legacyPrefix = "Existing custom services (external dependencies, not resources to provision; connectivity and authentication require independent implementation): ";
const invalid = (issue: string): MqConnectionRequirement => ({ kind: "ibm-mq", nodeId: null, serviceId: "unresolved", serviceVersion: 1, settings: {}, issues: [issue] });

/** Parse only explicit, bounded catalogue fields/labelled lines. Never infer values
 * from model text, chat history, current workspace settings or candidate output. */
function freeze(nodeId: string | null, s: Context): MqConnectionRequirement {
  const result: MqConnectionRequirement = { kind: "ibm-mq", nodeId, serviceId: s.id, serviceVersion: s.version, settings: {}, issues: [] };
  if (!nodeId) result.issues.push("The frozen catalogue entry has no unambiguous diagram binding; approve a revision with an explicit custom-service binding.");
  const prefix = (nodeId || "UNBOUND").toUpperCase() + "_MQ_";
  const endpoint = s.endpoint.match(/^(\[[a-fA-F0-9:]+\]|[a-zA-Z0-9][a-zA-Z0-9.-]*):([0-9]{1,5})(?=$|[\s,;])/);
  const targets = new Set([...s.endpoint.matchAll(/(\[[a-fA-F0-9:]+\]|[a-zA-Z0-9][a-zA-Z0-9.-]*):([0-9]{1,5})(?=$|[\s,;])/g)].map(m => m[1].toLowerCase() + ":" + Number(m[2])));
  if (endpoint && targets.size === 1 && Number(endpoint[2]) > 0 && Number(endpoint[2]) <= 65535) result.settings[prefix + "ENDPOINT"] = endpoint[1] + ":" + Number(endpoint[2]);
  else result.issues.push("A single explicit host:port endpoint is required in the saved service endpoint field.");
  for (const [key, label] of [["QUEUE_MANAGER", "Queue manager"], ["CHANNEL", "(?:Client channel|Channel)"], ["QUEUE", "(?:Destination queue|Queue)"]] as const) {
    const lines = s.connectionNotes.split(/\r?\n/).filter(line => new RegExp("^\\s*" + label + "\\s*:", "i").test(line));
    const values = lines.map(line => line.match(new RegExp("^\\s*" + label + "\\s*:\\s*([A-Za-z0-9_.%/-]+)\\s*$", "i"))?.[1]);
    if (values.length && values.every(v => !!v && v === values[0])) result.settings[prefix + key] = values[0]!;
    else result.issues.push(`A single explicit ${key.toLowerCase()} value is required in its labelled saved connection-notes line; missing, conflicting or ambiguous values cannot be guessed.`);
  }
  if (/\bTLS\b/i.test(s.protocol + " " + s.authentication)) result.settings[prefix + "TLS_REQUIRED"] = "true";
  return result;
}

export function freezeMqConnections(bindings: CustomServiceBinding[], services: CustomService[]): MqConnectionRequirement[] {
  return bindings.flatMap(b => {
    const service = services.find(s => s.id === b.serviceId);
    return service && isMq(service) ? [freeze(b.nodeId, service)] : [];
  });
}

/** Legacy approvals retain their original bytes/hashes. Read only the exact
 * controller-written catalogue context, and require a unique frozen node name. */
export function approvedMqConnections(output: {
  mqConnections?: MqConnectionRequirement[]; securityAndOperations: string[];
  diagrams: { nodes: { id: string; label: string }[] }[];
}): MqConnectionRequirement[] {
  if (output.mqConnections !== undefined) {
    const parsed = z.array(mqConnectionSchema).max(20).safeParse(output.mqConnections);
    if (!parsed.success) return [invalid("Malformed structured MQ approval requirements; fresh approval is required.")];
    if (parsed.data.length) return parsed.data;
  }
  const requirements: MqConnectionRequirement[] = [];
  for (const line of output.securityAndOperations || []) if (line.startsWith(legacyPrefix)) {
    try {
      const services = z.array(contextSchema).max(20).parse(JSON.parse(line.slice(legacyPrefix.length)));
      for (const s of services.filter(isMq)) {
        const name = s.name.normalize("NFKC").toLowerCase();
        const ids = new Set(output.diagrams.flatMap(d => d.nodes.filter(n => {
          const label = n.label.normalize("NFKC").toLowerCase();
          return label === name || [" - ", " — ", ": "].some(separator => label.startsWith(name + separator));
        }).map(n => n.id)));
        requirements.push(freeze(ids.size === 1 ? [...ids][0] : null, s));
      }
    } catch { requirements.push(invalid("The frozen legacy service catalogue cannot be decoded; fresh approval is required.")); }
  }
  return requirements;
}
