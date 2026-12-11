import { describe, expect, it } from "vitest";
import ELK from "elkjs/lib/elk.bundled.js";
import { buildLayoutGraph, laneNodeId } from "../src/graph/build-graph";
import { layoutGraph } from "../src/graph/layout";
import { migrate } from "../src/model/schema";
import { isPartyReferenced, mergeParties } from "../src/model/party";
import { validateProcess } from "../src/model/validate";
import { party, process, step, workspace } from "./fixtures";

const elk = new ELK();

const sales = party("Sales", 0);
const legal = party("Legal", 1);
const parties = [sales, legal];

/** start(a, Sales) -> review(b, Sales + Legal) -> end(c, Sales) */
function shared() {
  return process(
    [
      step({ id: "a", displayNo: 1, type: "start", ownerId: sales.id, next: [{ targetId: "b" }] }),
      step({
        id: "b",
        displayNo: 2,
        name: "Review",
        ownerId: sales.id,
        coOwnerIds: [legal.id],
        next: [{ targetId: "c" }],
      }),
      step({ id: "c", displayNo: 3, type: "end", ownerId: sales.id }),
    ],
    { laneOrder: [sales.id, legal.id] },
  );
}

describe("co-owned steps in the layout graph", () => {
  it("draws the step once per lane with the same links in and out", () => {
    const g = buildLayoutGraph(shared(), parties, "simple");
    const copy = laneNodeId("b", legal.id);
    expect(g.nodes.map((n) => n.id)).toEqual(["a", "b", copy, "c"]);
    expect(g.nodes.find((n) => n.id === copy)).toMatchObject({
      kind: "task",
      laneId: legal.id,
      stepId: "b",
    });
    expect(g.nodes.find((n) => n.id === "b")!.laneId).toBe(sales.id);
    expect(g.edges.map((e) => `${e.from}->${e.to}`).sort()).toEqual(
      ["a->b", `a->${copy}`, "b->c", `${copy}->c`].sort(),
    );
    // Every arrow still belongs to the one step, for selection and team fading.
    expect(g.edges.every((e) => e.sourceStepId !== copy && e.targetStepId !== copy)).toBe(true);
    expect(g.laneOrder).toEqual([sales.id, legal.id]);
  });

  it("keeps each party's copies together when consecutive steps share the parties", () => {
    const p = shared();
    // review(b) -> check(d), both Sales + Legal, then d -> end(c)
    p.steps[1].next = [{ targetId: "d" }];
    p.steps.push(
      step({
        id: "d",
        displayNo: 4,
        type: "decision",
        ownerId: sales.id,
        coOwnerIds: [legal.id],
        next: [
          { targetId: "c", label: "Yes" },
          { targetId: "b", label: "No" },
        ],
      }),
    );
    const g = buildLayoutGraph(p, parties, "simple");
    const bL = laneNodeId("b", legal.id);
    const dL = laneNodeId("d", legal.id);
    const arrows = g.edges.map((e) => `${e.from}->${e.to}`).sort();
    expect(arrows).toEqual(
      [
        "a->b",
        `a->${bL}`,
        "b->d",
        `${bL}->${dL}`,
        "d->c",
        `${dL}->c`,
        "d->b",
        `${dL}->${bL}`,
      ].sort(),
    );
  });

  it("ignores co-owners that are the owner or unknown", () => {
    const p = shared();
    p.steps[1].coOwnerIds = [sales.id, "ghost", legal.id];
    const g = buildLayoutGraph(p, parties, "simple");
    expect(g.nodes.filter((n) => n.stepId === "b")).toHaveLength(2);
  });

  it("inserts a parallel fork before and a join after the copies in BPMN mode", () => {
    const g = buildLayoutGraph(shared(), parties, "bpmn");
    const copy = laneNodeId("b", legal.id);
    // The start is not a task, so no fork gateway; its two arrows fan out directly.
    expect(g.nodes.filter((n) => n.kind === "fork")).toHaveLength(0);
    expect(g.nodes.filter((n) => n.kind === "join").map((n) => n.id)).toEqual(["gw:join:c"]);
    expect(g.edges.some((e) => e.from === "b" && e.to === "gw:join:c")).toBe(true);
    expect(g.edges.some((e) => e.from === copy && e.to === "gw:join:c")).toBe(true);
  });

  it("forks a task that leads into a co-owned step", () => {
    const p = shared();
    p.steps[0].type = "task";
    const g = buildLayoutGraph(p, parties, "bpmn");
    expect(g.nodes.filter((n) => n.kind === "fork").map((n) => n.id)).toEqual(["gw:fork:a"]);
    expect(g.edges.filter((e) => e.from === "gw:fork:a")).toHaveLength(2);
  });

  it("joins at every copy when two steps lead into a co-owned step", () => {
    const p = shared();
    p.steps.push(
      step({ id: "d", displayNo: 4, type: "start", ownerId: legal.id, next: [{ targetId: "b" }] }),
    );
    const g = buildLayoutGraph(p, parties, "bpmn");
    const copy = laneNodeId("b", legal.id);
    expect(
      g.nodes
        .filter((n) => n.kind === "join")
        .map((n) => n.id)
        .sort(),
    ).toEqual(["gw:join:b", `gw:join:${copy}`, "gw:join:c"].sort());
  });

  it("lays out each copy inside its own lane", async () => {
    const g = buildLayoutGraph(shared(), parties, "simple");
    const r = await layoutGraph(g, "horizontal", elk);
    const laneOf = new Map(g.nodes.map((n) => [n.id, n.laneId]));
    for (const n of r.nodes) {
      const lane = r.lanes.find((l) => l.id === laneOf.get(n.id))!;
      expect(n.y).toBeGreaterThanOrEqual(lane.y);
      expect(n.y + n.height).toBeLessThanOrEqual(lane.y + lane.height);
    }
    const b = r.nodes.find((n) => n.id === "b")!;
    const copy = r.nodes.find((n) => n.id === laneNodeId("b", legal.id))!;
    expect(copy.layer).toBe(b.layer);
    expect(copy.y).toBeGreaterThan(b.y);
  });
});

