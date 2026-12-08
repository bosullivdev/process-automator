import { beforeEach, describe, expect, it } from "vitest";
import ELK from "elkjs/lib/elk.bundled.js";
import { strFromU8, unzipSync } from "fflate";
import { buildLayoutGraph } from "../src/graph/build-graph";
import { layoutGraph } from "../src/graph/layout";
import { UNASSIGNED_LANE } from "../src/graph/layout-types";
import { moveSpan, siblingIndex, siblingSpans } from "../src/graph/lane-blocks";
import {
  addUnit,
  createOrganisation,
  deleteUnit,
  groupLanes,
  partyOrgPath,
  renameUnit,
  setOrgLevels,
  setPartyUnit,
  setTierName,
  setUnitParent,
  shownTiers,
  tierName,
  unitOptions,
} from "../src/model/org";
import { mergeWorkspace } from "../src/model/import";
import { migrate } from "../src/model/schema";
import type { Organisation, Party } from "../src/model/types";
import { createEmptyWorkspace } from "../src/model/workspace";
import { undo, useStore } from "../src/store/workspace";
import { buildXlsx } from "../src/export/xlsx";
import { buildVsdx } from "../src/export/vsdx";
import { party, process, step, workspace } from "./fixtures";

const elk = new ELK();

/**
 * Finance { Payables { Clerk, Approver }, Treasury { Dealer } },
 * Operations { Warehouse { Picker } }, and a Courier in no unit.
 */
function fixture(levels: 1 | 2 | 3 = 3) {
  let org: Organisation = { ...createOrganisation(), levels };
  const add = (name: string, tier: number, parentId?: string) => {
    const r = addUnit(org, name, tier, parentId);
    org = r.org;
    return r.id!;
  };
  const finance = add("Finance", 2);
  const operations = add("Operations", 2);
  const payables = add("Payables", 1, finance);
  const treasury = add("Treasury", 1, finance);
  const warehouse = add("Warehouse", 1, operations);
  const clerk = party("Clerk", 0, { orgUnitId: payables });
  const picker = party("Picker", 1, { orgUnitId: warehouse });
  const approver = party("Approver", 2, { orgUnitId: payables });
  const dealer = party("Dealer", 3, { orgUnitId: treasury });
  const courier = party("Courier", 4);
  const parties = [clerk, picker, approver, dealer, courier];
  const ids = ["a", "b", "c", "d", "e"];
  const proc = process(
    parties.map((p, i) =>
      step({
        id: ids[i],
        displayNo: i + 1,
        type: i === 0 ? "start" : i === 4 ? "end" : "task",
        ownerId: p.id,
        next: i < 4 ? [{ targetId: ids[i + 1] }] : [],
      }),
    ),
    // Deliberately interleaved: the two Payables lanes are not neighbours.
    { laneOrder: parties.map((p) => p.id) },
  );
  return {
    org,
    parties,
    proc,
    units: { finance, operations, payables, treasury, warehouse },
    p: { clerk, picker, approver, dealer, courier },
  };
}

