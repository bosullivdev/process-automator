import type { Organisation, OrgLevels, OrgUnit, Party } from "./types";
import { newId } from "./ids";

/** The parties plus at most two grouping tiers above them. */
export const MAX_ORG_LEVELS = 3;
export const DEFAULT_TIER_NAMES = ["Team", "Department"];

export function createOrganisation(): Organisation {
  return { levels: 1, tierNames: [...DEFAULT_TIER_NAMES], units: [] };
}

const norm = (name: string) => name.trim().toLowerCase();

/** What a grouping tier is called: the user's name for it, or the default. */
export function tierName(org: Organisation, tier: number): string {
  return org.tierNames[tier - 1]?.trim() || DEFAULT_TIER_NAMES[tier - 1] || `Level ${tier + 1}`;
}

/** The grouping tiers the lane titles show, outermost first: 3 levels -> [2, 1]. */
export function shownTiers(org: Pick<Organisation, "levels">): number[] {
  const out: number[] = [];
  for (let tier = org.levels - 1; tier >= 1; tier--) out.push(tier);
  return out;
}

/**
 * A unit and the units it sits in, by tier. A parent only counts when it is a
 * higher tier than its child, so a malformed file can never loop.
 */
export function unitChain(
  unitId: string | undefined,
  units: readonly OrgUnit[],
): Map<number, OrgUnit> {
  const chain = new Map<number, OrgUnit>();
  let unit = unitId ? units.find((u) => u.id === unitId) : undefined;
  while (unit) {
    chain.set(unit.tier, unit);
    const child: OrgUnit = unit;
    unit = child.parentId
      ? units.find((u) => u.id === child.parentId && u.tier > child.tier)
      : undefined;
  }
  return chain;
}

/**
 * The units a party sits in at each shown tier, outermost first; null where it
 * has none (a party placed straight in a department has no team).
 */
export function partyOrgPath(
  party: Pick<Party, "orgUnitId"> | undefined,
  org: Organisation,
): Array<OrgUnit | null> {
  const chain = unitChain(party?.orgUnitId, org.units);
  return shownTiers(org).map((tier) => chain.get(tier) ?? null);
}

/** "Finance › Accounts payable": a unit with the units it sits in, outermost first. */
export function unitLabel(unit: OrgUnit, units: readonly OrgUnit[]): string {
  return [...unitChain(unit.id, units).values()]
    .sort((a, b) => b.tier - a.tier)
    .map((u) => u.name)
    .join(" › ");
}

/**
 * Order lanes so that those in the same unit sit together, which lets one box
 * span them. Units, and lanes within a unit, keep the order in which they
 * first appear, so the result is the given order with stragglers pulled up to
 * the rest of their unit. `pathOf` gives a lane's units, outermost first.
 */
export function groupLanes(
  laneIds: readonly string[],
  pathOf: (laneId: string) => ReadonlyArray<{ id: string } | null>,
): string[] {
  const group = (ids: readonly string[], col: number): string[] => {
    if (ids.length < 2) return [...ids];
    const depth = Math.max(...ids.map((id) => pathOf(id).length));
    if (col >= depth) return [...ids];
    const buckets = new Map<string, string[]>();
    for (const id of ids) {
      // A lane with no unit at this tier goes with its next unit in, else stands alone.
      const unit = pathOf(id)
        .slice(col)
        .find((u) => u !== null);
      const key = unit ? `unit:${unit.id}` : `lane:${id}`;
      buckets.set(key, [...(buckets.get(key) ?? []), id]);
    }
    return [...buckets.values()].flatMap((bucket) => group(bucket, col + 1));
  };
  return group(laneIds, 0);
}

export interface UnitUsage {
  /** Parties placed directly in the unit. */
  parties: number;
  /** Units that sit inside it. */
  units: number;
}

export function unitUsage(
  unitId: string,
  org: Organisation,
  parties: readonly Pick<Party, "orgUnitId">[],
): UnitUsage {
  return {
    parties: parties.filter((p) => p.orgUnitId === unitId).length,
    units: org.units.filter((u) => u.parentId === unitId).length,
  };
}

/** A unit of this tier and name already sitting in the same place, if any. */
function sibling(
  units: readonly OrgUnit[],
  tier: number,
  name: string,
  parentId: string | undefined,
  exceptId?: string,
): OrgUnit | undefined {
  return units.find(
    (u) =>
      u.id !== exceptId &&
      u.tier === tier &&
      (u.parentId ?? undefined) === parentId &&
      norm(u.name) === norm(name),
  );
}

/** The parent a unit of this tier may take: one tier up, and existing. */
function validParent(
  units: readonly OrgUnit[],
  tier: number,
  parentId: string | undefined,
): string | undefined {
  return parentId && units.some((u) => u.id === parentId && u.tier === tier + 1)
    ? parentId
    : undefined;
}

/**
 * Add a unit. A unit of the same name in the same place is reused rather than
 * duplicated; `id` is the unit to use either way, or null for an empty name.
 */
