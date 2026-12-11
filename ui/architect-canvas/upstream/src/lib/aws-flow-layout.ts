type Cell = { width: number; height: number; cards: readonly { id: string; y: number; height: number }[] };
type Link = { from: string; to: string };

/** Place forward links in columns and align branches with their actual source
 * inside its cell. Returns still route separately on the same diagram. */
export function rankedFlowPositions<T extends Cell>(cells: readonly T[], links: readonly Link[], columnGap: number, rowGap: number) {
  const nodePositions = new Map(cells.flatMap((cell, index) =>
    cell.cards.map(card => [card.id, { index, centerY: card.y + card.height / 2 }] as const)));
  const next = cells.map(() => new Set<number>());
  const sources = cells.map(() => new Map<number, number>());
  function reaches(start: number, target: number) {
    const seen = new Set([start]);
    const queue = [start];
    for (const peer of queue) {
      if (peer === target) return true;
      for (const id of next[peer]) {
        if (seen.has(id)) continue;
        seen.add(id);
        queue.push(id);
      }
    }
    return false;
  }
  for (const { from, to } of links) {
    const source = nodePositions.get(from), target = nodePositions.get(to);
    if (!source || !target || next[source.index].has(target.index) || reaches(target.index, source.index)) continue;
    next[source.index].add(target.index);
    sources[target.index].set(source.index, source.centerY - target.centerY);
  }

  const pending = sources.map(row => row.size);
  const ranks = cells.map(() => 0);
  const ready = pending.flatMap((count, id) => count ? [] : [id]);
  for (const id of ready) {
    for (const target of next[id]) {
      ranks[target] = Math.max(ranks[target], ranks[id] + 1);
      if (--pending[target] === 0) ready.push(target);
    }
  }
  const maxRank = Math.max(0, ...ranks);
  if (maxRank < 2 || maxRank > 6) return;
  const positions: { layout: T; x: number; y: number }[] = [];
  const top = new Map<number, number>();
  let x = 0;
  for (let rank = 0; rank <= maxRank; rank++) {
    const column = cells.flatMap((cell, id) => {
      if (ranks[id] !== rank) return [];
      const peers = [...sources[id]].map(([parent, offset]) => top.get(parent)! + offset);
      const preferredY = peers.length ? peers.reduce((a, b) => a + b, 0) / peers.length : 0;
      return [{ cell, id, preferredY }];
    }).sort((a, b) => a.preferredY - b.preferredY || a.id - b.id);
    let bottom = 0;
    for (const { cell, id, preferredY } of column) {
      const y = Math.max(bottom, preferredY);
      positions.push({ layout: cell, x, y });
      top.set(id, y);
      bottom = y + cell.height + rowGap;
    }
    x += Math.max(0, ...column.map(({ cell }) => cell.width)) + columnGap;
  }
  return positions;
}
