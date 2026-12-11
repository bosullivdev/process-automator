import { beforeEach, describe, expect, it } from "vitest";
import ELK from "elkjs/lib/elk.bundled.js";
import { strFromU8, unzipSync } from "fflate";
import { buildLayoutGraph } from "../src/graph/build-graph";
import { layoutGraph } from "../src/graph/layout";
import { UNASSIGNED_LANE } from "../src/graph/layout-types";
import { laneLegendName, moveSpan, siblingIndex, siblingSpans } from "../src/graph/lane-blocks";
import {
  addDepartment,
  deleteDepartment,
  groupLanes,
  ownersInDepartments,
  partyInDepartment,
  partyLabel,
  renameDepartment,
  setPartyDepartment,
  splitDepartmentEntry,
} from "../src/model/department";
import { matchParty } from "../src/model/party";
import { mergeWorkspace } from "../src/model/import";
import { migrate } from "../src/model/schema";
import type { Department, Party } from "../src/model/types";
import { createEmptyWorkspace } from "../src/model/workspace";
import { undo, useStore } from "../src/store/workspace";
import { processToCsv } from "../src/export/csv";
import { buildXlsx } from "../src/export/xlsx";
import { buildVsdx } from "../src/export/vsdx";
import { party, process, step, workspace } from "./fixtures";

const elk = new ELK();

/**
 * Faculty { HR, Finance }, Central { HR }, and a Courier in no department.
 * Lanes are deliberately interleaved: the two Faculty lanes are not neighbours.
 */
function fixture() {
  const departments: Department[] = [
    { id: "d-faculty", name: "Faculty" },
    { id: "d-central", name: "Central" },
  ];
  const facultyHr = party("HR", 0, { departmentId: "d-faculty" });
  const centralHr = party("HR", 1, { departmentId: "d-central" });
  const facultyFinance = party("Finance", 2, { departmentId: "d-faculty" });
  const courier = party("Courier", 3);
  const parties = [facultyHr, centralHr, facultyFinance, courier];
  const ids = ["a", "b", "c", "d"];
  const proc = process(
    parties.map((p, i) =>
      step({
        id: ids[i],
        displayNo: i + 1,
        type: i === 0 ? "start" : i === 3 ? "end" : "task",
        ownerId: p.id,
        next: i < 3 ? [{ targetId: ids[i + 1] }] : [],
      }),
    ),
    { laneOrder: parties.map((p) => p.id) },
  );
  return { departments, parties, proc, p: { facultyHr, centralHr, facultyFinance, courier } };
}