describe("organisation model", () => {
  it("starts with the parties alone and default tier names", () => {
    const org = createOrganisation();
    expect(org.levels).toBe(1);
    expect(shownTiers(org)).toEqual([]);
    expect(tierName(org, 1)).toBe("Team");
    expect(tierName(org, 2)).toBe("Department");
  });

  it("shows one tier at two levels and two at three, outermost first", () => {
    expect(shownTiers({ levels: 2 })).toEqual([1]);
    expect(shownTiers({ levels: 3 })).toEqual([2, 1]);
  });

  it("clamps the number of levels and renames tiers, restoring the default when emptied", () => {
    let org = setOrgLevels(createOrganisation(), 9);
    expect(org.levels).toBe(3);
    expect(setOrgLevels(org, 0).levels).toBe(1);
    org = setTierName(org, 1, " Squad ");
    expect(tierName(org, 1)).toBe("Squad");
    expect(tierName(setTierName(org, 1, ""), 1)).toBe("Team");
  });

  it("gives a party's path at each shown tier", () => {
    const f = fixture(3);
    expect(partyOrgPath(f.p.clerk, f.org).map((u) => u?.name)).toEqual(["Finance", "Payables"]);
    expect(partyOrgPath(f.p.courier, f.org)).toEqual([null, null]);
    // With two levels only the team shows; the department is kept, not shown.
    const two = setOrgLevels(f.org, 2);
    expect(partyOrgPath(f.p.clerk, two).map((u) => u?.name)).toEqual(["Payables"]);
    expect(partyOrgPath(f.p.clerk, setOrgLevels(f.org, 1))).toEqual([]);
  });

  it("lets a party sit straight in a department, with no team", () => {
    const f = fixture(3);
    const [head] = setPartyUnit([party("Head of Finance")], f.org, "x", f.units.finance);
    const placed = { ...head, orgUnitId: f.units.finance };
    expect(partyOrgPath(placed, f.org).map((u) => u?.name ?? null)).toEqual(["Finance", null]);
    // The department level is off at two levels, so nothing shows for it.
    expect(partyOrgPath(placed, setOrgLevels(f.org, 2))).toEqual([null]);
  });

  it("reuses a unit of the same name in the same place, but not one elsewhere", () => {
    const f = fixture();
    const again = addUnit(f.org, " payables ", 1, f.units.finance);
    expect(again.id).toBe(f.units.payables);
    expect(again.org).toBe(f.org);
    const elsewhere = addUnit(f.org, "Payables", 1, f.units.operations);
    expect(elsewhere.id).not.toBe(f.units.payables);
    expect(elsewhere.org.units).toHaveLength(f.org.units.length + 1);
    expect(addUnit(f.org, "  ", 1).id).toBeNull();
  });

  it("renames a unit, refusing an empty name or a sibling's name", () => {
    const f = fixture();
    const renamed = renameUnit(f.org, f.units.payables, "Accounts payable");
    expect(renamed.units.find((u) => u.id === f.units.payables)?.name).toBe("Accounts payable");
    expect(renameUnit(f.org, f.units.payables, "treasury")).toBe(f.org);
    expect(renameUnit(f.org, f.units.payables, " ")).toBe(f.org);
  });

  it("moves a team to another department or out of any", () => {
    const f = fixture();
    const moved = setUnitParent(f.org, f.units.treasury, f.units.operations);
    expect(moved.units.find((u) => u.id === f.units.treasury)?.parentId).toBe(f.units.operations);
    const out = setUnitParent(f.org, f.units.treasury, undefined);
    expect(out.units.find((u) => u.id === f.units.treasury)?.parentId).toBeUndefined();
    // A team cannot sit inside another team.
    expect(setUnitParent(f.org, f.units.treasury, f.units.payables)).toBe(f.org);
  });

  it("blocks deleting a unit while a party or a unit sits in it", () => {
    const f = fixture();
    expect(deleteUnit(f.org, f.units.payables, f.parties)).toBe(f.org);
    expect(deleteUnit(f.org, f.units.finance, [])).toBe(f.org);
    const emptied = setPartyUnit(f.parties, f.org, f.p.dealer.id, undefined);
    expect(emptied.find((p) => p.id === f.p.dealer.id)?.orgUnitId).toBeUndefined();
    const after = deleteUnit(f.org, f.units.treasury, emptied);
    expect(after.units.some((u) => u.id === f.units.treasury)).toBe(false);
  });

  it("offers only the units of the levels that are on", () => {
    const f = fixture(3);
    expect(unitOptions(f.org).map((o) => o.label)).toEqual([
      "Finance",
      "Finance › Payables",
      "Finance › Treasury",
      "Operations",
      "Operations › Warehouse",
    ]);
    expect(unitOptions(setOrgLevels(f.org, 2)).map((o) => o.label)).toEqual([
      "Payables",
      "Treasury",
      "Warehouse",
    ]);
    expect(unitOptions(setOrgLevels(f.org, 1))).toEqual([]);
  });

  it("ignores a parent that is not a higher tier, so a bad file cannot loop", () => {
    const org: Organisation = {
      levels: 3,
      tierNames: [],
      units: [
        { id: "a", name: "A", tier: 1, parentId: "b" },
        { id: "b", name: "B", tier: 1, parentId: "a" },
      ],
    };
    expect(partyOrgPath({ orgUnitId: "a" }, org).map((u) => u?.name ?? null)).toEqual([null, "A"]);
  });
});

describe("grouping lanes by unit", () => {
  it("pulls lanes of one unit together, keeping first-appearance order", () => {
    const f = fixture(3);
    const byId = new Map(f.parties.map((p) => [p.id, p]));
    const grouped = groupLanes(
      f.parties.map((p) => p.id),
      (id) => partyOrgPath(byId.get(id), f.org),
    );
    expect(grouped.map((id) => byId.get(id)!.name)).toEqual([
      "Clerk",
      "Approver",
      "Dealer",
      "Picker",
      "Courier",
    ]);
  });

  it("keeps lanes of a team with no department together", () => {
    const path: Record<string, Array<{ id: string } | null>> = {
      a: [null, { id: "t" }],
      b: [{ id: "d" }, { id: "u" }],
      c: [null, { id: "t" }],
    };
    expect(groupLanes(["a", "b", "c"], (id) => path[id])).toEqual(["a", "c", "b"]);
  });

  it("leaves the order alone when nothing is grouped", () => {
    expect(groupLanes(["a", "b", "c"], () => [])).toEqual(["a", "b", "c"]);
  });
});

