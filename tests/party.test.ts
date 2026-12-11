import { describe, expect, it } from "vitest";
import {
  deleteParty,
  hasPatternedColour,
  isPartyReferenced,
  levenshtein,
  matchParty,
  mergeParties,
  nextColourIndex,
  partyUsage,
  redistributeColours,
  renameParty,
} from "../src/model/party";
import type { Party } from "../src/model/types";
import { party, process, step, workspace } from "./fixtures";

describe("levenshtein", () => {
  it("computes edit distance", () => {
    expect(levenshtein("", "")).toBe(0);
    expect(levenshtein("abc", "")).toBe(3);
    expect(levenshtein("kitten", "sitting")).toBe(3);
    expect(levenshtein("sales", "sale")).toBe(1);
  });
});

describe("matchParty", () => {
  const parties = [party("Sales Team"), party("Finance"), party("IT")];

  it("exact match is case-insensitive and trimmed", () => {
    const m = matchParty("  sales team ", parties);
    expect(m.kind).toBe("exact");
    if (m.kind === "exact") expect(m.party.name).toBe("Sales Team");
  });

  it("near match on small edit distance", () => {
    const m = matchParty("Finanse", parties);
    expect(m.kind).toBe("near");
    if (m.kind === "near") expect(m.party.name).toBe("Finance");
  });

  it("near match on prefix either way", () => {
    expect(matchParty("Sales", parties).kind).toBe("near");
    expect(matchParty("Sales Team Europe", parties).kind).toBe("near");
  });

  it("new when nothing is close", () => {
    expect(matchParty("Marketing", parties).kind).toBe("new");
    expect(matchParty("", parties).kind).toBe("new");
  });
});

describe("colour index allocation", () => {
  it("takes the lowest free index", () => {
    expect(nextColourIndex([])).toBe(0);
    expect(nextColourIndex([party("a", 0), party("b", 1)])).toBe(2);
    expect(nextColourIndex([party("a", 0), party("b", 2)])).toBe(1);
  });

  it("goes beyond the palette instead of blocking", () => {
    const many = Array.from({ length: 12 }, (_, i) => party(`p${i}`, i));
    expect(nextColourIndex(many)).toBe(12);
  });

  it("releases an index on merge", () => {
    const a = party("A", 0);
    const b = party("B", 1);
    const ws = workspace([a, b], [process([])]);
    const merged = mergeParties(ws, a.id, b.id);
    expect(nextColourIndex(merged.parties)).toBe(1);
  });
});

describe("redistributeColours", () => {
  /** A process in which the given parties each own a step and the others listed only contribute. */
  const using = (owners: Party[], contributors: Party[] = []) =>
    process(
      owners.map((p, i) =>
        step({
          id: `s${i}`,
          displayNo: i + 1,
          ownerId: p.id,
          contributorIds: i === 0 ? contributors.map((c) => c.id) : [],
        }),
      ),
    );
  const indexOf = (out: readonly Party[], p: Party) => out.find((o) => o.id === p.id)!.colourIndex;
  const patterned = (out: readonly Party[]) => out.filter(hasPatternedColour).length;

  it("moves a striped party into the plain colour a deleted party freed", () => {
    const all = Array.from({ length: 13 }, (_, i) => party(`p${i}`, i));
    const left = all.filter((p) => p.colourIndex !== 3);
    expect(patterned(left)).toBe(1);
    const out = redistributeColours(left, [using(left)]);
    expect(patterned(out)).toBe(0);
    expect(indexOf(out, all[12])).toBe(3);
    // Everyone who already had a plain colour keeps it.
    for (const p of left.slice(0, 11)) expect(indexOf(out, p)).toBe(p.colourIndex);
  });

  it("keeps the hue when its plain slot is free", () => {
    const stripedGreen = party("C", 14);
    const out = redistributeColours([party("A", 0), party("B", 1), stripedGreen], []);
    expect(indexOf(out, stripedGreen)).toBe(2);
  });

  it("returns the same array when nothing can be improved", () => {
    const sparse = [party("A", 0), party("B", 5), party("C", 7)];
    expect(redistributeColours(sparse, [])).toBe(sparse);
    const full = Array.from({ length: 13 }, (_, i) => party(`p${i}`, i));
    expect(redistributeColours(full, [using(full)])).toBe(full);
  });

  it("gives plain colours to lane owners before contributors and unused parties", () => {
    const owners = Array.from({ length: 11 }, (_, i) => party(`o${i}`, i));
    const unused = party("Unused", 11);
    const contributor = party("Contributor", 12);
    const lateOwner = party("Late owner", 13);
    const all = [...owners, unused, contributor, lateOwner];
    const out = redistributeColours(all, [using([...owners, lateOwner], [contributor])]);
    // Twelve plain colours, twelve lane owners: the owner created last takes the one the unused party held.
    expect(indexOf(out, lateOwner)).toBe(11);
    for (const p of owners) expect(indexOf(out, p)).toBe(p.colourIndex);
    // The contributor keeps its striped slot and the unused party takes its old hue, striped.
    expect(indexOf(out, contributor)).toBe(12);
    expect(indexOf(out, unused)).toBe(23);
  });

  it("counts co-owners as lane owners", () => {
    const owners = Array.from({ length: 11 }, (_, i) => party(`o${i}`, i));
    const unused = party("Unused", 11);
    const coOwner = party("Co-owner", 12);
    const proc = using(owners);
    proc.steps[0].coOwnerIds = [coOwner.id];
    const out = redistributeColours([...owners, unused, coOwner], [proc]);
    expect(indexOf(out, coOwner)).toBe(11);
    expect(indexOf(out, unused)).toBe(23);
  });

  it("takes a plain colour from a party whose override hides it", () => {
    const plain = Array.from({ length: 12 }, (_, i) => party(`p${i}`, i)).filter(
      (p) => p.colourIndex !== 3,
    );
    const overridden = party("Overridden", 3, { colourOverride: "#123456" });
    const striped = party("Striped", 12);
    const all = [...plain, overridden, striped];
    const out = redistributeColours(all, [using(all)]);
    expect(patterned(out)).toBe(0);
    expect(indexOf(out, striped)).toBe(3);
    expect(indexOf(out, overridden)).toBe(12);
    expect(out.find((p) => p.id === overridden.id)!.colourOverride).toBe("#123456");
  });

  it("leaves an overridden party alone when its index is not needed", () => {
    const parties = [party("A", 0), party("B", 14, { colourOverride: "#123456" })];
    expect(redistributeColours(parties, [])).toBe(parties);
  });

  it("separates parties that share an index", () => {
    const a = party("A", 0);
    const b = party("B", 0);
    const out = redistributeColours([a, b], []);
    expect(indexOf(out, a)).toBe(0);
    expect(indexOf(out, b)).toBe(1);
  });

  it("prefers a striped colour to a dotted one when the plain ones are taken", () => {
    const plain = Array.from({ length: 12 }, (_, i) => party(`p${i}`, i));
    const dotted = party("Dotted", 30);
    const out = redistributeColours([...plain, dotted], []);
    expect(indexOf(out, dotted)).toBe(18);
  });

  it("leaves unique indices and no more patterns than there are parties past twelve", () => {
    const scattered = [40, 3, 3, 27, 12, 0, 19, 19, 31, 8, 25, 14, 13, 36, 5].map((c, i) =>
      party(`p${i}`, c),
    );
    const out = redistributeColours(scattered, [using(scattered.slice(0, 6))]);
    expect(new Set(out.map((p) => p.colourIndex)).size).toBe(scattered.length);
    expect(patterned(out)).toBe(scattered.length - 12);
    expect(Math.max(...out.map((p) => p.colourIndex))).toBeLessThan(24);
    expect(out.map((p) => p.id)).toEqual(scattered.map((p) => p.id));
    // Running it again changes nothing.
    expect(redistributeColours(out, [using(scattered.slice(0, 6))])).toBe(out);
  });
});