export function addUnit(
  org: Organisation,
  name: string,
  tier: number,
  parentId?: string,
): { org: Organisation; id: string | null } {
  const trimmed = name.trim();
  if (!trimmed || tier < 1 || tier > MAX_ORG_LEVELS - 1) return { org, id: null };
  const parent = validParent(org.units, tier, parentId);
  const existing = sibling(org.units, tier, trimmed, parent);
  if (existing) return { org, id: existing.id };
  const unit: OrgUnit = {
    id: newId(),
    name: trimmed,
    tier,
    ...(parent ? { parentId: parent } : {}),
  };
  return { org: { ...org, units: [...org.units, unit] }, id: unit.id };
}

/** Rename a unit everywhere. Unchanged when the name is empty or a sibling already has it. */
export function renameUnit(org: Organisation, unitId: string, name: string): Organisation {
  const unit = org.units.find((u) => u.id === unitId);
  const trimmed = name.trim();
  if (!unit || !trimmed || sibling(org.units, unit.tier, trimmed, unit.parentId, unitId))
    return org;
  return { ...org, units: org.units.map((u) => (u.id === unitId ? { ...u, name: trimmed } : u)) };
}

/**
 * Move a unit into another unit one tier up, or out of any (`undefined`).
 * Unchanged when the destination already holds a unit of the same name.
 */
export function setUnitParent(
  org: Organisation,
  unitId: string,
  parentId: string | undefined,
): Organisation {
  const unit = org.units.find((u) => u.id === unitId);
  if (!unit) return org;
  const parent = validParent(org.units, unit.tier, parentId);
  if (parentId && !parent) return org;
  if (sibling(org.units, unit.tier, unit.name, parent, unitId)) return org;
  return {
    ...org,
    units: org.units.map((u) => {
      if (u.id !== unitId) return u;
      const { parentId: _old, ...rest } = u;
      void _old;
      return parent ? { ...rest, parentId: parent } : rest;
    }),
  };
}

/** Delete a unit nothing sits in. Unchanged while a party or another unit is placed in it. */
export function deleteUnit(
  org: Organisation,
  unitId: string,
  parties: readonly Pick<Party, "orgUnitId">[],
): Organisation {
  const usage = unitUsage(unitId, org, parties);
  if (usage.parties > 0 || usage.units > 0) return org;
  return { ...org, units: org.units.filter((u) => u.id !== unitId) };
}

export function setOrgLevels(org: Organisation, levels: number): Organisation {
  const clamped = Math.min(MAX_ORG_LEVELS, Math.max(1, Math.round(levels))) as OrgLevels;
  return clamped === org.levels ? org : { ...org, levels: clamped };
}

/** Name a grouping tier ("Squad" instead of "Team"). An empty name restores the default. */
export function setTierName(org: Organisation, tier: number, name: string): Organisation {
  if (tier < 1 || tier > MAX_ORG_LEVELS - 1) return org;
  const tierNames = DEFAULT_TIER_NAMES.map((d, i) => org.tierNames[i]?.trim() || d);
  tierNames[tier - 1] = name.trim() || DEFAULT_TIER_NAMES[tier - 1];
  return { ...org, tierNames };
}

/** Place a party in a unit, or in none. Unchanged when the unit does not exist. */
export function setPartyUnit<T extends Party>(
  parties: readonly T[],
  org: Organisation,
  partyId: string,
  unitId: string | undefined,
): T[] {
  if (unitId && !org.units.some((u) => u.id === unitId)) return [...parties];
  return parties.map((p) => {
    if (p.id !== partyId) return p;
    const { orgUnitId: _old, ...rest } = p;
    void _old;
    return (unitId ? { ...rest, orgUnitId: unitId } : rest) as T;
  });
}

/**
 * The units a party can be placed in with the current levels, outermost
 * first and each followed by the units inside it, labelled with their path.
 */
export function unitOptions(org: Organisation): Array<{ id: string; label: string }> {
  const tiers = shownTiers(org);
  const shown = org.units.filter((u) => tiers.includes(u.tier));
  const label = (u: OrgUnit) =>
    [...unitChain(u.id, shown).values()]
      .sort((a, b) => b.tier - a.tier)
      .map((x) => x.name)
      .join(" › ");
  return shown
    .map((u) => ({ id: u.id, label: label(u) }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

/**
 * Bring a file's units into this organisation when its processes are added to
 * the workspace: units are matched by tier, name and place, the rest created.
 * Returns the merged units and the id each incoming unit now goes by.
 */
export function mergeUnits(
  current: Organisation,
  incoming: readonly OrgUnit[],
): { org: Organisation; unitId: Map<string, string> } {
  let org = current;
  const unitId = new Map<string, string>();
  // Parents first, so a unit's place is known before it is matched.
  for (const u of [...incoming].sort((a, b) => b.tier - a.tier)) {
    const parent = u.parentId ? unitId.get(u.parentId) : undefined;
    const added = addUnit(org, u.name, u.tier, parent);
    org = added.org;
    if (added.id) unitId.set(u.id, added.id);
  }
  return { org, unitId };
}