describe("departments", () => {
  it("reuses a department of the same name and ignores an empty one", () => {
    const f = fixture();
    const again = addDepartment(f.departments, " faculty ");
    expect(again.id).toBe("d-faculty");
    expect(again.departments).toBe(f.departments);
    const added = addDepartment(f.departments, "Department");
    expect(added.departments.map((d) => d.name)).toEqual(["Faculty", "Central", "Department"]);
    expect(addDepartment(f.departments, "  ").id).toBeNull();
  });

  it("renames a department, refusing an empty name or one already taken", () => {
    const f = fixture();
    expect(renameDepartment(f.departments, "d-faculty", "School")[0].name).toBe("School");
    expect(renameDepartment(f.departments, "d-faculty", "central")).toBe(f.departments);
    expect(renameDepartment(f.departments, "d-faculty", " ")).toBe(f.departments);
  });

  it("blocks deleting a department while a party sits in it", () => {
    const f = fixture();
    expect(deleteDepartment(f.departments, "d-central", f.parties)).toBe(f.departments);
    const emptied = setPartyDepartment(f.parties, f.departments, f.p.centralHr.id, undefined);
    // Refused: the Courier aside, nobody called HR is without a department, so this is fine...
    expect(emptied.find((p) => p.id === f.p.centralHr.id)?.departmentId).toBeUndefined();
    expect(deleteDepartment(f.departments, "d-central", emptied).map((d) => d.name)).toEqual([
      "Faculty",
    ]);
  });

  it("will not move a party into a department that already has one of its name", () => {
    const f = fixture();
    expect(setPartyDepartment(f.parties, f.departments, f.p.centralHr.id, "d-faculty")).toBe(
      f.parties,
    );
    expect(setPartyDepartment(f.parties, f.departments, f.p.courier.id, "nope")).toBe(f.parties);
    const moved = setPartyDepartment(f.parties, f.departments, f.p.courier.id, "d-central");
    expect(moved.find((p) => p.id === f.p.courier.id)?.departmentId).toBe("d-central");
  });

  it("labels a party with its department and finds it by name and department", () => {
    const f = fixture();
    expect(partyLabel(f.p.facultyHr, f.departments)).toBe("HR · Faculty");
    expect(partyLabel(f.p.courier, f.departments)).toBe("Courier");
    expect(partyInDepartment(f.parties, " hr ", "d-central")).toBe(f.p.centralHr);
    expect(partyInDepartment(f.parties, "HR", undefined)).toBeUndefined();
  });

  it("matches a name that exists in several departments to the preferred one", () => {
    const f = fixture();
    const pick = (prefer?: string) => {
      const m = matchParty("hr", f.parties, prefer);
      return m.kind === "exact" ? m.party : null;
    };
    expect(pick("d-central")).toBe(f.p.centralHr);
    expect(pick("d-faculty")).toBe(f.p.facultyHr);
    // No preference: the one in no department, else the first.
    expect(pick()).toBe(f.p.facultyHr);
    const plain = party("HR", 5);
    const m = matchParty("HR", [...f.parties, plain]);
    expect(m.kind === "exact" && m.party).toBe(plain);
  });

  it("splits a Dept entry by position, keeping blanks", () => {
    expect(splitDepartmentEntry("Faculty, Central")).toEqual(["Faculty", "Central"]);
    expect(splitDepartmentEntry("Faculty, –")).toEqual(["Faculty", ""]);
    expect(splitDepartmentEntry(", Central")).toEqual(["", "Central"]);
    expect(splitDepartmentEntry("Faculty")).toEqual(["Faculty"]);
  });
});

describe("putting a step's owners in departments", () => {
  it("moves a party nothing else uses, creating the department", () => {
    const hr = party("HR", 0);
    const proc = process([step({ id: "a", displayNo: 1, ownerId: hr.id })]);
    const r = ownersInDepartments(
      { parties: [hr], departments: [], processes: [proc] },
      "a",
      [hr.id],
      ["Faculty"],
    );
    expect(r.ownerIds).toEqual([hr.id]);
    expect(r.parties).toHaveLength(1);
    expect(r.departments.map((d) => d.name)).toEqual(["Faculty"]);
    expect(r.parties[0].departmentId).toBe(r.departments[0].id);
  });

  it("creates the same name in the new department when other steps use the party", () => {
    const f = fixture();
    const proc = process([
      step({ id: "a", displayNo: 1, ownerId: f.p.facultyFinance.id }),
      step({ id: "b", displayNo: 2, ownerId: f.p.facultyFinance.id }),
    ]);
    const doc = { parties: f.parties, departments: f.departments, processes: [proc] };
    const r = ownersInDepartments(doc, "a", [f.p.facultyFinance.id], ["central"]);
    const created = r.parties.find((p) => p.id === r.ownerIds[0])!;
    expect(created.id).not.toBe(f.p.facultyFinance.id);
    expect(created).toMatchObject({ name: "Finance", departmentId: "d-central", colourIndex: 4 });
    // The original stays where it was, for the other step.
    expect(r.parties.find((p) => p.id === f.p.facultyFinance.id)?.departmentId).toBe("d-faculty");
    expect(r.departments).toBe(f.departments);
  });

  it("uses the party already in that department rather than a second one", () => {
    const f = fixture();
    const doc = { parties: f.parties, departments: f.departments, processes: [f.proc] };
    const r = ownersInDepartments(doc, "a", [f.p.facultyHr.id], ["Central"]);
    expect(r.ownerIds).toEqual([f.p.centralHr.id]);
    expect(r.parties).toBe(f.parties);
  });

  it("takes one name per owner, leaving an owner with no name alone", () => {
    const f = fixture();
    const doc = { parties: f.parties, departments: f.departments, processes: [f.proc] };
    const r = ownersInDepartments(
      doc,
      "a",
      [f.p.facultyHr.id, f.p.facultyFinance.id],
      [undefined, ""],
    );
    expect(r.ownerIds[0]).toBe(f.p.facultyHr.id);
    // Finance is used by step c as well, so step a gets a Finance with no department.
    const plain = r.parties.find((p) => p.id === r.ownerIds[1])!;
    expect(plain.name).toBe("Finance");
    expect(plain.departmentId).toBeUndefined();
  });

  it("never moves the party when the change is for one team only", () => {
    const hr = party("HR", 0);
    const proc = process([step({ id: "a", displayNo: 1, ownerId: hr.id })]);
    const doc = { parties: [hr], departments: [], processes: [proc] };
    const r = ownersInDepartments(doc, "a", [hr.id], ["Faculty"], false);
    expect(r.ownerIds[0]).not.toBe(hr.id);
    expect(r.parties).toHaveLength(2);
  });
});

