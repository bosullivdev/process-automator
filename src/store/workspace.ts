import { create } from "zustand";
import { temporal } from "zundo";
import { produce } from "immer";
import type {
  Department,
  NextLink,
  Party,
  Process,
  Step,
  StepType,
  Team,
  ViewSettings,
  Workspace,
} from "../model/types";
import {
  createParty,
  deleteParty as deletePartyPure,
  mergeParties as mergePartiesPure,
  redistributeColours as redistributeColoursPure,
} from "../model/party";
import { assignOwners as assignOwnersPure } from "../model/share";
import {
  addDepartment as addDepartmentPure,
  deleteDepartment as deleteDepartmentPure,
  ownersInDepartments,
  renameDepartment as renameDepartmentPure,
  setPartyDepartment as setPartyDepartmentPure,
} from "../model/department";
import { mergeWorkspace } from "../model/import";
import { applyAlignment as applyAlignmentPure, type AlignAction } from "../model/align";
import {
  mergeSteps as mergeStepsPure,
  setOwnersForTeam as setOwnersForTeamPure,
} from "../model/owner-teams";
import {
  applyScopedNext,
  copyTeamRoute as copyTeamRoutePure,
  createTeam,
  deleteTeam as deleteTeamPure,
  forkStepForTeam as forkStepForTeamPure,
  removeStepFromTeam as removeStepFromTeamPure,
  renameTeam as renameTeamPure,
  stepInTeam,
} from "../model/team";
import type { WorkspaceInfo } from "../persistence/db";
import {
  createEmptyWorkspace,
  createProcess,
  createStep,
  duplicateProcess as duplicatePure,
  nextDisplayNo,
  nowIso,
} from "../model/workspace";

export type SaveStatus = "saved" | "saving" | "unsaved";

/** The options offered in the table's Type dropdown. */
export type StepVariant =
  | "start"
  | "start:message"
  | "start:timer"
  | "task"
  | "task:sub"
  | "decision"
  | "end"
  | "end:terminate";

export function stepVariant(
  step: Pick<Step, "type" | "startKind" | "endKind" | "isSubProcess">,
): StepVariant {
  switch (step.type) {
    case "start":
      return step.startKind === "message" || step.startKind === "timer"
        ? `start:${step.startKind}`
        : "start";
    case "task":
      return step.isSubProcess ? "task:sub" : "task";
    case "end":
      return step.endKind === "terminate" ? "end:terminate" : "end";
    default:
      return "decision";
  }
}

/** Apply a type change to a step in place: links and kind fields are kept consistent. */
function applyType(s: Step, type: StepType): void {
  s.type = type;
  if (type === "end") s.next = [];
  if (type !== "decision") s.next = s.next.map((l) => ({ targetId: l.targetId }));
  if (type !== "start") delete s.startKind;
  if (type !== "end") delete s.endKind;
  if (type !== "task") delete s.isSubProcess;
}

/** Apply a Type dropdown choice to a step in place. */
export function applyVariant(s: Step, variant: StepVariant): void {
  const [type, kind] = variant.split(":") as [StepType, string | undefined];
  applyType(s, type);
  if (type === "start") {
    if (kind === "message" || kind === "timer") s.startKind = kind;
    else delete s.startKind;
  } else if (type === "end") {
    if (kind === "terminate") s.endKind = "terminate";
    else delete s.endKind;
  } else if (type === "task") {
    if (kind === "sub") s.isSubProcess = true;
    else delete s.isSubProcess;
  }
}

/** The undoable part of the state. */
export interface DocState {
  meta: Workspace["meta"];
  parties: Party[];
  teams: Team[];
  departments: Department[];
  processes: Process[];
}

export interface StoreState extends DocState {
  view: ViewSettings;
  selectedStepId: string | null;
  saveStatus: SaveStatus;
  hydrated: boolean;
  /** The stored workspace that is open, and every workspace stored in this browser. */
  workspaceId: string | null;
  workspaceList: WorkspaceInfo[];

  // --- document edits (undoable)
  replaceWorkspace: (ws: Workspace) => void;
  /** Add a file's processes to this workspace, matching parties and teams by name. Undoable. */
  addWorkspace: (ws: Workspace) => void;
  setWorkspaceName: (name: string) => void;

