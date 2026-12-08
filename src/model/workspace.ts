import type { Process, Step, Workspace } from "./types";
import { newId } from "./ids";
import { createOrganisation } from "./org";

export function nowIso(): string {
  return new Date().toISOString();
}

export function createStep(partial: Partial<Step> & { displayNo: number }): Step {
  return {
    id: newId(),
    name: "",
    type: "task",
    ownerId: null,
    coOwnerIds: [],
    next: [],
    technology: "",
    contributorIds: [],
    notes: "",
    teamIds: [],
    ...partial,
  };
}

export function nextDisplayNo(process: Process): number {
  return process.steps.reduce((m, s) => Math.max(m, s.displayNo), 0) + 1;
}

export function createProcess(name: string): Process {
  return { id: newId(), name, laneOrder: [], steps: [] };
}

export function createEmptyWorkspace(name = "Untitled workspace"): Workspace {
  const process = createProcess("Process 1");
  const ts = nowIso();
  return {
    schemaVersion: 1,
    meta: { name, createdAt: ts, updatedAt: ts },
    parties: [],
    teams: [],
    org: createOrganisation(),
    processes: [process],
    view: {
      orientation: "horizontal",
      shapeMode: "simple",
      theme: "system",
      splitRatio: 0.5,
      activeProcessId: process.id,
      annotations: "full",
      highlightTeamId: null,
      teamFocus: "highlight",
    },
  };
}

/** `base`, or `base 2`, `base 3`… when a workspace is already called that (ignoring case). */
export function uniqueName(base: string, taken: string[]): string {
  const norm = (n: string) => n.trim().toLowerCase();
  const used = new Set(taken.map(norm));
  const name = base.trim() || "Untitled workspace";
  if (!used.has(norm(name))) return name;
  let n = 2;
  while (used.has(norm(`${name} ${n}`))) n++;
  return `${name} ${n}`;
}

export function isWorkspaceEmpty(ws: Workspace): boolean {
  return (
    ws.parties.length === 0 &&
    ws.teams.length === 0 &&
    ws.org.units.length === 0 &&
    ws.processes.every((p) => p.steps.length === 0) &&
    ws.processes.length <= 1
  );
}

/** Deep-copy a process with fresh IDs for process and steps, remapping links. */
export function duplicateProcess(process: Process, name: string): Process {
  const idMap = new Map<string, string>();
  for (const s of process.steps) idMap.set(s.id, newId());
  return {
    ...process,
    id: newId(),
    name,
    laneOrder: [...process.laneOrder],
    steps: process.steps.map((s) => ({
      ...s,
      id: idMap.get(s.id)!,
      next: s.next.map((l) => ({ ...l, targetId: idMap.get(l.targetId) ?? l.targetId })),
      contributorIds: [...s.contributorIds],
      teamIds: [...s.teamIds],
    })),
  };
}
