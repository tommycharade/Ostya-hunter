import type { ArchitectureEvidenceV1 } from "./evidence";

type Snapshot = ArchitectureEvidenceV1;
type Recorded =
  | Snapshot["resources"][number]
  | Snapshot["relationships"][number];
const outcomes = {
  added: "added",
  removed: "removed",
  changed: "changed",
  coverage: "coverage",
} as const;
type Outcome = (typeof outcomes)[keyof typeof outcomes];
const differences = {
  same: "same",
  changed: outcomes.changed,
  coverage: outcomes.coverage,
} as const;
type Difference = (typeof differences)[keyof typeof differences];

interface Change<T> {
  id: string;
  outcome: Outcome;
  before?: T;
  after?: T;
}

function compatible(previous: Snapshot, current: Snapshot) {
  const left = previous.source,
    right = current.source;
  return (
    left.connectionId === right.connectionId &&
    left.accountId === right.accountId &&
    left.cloud === right.cloud &&
    left.mode === right.mode &&
    left.regions.some((region) => right.regions.includes(region)) &&
    left.services.some((service) => right.services.includes(service)) &&
    [...left.checks].sort().join(",") === [...right.checks].sort().join(",")
  );
}

function comparableSnapshot(data: Snapshot) {
  const facts = new Map(data.evidence.map((fact) => [fact.id, fact]));
  const reads = new Map(data.coverage.map((read) => [read.id, read]));
  const byCapability = new Map<string, Snapshot["coverage"]>();
  const incomplete = new Set(
    data.gaps
      .filter(
        ({ reason }) =>
          reason === "coverage-limit" || reason === "conflicting-evidence",
      )
      .map(({ readId }) => readId),
  );
  function capability(read: Snapshot["coverage"][number]) {
    return `${read.region}/${read.service}/${read.source}/${read.operation}`;
  }
  for (const read of data.coverage) {
    const key = capability(read);
    const group = byCapability.get(key) ?? [];
    group.push(read);
    byCapability.set(key, group);
  }
  return {
    facts,
    reads,
    byCapability,
    capability,
    complete: (read: Snapshot["coverage"][number]) =>
      !incomplete.has(read.id) &&
      (read.status === "collected" || read.status === "empty"),
  };
}

function changes<T extends Recorded>(
  previousItems: T[],
  currentItems: T[],
  differenceBetween: (left: T, right: T) => Difference,
  previous: ReturnType<typeof comparableSnapshot>,
  current: ReturnType<typeof comparableSnapshot>,
) {
  const before = new Map(previousItems.map((item) => [item.id, item]));
  const after = new Map(currentItems.map((item) => [item.id, item]));
  const comparable = (item: T, from: typeof previous, to: typeof current) =>
    item.evidence.every((ref) => {
      const readId = from.facts.get(ref)?.readId;
      const read = readId && from.reads.get(readId);
      if (!read || !from.complete(read)) return false;
      const key = from.capability(read);
      const same = to.reads.get(read.id);
      if (same && to.capability(same) === key) return to.complete(same);
      // Graph publication IDs are tied to the scan. Its placement read has
      // one logical scope per region, even when the publication ID changes.
      const options = to.byCapability.get(key) ?? [];
      return (
        read.source === "cartography" &&
        options.length === 1 &&
        to.complete(options[0])
      );
    });
  const result: Change<T>[] = [];
  for (const item of previousItems) {
    const match = after.get(item.id);
    if (!match) {
      result.push({
        id: item.id,
        before: item,
        outcome: comparable(item, previous, current)
          ? outcomes.removed
          : outcomes.coverage,
      });
    } else {
      const difference = differenceBetween(item, match);
      if (difference === differences.same) continue;
      result.push({
        id: item.id,
        before: item,
        after: match,
        outcome:
          difference === differences.changed &&
          comparable(item, previous, current) &&
          comparable(match, current, previous)
            ? outcomes.changed
            : outcomes.coverage,
      });
    }
  }
  for (const item of currentItems) {
    if (!before.has(item.id)) {
      result.push({
        id: item.id,
        after: item,
        outcome: comparable(item, current, previous)
          ? outcomes.added
          : outcomes.coverage,
      });
    }
  }
  return result;
}

function format(value: unknown): string {
  return JSON.stringify(value, (_key, candidate: unknown) =>
    candidate && typeof candidate === "object" && !Array.isArray(candidate)
      ? Object.fromEntries(
          Object.entries(candidate).sort(([a], [b]) => a.localeCompare(b)),
        )
      : candidate,
  );
}

function compareResources(
  left: Snapshot["resources"][number],
  right: Snapshot["resources"][number],
): Difference {
  if (
    format([left.placement ?? {}, left.workloadGroups ?? []]) !==
    format([right.placement ?? {}, right.workloadGroups ?? []])
  ) {
    return differences.changed;
  }
  if (left.tracingMode === right.tracingMode) return differences.same;
  return left.tracingMode && right.tracingMode
    ? differences.changed
    : differences.coverage;
}

export function compareEvidenceSnapshots(
  previous: Snapshot,
  current: Snapshot,
) {
  if (!compatible(previous, current)) return null;
  const oldScope = comparableSnapshot(previous);
  const newScope = comparableSnapshot(current);
  return {
    resources: changes(
      previous.resources,
      current.resources,
      compareResources,
      oldScope,
      newScope,
    ),
    relationships: changes(
      previous.relationships,
      current.relationships,
      (left, right) =>
        format([
          left.source,
          left.target,
          left.qualifier,
          left.kind,
          left.settings ?? {},
        ]) ===
        format([
          right.source,
          right.target,
          right.qualifier,
          right.kind,
          right.settings ?? {},
        ])
          ? differences.same
          : differences.changed,
      oldScope,
      newScope,
    ),
    coverage: Array.from(
      new Set([
        ...Array.from(oldScope.reads.keys()),
        ...Array.from(newScope.reads.keys()),
      ]),
    ).flatMap((id) => {
      const before = oldScope.reads.get(id),
        after = newScope.reads.get(id);
      if (
        before?.status === after?.status &&
        before &&
        after &&
        oldScope.complete(before) === newScope.complete(after)
      )
        return [];
      return [{ id, before, after }];
    }),
  };
}