describe("co-owners elsewhere in the model", () => {
  it("flags an unknown co-owner", () => {
    const p = shared();
    p.steps[1].coOwnerIds = ["ghost"];
    const flags = validateProcess(p, { parties });
    expect(flags.filter((f) => f.code === "unknown-party")).toMatchObject([
      { stepId: "b", partyId: "ghost" },
    ]);
  });

  it("counts a co-owner as a reference that blocks deleting the party", () => {
    expect(isPartyReferenced(legal.id, [shared()])).toBe(true);
  });

  it("merges co-owners and drops one that becomes the owner", () => {
    const ws = workspace(parties, [shared()]);
    const merged = mergeParties(ws, sales.id, legal.id);
    expect(merged.processes[0].steps[1]).toMatchObject({ ownerId: sales.id, coOwnerIds: [] });
    const finance = party("Finance", 2);
    const ws2 = workspace([...parties, finance], [shared()]);
    const merged2 = mergeParties(ws2, finance.id, legal.id);
    expect(merged2.processes[0].steps[1].coOwnerIds).toEqual([finance.id]);
  });

  it("loads a file saved before co-owners existed", () => {
    const ws = workspace(parties, [shared()]);
    const json = JSON.parse(JSON.stringify(ws)) as { processes: Array<{ steps: object[] }> };
    for (const s of json.processes[0].steps) delete (s as { coOwnerIds?: string[] }).coOwnerIds;
    const out = migrate(json);
    expect(out.processes[0].steps.every((s) => s.coOwnerIds.length === 0)).toBe(true);
  });
});