  addStep: (processId: string, opts?: { afterStepId?: string; partial?: Partial<Step> }) => string;
  updateStep: (processId: string, stepId: string, patch: Partial<Step>) => void;
  setStepType: (processId: string, stepId: string, type: StepType) => void;
  /** Set type and its variant (start kind, end kind, sub-process marker) as one undoable edit. */
  setStepVariant: (processId: string, stepId: string, variant: StepVariant) => void;
  setStepOwner: (processId: string, stepId: string, partyId: string | null) => void;
  /**
   * Give a step several responsible teams in one undoable edit: the first
   * becomes the owner, the rest its co-owners; the step stays one row and is
   * drawn in every one of their lanes. One party alone clears the co-owners.
   */
  assignOwners: (processId: string, stepId: string, partyIds: string[]) => void;
  /** Set which parties do the step for one team; other teams' owners are untouched. */
  setOwnersForTeam: (processId: string, stepId: string, partyIds: string[], teamId: string) => void;
  /** Fold one step (typically a team's copy) into another, keeping both teams' routes. */
  mergeSteps: (processId: string, keepId: string, dropId: string) => void;
  /** Make the edit a "compare teams" suggestion describes, as one undoable step. */
  applyAlignment: (processId: string, action: AlignAction) => void;
  setStepNext: (processId: string, stepId: string, next: NextLink[]) => void;
  /** Scope a step to some teams; an empty list means every team. */
  setStepTeams: (processId: string, stepId: string, teamIds: string[]) => void;
  /** Apply a Next edit made in one team's isolated view; other teams' links are untouched. */
  setStepNextForTeam: (processId: string, stepId: string, next: NextLink[], teamId: string) => void;
  /** Take a step out of a team's route, reconnecting the team's arrows around it. */
  removeStepFromTeam: (processId: string, stepId: string, teamId: string) => void;
  /**
   * Give a team its own copy of a shared step, optionally editing the copy in
   * the same undoable step. Returns the copy's id, or null when the step was
   * already the team's alone.
   */
  forkStepForTeam: (
    processId: string,
    stepId: string,
    teamId: string,
    apply?: (copy: Step) => void,
  ) => string | null;
  removeLink: (processId: string, stepId: string, targetId: string) => void;
  deleteStep: (processId: string, stepId: string) => void;
  duplicateStep: (processId: string, stepId: string) => string | null;
  restoreStep: (processId: string, step: Step, index: number) => void;
  /** Reorder table rows. Ids not listed keep their relative order after the listed ones. */
  reorderSteps: (processId: string, orderedIds: string[]) => void;

  addParty: (name: string) => string;
  renameParty: (partyId: string, name: string) => void;
  mergeParties: (survivorId: string, droppedId: string) => void;
  deleteParty: (partyId: string) => void;
  setPartyOverride: (partyId: string, colour: string | undefined) => void;
  /**
   * Hand the party colours out again so as few as possible are striped or
   * dotted, after deletes and merges have freed plain ones. No-op (and no
   * undo entry) when every party already has the plainest colour it can.
   */
  redistributeColours: () => void;

  /** Add a department, or find the one of that name. Returns its id (null for an empty name). */
  addDepartment: (name: string) => string | null;
  renameDepartment: (departmentId: string, name: string) => void;
  /** No-op while a party sits in the department. */
  deleteDepartment: (departmentId: string) => void;
  /**
   * Move a party to a department, or to none, wherever it is used. Returns
   * false, changing nothing, when that department already has a party of the
   * same name.
   */
  setPartyDepartment: (partyId: string, departmentId: string | undefined) => boolean;
  /**
   * The Dept cell: put a step's owners in departments by name, one name per
   * owner (undefined = leave that owner, "" = no department). An owner whose
   * department changes becomes the party of that name in that department,
   * found or created. With `teamId` the change is for that team's owners only.
   */
  setOwnerDepartments: (
    processId: string,
    stepId: string,
    ownerIds: string[],
    names: Array<string | undefined>,
    teamId?: string,
  ) => void;

  /** Create a team; with `from`, it starts with that team's route in the given process. */
  addTeam: (name: string, from?: { teamId: string; processId: string }) => string;
  renameTeam: (teamId: string, name: string) => void;
  /** Give `to` every step and link `from` uses in this process. */
  copyTeamRoute: (processId: string, from: string, to: string) => void;
  /** No-op while the team is referenced by any step or link. */
  deleteTeam: (teamId: string) => void;

