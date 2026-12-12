import { describe, expect, it } from "vitest";

import {
  AGENT_ID,
  getMentionAtCursor,
  getMentionMatches,
  insertAgentMention,
  readDisabledAgents,
  resolveAgentTargets,
} from "./agent-routing";

describe("Lighthouse agent routing", () => {
  it("addresses every enabled agent when the message has no mention", () => {
    expect(
      resolveAgentTargets("Check the cost of email@example.com workloads", [
        AGENT_ID.INCIDENT_INVESTIGATOR,
      ]),
    ).toEqual({
      recipients: [
        AGENT_ID.THREAT_MODELLER,
        AGENT_ID.REMEDIATION_ENGINEER,
        AGENT_ID.CLOUD_COST_ANALYST,
      ],
    });
  });

  it("routes to the distinct mentions in the order they appear", () => {
    expect(
      resolveAgentTargets(
        "Ask @CLOUD-COST-ANALYST and @remediation-engineer, then @cloud-cost-analyst.",
        [],
      ),
    ).toEqual({
      recipients: [AGENT_ID.CLOUD_COST_ANALYST, AGENT_ID.REMEDIATION_ENGINEER],
    });
  });

  it("blocks a disabled or unrecognized mention before it can route to others", () => {
    expect(
      resolveAgentTargets("Ask @threat-modeller and @unknown", [
        AGENT_ID.THREAT_MODELLER,
      ]),
    ).toEqual({
      disabled: [AGENT_ID.THREAT_MODELLER],
      unknown: ["unknown"],
    });
  });

  it("only suggests enabled agents matching the handle being typed", () => {
    expect(getMentionMatches("invest", [])).toEqual([
      AGENT_ID.INCIDENT_INVESTIGATOR,
    ]);
    expect(
      getMentionMatches("invest", [AGENT_ID.INCIDENT_INVESTIGATOR]),
    ).toEqual([]);
  });

  it("replaces the full mention at the cursor and preserves surrounding text", () => {
    const draft = "Ask @threat-typo about the design";
    const mention = getMentionAtCursor(draft, "Ask @threat".length);

    expect(mention).not.toBeNull();
    expect(
      insertAgentMention(draft, mention!, AGENT_ID.THREAT_MODELLER),
    ).toEqual({
      text: "Ask @threat-modeller about the design",
      cursor: "Ask @threat-modeller ".length,
    });
    expect(getMentionAtCursor("email@example.com", 12)).toBeNull();
  });

  it("ignores obsolete or malformed browser preferences", () => {
    expect(
      readDisabledAgents('["threat-modeller","obsolete","threat-modeller"]'),
    ).toEqual([AGENT_ID.THREAT_MODELLER]);
    expect(readDisabledAgents("{broken")).toEqual([]);
  });
});