describe("cycle breaking with lane copies", () => {
  it("treats the same link as feedback in every lane copy, so copies share a column", async () => {
    const a = party("A", 0);
    const b = party("B", 1);
    const c = party("C", 2);
    // s -> review(A) -> collate(A + B) -> prepare(C) -> ok?(C): No -> collate, Yes -> end
    const proc = process(
      [
        step({ id: "s", displayNo: 1, type: "start", ownerId: a.id, next: [{ targetId: "r" }] }),
        step({ id: "r", displayNo: 2, ownerId: c.id, next: [{ targetId: "col" }] }),
        step({
          id: "col",
          displayNo: 3,
          ownerId: a.id,
          coOwnerIds: [b.id],
          next: [{ targetId: "p" }],
        }),
        step({ id: "p", displayNo: 4, ownerId: c.id, next: [{ targetId: "q" }] }),
        step({
          id: "q",
          displayNo: 5,
          type: "decision",
          ownerId: c.id,
          next: [
            { targetId: "col", label: "No" },
            { targetId: "e", label: "Yes" },
          ],
        }),
        step({ id: "e", displayNo: 6, type: "end", ownerId: c.id }),
      ],
      { laneOrder: [a.id, b.id, c.id] },
    );
    const graph = buildLayoutGraph(proc, [a, b, c], "simple");
    const r = await layoutGraph(graph, "horizontal", elk);
    const layer = (id: string) => r.nodes.find((n) => n.id === id)!.layer;
    expect(layer(laneNodeId("col", b.id))).toBe(layer("col"));
    expect(layer("p")).toBe(layer("col") + 1);
    expect(layer("q")).toBe(layer("p") + 1);
    // Both "No" arrows are loops back into the copies, inside the band.
    const bandBottom = Math.max(...r.lanes.map((l) => l.y + l.height));
    for (const id of ["q->col", `q->${laneNodeId("col", b.id)}`]) {
      const e = r.edges.find((x) => x.id === id)!;
      expect(e.points.length).toBeGreaterThanOrEqual(4);
      expect(Math.max(...e.points.map((pt) => pt.y))).toBeLessThan(bandBottom);
    }
  });

  it("keeps a later-numbered step that links forward to an earlier-numbered one as a forward arrow", async () => {
    const a = party("A", 0);
    // Step 4 was added later and feeds step 2; there is no cycle, so 4 sits before 2.
    const proc = process(
      [
        step({ id: "s", displayNo: 1, type: "start", ownerId: a.id, next: [{ targetId: "late" }] }),
        step({ id: "two", displayNo: 2, ownerId: a.id, next: [{ targetId: "e" }] }),
        step({ id: "e", displayNo: 3, type: "end", ownerId: a.id }),
        step({ id: "late", displayNo: 4, ownerId: a.id, next: [{ targetId: "two" }] }),
      ],
      { laneOrder: [a.id] },
    );
    const graph = buildLayoutGraph(proc, [a], "simple");
    const r = await layoutGraph(graph, "horizontal", elk);
    const layer = (id: string) => r.nodes.find((n) => n.id === id)!.layer;
    expect(layer("late")).toBe(1);
    expect(layer("two")).toBe(2);
    const fwd = r.edges.find((x) => x.id === "late->two")!;
    expect(fwd.points).toHaveLength(2);
  });
});

