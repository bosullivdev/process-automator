/**
 * Reordering lanes when organisation boxes group them. A block is a run of
 * neighbouring lanes that moves as one: a single lane, or every lane under an
 * organisation box. Blocks nest, and a block is only ever reordered among the
 * blocks beside it inside the same enclosing box, so a lane never leaves its
 * team and a team never leaves its department by being dragged.
 */

/**
 * A lane's name for a legend, where its department box is not beside it:
 * "HR · Faculty". Two lanes can share a name when they sit in different
 * departments.
 */
export function laneLegendName(
  name: string,
  laneId: string,
  groups: ReadonlyArray<{ name: string; laneIds: readonly string[] }>,
): string {
  const box = groups.find((g) => g.laneIds.includes(laneId));
  return box ? `${name} · ${box.name}` : name;
}

/** A run of lanes by index into the drawn lane order, both ends inclusive. */
export interface Span {
  start: number;
  end: number;
}

const size = (s: Span) => s.end - s.start;
const contains = (outer: Span, inner: Span) => outer.start <= inner.start && outer.end >= inner.end;

/**
 * The blocks that sit side by side with `block`, itself included, in drawn
 * order: the children of the smallest box that holds more than the block, or
 * of the whole map. `groups` are the spans of the organisation boxes and
 * `laneCount` the number of reorderable lanes.
 */
export function siblingSpans(block: Span, groups: readonly Span[], laneCount: number): Span[] {
  let parent: Span = { start: 0, end: laneCount - 1 };
  for (const g of groups) {
    if (contains(g, block) && size(g) > size(block) && size(g) < size(parent)) parent = g;
  }
  const out: Span[] = [];
  for (let i = parent.start; i <= parent.end;) {
    // The largest box starting here that is smaller than the parent, else the lane alone.
    let child: Span = { start: i, end: i };
    for (const g of groups) {
      if (g.start === i && g.end <= parent.end && size(g) < size(parent) && size(g) > size(child))
        child = g;
    }
    out.push({ start: child.start, end: child.end });
    i = child.end + 1;
  }
  return out;
}

/** Index of the sibling that holds `block`, or -1. */
export function siblingIndex(siblings: readonly Span[], block: Span): number {
  return siblings.findIndex((s) => contains(s, block));
}

/** `order` with the sibling at `from` moved to position `to` among its siblings. */
export function moveSpan<T>(
  order: readonly T[],
  siblings: readonly Span[],
  from: number,
  to: number,
): T[] {
  if (from === to || !siblings[from] || !siblings[to]) return [...order];
  const moved = [...siblings];
  const [block] = moved.splice(from, 1);
  moved.splice(to, 0, block);
  const first = siblings[0].start;
  const last = siblings[siblings.length - 1].end;
  return [
    ...order.slice(0, first),
    ...moved.flatMap((s) => order.slice(s.start, s.end + 1)),
    ...order.slice(last + 1),
  ];
}
