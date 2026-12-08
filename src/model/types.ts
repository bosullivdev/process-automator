export type StepType = "start" | "task" | "decision" | "end";
export type StartKind = "none" | "message" | "timer";
export type EndKind = "normal" | "terminate";

export interface Workspace {
  schemaVersion: 1;
  meta: { name: string; createdAt: string; updatedAt: string };
  parties: Party[];
  /** Variants of a process: steps and links can be scoped to some teams only. */
  teams: Team[];
  /** Where the parties sit in the organisation, and how many levels of it the map shows. */
  org: Organisation;
  processes: Process[];
  view: ViewSettings;
}

/**
 * The organisation the parties sit in. Each lane's title can be preceded by
 * boxes for the units its party belongs to (its team, then that team's
 * department), so the lane titles read as an organisation chart.
 */
export interface Organisation {
  /**
   * How many levels the lane titles show: 1 = the parties alone, 2 = one
   * grouping level before them, 3 = two. Units of a level that is switched
   * off are kept, just not shown or offered.
   */
  levels: OrgLevels;
  /** What each grouping tier is called, nearest the parties first: ["Team", "Department"]. */
  tierNames: string[];
  units: OrgUnit[];
}

export type OrgLevels = 1 | 2 | 3;

/** A box parties sit in: a team (tier 1) or a department of teams (tier 2). */
export interface OrgUnit {
  id: string;
  name: string;
  /** 1 = directly above the parties, 2 = above tier 1. */
  tier: number;
  /** The unit one tier up that this one belongs to, if any. */
  parentId?: string;
}

/**
 * A team that runs its own variant of the processes. Teams are not lanes:
 * their colour appears only on arrows and team pills, never on shapes or lane
 * backgrounds.
 */
export interface Team {
  id: string;
  name: string;
  colourIndex: number; // index into the same palette as parties, allocated among teams
}

export interface Party {
  id: string;
  name: string;
  colourIndex: number; // index into palette, see "Party colours"
  colourOverride?: string; // hex, workspace-wide manual override
  /** The organisation unit the party sits in (see Organisation); absent = none. */
  orgUnitId?: string;
}

export interface Process {
  id: string;
  name: string;
  owner?: string;
  version?: string;
  date?: string;
  laneOrder: string[]; // party IDs, per process
  steps: Step[]; // array order is table row order
}

export interface Step {
  id: string;
  displayNo: number; // 1-based, per process, stable once assigned
  name: string;
  type: StepType;
  ownerId: string | null; // null = Unassigned lane
  /**
   * Further parties that also do this step. The step stays one row; the map
   * draws it once in each co-owner's lane with the same links as the owner's.
   */
  coOwnerIds: string[];
  /**
   * Which teams each party (owner or co-owner) does this step for, by party
   * id. A party with no entry does it for every team the step applies to.
   * Lets one shared step have different owners per team.
   */
  ownerTeams?: Record<string, string[]>;
  next: NextLink[]; // empty allowed only on "end"
  technology: string;
  contributorIds: string[]; // party IDs
  notes: string;
  teamIds: string[]; // team IDs this step applies to; empty = every team
  isSubProcess?: boolean; // visual marker only
  /** The step involves a control (a check, approval or reconciliation documented elsewhere). */
  hasControl?: boolean;
  /** Reference of that control in the user's own controls document, free text. */
  controlRef?: string;
  /** The user has marked the step as still missing information; it is outlined in red. */
  missingInfo?: boolean;
  startKind?: StartKind; // start only
  endKind?: EndKind; // end only
}

export interface NextLink {
  targetId: string; // step ID in the same process
  label?: string; // required on decision, ignored otherwise
  isDefault?: boolean; // decision only, at most one true per step
  teamIds?: string[]; // team IDs this link applies to; empty or absent = every team
}

export interface ViewSettings {
  orientation: "horizontal" | "vertical";
  shapeMode: "simple" | "bpmn";
  theme: "system" | "light" | "dark";
  splitRatio: number; // 0.2 to 0.8
  activeProcessId: string | null;
  /** "full" shows technology and contributors on the map; "minimal" hides them. */
  annotations: "full" | "minimal";
  /** The team whose variant is emphasised, or null for the whole process. */
  highlightTeamId: string | null;
  /** "highlight" fades everything outside the team; "isolate" shows the team's variant alone. */
  teamFocus: "highlight" | "isolate";
  /** The table pane is tucked away so the map fills the window (wide screens only). */
  tableHidden?: boolean;
  /** Lane titles stay at the edge of the map while it is panned, like frozen spreadsheet headers. */
  pinLanes?: boolean;
}