describe("rows of a lane that holds a shared step", () => {
  it("puts the shared step's copy on the side facing its other copies", async () => {
    const a = party("A", 0);
    const b = party("B", 1);
    const c = party("C", 2);
    // s -> agree(B) -> act(B + C) and code(B); both then lead on to their own ends.
    const build = (laneOrder: string[], coOwner: string) =>
      process(
        [
          step({ id: "s", displayNo: 1, type: "start", ownerId: b.id, next: [{ targetId: "g" }] }),
          step({
            id: "g",
            displayNo: 2,
            ownerId: b.id,
            next: [{ targetId: "act" }, { targetId: "code" }],
          }),
          step({
            id: "act",
            displayNo: 3,
            ownerId: b.id,
            coOwnerIds: [coOwner],
            next: [{ targetId: "e1" }],
          }),
          step({ id: "code", displayNo: 4, ownerId: b.id, next: [{ targetId: "e2" }] }),
          step({ id: "e1", displayNo: 5, type: "end", ownerId: coOwner }),
          step({ id: "e2", displayNo: 6, type: "end", ownerId: b.id }),
        ],
        { laneOrder },
      );
    const y = async (proc: ReturnType<typeof build>, id: string) => {
      const r = await layoutGraph(buildLayoutGraph(proc, [a, b, c], "simple"), "horizontal", elk);
      return r.nodes.find((n) => n.id === id)!.y;
    };
    // Copy in the lane after: the shared step sits last in B, next to it, below the step B holds alone.
    const after = build([a.id, b.id, c.id], c.id);
    expect(await y(after, "act")).toBeGreaterThan(await y(after, "code"));
    // Copy in the lane before: the shared step sits first in B.
    const before = build([a.id, b.id, c.id], a.id);
    expect(await y(before, "act")).toBeLessThan(await y(before, "code"));
  });
});

describe("a step moved on a column to avoid a crossing", () => {
  it("lets an arrow from a lower lane pass beyond ends drawn between it and its target", async () => {
    const a = party("A", 0);
    const b = party("B", 1);
    const c = party("C", 2);
    const d = party("D", 3);
    // provide(A) -> change(A) -> approved (end, B + C); provide -> hold(D) -> leaver(A) -> done(A).
    const proc = process(
      [
        step({ id: "s", displayNo: 1, type: "start", ownerId: a.id, next: [{ targetId: "p" }] }),
        step({
          id: "p",
          displayNo: 2,
          ownerId: a.id,
          next: [{ targetId: "change" }, { targetId: "hold" }],
        }),
        step({ id: "change", displayNo: 3, ownerId: a.id, next: [{ targetId: "approved" }] }),
        step({ id: "leaver", displayNo: 4, ownerId: a.id, next: [{ targetId: "done" }] }),
        step({
          id: "approved",
          displayNo: 5,
          type: "end",
          ownerId: b.id,
          coOwnerIds: [c.id],
        }),
        step({ id: "hold", displayNo: 6, ownerId: d.id, next: [{ targetId: "leaver" }] }),
        step({ id: "done", displayNo: 7, type: "end", ownerId: a.id }),
      ],
      { laneOrder: [a.id, b.id, c.id, d.id] },
    );
    for (const orientation of ["horizontal", "vertical"] as const) {
      const graph = buildLayoutGraph(proc, [a, b, c, d], "simple", orientation);
      const r = await layoutGraph(graph, orientation, elk);
      const layer = (id: string) => r.nodes.find((n) => n.id === id)!.layer;
      // The leaver step sits past the ends, so the arrow up from "hold" turns beyond them.
      expect(layer("leaver")).toBeGreaterThan(layer("approved"));
      expect(layer("done")).toBeGreaterThan(layer("leaver"));
      let crossings = 0;
      const segs = r.edges.flatMap((e) =>
        e.points.slice(1).map((pt, i) => ({ id: e.id, p: e.points[i], q: pt })),
      );
      for (const v of segs) {
        if (Math.abs(v.p.x - v.q.x) > 0.01) continue;
        for (const h of segs) {
          if (h.id === v.id || Math.abs(h.p.y - h.q.y) > 0.01) continue;
          if (
            v.p.x > Math.min(h.p.x, h.q.x) + 0.5 &&
            v.p.x < Math.max(h.p.x, h.q.x) - 0.5 &&
            h.p.y > Math.min(v.p.y, v.q.y) + 0.5 &&
            h.p.y < Math.max(v.p.y, v.q.y) - 0.5
          )
            crossings++;
        }
      }
      expect(crossings).toBe(0);
    }
  });
});
