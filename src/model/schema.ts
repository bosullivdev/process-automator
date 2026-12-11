import { z } from "zod";
import type { Workspace } from "./types";
import { nextColourIndex } from "./party";
import { addDepartment } from "./department";

const nextLinkSchema = z.object({
  targetId: z.string(),
  label: z.string().optional(),
  isDefault: z.boolean().optional(),
  teamIds: z.array(z.string()).optional(),
});

const stepSchema = z.object({
  id: z.string().min(1),
  displayNo: z.number().int().positive(),
  name: z.string(),
  type: z.enum(["start", "task", "decision", "end"]),
  ownerId: z.string().nullable(),
  // Added with co-owned steps; older files load with none.
  coOwnerIds: z.array(z.string()).default([]),
  ownerTeams: z.record(z.string(), z.array(z.string())).optional(),
  next: z.array(nextLinkSchema),
  technology: z.string(),
  contributorIds: z.array(z.string()),
  notes: z.string(),
  // Added with team variants; older files load with every step applying to all teams.
  teamIds: z.array(z.string()).default([]),
  isSubProcess: z.boolean().optional(),
  hasControl: z.boolean().optional(),
  controlRef: z.string().optional(),
  missingInfo: z.boolean().optional(),
  startKind: z.enum(["none", "message", "timer"]).optional(),
  endKind: z.enum(["normal", "terminate"]).optional(),
});

const partySchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  colourIndex: z.number().int().nonnegative(),
  colourOverride: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/, "colourOverride must be a 6-digit hex colour")
    .optional(),
  departmentId: z.string().optional(),
  // Written while the organisation had levels; read once, then replaced by departmentId.
  orgUnitId: z.string().optional(),
});

const departmentSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
});

/** The organisation as files had it while it had levels (teams inside departments). */
const legacyOrgSchema = z.object({
  units: z.array(
    z.object({
      id: z.string().min(1),
      name: z.string(),
      parentId: z.string().optional(),
    }),
  ),
});

const teamSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  // Added after teams first shipped; a missing value is allocated on load.
  colourIndex: z.number().int().nonnegative().optional(),
});

const processSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  owner: z.string().optional(),
  version: z.string().optional(),
  date: z.string().optional(),
  laneOrder: z.array(z.string()),
  steps: z.array(stepSchema),
});

const viewSchema = z.object({
  orientation: z.enum(["horizontal", "vertical"]),
  shapeMode: z.enum(["simple", "bpmn"]),
  theme: z.enum(["system", "light", "dark"]),
  splitRatio: z.number().min(0.2).max(0.8),
  activeProcessId: z.string().nullable(),
  // Added after the first release; older files load with the default.
  annotations: z.enum(["full", "minimal"]).default("full"),
  highlightTeamId: z.string().nullable().default(null),
  teamFocus: z.enum(["highlight", "isolate"]).default("highlight"),
  tableHidden: z.boolean().optional(),
  pinLanes: z.boolean().optional(),
});

export const workspaceV1Schema = z.object({
  schemaVersion: z.literal(1),
  meta: z.object({
    name: z.string(),
    createdAt: z.string(),
    updatedAt: z.string(),
  }),
  parties: z.array(partySchema),
  // Added with team variants; older files load with no teams.
  teams: z.array(teamSchema).default([]),
  // Added with departments; older files load with none.
  departments: z.array(departmentSchema).default([]),
  org: legacyOrgSchema.optional(),
  processes: z.array(processSchema),
  view: viewSchema,
});

export class MigrationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MigrationError";
  }
}

function formatIssues(issues: z.core.$ZodIssue[]): string {
  return issues
    .slice(0, 8)
    .map((i) => {
      const path = i.path.length ? i.path.map(String).join(".") : "(root)";
      return `${path}: ${i.message}`;
    })
    .join("; ");
}

type ParsedParty = z.infer<typeof partySchema>;

/**
 * Files written while the organisation had levels placed each party in a
 * unit: a team, or a department of teams. There is one level now, so the unit
 * a party sat in directly becomes its department. Every unit is kept as a
 * department; two units of the same name in different places are told apart
 * by the unit they sat in ("Finance › Payables").
 */
function upgradeOrganisation(
  current: Workspace["departments"],
  parties: ParsedParty[],
  org: z.infer<typeof legacyOrgSchema> | undefined,
): Pick<Workspace, "departments" | "parties"> {
  let departments: readonly Workspace["departments"][number][] = current;
  const departmentOfUnit = new Map<string, string>();
  const seen = new Set(current.map((d) => d.name.trim().toLowerCase()));
  for (const u of org?.units ?? []) {
    const parent = u.parentId ? org?.units.find((p) => p.id === u.parentId) : undefined;
    const taken = seen.has(u.name.trim().toLowerCase());
    const name = taken && parent ? `${parent.name.trim()} › ${u.name.trim()}` : u.name;
    const added = addDepartment(departments, name);
    departments = added.departments;
    seen.add(name.trim().toLowerCase());
    if (added.id) departmentOfUnit.set(u.id, added.id);
  }
  return {
    departments: [...departments],
    parties: parties.map(({ orgUnitId, ...p }) => {
      const departmentId = p.departmentId ?? (orgUnitId && departmentOfUnit.get(orgUnitId));
      return departmentId ? { ...p, departmentId } : p;
    }),
  };
}

/**
 * Validates an unknown JSON value as a workspace and upgrades older schema
 * versions. Version 1 is the only version today; the upgrade switch exists so
 * future versions have a place to live.
 */
export function migrate(json: unknown): Workspace {
  if (json === null || typeof json !== "object" || Array.isArray(json)) {
    throw new MigrationError("Workspace file must be a JSON object.");
  }
  const version = (json as { schemaVersion?: unknown }).schemaVersion;
  if (typeof version !== "number") {
    throw new MigrationError("Workspace file is missing a numeric schemaVersion.");
  }
  const current: unknown = json;
  switch (version) {
    case 1:
      break;
    default:
      throw new MigrationError(
        `Unsupported schemaVersion ${version}. This app understands version 1.`,
      );
  }
  const result = workspaceV1Schema.safeParse(current);
  if (!result.success) {
    throw new MigrationError(`Workspace file is invalid: ${formatIssues(result.error.issues)}`);
  }
  const data = result.data;
  // Teams saved before they had colours take the lowest free index, in file order.
  const teams: Workspace["teams"] = [];
  for (const t of data.teams) {
    teams.push({ ...t, colourIndex: t.colourIndex ?? nextColourIndex(teams) });
  }
  const { org, ...rest } = data;
  const { departments, parties } = upgradeOrganisation(data.departments, data.parties, org);
  // Assigned over the parsed keys, so the file's key order is kept.
  return { ...rest, parties, teams, departments };
}