describe("department boxes on the map", () => {
  const graphOf = (f: ReturnType<typeof fixture>, o: "horizontal" | "vertical" = "horizontal") =>
    buildLayoutGraph(f.proc, f.parties, "simple", o, "full", [], f.departments);

  it("adds nothing when no lane has a department", async () => {
    const f = fixture();
    const parties = f.parties.map(({ departmentId: _d, ...p }) => p as Party);
    const plain = buildLayoutGraph(f.proc, parties, "simple", "horizontal");
    const withDepts = buildLayoutGraph(
      f.proc,
      parties,
      "simple",
      "horizontal",
      "full",
      [],
      f.departments,
    );
    expect(withDepts).toEqual(plain);
    const r = await layoutGraph(withDepts, "horizontal", elk);
    expect(r.groups).toEqual([]);
  });

  it("pulls the lanes of a department together without touching the saved order", () => {
    const f = fixture();
    const before = [...f.proc.laneOrder];
    const g = graphOf(f);
    expect(g.laneOrder).toEqual([
      f.p.facultyHr.id,
      f.p.facultyFinance.id,
      f.p.centralHr.id,
      f.p.courier.id,
    ]);
    expect(f.proc.laneOrder).toEqual(before);
    expect(groupLanes(["a", "b", "c"], () => [])).toEqual(["a", "b", "c"]);
  });

  it("draws one box per department before the titles of its lanes", async () => {
    const f = fixture();
    const r = await layoutGraph(graphOf(f), "horizontal", elk);
    const lane = (p: Party) => r.lanes.find((l) => l.id === p.id)!;
    const box = (name: string) => r.groups.find((b) => b.name === name)!;
    expect(r.groups.map((b) => `${b.column}:${b.name}`).sort()).toEqual(["0:Central", "0:Faculty"]);

    const faculty = box("Faculty");
    expect(faculty.laneIds).toEqual([f.p.facultyHr.id, f.p.facultyFinance.id]);
    expect(faculty.x).toBe(0);
    expect(faculty.y).toBe(lane(f.p.facultyHr).y);
    expect(faculty.y + faculty.height).toBe(
      lane(f.p.facultyFinance).y + lane(f.p.facultyFinance).height,
    );
    expect(lane(f.p.facultyHr).header.x).toBe(faculty.x + faculty.width);
    // Both HR lanes are simply titled HR; the box says which is which.
    expect(lane(f.p.facultyHr).header.lines.join(" ")).toBe("HR");
    expect(lane(f.p.centralHr).header.lines.join(" ")).toBe("HR");

    // A party in no department has its title reach back to the edge of the map.
    expect(lane(f.p.courier).header.x).toBe(0);
  });

  it("puts the boxes above the titles when flow runs top to bottom", async () => {
    const f = fixture();
    const r = await layoutGraph(graphOf(f, "vertical"), "vertical", elk);
    const faculty = r.groups.find((b) => b.name === "Faculty")!;
    const hr = r.lanes.find((l) => l.id === f.p.facultyHr.id)!;
    expect(faculty.y).toBe(0);
    expect(hr.header.y).toBe(faculty.y + faculty.height);
  });

  it("keeps Unassigned last and outside every box", async () => {
    const f = fixture();
    const proc = {
      ...f.proc,
      steps: [...f.proc.steps, step({ id: "z", displayNo: 9, type: "end", ownerId: null })],
    };
    const g = buildLayoutGraph(proc, f.parties, "simple", "horizontal", "full", [], f.departments);
    expect(g.laneOrder[g.laneOrder.length - 1]).toBe(UNASSIGNED_LANE);
    const r = await layoutGraph(g, "horizontal", elk);
    expect(r.groups.some((b) => b.laneIds.includes(UNASSIGNED_LANE))).toBe(false);
  });

  it("is deterministic", async () => {
    const f = fixture();
    const runs: string[] = [];
    for (let i = 0; i < 5; i++)
      runs.push(JSON.stringify(await layoutGraph(graphOf(f), "horizontal", elk)));
    expect(new Set(runs).size).toBe(1);
  });
});