  addProcess: (name?: string) => string;
  renameProcess: (processId: string, name: string) => void;
  updateProcessMeta: (
    processId: string,
    patch: Partial<Pick<Process, "owner" | "version" | "date">>,
  ) => void;
  duplicateProcess: (processId: string) => string;
  deleteProcess: (processId: string) => void;
  setLaneOrder: (processId: string, laneOrder: string[]) => void;

  // --- view / transient (not undoable)
  setView: (patch: Partial<ViewSettings>) => void;
  setActiveProcess: (processId: string | null) => void;
  selectStep: (stepId: string | null) => void;
  setSaveStatus: (s: SaveStatus) => void;
  hydrate: (ws: Workspace | undefined) => void;
  setWorkspaces: (workspaceId: string | null, list: WorkspaceInfo[]) => void;
}

function touch(doc: DocState): void {
  doc.meta.updatedAt = nowIso();
}

function findProcess(doc: DocState, processId: string): Process | undefined {
  return doc.processes.find((p) => p.id === processId);
}

function ensureLane(proc: Process, partyId: string | null): void {
  if (partyId && !proc.laneOrder.includes(partyId)) proc.laneOrder.push(partyId);
}

const initial = createEmptyWorkspace();

/** Typing into a cell sets this so consecutive keystrokes share one undo entry. */
let coalesceNext = false;
let lastRecordAt = 0;
const COALESCE_MS = 800;