describe("organisation boxes on the map", () => {
  it("adds nothing at one level, so the map is as it was", async () => {
    const f = fixture(1);
    const plain = buildLayoutGraph(f.proc, f.parties, "simple", "horizontal");
    const withOrg = buildLayoutGraph(f.proc, f.parties, "simple", "horizontal", "full", [], f.org);
    expect(withOrg).toEqual(plain);
    const r = await layoutGraph(withOrg, "horizontal", elk);
    expect(r.groups).toEqual([]);
    expect(r.lanes.every((l) => l.header.x === 0)).toBe(true);
  });

  it("leaves the lane order in the data untouched", () => {
    const f = fixture(3);
    const before = [...f.proc.laneOrder];
    buildLayoutGraph(f.proc, f.parties, "simple", "horizontal", "full", [], f.org);
    expect(f.proc.laneOrder).toEqual(before);
  });

  it("draws a department box over its teams and a team box over its lanes", async () => {
    const f = fixture(3);
    const g = buildLayoutGraph(f.proc, f.parties, "simple", "horizontal", "full", [], f.org);
    const r = await layoutGraph(g, "horizontal", elk);
    const lane = (p: Party) => r.lanes.find((l) => l.id === p.id)!;
    const box = (name: string) => r.groups.find((b) => b.name === name)!;
    expect(r.groups.map((b) => `${b.column}:${b.name}`).sort()).toEqual([
      "0:Finance",
      "0:Operations",
      "1:Payables",
      "1:Treasury",
      "1:Warehouse",
    ]);

    // Finance spans Clerk, Approver and Dealer; Payables the first two.
    const finance = box("Finance");
    expect(finance.laneIds).toEqual([f.p.clerk.id, f.p.approver.id, f.p.dealer.id]);
    expect(finance.y).toBe(lane(f.p.clerk).y);
    expect(finance.y + finance.height).toBe(lane(f.p.dealer).y + lane(f.p.dealer).height);
    const payables = box("Payables");
    expect(payables.laneIds).toEqual([f.p.clerk.id, f.p.approver.id]);
    expect(payables.y + payables.height).toBe(lane(f.p.approver).y + lane(f.p.approver).height);

    // Left to right: department, team, lane title, each starting where the last ends.
    expect(finance.x).toBe(0);
    expect(payables.x).toBe(finance.x + finance.width);
    expect(lane(f.p.clerk).header.x).toBe(payables.x + payables.width);

    // A party in no unit has its title reach back to the edge of the map.
    const courier = lane(f.p.courier).header;
    expect(courier.x).toBe(0);
    expect(courier.x + courier.width).toBe(lane(f.p.clerk).header.x + lane(f.p.clerk).header.width);

    // Steps start after the whole header block.
    const headEnd = courier.x + courier.width;
    expect(Math.min(...r.nodes.map((n) => n.x))).toBeGreaterThan(headEnd);
  });

  it("puts the boxes above the titles when flow runs top to bottom", async () => {
    const f = fixture(3);
    const g = buildLayoutGraph(f.proc, f.parties, "simple", "vertical", "full", [], f.org);
    const r = await layoutGraph(g, "vertical", elk);
    const finance = r.groups.find((b) => b.name === "Finance")!;
    const payables = r.groups.find((b) => b.name === "Payables")!;
    const clerk = r.lanes.find((l) => l.id === f.p.clerk.id)!;
    expect(finance.y).toBe(0);
    expect(payables.y).toBe(finance.y + finance.height);
    expect(clerk.header.y).toBe(payables.y + payables.height);
    expect(finance.x).toBe(clerk.x);
  });

  it("shows one column of boxes at two levels", async () => {
    const f = fixture(2);
    const g = buildLayoutGraph(f.proc, f.parties, "simple", "horizontal", "full", [], f.org);
    const r = await layoutGraph(g, "horizontal", elk);
    expect(r.groups.map((b) => b.name).sort()).toEqual(["Payables", "Treasury", "Warehouse"]);
    expect(r.groups.every((b) => b.column === 0 && b.x === 0)).toBe(true);
  });

  it("stretches a title over the team column for a party placed straight in a department", async () => {
    const f = fixture(3);
    const parties = setPartyUnit(f.parties, f.org, f.p.dealer.id, f.units.finance);
    const g = buildLayoutGraph(f.proc, parties, "simple", "horizontal", "full", [], f.org);
    const r = await layoutGraph(g, "horizontal", elk);
    const finance = r.groups.find((b) => b.name === "Finance")!;
    const dealer = r.lanes.find((l) => l.id === f.p.dealer.id)!;
    expect(finance.laneIds).toContain(f.p.dealer.id);
    expect(dealer.header.x).toBe(finance.x + finance.width);
    expect(r.groups.some((b) => b.name === "Treasury")).toBe(false);
  });

  it("keeps Unassigned last and outside every box", async () => {
    const f = fixture(3);
    const proc = {
      ...f.proc,
      steps: [...f.proc.steps, step({ id: "z", displayNo: 9, type: "end", ownerId: null })],
    };
    const g = buildLayoutGraph(proc, f.parties, "simple", "horizontal", "full", [], f.org);
    expect(g.laneOrder[g.laneOrder.length - 1]).toBe(UNASSIGNED_LANE);
    const r = await layoutGraph(g, "horizontal", elk);
    expect(r.groups.some((b) => b.laneIds.includes(UNASSIGNED_LANE))).toBe(false);
    expect(r.lanes[r.lanes.length - 1].header.x).toBe(0);
  });

  it("is deterministic", async () => {
    const f = fixture(3);
    const runs: string[] = [];
    for (let i = 0; i < 5; i++) {
      const g = buildLayoutGraph(f.proc, f.parties, "simple", "horizontal", "full", [], f.org);
      runs.push(JSON.stringify(await layoutGraph(g, "horizontal", elk)));
    }
    expect(new Set(runs).size).toBe(1);
  });
});

