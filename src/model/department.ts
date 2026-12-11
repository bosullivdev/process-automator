import type { Department, Party, Process } from "./types";
import { newId } from "./ids";
import { createParty, normaliseName } from "./party";

/** The department a party sits in, if it has one that still exists. */
export function departmentOf(
  party: Pick<Party, "departmentId"> | undefined | null,
  departments: readonly Department[],
): Department | undefined {
  return party?.departmentId ? departments.find((d) => d.id === party.departmentId) : undefined;
}

/** "HR · Faculty": a party's name with its department, to tell same-named parties apart. */
export function partyLabel(
  party: Pick<Party, "name" | "departmentId">,
  departments: readonly Department[],
): string {
  const dept = departmentOf(party, departments);
  return dept ? `${party.name} · ${dept.name}` : party.name;
}

/**
 * Order lanes so that those in the same department sit together, which lets
 * one box span them. Departments, and lanes within one, keep the order in
 * which they first appear, so the result is the given order with stragglers
 * pulled up to the rest of their department. `pathOf` gives the boxes a lane
 * sits in, outermost first (null = none).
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

/** How many parties sit in the department. */
export function departmentUsage(
  departmentId: string,
  parties: readonly Pick<Party, "departmentId">[],
): number {
  return parties.filter((p) => p.departmentId === departmentId).length;
}

/**
 * Add a department. One of the same name (case-insensitive, trimmed) is
 * reused rather than duplicated; `id` is the department to use either way, or
 * null for an empty name. The same array comes back when nothing was added.
 */
export function addDepartment(
  departments: readonly Department[],
  name: string,
): { departments: readonly Department[]; id: string | null } {
  const trimmed = name.trim();
  if (!trimmed) return { departments, id: null };
  const existing = departments.find((d) => normaliseName(d.name) === normaliseName(trimmed));
  if (existing) return { departments, id: existing.id };
  const dept: Department = { id: newId(), name: trimmed };
  return { departments: [...departments, dept], id: dept.id };
}

/** Rename a department everywhere. Unchanged when the name is empty or already taken. */
export function renameDepartment(
  departments: readonly Department[],
  departmentId: string,
  name: string,
): readonly Department[] {
  const trimmed = name.trim();
  const key = normaliseName(trimmed);
  if (!trimmed || !departments.some((d) => d.id === departmentId)) return departments;
  if (departments.some((d) => d.id !== departmentId && normaliseName(d.name) === key))
    return departments;
  return departments.map((d) => (d.id === departmentId ? { ...d, name: trimmed } : d));
}

/** Delete a department no party sits in. Unchanged while one does. */
export function deleteDepartment(
  departments: readonly Department[],
  departmentId: string,
  parties: readonly Pick<Party, "departmentId">[],
): readonly Department[] {
  if (departmentUsage(departmentId, parties) > 0) return departments;
  return departments.filter((d) => d.id !== departmentId);
}

/** The party of this name in this department (undefined = in none), if there is one. */
export function partyInDepartment<T extends Pick<Party, "id" | "name" | "departmentId">>(
  parties: readonly T[],
  name: string,
  departmentId: string | undefined,
  exceptId?: string,
): T | undefined {
  const key = normaliseName(name);
  return parties.find(
    (p) =>
      p.id !== exceptId &&
      normaliseName(p.name) === key &&
      (p.departmentId ?? undefined) === departmentId,
  );
}

function withDepartment<T extends Party>(party: T, departmentId: string | undefined): T {
  const { departmentId: _old, ...rest } = party;
  void _old;
  return (departmentId ? { ...rest, departmentId } : rest) as T;
}

/**
 * Move a party to a department, or to none, wherever it is used. Unchanged
 * (the same array) when the department does not exist or already has a party
 * of that name: those two would be indistinguishable, so they are merged
 * instead.
 */
export function setPartyDepartment<T extends Party>(
  parties: readonly T[],
  departments: readonly Department[],
  partyId: string,
  departmentId: string | undefined,
): readonly T[] {
  const party = parties.find((p) => p.id === partyId);
  if (!party || (party.departmentId ?? undefined) === departmentId) return parties;
  if (departmentId && !departments.some((d) => d.id === departmentId)) return parties;
  if (partyInDepartment(parties, party.name, departmentId, partyId)) return parties;
  return parties.map((p) => (p.id === partyId ? withDepartment(p, departmentId) : p));
}

/**
 * Split a Dept cell entry into one department name per owner: "Faculty,
 * Central". Empty parts are kept, because position matters; "-" or "–" means
 * no department.
 */
export function splitDepartmentEntry(text: string): string[] {
  return text.split(/[,;]/).map((part) => {
    const name = part.trim();
    return name === "-" || name === "–" ? "" : name;
  });
}

/**
 * Work out which parties own a step once its owners are put in the given
 * departments, by name. `names[i]` applies to `ownerIds[i]`: undefined leaves
 * that owner alone, an empty name means no department, any other name is a
 * department that is found (case-insensitive) or created.
 *
 * An owner whose department changes becomes the party of the same name in
 * that department: the existing one if there is one, otherwise a new party
 * with the next free colour. The exception keeps the registry tidy while a
 * row is first being filled in: when no other step uses the party (and
 * `allowMove` is set), the party itself moves to the department instead of
 * leaving an unused twin behind.
 *
 * Returns the new registries and the owners in the same positions as given.
 */
export function ownersInDepartments(
  doc: {
    parties: readonly Party[];
    departments: readonly Department[];
    processes: readonly Process[];
  },
  stepId: string,
  ownerIds: readonly string[],
  names: ReadonlyArray<string | undefined>,
  allowMove = true,
): { parties: readonly Party[]; departments: readonly Department[]; ownerIds: string[] } {
  let departments = doc.departments;
  let parties = doc.parties;
  const usedElsewhere = (partyId: string) =>
    doc.processes.some((proc) =>
      proc.steps.some((s) =>
        s.id === stepId
          ? s.contributorIds.includes(partyId)
          : s.ownerId === partyId ||
            s.coOwnerIds.includes(partyId) ||
            s.contributorIds.includes(partyId),
      ),
    );
  const out = ownerIds.map((id, i) => {
    const name = names[i];
    const party = parties.find((p) => p.id === id);
    if (name === undefined || !party) return id;
    const added = addDepartment(departments, name);
    departments = added.departments;
    const target = added.id ?? undefined;
    if (departmentOf(party, departments)?.id === target) return id;
    const existing = partyInDepartment(parties, party.name, target, id);
    if (existing) return existing.id;
    // Not when the same party is listed twice: each entry needs its own lane.
    if (allowMove && !usedElsewhere(id) && ownerIds.indexOf(id) === i) {
      parties = parties.map((p) => (p.id === id ? withDepartment(p, target) : p));
      return id;
    }
    const created = withDepartment(createParty(party.name, parties), target);
    parties = [...parties, created];
    return created.id;
  });
  return { parties, departments, ownerIds: out };
}

/**
 * Bring a file's departments into this workspace when its processes are
 * added: matched by name, the rest created. Returns the merged list and the
 * id each incoming department now goes by.
 */
export function mergeDepartments(
  current: readonly Department[],
  incoming: readonly Department[],
): { departments: readonly Department[]; departmentId: Map<string, string> } {
  let departments = current;
  const departmentId = new Map<string, string>();
  for (const d of incoming) {
    const added = addDepartment(departments, d.name);
    departments = added.departments;
    if (added.id) departmentId.set(d.id, added.id);
  }
  return { departments, departmentId };
}