describe("reordering blocks of lanes", () => {
  // Lanes 0-1 Faculty, 2 Central, 3 Courier.
  const groups = [
    { start: 0, end: 1 },
    { start: 2, end: 2 },
  ];

  it("offers a lane only its neighbours in the same department", () => {
    expect(siblingSpans({ start: 0, end: 0 }, groups, 4)).toEqual([
      { start: 0, end: 0 },
      { start: 1, end: 1 },
    ]);
  });

  it("offers a department the other departments and the lanes in none", () => {
    const siblings = siblingSpans({ start: 0, end: 1 }, groups, 4);
    expect(siblings).toEqual([
      { start: 0, end: 1 },
      { start: 2, end: 2 },
      { start: 3, end: 3 },
    ]);
    expect(siblingIndex(siblings, { start: 3, end: 3 })).toBe(2);
    expect(moveSpan(["hr", "fin", "chr", "courier"], siblings, 0, 1)).toEqual([
      "chr",
      "hr",
      "fin",
      "courier",
    ]);
  });

  it("is plain lane reordering when there are no boxes", () => {
    const siblings = siblingSpans({ start: 1, end: 1 }, [], 3);
    expect(siblings).toHaveLength(3);
    expect(moveSpan(["a", "b", "c"], siblings, 1, 0)).toEqual(["b", "a", "c"]);
  });
});