describe("reordering blocks of lanes", () => {
  // Lanes 0-1 Payables, 2 Treasury (0-2 Finance), 3 Warehouse (3 Operations), 4 Courier.
  const groups = [
    { start: 0, end: 2 },
    { start: 3, end: 3 },
    { start: 0, end: 1 },
    { start: 2, end: 2 },
    { start: 3, end: 3 },
  ];

  it("offers a lane only its neighbours in the same team", () => {
    expect(siblingSpans({ start: 0, end: 0 }, groups, 5)).toEqual([
      { start: 0, end: 0 },
      { start: 1, end: 1 },
    ]);
  });

  it("offers a team the other teams of its department", () => {
    expect(siblingSpans({ start: 0, end: 1 }, groups, 5)).toEqual([
      { start: 0, end: 1 },
      { start: 2, end: 2 },
    ]);
  });

  it("offers a department the other departments and the lanes in none", () => {
    const siblings = siblingSpans({ start: 0, end: 2 }, groups, 5);
    expect(siblings).toEqual([
      { start: 0, end: 2 },
      { start: 3, end: 3 },
      { start: 4, end: 4 },
    ]);
    expect(siblingIndex(siblings, { start: 4, end: 4 })).toBe(2);
  });

  it("moves a lone lane together with the boxes around it", () => {
    // The Treasury lane is the whole of its team, so it moves among Finance's teams.
    expect(siblingSpans({ start: 2, end: 2 }, groups, 5)).toEqual([
      { start: 0, end: 1 },
      { start: 2, end: 2 },
    ]);
  });

  it("moves a block past its neighbour and leaves the rest where it was", () => {
    const order = ["clerk", "approver", "dealer", "picker", "courier"];
    const siblings = siblingSpans({ start: 0, end: 2 }, groups, 5);
    expect(moveSpan(order, siblings, 0, 1)).toEqual([
      "picker",
      "clerk",
      "approver",
      "dealer",
      "courier",
    ]);
    const teams = siblingSpans({ start: 0, end: 1 }, groups, 5);
    expect(moveSpan(order, teams, 0, 1)).toEqual([
      "dealer",
      "clerk",
      "approver",
      "picker",
      "courier",
    ]);
    expect(moveSpan(order, teams, 0, 0)).toEqual(order);
  });

  it("is plain lane reordering when there are no boxes", () => {
    const siblings = siblingSpans({ start: 1, end: 1 }, [], 3);
    expect(siblings).toHaveLength(3);
    expect(moveSpan(["a", "b", "c"], siblings, 1, 0)).toEqual(["b", "a", "c"]);
  });
});

