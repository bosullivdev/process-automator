import type { Party, Process, Workspace } from "./types";
import { PALETTE_SIZE } from "../design/palette";
import { newId } from "./ids";

/** Up to two characters that stand for a party on the map: "Finance" -> "FI", "R&I" -> "RI", "Customer Service" -> "CS". */
export function partyInitials(name: string): string {
  const words = name
    .split(/[\s/_-]+/)
    .map((w) => w.replace(/[^\p{L}\p{N}]/gu, ""))
    .filter(Boolean);
  if (words.length === 0) return "?";
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}

export function normaliseName(name: string): string {
  return name.trim().toLowerCase();
}

export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  let prev = new Array<number>(b.length + 1);
  let curr = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    [prev, curr] = [curr, prev];
  }
  return prev[b.length];
}

export type PartyMatch<T = Party> =
  { kind: "exact"; party: T } | { kind: "near"; party: T } | { kind: "new" };

/**
 * Exact match (case-insensitive, trimmed) links the existing party. A near
 * match (Levenshtein distance 2 or less, or one is a prefix of the other)
 * is offered. Otherwise the caller should create a new party.
 *
 * The same name can exist in several departments. Of those, the one in
 * `preferDepartmentId` wins, then the one in no department, then the first.
 */
export function matchParty<T extends { name: string; departmentId?: string }>(
  input: string,
  parties: readonly T[],
  preferDepartmentId?: string,
): PartyMatch<T> {
  const q = normaliseName(input);
  if (!q) return { kind: "new" };
  const exacts = parties.filter((p) => normaliseName(p.name) === q);
  const exact =
    (preferDepartmentId && exacts.find((p) => p.departmentId === preferDepartmentId)) ||
    exacts.find((p) => !p.departmentId) ||
    exacts[0];
  if (exact) return { kind: "exact", party: exact };
  let best: { party: T; score: number } | null = null;
  for (const p of parties) {
    const n = normaliseName(p.name);
    if (!n) continue;
    const prefix = n.startsWith(q) || q.startsWith(n);
    const dist = levenshtein(q, n);
    const near = prefix || dist <= 2;
    if (!near) continue;
    const score = prefix ? Math.abs(n.length - q.length) : dist + 10;
    if (!best || score < best.score) best = { party: p, score };
  }
  return best ? { kind: "near", party: best.party } : { kind: "new" };
}

/** Lowest colourIndex not used by any party. Never fails: the palette repeats. */
export function nextColourIndex(parties: readonly { colourIndex: number }[]): number {
  const used = new Set(parties.map((p) => p.colourIndex));
  let i = 0;
  while (used.has(i)) i++;
  return i;
}

export function createParty(name: string, parties: readonly Party[]): Party {
  return { id: newId(), name: name.trim(), colourIndex: nextColourIndex(parties) };
}

/** Whether the party's colour is drawn with a stripe or dot pattern: it sits past the base palette and has no override. */
export function hasPatternedColour(p: Pick<Party, "colourIndex" | "colourOverride">): boolean {
  return !p.colourOverride && p.colourIndex >= PALETTE_SIZE;
}

/**
 * Hand the colours out again so that as few parties as possible are striped
 * or dotted. Deleting and merging parties frees plain colours that the
 * parties created later, which sit in a patterned tier, never move into by
 * themselves.
 *
 * The plain colours go first to the parties with a lane on some map (owners
 * and co-owners), then to those that only contribute, then to unused ones;
 * within each group, to whoever holds the lowest index today. A party keeps
 * its colour when it already sits in the tier it ends up in. One that changes
 * tier keeps its hue if that slot is free and otherwise takes the lowest free
 * slot. Indices come out unique.
 *
 * A party with a colour override shows the override whatever its index, so
 * it never needs a plain colour: it keeps its index unless another party is
 * given it, and then takes the lowest free one.
 *
 * Returns the same array when nothing would change.
 */