describe("departments in files and the store", () => {
  it("loads a file saved before departments existed", () => {
    const { departments: _d, ...old } = createEmptyWorkspace();
    void _d;
    expect(migrate(JSON.parse(JSON.stringify(old))).departments).toEqual([]);
  });

  it("round-trips departments and the parties in them", () => {
    const f = fixture();
    const ws = { ...workspace(f.parties, [f.proc]), departments: f.departments };
    expect(migrate(JSON.parse(JSON.stringify(ws)))).toEqual(ws);
  });

  it("turns the teams and departments of a file with levels into departments", () => {
    const base = workspace(
      [party("Clerk", 0), party("Head of Finance", 1), party("Picker", 2), party("Courier", 3)],
      [],
    );
    const { departments: _d, ...rest } = base;
    void _d;
    const old = {
      ...rest,
      parties: [
        { ...base.parties[0], orgUnitId: "t1" },
        { ...base.parties[1], orgUnitId: "d1" },
        { ...base.parties[2], orgUnitId: "t2" },
        base.parties[3],
      ],
      org: {
        levels: 3,
        tierNames: ["Squad", "Division"],
        units: [
          { id: "d1", name: "Finance", tier: 2 },
          { id: "d2", name: "Operations", tier: 2 },
          { id: "t1", name: "Payables", tier: 1, parentId: "d1" },
          // The same team name in another department stays a department of its own.
          { id: "t2", name: "Payables", tier: 1, parentId: "d2" },
        ],
      },
    };
    const ws = migrate(JSON.parse(JSON.stringify(old)));
    expect("org" in ws).toBe(false);
    expect(ws.departments.map((d) => d.name)).toEqual([
      "Finance",
      "Operations",
      "Payables",
      "Operations › Payables",
    ]);
    const deptOf = (name: string) => {
      const p = ws.parties.find((x) => x.name === name)!;
      expect("orgUnitId" in p).toBe(false);
      return ws.departments.find((d) => d.id === p.departmentId)?.name;
    };
    // Each party's department is the unit it sat in directly.
    expect(deptOf("Clerk")).toBe("Payables");
    expect(deptOf("Head of Finance")).toBe("Finance");
    expect(deptOf("Picker")).toBe("Operations › Payables");
    expect(deptOf("Courier")).toBeUndefined();
  });

  it("matches parties by name and department when a file is added", () => {
    const f = fixture();
    const incoming = { ...workspace(f.parties, [f.proc]), departments: f.departments };
    const here = party("HR", 0, { departmentId: "x" });
    const current = {
      ...workspace([here, party("Courier", 1)], []),
      departments: [{ id: "x", name: "faculty" }],
    };
    const merged = mergeWorkspace(current, incoming);
    // Faculty is matched by name; Central comes along.
    expect(merged.departments.map((d) => d.name)).toEqual(["faculty", "Central"]);
    // Faculty HR is the party already here; Central HR is another party.
    expect(merged.parties.filter((p) => p.name === "HR")).toHaveLength(2);
    expect(merged.processes[0].steps[0].ownerId).toBe(here.id);
    const central = merged.parties.find((p) => p.id === merged.processes[0].steps[1].ownerId)!;
    expect(partyLabel(central, merged.departments)).toBe("HR · Central");
    expect(merged.parties.filter((p) => p.name === "Courier")).toHaveLength(1);
  });

  describe("store", () => {
    beforeEach(() => {
      useStore.getState().hydrate(createEmptyWorkspace());
    });
    const state = () => useStore.getState();
    const labelOf = (id: string | null) =>
      partyLabel(
        state().parties.find((p) => p.id === id)!,
        state().departments,
      );

    it("builds HR in two departments from the Owner and Dept cells, undoably", () => {
      const pid = state().processes[0].id;
      const hr = state().addParty("HR");
      const a = state().addStep(pid, { partial: { ownerId: hr } });
      const b = state().addStep(pid, { partial: { ownerId: hr } });
      const steps = () => state().processes[0].steps;

      // Two steps use HR, so the first to get a department gets a new party.
      state().setOwnerDepartments(pid, a, [hr], ["Faculty"]);
      expect(labelOf(steps()[0].ownerId)).toBe("HR · Faculty");
      expect(steps()[1].ownerId).toBe(hr);
      // Now only step b uses the original, so it simply moves.
      state().setOwnerDepartments(pid, b, [hr], ["Central"]);
      expect(labelOf(hr)).toBe("HR · Central");
      expect(state().parties).toHaveLength(2);
      // The new lane sits right after the one the step came from.
      expect(state().processes[0].laneOrder).toEqual([hr, steps()[0].ownerId]);

      // Putting step b in Faculty reuses the party there.
      state().setOwnerDepartments(pid, b, [hr], ["faculty"]);
      expect(steps()[1].ownerId).toBe(steps()[0].ownerId);
      expect(state().parties).toHaveLength(2);
      undo();
      expect(steps()[1].ownerId).toBe(hr);

      // Typing the department it already has changes nothing and adds no undo step.
      const before = state().processes;
      state().setOwnerDepartments(pid, b, [hr], ["Central"]);
      expect(state().processes).toBe(before);
    });

    it("keeps a co-owner's team scope when its department changes", () => {
      const pid = state().processes[0].id;
      const hr = state().addParty("HR");
      const fin = state().addParty("Finance");
      const a = state().addStep(pid, {
        partial: { ownerId: hr, coOwnerIds: [fin], ownerTeams: { [fin]: ["t1"] } },
      });
      state().addStep(pid, { partial: { ownerId: fin } });
      state().setOwnerDepartments(pid, a, [hr, fin], [undefined, "Central"]);
      const s = state().processes[0].steps[0];
      expect(s.ownerId).toBe(hr);
      expect(labelOf(s.coOwnerIds[0])).toBe("Finance · Central");
      expect(s.ownerTeams).toEqual({ [s.coOwnerIds[0]]: ["t1"] });
    });

    it("edits the department list undoably", () => {
      const dept = state().addDepartment("Faculty")!;
      const hr = state().addParty("HR");
      expect(state().setPartyDepartment(hr, dept)).toBe(true);
      state().deleteDepartment(dept);
      expect(state().departments).toHaveLength(1);
      // A second HR cannot be moved into the department that has one.
      const other = state().addParty("HR");
      expect(state().setPartyDepartment(other, dept)).toBe(false);
      undo();
      undo();
      expect(state().parties[0].departmentId).toBeUndefined();
      state().deleteDepartment(dept);
      expect(state().departments).toEqual([]);
    });
  });
});