describe("organisation in files and the store", () => {
  it("loads a file saved before organisation levels existed", () => {
    const { org: _org, ...old } = createEmptyWorkspace();
    void _org;
    const ws = migrate(JSON.parse(JSON.stringify(old)));
    expect(ws.org).toEqual(createOrganisation());
  });

  it("round-trips units, levels and placements", () => {
    const f = fixture(3);
    const ws = { ...workspace(f.parties, [f.proc]), org: setTierName(f.org, 1, "Squad") };
    expect(migrate(JSON.parse(JSON.stringify(ws)))).toEqual(ws);
  });

  it("rejects a unit with an impossible tier", () => {
    const ws = createEmptyWorkspace();
    const bad = { ...ws, org: { ...ws.org, units: [{ id: "u", name: "U", tier: 7 }] } };
    expect(() => migrate(JSON.parse(JSON.stringify(bad)))).toThrow(/org\.units/);
  });

  it("brings a new party's units along when a file is added, and leaves known parties alone", () => {
    const f = fixture(3);
    const incoming = workspace(f.parties, [f.proc]);
    incoming.org = f.org;
    const current = workspace([party("Clerk", 0)], []);
    current.org = addUnit({ ...createOrganisation(), levels: 3 }, "Finance", 2).org;
    const merged = mergeWorkspace(current, incoming);

    // Finance is matched by name rather than duplicated.
    expect(merged.org.units.filter((u) => u.name === "Finance")).toHaveLength(1);
    expect(merged.org.levels).toBe(3);
    const by = (name: string) => merged.parties.find((p) => p.name === name)!;
    expect(by("Clerk").orgUnitId).toBeUndefined();
    expect(partyOrgPath(by("Dealer"), merged.org).map((u) => u?.name)).toEqual([
      "Finance",
      "Treasury",
    ]);
    expect(partyOrgPath(by("Picker"), merged.org).map((u) => u?.name)).toEqual([
      "Operations",
      "Warehouse",
    ]);
    // Payables comes along too: the Approver, who is new here, sits in it.
    expect(merged.org.units.some((u) => u.name === "Payables")).toBe(true);
  });

  describe("store", () => {
    beforeEach(() => {
      useStore.getState().hydrate(createEmptyWorkspace());
    });

    it("edits the organisation undoably", () => {
      const s = useStore.getState();
      s.setOrgLevels(3);
      const dept = s.addOrgUnit("Finance", 2)!;
      const team = s.addOrgUnit("Payables", 1, dept)!;
      const clerk = s.addParty("Clerk");
      s.setPartyUnit(clerk, team);
      expect(useStore.getState().parties[0].orgUnitId).toBe(team);

      // Deleting is refused while the party sits in the team.
      useStore.getState().deleteOrgUnit(team);
      expect(useStore.getState().org.units).toHaveLength(2);

      undo();
      expect(useStore.getState().parties[0].orgUnitId).toBeUndefined();
      useStore.getState().deleteOrgUnit(team);
      expect(useStore.getState().org.units.map((u) => u.name)).toEqual(["Finance"]);
      undo();
      expect(useStore.getState().org.units).toHaveLength(2);
    });
  });
});

describe("organisation boxes in exports", () => {
  async function laidOut(orientation: "horizontal" | "vertical") {
    const f = fixture(3);
    const graph = buildLayoutGraph(f.proc, f.parties, "simple", orientation, "full", [], f.org);
    const layout = await layoutGraph(graph, orientation, elk);
    return { process: f.proc, parties: f.parties, teams: [], graph, layout };
  }

  it("gives each tier a column of merged cells in Excel", async () => {
    const ctx = await laidOut("horizontal");
    const files = unzipSync(buildXlsx(ctx));
    const sheet = strFromU8(files["xl/worksheets/sheet1.xml"]);
    for (const name of ["Finance", "Operations", "Payables", "Treasury", "Warehouse", "Courier"]) {
      expect(sheet).toContain(`>${name}<`);
    }
    // Department, team and title columns are frozen.
    expect(sheet).toContain('xSplit="3"');
    // The Courier's title is merged back across the two tier columns.
    expect(sheet).toMatch(/<mergeCell ref="A\d+:C\d+"\/>/);
  });

  it("puts the tiers in rows above the titles in a top-to-bottom Excel sheet", async () => {
    const ctx = await laidOut("vertical");
    const sheet = strFromU8(unzipSync(buildXlsx(ctx))["xl/worksheets/sheet1.xml"]);
    expect(sheet).toContain(">Finance<");
    expect(sheet).not.toContain("xSplit");
  });

  it("draws a shape for each box in Visio", async () => {
    const ctx = await laidOut("horizontal");
    const page = strFromU8(unzipSync(buildVsdx(ctx))["visio/pages/page1.xml"]);
    for (const name of ["Finance", "Operations", "Payables", "Treasury", "Warehouse"]) {
      expect(page).toContain(`<Text>${name}</Text>`);
    }
  });
});