export function redistributeColours(
  parties: readonly Party[],
  processes: readonly Process[],
): readonly Party[] {
  const owners = new Set<string>();
  const contributors = new Set<string>();
  for (const proc of processes) {
    for (const s of proc.steps) {
      if (s.ownerId) owners.add(s.ownerId);
      for (const id of s.coOwnerIds) owners.add(id);
      for (const id of s.contributorIds) contributors.add(id);
    }
  }
  const need = (p: Party) => (owners.has(p.id) ? 0 : contributors.has(p.id) ? 1 : 2);

  const position = new Map(parties.map((p, i) => [p.id, i]));
  const ranked = parties
    .filter((p) => !p.colourOverride)
    .sort(
      (a, b) =>
        need(a) - need(b) ||
        a.colourIndex - b.colourIndex ||
        position.get(a.id)! - position.get(b.id)!,
    );

  const assigned = new Map<string, number>();
  for (let base = 0; base < ranked.length; base += PALETTE_SIZE) {
    const group = ranked.slice(base, base + PALETTE_SIZE);
    const taken = new Set<number>();
    const claim = (p: Party, slot: number) => {
      taken.add(slot);
      assigned.set(p.id, base + slot);
    };
    // Already in this tier: stay put.
    for (const p of group) {
      const slot = p.colourIndex - base;
      if (slot >= 0 && slot < PALETTE_SIZE && !taken.has(slot)) claim(p, slot);
    }
    // Arriving from another tier: the same hue, if nobody has it.
    for (const p of group) {
      const slot = p.colourIndex % PALETTE_SIZE;
      if (!assigned.has(p.id) && !taken.has(slot)) claim(p, slot);
    }
    for (const p of group) {
      if (assigned.has(p.id)) continue;
      let slot = 0;
      while (taken.has(slot)) slot++;
      claim(p, slot);
    }
  }

  const used = new Set(assigned.values());
  for (const p of parties) {
    if (!p.colourOverride) continue;
    let index = p.colourIndex;
    if (used.has(index)) {
      index = 0;
      while (used.has(index)) index++;
    }
    used.add(index);
    assigned.set(p.id, index);
  }

  if (parties.every((p) => assigned.get(p.id) === p.colourIndex)) return parties;
  return parties.map((p) => {
    const colourIndex = assigned.get(p.id)!;
    return colourIndex === p.colourIndex ? p : { ...p, colourIndex };
  });
}

export interface PartyUsage {
  processId: string;
  processName: string;
  asOwner: number;
  asContributor: number;
  inLaneOrder: boolean;
}

/** Where a party is referenced across the workspace (lane order alone is not a blocking reference). */
export function partyUsage(partyId: string, processes: readonly Process[]): PartyUsage[] {
  const out: PartyUsage[] = [];
  for (const p of processes) {
    let asOwner = 0;
    let asContributor = 0;
    for (const s of p.steps) {
      if (s.ownerId === partyId || s.coOwnerIds.includes(partyId)) asOwner++;
      if (s.contributorIds.includes(partyId)) asContributor++;
    }
    const inLaneOrder = p.laneOrder.includes(partyId);
    if (asOwner || asContributor || inLaneOrder) {
      out.push({ processId: p.id, processName: p.name, asOwner, asContributor, inLaneOrder });
    }
  }
  return out;
}

export function isPartyReferenced(partyId: string, processes: readonly Process[]): boolean {
  return partyUsage(partyId, processes).some((u) => u.asOwner > 0 || u.asContributor > 0);
}

/**
 * Merge `droppedId` into `survivorId`: every ownerId, coOwnerId and contributorId across
 * every process is updated, lane order keeps the survivor's slot (or takes the
 * dropped party's slot if the survivor was not in the lane), and the dropped
 * party is removed, releasing its colourIndex.
 */
export function mergeParties(ws: Workspace, survivorId: string, droppedId: string): Workspace {
  if (survivorId === droppedId) return ws;
  if (!ws.parties.some((p) => p.id === survivorId) || !ws.parties.some((p) => p.id === droppedId)) {
    return ws;
  }
  const processes = ws.processes.map((proc) => {
    const steps = proc.steps.map((s) => {
      const ownerId = s.ownerId === droppedId ? survivorId : s.ownerId;
      const contributorIds = Array.from(
        new Set(s.contributorIds.map((c) => (c === droppedId ? survivorId : c))),
      );
      const coOwnerIds = Array.from(
        new Set(s.coOwnerIds.map((c) => (c === droppedId ? survivorId : c))),
      ).filter((c) => c !== ownerId);
      return { ...s, ownerId, coOwnerIds, contributorIds };
    });
    let laneOrder = proc.laneOrder;
    if (laneOrder.includes(droppedId)) {
      laneOrder = laneOrder.includes(survivorId)
        ? laneOrder.filter((id) => id !== droppedId)
        : laneOrder.map((id) => (id === droppedId ? survivorId : id));
    }
    return { ...proc, steps, laneOrder };
  });
  return { ...ws, parties: ws.parties.filter((p) => p.id !== droppedId), processes };
}

export function renameParty(ws: Workspace, partyId: string, name: string): Workspace {
  return {
    ...ws,
    parties: ws.parties.map((p) => (p.id === partyId ? { ...p, name: name.trim() } : p)),
  };
}

/** Delete an unreferenced party. Returns the workspace unchanged if it is referenced. */
export function deleteParty(ws: Workspace, partyId: string): Workspace {
  if (isPartyReferenced(partyId, ws.processes)) return ws;
  return {
    ...ws,
    parties: ws.parties.filter((p) => p.id !== partyId),
    processes: ws.processes.map((p) => ({
      ...p,
      laneOrder: p.laneOrder.filter((id) => id !== partyId),
    })),
  };
}