export const useStore = create<StoreState>()(
  temporal(
    (set, get) => {
      /** Apply an immer recipe to the document part of the state. */
      const edit = (recipe: (doc: DocState) => void, coalesce = false) => {
        coalesceNext = coalesce;
        set((state) =>
          produce(
            {
              meta: state.meta,
              parties: state.parties,
              teams: state.teams,
              departments: state.departments,
              processes: state.processes,
            },
            (d) => {
              recipe(d);
              touch(d);
            },
          ),
        );
        coalesceNext = false;
      };

      return {
        meta: initial.meta,
        parties: initial.parties,
        teams: initial.teams,
        departments: initial.departments,
        processes: initial.processes,
        view: initial.view,
        selectedStepId: null,
        saveStatus: "saved",
        hydrated: false,
        workspaceId: null,
        workspaceList: [],

        replaceWorkspace: (ws) =>
          set({
            meta: ws.meta,
            parties: ws.parties,
            teams: ws.teams,
            departments: ws.departments,
            processes: ws.processes,
            view: ws.view,
            selectedStepId: null,
          }),
        addWorkspace: (ws) => {
          const merged = mergeWorkspace(get(), ws);
          edit((d) => {
            d.parties = merged.parties;
            d.teams = merged.teams;
            d.departments = merged.departments;
            d.processes = merged.processes;
          });
          if (merged.activeProcessId)
            set((s) => ({
              view: { ...s.view, activeProcessId: merged.activeProcessId },
              selectedStepId: null,
            }));
        },
        setWorkspaceName: (name) =>
          edit((d) => {
            d.meta.name = name;
          }),

        addStep: (processId, opts) => {
          const step = createStep({
            displayNo: 1,
            ...opts?.partial,
          });
          edit((d) => {
            const proc = findProcess(d, processId);
            if (!proc) return;
            step.displayNo = nextDisplayNo(proc);
            ensureLane(proc, step.ownerId);
            const idx = opts?.afterStepId
              ? proc.steps.findIndex((s) => s.id === opts.afterStepId)
              : -1;
            if (idx >= 0) proc.steps.splice(idx + 1, 0, step);
            else proc.steps.push(step);
          });
          return step.id;
        },
        updateStep: (processId, stepId, patch) =>
          edit(
            (d) => {
              const proc = findProcess(d, processId);
              const s = proc?.steps.find((x) => x.id === stepId);
              if (!proc || !s) return;
              Object.assign(s, patch);
              if ("ownerId" in patch) ensureLane(proc, s.ownerId);
            },
            // Text edits coalesce; structural edits always get their own entry.
            Object.keys(patch).every((k) =>
              ["name", "technology", "notes", "controlRef"].includes(k),
            ),
          ),
        setStepType: (processId, stepId, type) =>
          edit((d) => {
            const s = findProcess(d, processId)?.steps.find((x) => x.id === stepId);
            if (s) applyType(s, type);
          }),
        setStepVariant: (processId, stepId, variant) =>
          edit((d) => {
            const s = findProcess(d, processId)?.steps.find((x) => x.id === stepId);
            if (s) applyVariant(s, variant);
          }),
        setStepOwner: (processId, stepId, partyId) =>
          edit((d) => {
            const proc = findProcess(d, processId);
            const s = proc?.steps.find((x) => x.id === stepId);
            if (!proc || !s) return;
            s.ownerId = partyId;
            // The new owner is no longer a co-owner; an unassigned step has none.
            s.coOwnerIds = partyId === null ? [] : s.coOwnerIds.filter((c) => c !== partyId);
            ensureLane(proc, partyId);
          }),
        assignOwners: (processId, stepId, partyIds) =>
          edit((d) => {
            const idx = d.processes.findIndex((p) => p.id === processId);
            if (idx < 0) return;
            d.processes[idx] = assignOwnersPure(d.processes[idx], stepId, partyIds);
          }),
        setOwnersForTeam: (processId, stepId, partyIds, teamId) =>
          edit((d) => {
            const idx = d.processes.findIndex((p) => p.id === processId);
            if (idx < 0) return;
            d.processes[idx] = setOwnersForTeamPure(
              d.processes[idx],
              stepId,
              partyIds,
              teamId,
              d.teams.map((t) => t.id),
            );
          }),
        mergeSteps: (processId, keepId, dropId) =>
          edit((d) => {
            const idx = d.processes.findIndex((p) => p.id === processId);
            if (idx < 0) return;
            d.processes[idx] = mergeStepsPure(
              d.processes[idx],
              keepId,
              dropId,
              d.teams.map((t) => t.id),
            );
          }),
        applyAlignment: (processId, action) => {
          edit((d) => {
            const idx = d.processes.findIndex((p) => p.id === processId);
            if (idx < 0) return;
            d.processes[idx] = applyAlignmentPure(
              d.processes[idx],
              action,
              d.teams.map((t) => t.id),
            );
          });
          // A merged or removed step can no longer be the selection.
          const selected = get().selectedStepId;
          const proc = get().processes.find((p) => p.id === processId);
          if (selected && proc && !proc.steps.some((s) => s.id === selected))
            set({ selectedStepId: null });
        },
        setStepNext: (processId, stepId, next) =>
          edit((d) => {
            const s = findProcess(d, processId)?.steps.find((x) => x.id === stepId);
            if (!s) return;
            s.next = next.filter((l) => l.targetId !== stepId);
          }),
        setStepTeams: (processId, stepId, teamIds) =>
          edit((d) => {
            const s = findProcess(d, processId)?.steps.find((x) => x.id === stepId);
            if (s) s.teamIds = [...new Set(teamIds)];
          }),
        setStepNextForTeam: (processId, stepId, next, teamId) =>
          edit((d) => {
            const proc = findProcess(d, processId);
            const s = proc?.steps.find((x) => x.id === stepId);
            if (!proc || !s) return;
            const inRoute = new Set(
              proc.steps.filter((x) => stepInTeam(x, teamId)).map((x) => x.id),
            );
            s.next = applyScopedNext(
              s,
              next.filter((l) => l.targetId !== stepId),
              teamId,
              d.teams.map((t) => t.id),
              inRoute,
            );
          }),
        removeStepFromTeam: (processId, stepId, teamId) =>
          edit((d) => {
            const idx = d.processes.findIndex((p) => p.id === processId);
            if (idx < 0) return;
            d.processes[idx] = removeStepFromTeamPure(
              d.processes[idx],
              stepId,
              teamId,
              d.teams.map((t) => t.id),
            );
          }),
        forkStepForTeam: (processId, stepId, teamId, apply) => {
          let copyId: string | null = null;
          edit((d) => {
            const idx = d.processes.findIndex((p) => p.id === processId);
            if (idx < 0) return;
            const r = forkStepForTeamPure(
              d.processes[idx],
              stepId,
              teamId,
              d.teams.map((t) => t.id),
            );
            d.processes[idx] = r.process;
            copyId = r.copyId;
            const copy = copyId ? r.process.steps.find((s) => s.id === copyId) : undefined;
            if (copy && apply) {
              apply(copy);
              ensureLane(r.process, copy.ownerId);
            }
          });
          return copyId;
        },
        removeLink: (processId, stepId, targetId) =>
          edit((d) => {
            const s = findProcess(d, processId)?.steps.find((x) => x.id === stepId);
            if (!s) return;
            s.next = s.next.filter((l) => l.targetId !== targetId);
          }),
        deleteStep: (processId, stepId) => {
          edit((d) => {
            const proc = findProcess(d, processId);
            if (!proc) return;
            proc.steps = proc.steps.filter((s) => s.id !== stepId);
          });
          if (get().selectedStepId === stepId) set({ selectedStepId: null });
        },
        duplicateStep: (processId, stepId) => {
          const proc = get().processes.find((p) => p.id === processId);
          const src = proc?.steps.find((s) => s.id === stepId);
          if (!proc || !src) return null;
          // eslint-disable-next-line @typescript-eslint/no-unused-vars
          const { id: _srcId, ...rest } = src;
          const copy = createStep({
            ...rest,
            displayNo: nextDisplayNo(proc),
            next: [],
            contributorIds: [...src.contributorIds],
          });
          edit((d) => {
            const p = findProcess(d, processId);
            if (!p) return;
            copy.displayNo = nextDisplayNo(p);
            const idx = p.steps.findIndex((s) => s.id === stepId);
            p.steps.splice(idx + 1, 0, copy);
          });
          return copy.id;
        },
        restoreStep: (processId, step, index) =>
          edit((d) => {
            const proc = findProcess(d, processId);
            if (!proc || proc.steps.some((s) => s.id === step.id)) return;
            proc.steps.splice(Math.min(index, proc.steps.length), 0, step);
            ensureLane(proc, step.ownerId);
          }),

        reorderSteps: (processId, orderedIds) =>
          edit((d) => {
            const proc = findProcess(d, processId);
            if (!proc) return;
            const byId = new Map(proc.steps.map((x) => [x.id, x]));
            const listed = orderedIds.map((id) => byId.get(id)).filter((x): x is Step => !!x);
            const rest = proc.steps.filter((x) => !orderedIds.includes(x.id));
            proc.steps = [...listed, ...rest];
          }),
        addParty: (name) => {
          const party = createParty(name, get().parties);
          edit((d) => {
            d.parties.push(party);
          });
          return party.id;
        },
        renameParty: (partyId, name) =>
          edit((d) => {
            const p = d.parties.find((x) => x.id === partyId);
            if (p) p.name = name.trim();
          }),
        mergeParties: (survivorId, droppedId) =>
          edit((d) => {
            const ws = mergePartiesPure(asWorkspace(d), survivorId, droppedId);
            d.parties = ws.parties;
            d.processes = ws.processes;
          }),
        deleteParty: (partyId) =>
          edit((d) => {
            const ws = deletePartyPure(asWorkspace(d), partyId);
            d.parties = ws.parties;
            d.processes = ws.processes;
          }),
        setPartyOverride: (partyId, colour) =>
          edit((d) => {
            const p = d.parties.find((x) => x.id === partyId);
            if (!p) return;
            if (colour) p.colourOverride = colour;
            else delete p.colourOverride;
          }),
        redistributeColours: () => {
          const next = redistributeColoursPure(get().parties, get().processes);
          if (next === get().parties) return;
          edit((d) => {
            d.parties = [...next];
          });
        },

        addDepartment: (name) => {
          const added = addDepartmentPure(get().departments, name);
          if (added.departments !== get().departments)
            edit((d) => {
              d.departments = [...added.departments];
            });
          return added.id;
        },
        renameDepartment: (departmentId, name) => {
          const next = renameDepartmentPure(get().departments, departmentId, name);
          if (next !== get().departments)
            edit((d) => {
              d.departments = [...next];
            });
        },
        deleteDepartment: (departmentId) => {
          const next = deleteDepartmentPure(get().departments, departmentId, get().parties);
          if (next !== get().departments)
            edit((d) => {
              d.departments = [...next];
            });
        },
        setPartyDepartment: (partyId, departmentId) => {
          const now = get().parties.find((p) => p.id === partyId);
          if (!now) return false;
          if ((now.departmentId ?? undefined) === departmentId) return true;
          const next = setPartyDepartmentPure(
            get().parties,
            get().departments,
            partyId,
            departmentId,
          );
          if (next === get().parties) return false;
          edit((d) => {
            d.parties = [...next];
          });
          return true;
        },
        setOwnerDepartments: (processId, stepId, ownerIds, names, teamId) => {
          const state = get();
          const r = ownersInDepartments(state, stepId, ownerIds, names, !teamId);
          const swap = new Map(ownerIds.map((id, i) => [id, r.ownerIds[i]]));
          const to = (id: string) => swap.get(id) ?? id;
          const moved = ownerIds.some((id) => to(id) !== id);
          if (!moved && r.parties === state.parties && r.departments === state.departments) return;
          edit((d) => {
            d.parties = [...r.parties];
            d.departments = [...r.departments];
            const idx = d.processes.findIndex((p) => p.id === processId);
            if (idx < 0 || !moved) return;
            if (teamId) {
              d.processes[idx] = setOwnersForTeamPure(
                d.processes[idx],
                stepId,
                [...new Set(r.ownerIds)],
                teamId,
                d.teams.map((t) => t.id),
              );
            } else {
              const s = d.processes[idx].steps.find((x) => x.id === stepId);
              if (!s) return;
              s.ownerId = s.ownerId === null ? null : to(s.ownerId);
              s.coOwnerIds = [...new Set(s.coOwnerIds.map(to))].filter((c) => c !== s.ownerId);
              const owners = new Set([s.ownerId, ...s.coOwnerIds]);
              s.contributorIds = s.contributorIds.filter((c) => !owners.has(c));
              if (s.ownerTeams) {
                const scopes: Record<string, string[]> = {};
                for (const [p, scope] of Object.entries(s.ownerTeams))
                  if (!(to(p) in scopes)) scopes[to(p)] = scope;
                s.ownerTeams = scopes;
              }
            }
            // A new lane goes right after the one it took the step from.
            const lanes = d.processes[idx].laneOrder;
            for (const [from, id] of swap) {
              if (from === id || lanes.includes(id)) continue;
              const at = lanes.indexOf(from);
              lanes.splice(at < 0 ? lanes.length : at + 1, 0, id);
            }
          });
        },

        addTeam: (name, from) => {
          const team = createTeam(name, get().teams);
          edit((d) => {
            d.teams.push(team);
            if (!from) return;
            const idx = d.processes.findIndex((p) => p.id === from.processId);
            if (idx < 0) return;
            d.processes[idx] = copyTeamRoutePure(
              d.processes[idx],
              from.teamId,
              team.id,
              d.teams.map((t) => t.id),
            );
          });
          return team.id;
        },
        copyTeamRoute: (processId, from, to) =>
          edit((d) => {
            const idx = d.processes.findIndex((p) => p.id === processId);
            if (idx < 0) return;
            d.processes[idx] = copyTeamRoutePure(
              d.processes[idx],
              from,
              to,
              d.teams.map((t) => t.id),
            );
          }),
        renameTeam: (teamId, name) =>
          edit((d) => {
            d.teams = renameTeamPure(asWorkspace(d), teamId, name).teams;
          }),
        deleteTeam: (teamId) => {
          edit((d) => {
            d.teams = deleteTeamPure(asWorkspace(d), teamId).teams;
          });
          if (get().view.highlightTeamId === teamId && !get().teams.some((t) => t.id === teamId)) {
            set((s) => ({ view: { ...s.view, highlightTeamId: null } }));
          }
        },

        addProcess: (name) => {
          const proc = createProcess(name ?? `Process ${get().processes.length + 1}`);
          edit((d) => {
            d.processes.push(proc);
          });
          set((s) => ({ view: { ...s.view, activeProcessId: proc.id }, selectedStepId: null }));
          return proc.id;
        },
        renameProcess: (processId, name) =>
          edit((d) => {
            const p = findProcess(d, processId);
            if (p) p.name = name;
          }),
        updateProcessMeta: (processId, patch) =>
          edit((d) => {
            const p = findProcess(d, processId);
            if (!p) return;
            for (const key of ["owner", "version", "date"] as const) {
              if (key in patch) {
                const v = patch[key];
                if (v) p[key] = v;
                else delete p[key];
              }
            }
          }),
        duplicateProcess: (processId) => {
          const src = get().processes.find((p) => p.id === processId);
          if (!src) return processId;
          const copy = duplicatePure(src, `${src.name} (copy)`);
          edit((d) => {
            const idx = d.processes.findIndex((p) => p.id === processId);
            d.processes.splice(idx + 1, 0, copy);
          });
          set((s) => ({ view: { ...s.view, activeProcessId: copy.id }, selectedStepId: null }));
          return copy.id;
        },
        deleteProcess: (processId) => {
          let nextActive: string | null = null;
          edit((d) => {
            const idx = d.processes.findIndex((p) => p.id === processId);
            if (idx < 0) return;
            d.processes.splice(idx, 1);
            if (d.processes.length === 0) d.processes.push(createProcess("Process 1"));
            nextActive = d.processes[Math.min(idx, d.processes.length - 1)].id;
          });
          if (get().view.activeProcessId === processId) {
            set((s) => ({
              view: { ...s.view, activeProcessId: nextActive },
              selectedStepId: null,
            }));
          }
        },
        setLaneOrder: (processId, laneOrder) =>
          edit((d) => {
            const p = findProcess(d, processId);
            if (p) p.laneOrder = laneOrder;
          }),

        setView: (patch) => set((s) => ({ view: { ...s.view, ...patch } })),
        setActiveProcess: (processId) =>
          set((s) => ({ view: { ...s.view, activeProcessId: processId }, selectedStepId: null })),
        selectStep: (stepId) => set({ selectedStepId: stepId }),
        setSaveStatus: (saveStatus) => set({ saveStatus }),
        hydrate: (ws) => {
          const base = ws ?? createEmptyWorkspace();
          const activeOk = base.processes.some((p) => p.id === base.view.activeProcessId);
          set({
            meta: base.meta,
            parties: base.parties,
            teams: base.teams ?? [],
            departments: base.departments ?? [],
            processes: base.processes,
            view: {
              ...base.view,
              annotations: base.view.annotations ?? "full",
              highlightTeamId: base.teams?.some((t) => t.id === base.view.highlightTeamId)
                ? base.view.highlightTeamId
                : null,
              teamFocus: base.view.teamFocus ?? "highlight",
              activeProcessId: activeOk
                ? base.view.activeProcessId
                : (base.processes[0]?.id ?? null),
            },
            selectedStepId: null,
            hydrated: true,
            saveStatus: "saved",
          });
          useStore.temporal.getState().clear();
        },
        setWorkspaces: (workspaceId, workspaceList) => set({ workspaceId, workspaceList }),
      };
    },
    {
      partialize: (state) => ({
        meta: state.meta,
        parties: state.parties,
        teams: state.teams,
        departments: state.departments,
        processes: state.processes,
      }),
      equality: (a, b) =>
        a.parties === b.parties &&
        a.teams === b.teams &&
        a.departments === b.departments &&
        a.processes === b.processes &&
        a.meta === b.meta,
      limit: 200,
      handleSet: (handleSet) => (pastState, replace) => {
        const now = Date.now();
        if (coalesceNext && now - lastRecordAt < COALESCE_MS) {
          lastRecordAt = now;
          return;
        }
        lastRecordAt = now;
        // zundo only ever records partial (non-replacing) snapshots here.
        void replace;
        handleSet(pastState);
      },
    },
  ),
);

function asWorkspace(doc: DocState): Workspace {
  return {
    schemaVersion: 1,
    meta: doc.meta,
    parties: doc.parties,
    teams: doc.teams,
    departments: doc.departments,
    processes: doc.processes,
    view: useStore.getState().view,
  };
}

/** Compose a full Workspace object from the store. */
export function selectWorkspace(s: StoreState): Workspace {
  return {
    schemaVersion: 1,
    meta: s.meta,
    parties: s.parties,
    teams: s.teams,
    departments: s.departments,
    processes: s.processes,
    view: s.view,
  };
}

export function getWorkspace(): Workspace {
  return selectWorkspace(useStore.getState());
}

export function selectActiveProcess(s: StoreState): Process | undefined {
  return s.processes.find((p) => p.id === s.view.activeProcessId) ?? s.processes[0];
}

export function undo(): void {
  useStore.temporal.getState().undo();
}
export function redo(): void {
  useStore.temporal.getState().redo();
}