describe("mergeParties", () => {
  it("rewrites owners, contributors and lane order across all processes", () => {
    const a = party("A", 0);
    const b = party("B", 1);
    const p1 = process(
      [
        step({ id: "s1", displayNo: 1, ownerId: b.id, contributorIds: [a.id, b.id] }),
        step({ id: "s2", displayNo: 2, ownerId: a.id, contributorIds: [b.id] }),
      ],
      { laneOrder: [b.id, a.id] },
    );
    const p2 = process([step({ id: "s3", displayNo: 1, ownerId: b.id })], { laneOrder: [b.id] });
    const ws = workspace([a, b], [p1, p2]);
    const out = mergeParties(ws, a.id, b.id);
    expect(out.parties.map((p) => p.id)).toEqual([a.id]);
    expect(out.processes[0].steps[0].ownerId).toBe(a.id);
    expect(out.processes[0].steps[0].contributorIds).toEqual([a.id]);
    expect(out.processes[0].steps[1].contributorIds).toEqual([a.id]);
    expect(out.processes[0].laneOrder).toEqual([a.id]);
    expect(out.processes[1].steps[0].ownerId).toBe(a.id);
    expect(out.processes[1].laneOrder).toEqual([a.id]);
  });

  it("is a no-op for unknown or identical ids", () => {
    const a = party("A", 0);
    const ws = workspace([a], [process([])]);
    expect(mergeParties(ws, a.id, a.id)).toBe(ws);
    expect(mergeParties(ws, a.id, "nope")).toBe(ws);
  });
});

describe("rename / delete / usage", () => {
  it("rename is workspace-wide and keeps colour", () => {
    const a = party("A", 4);
    const out = renameParty(workspace([a], []), a.id, "  Alpha ");
    expect(out.parties[0]).toEqual({ ...a, name: "Alpha" });
  });

  it("reports usage per process", () => {
    const a = party("A");
    const p = process([step({ id: "s", displayNo: 1, ownerId: a.id, contributorIds: [a.id] })], {
      name: "Onboarding",
      laneOrder: [a.id],
    });
    const usage = partyUsage(a.id, [p]);
    expect(usage).toEqual([
      {
        processId: p.id,
        processName: "Onboarding",
        asOwner: 1,
        asContributor: 1,
        inLaneOrder: true,
      },
    ]);
    expect(isPartyReferenced(a.id, [p])).toBe(true);
  });

  it("delete is blocked while referenced and allowed otherwise", () => {
    const a = party("A");
    const referenced = workspace([a], [process([step({ id: "s", displayNo: 1, ownerId: a.id })])]);
    expect(deleteParty(referenced, a.id)).toBe(referenced);
    const unreferenced = workspace([a], [process([], { laneOrder: [a.id] })]);
    const out = deleteParty(unreferenced, a.id);
    expect(out.parties).toEqual([]);
    expect(out.processes[0].laneOrder).toEqual([]);
  });
});

describe("partyInitials", () => {
  it("takes two letters from one word or the first letters of two words", async () => {
    const { partyInitials } = await import("../src/model/party");
    expect(partyInitials("Finance")).toBe("FI");
    expect(partyInitials("Customer Service")).toBe("CS");
    expect(partyInitials("R&I")).toBe("RI");
    expect(partyInitials("Staff/Students")).toBe("SS");
    expect(partyInitials("  ")).toBe("?");
  });
});
