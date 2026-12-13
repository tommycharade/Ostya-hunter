import { expect, it } from "vitest";

import {
  costChatAction,
  isBillingQuestion,
  parseCostQuestion,
  describeMovement,
} from "./cost-question";

const now = new Date("2026-12-12T00:00Z");
const billing = [
  {
    id: "route",
    type: "cost-connections" as const,
    attributes: { label: "p1", account: "000000000000" },
  },
];
const question = (text: string) => parseCostQuestion(text, billing, now);

it("routes the original question to the only authorised account", () => {
  // Given a shared year after the second named month
  const text =
    "@cloud-cost-analyst Why did our AWS bill change from October to November 2026? Which services drove the change, and by how much?";
  // When the question is interpreted, then no free text is part of the request
  expect(question(text)).toEqual({
    connection: "route",
    baseline: "2026-10",
    comparison: "2026-11",
    metric: "UnblendedCost",
  });
});
it.each([
  ["Compare our amortised AWS spend for Nov 2026 vs Oct 2026", "AmortizedCost"],
  [
    "Which services increased the most over the last two months?",
    "UnblendedCost",
  ],
  ["Compare costs 2026-10 and 2026-11", "UnblendedCost"],
  ["How much did we spend last month?", "UnblendedCost"],
  ["p1 AWS bill in Nov compared with October", "UnblendedCost"],
])("resolves %s", (text, metric) => {
  // Given a supported comparison, when parsed, then only closed months are used
  expect(question(text)).toMatchObject({
    baseline: "2026-10",
    comparison: "2026-11",
    metric,
  });
});
it.each([
  "Compare October 2026 to December 2026",
  "November 2025 vs October 2026",
  "July vs August vs September",
  "Which workload cost the most last month?",
  "Show last month for 999999999999",
  "forecast next month",
  "How much today?",
  "Amortized and unblended spend in November",
  "Cost for 2026-10-10 to 2026-11-15",
  "Compare October and November 2024",
  "spend in us-east-1 last month",
])("clarifies unsupported or ambiguous scope for %s", (text) => {
  // Given ambiguous scope, when parsed, then the request cannot start
  expect(question(text)).toHaveProperty("error");
});
it("does not silently pick an account", () => {
  // Given two available billing scopes
  const connections = [
    ...billing,
    {
      ...billing[0],
      id: "other",
      attributes: { label: "other", account: "111111111111" },
    },
  ];
  // When neither is specified, then clarify before starting a read
  expect(
    parseCostQuestion("AWS bill last month", connections, now),
  ).toHaveProperty("error");
  expect(
    parseCostQuestion("compare costs for p1 last month", connections, now),
  ).toMatchObject({ connection: "route" });
  expect(parseCostQuestion("AWS bill last month", [], now)).toHaveProperty(
    "error",
  );
});
it("treats credits, fractional changes and zero as distinct", () => {
  // Given signed decimal strings, when summarised, then keep the direction and avoid a false zero
  expect(describeMovement("-0.00031", "USD")).toContain("fell");
  expect(describeMovement("-0.00031", "USD")).toContain("0.00031");
  expect(describeMovement("0.000", "EUR")).toMatch(/unchanged/);
  expect(describeMovement("13.80", "USD")).toContain("rose by 13.80 USD");
});

it.each([
  "What are my costs in December?",
  "Show costs in October 12 to November 15",
  "Compare p1 with p2 last month",
  "November 2026 and December cost",
])(
  "asks for clarification rather than using an unintended billing period or account for %s",
  (text) => {
    // Given a date or profile outside the supported scope
    // When the question is interpreted, then no new request is issued
    expect(question(text)).toHaveProperty("error");
  },
);

it("resolves two named months across New Year", () => {
  // Given two recent months across a year boundary
  const at = new Date("2027-02-10T00:00Z");
  // When one shared year is supplied, then the earlier month uses its correct year
  expect(
    parseCostQuestion("Compare December to January 2027", billing, at),
  ).toMatchObject({ baseline: "2026-12", comparison: "2027-01" });
});

it("resolves service and metric while keeping the raw question out of the AWS scope", () => {
  // Given a question about a common AWS service
  const plan = question(
    "p1, how did my amortized VPC costs change last month?",
  );
  // Then the service filters the returned service lines
  expect(plan).toEqual({
    connection: "route",
    metric: "AmortizedCost",
    service: "virtual private cloud",
    baseline: "2026-10",
    comparison: "2026-11",
  });
});

it.each([
  "What is my AWS bill?",
  "How much have we spent?",
  "What did EC2 cost?",
  "What are our AWS costs this month?",
])(
  "recognises a billing question without a mention or closed period: %s",
  (text) => {
    expect(isBillingQuestion(text)).toBe(true);
  },
);
it.each([
  "@threat-modeller compare billing permissions",
  "Show the attack paths",
  "Review the cost of this patch",
])("respects other intents: %s", (text) => {
  expect(isBillingQuestion(text)).toBe(false);
});

it.each([
  "What is my current month spend?",
  "How much have I spent this month?",
  "AWS spend month to date",
  "MTD AWS bill",
  "What is my spend so far this month?",
])("answers %s for the current month", (text) => {
  expect(isBillingQuestion(text)).toBe(true);
  expect(question(text)).toMatchObject({
    connection: "route",
    monthToDate: true,
    comparison: "2026-12",
    baseline: "2026-11",
  });
});
it.each([
  "Compare current month spend with July",
  "next month spend",
  "AWS spend this month by day",
  "forecast my current month spend",
  "How much did I spend this month vs last month in 2024?",
])("clarifies %s without substituting month-to-date", (text) => {
  expect(question(text)).toHaveProperty("error");
});

it.each([
  "Show my cost history",
  "Cost comparison history",
  "@cloud-cost-analyst history",
  "show my saved comparisons",
  "@cloud-cost-analyst list recent reports",
])("looks up saved results for %s", (text) => {
  expect(costChatAction(text)).toBe("history");
});
it.each([
  "@remediation-engineer show cost history",
  "show incident history",
  "what did we spend last month?",
  "compare October and November",
])("does not override other chat requests for %s", (text) => {
  expect(costChatAction(text)).toBeUndefined();
});
