import { describe, expect, it } from "vitest";

import { buildConfigurationSequences } from "./configuration-sequences";
import type { DeployedView } from "./deployed-planner";

type Edge = DeployedView["relationships"][number]["evidence"];
const edge = (
  id: string,
  source: string,
  target: string,
  kind: Edge["kind"],
  qualifier: string,
  settings?: Edge["settings"],
) => ({
  evidence: { id, source, target, kind, qualifier, evidence: [id], settings },
  caption: qualifier,
  journey: kind,
  primary: true,
});

describe("configured sequences", () => {
  it("joins the exact viewer route and stops at the verified integration", () => {
    const relationships = [
      edge(
        "viewer",
        "distribution",
        "api",
        "request",
        "viewer/0/stage/named/live/GET/route/orders",
      ),
      edge(
        "get",
        "api",
        "lambda",
        "request",
        "stage/named/live/GET/route/orders",
      ),
      edge(
        "post",
        "api",
        "lambda",
        "request",
        "stage/named/live/POST/route/orders",
      ),
      edge(
        "lambda-failure",
        "lambda",
        "dlq",
        "failure",
        "lambda-async-failure/live",
      ),
    ];
    const paths = buildConfigurationSequences({
      title: "Requests",
      direction: "LR",
      resources: [],
      relationships,
    });
    const viewer = paths.find((path) => path.id === "viewer");
    expect(
      viewer?.branches[0].steps.map(({ evidence }) => evidence.id),
    ).toEqual(["viewer", "get"]);
    expect(viewer?.gap).toMatch(/runtime evidence/);
    expect(paths.some((path) => path.id === "lambda-failure")).toBe(true);
  });

  it("keeps configured fan-out, disabled delivery and redrive distinct", () => {
    const relationships = [
      edge("queue-target", "bus", "queue", "event", "rule/order/queue"),
      edge("worker-target", "bus", "worker", "event", "rule/order/worker"),
      edge("delivery", "queue", "lambda", "event", "mapping/one", {
        state: "enabled",
      }),
      edge("disabled", "queue", "other", "event", "mapping/two", {
        state: "disabled",
      }),
      edge("redrive", "queue", "dlq", "failure", "sqs-redrive", {
        maxReceiveCount: 4,
      }),
    ];
    const paths = buildConfigurationSequences({
      title: "Events",
      direction: "LR",
      resources: [],
      relationships,
    });
    const rule = paths.find((path) => path.id === "queue-target");
    expect(
      rule?.branches.map((branch) =>
        branch.steps.map(({ evidence }) => evidence.id),
      ),
    ).toEqual([["queue-target", "delivery"], ["worker-target"]]);
    expect(paths.find((path) => path.id === "redrive")?.title).toMatch(
      /dead-letter/,
    );
    expect(JSON.stringify(paths)).not.toContain("mapping/two");
  });
});