describe("departments in exports", () => {
  async function laidOut(orientation: "horizontal" | "vertical") {
    const f = fixture();
    const graph = buildLayoutGraph(
      f.proc,
      f.parties,
      "simple",
      orientation,
      "full",
      [],
      f.departments,
    );
    const layout = await layoutGraph(graph, orientation, elk);
    return { f, ctx: { process: f.proc, parties: f.parties, teams: [], graph, layout } };
  }

  it("gives the departments a frozen column of merged cells in Excel", async () => {
    const { ctx } = await laidOut("horizontal");
    const sheet = strFromU8(unzipSync(buildXlsx(ctx))["xl/worksheets/sheet1.xml"]);
    for (const name of ["Faculty", "Central", "HR", "Finance", "Courier"])
      expect(sheet).toContain(`>${name}<`);
    expect(sheet).toContain('xSplit="2"');
    // The Courier's title is merged back across the department column.
    expect(sheet).toMatch(/<mergeCell ref="A\d+:B\d+"\/>/);
  });

  it("draws a shape for each box in Visio and names the department in the legend", async () => {
    const { ctx } = await laidOut("horizontal");
    const page = strFromU8(unzipSync(buildVsdx(ctx))["visio/pages/page1.xml"]);
    for (const name of ["Faculty", "Central"]) expect(page).toContain(`<Text>${name}</Text>`);
    expect(page).toContain("HR · Faculty");
    expect(page).toContain("HR · Central");
  });

  it("names a lane with its department for a legend", async () => {
    const { f, ctx } = await laidOut("horizontal");
    expect(laneLegendName("HR", f.p.centralHr.id, ctx.layout.groups)).toBe("HR · Central");
    expect(laneLegendName("Courier", f.p.courier.id, ctx.layout.groups)).toBe("Courier");
  });

  it("has a Dept column after Owner in the CSV", () => {
    const f = fixture();
    const lines = processToCsv(f.proc, f.parties, [], f.departments).split("\r\n");
    expect(lines[0].split(",").slice(2, 4)).toEqual(["Owner", "Dept"]);
    expect(lines[1].split(",").slice(2, 4)).toEqual(["HR", "Faculty"]);
    expect(lines[2].split(",").slice(2, 4)).toEqual(["HR", "Central"]);
    expect(lines[4].split(",").slice(2, 4)).toEqual(["Courier", ""]);
  });
});
