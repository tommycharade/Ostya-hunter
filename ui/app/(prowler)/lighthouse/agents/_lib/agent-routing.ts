export const AGENT_ID = {
  THREAT_MODELLER: "threat-modeller",
  REMEDIATION_ENGINEER: "remediation-engineer",
  CLOUD_COST_ANALYST: "cloud-cost-analyst",
  INCIDENT_INVESTIGATOR: "incident-investigator",
} as const;

export type AgentId = (typeof AGENT_ID)[keyof typeof AGENT_ID];

export const AGENT_DETAILS = {
  [AGENT_ID.THREAT_MODELLER]: {
    name: "Threat Modeller",
    description: "Model threats and trust boundaries.",
  },
  [AGENT_ID.REMEDIATION_ENGINEER]: {
    name: "Remediation Engineer",
    description: "Plan fixes for security findings.",
  },
  [AGENT_ID.CLOUD_COST_ANALYST]: {
    name: "Cloud Cost Analyst",
    description: "Review spend and cost drivers.",
  },
  [AGENT_ID.INCIDENT_INVESTIGATOR]: {
    name: "Incident Investigator",
    description: "Trace events and build a timeline.",
  },
} satisfies Record<AgentId, { name: string; description: string }>;

const AGENT_IDS = Object.values(AGENT_ID);

interface AgentMention {
  start: number;
  end: number;
  search: string;
}

export function getMentionAtCursor(
  text: string,
  cursor: number,
): AgentMention | null {
  const match = text.slice(0, cursor).match(/(?:^|\s)@([a-z0-9-]*)$/i);
  if (!match) return null;

  return {
    start: cursor - match[1].length - 1,
    end: cursor + (text.slice(cursor).match(/^[a-z0-9-]*/i)?.[0].length ?? 0),
    search: match[1].toLowerCase(),
  };
}

export function getMentionMatches(search: string, disabled: AgentId[]) {
  return AGENT_IDS.filter(
    (id) => !disabled.includes(id) && id.includes(search.toLowerCase()),
  );
}

export function insertAgentMention(
  text: string,
  mention: AgentMention,
  id: AgentId,
) {
  const before = text.slice(0, mention.start);
  const after = text.slice(mention.end);
  const handle = "@" + id;
  const separator = /^\s/.test(after) ? "" : " ";

  return {
    text: before + handle + separator + after,
    cursor:
      before.length +
      handle.length +
      separator.length +
      Number(after.startsWith(" ")),
  };
}

export function resolveAgentTargets(text: string, disabled: AgentId[]) {
  const handles = Array.from(
    new Set(
      Array.from(
        text.matchAll(/(?:^|\s)@([a-z0-9-]+)(?![a-z0-9_-])/gi),
        (match) => match[1].toLowerCase(),
      ),
    ),
  );

  const recipients: AgentId[] = [];
  const unavailable: AgentId[] = [];
  const unknown: string[] = [];
  for (const handle of handles) {
    const id = AGENT_IDS.find((value) => value === handle);
    if (!id) unknown.push(handle);
    else if (disabled.includes(id)) unavailable.push(id);
    else recipients.push(id);
  }

  if (unavailable.length || unknown.length)
    return { disabled: unavailable, unknown };
  return {
    recipients: handles.length ? recipients : getMentionMatches("", disabled),
  };
}

export function readDisabledAgents(raw: string | null): AgentId[] {
  try {
    const value: unknown = raw === null ? null : JSON.parse(raw);
    return Array.isArray(value)
      ? AGENT_IDS.filter((id) => value.includes(id))
      : [];
  } catch {
    return [];
  }
}
