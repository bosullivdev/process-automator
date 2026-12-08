import fs from "node:fs";
import { expect, test } from "@playwright/test";

/** A file just downloaded can be held briefly by a virus scanner on Windows; wait for it. */
async function readDownload(path: string): Promise<string> {
  for (let attempt = 0; ; attempt++) {
    try {
      return fs.readFileSync(path, "utf8");
    } catch (err) {
      if (attempt >= 40) throw err;
      await new Promise((r) => setTimeout(r, 250));
    }
  }
}

test("organisation levels put department and team boxes before the lane titles", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto("/");
  await page.evaluate(() => indexedDB.deleteDatabase("process-mapper"));
  await page.reload();

  // Raise invoice (Clerk) -> Pick goods (Picker) -> Approve (Approver) -> Paid (Approver)
  const rows: Array<[name: string, owner: string]> = [
    ["Raise invoice", "Clerk"],
    ["Pick goods", "Picker"],
    ["Approve", "Approver"],
    ["Paid", "Approver"],
  ];
  await page.getByTestId("add-step").click();
  for (const [i, [name, owner]] of rows.entries()) {
    await page.getByLabel("Step name").nth(i).fill(name);
    await page.getByLabel("Owner").nth(i).fill(owner);
    await page.keyboard.press("Enter");
    if (i < rows.length - 1) {
      await page.getByLabel("Step name").nth(i).focus();
      await page.keyboard.press("Enter");
    }
  }
  await page.getByLabel("Step type").nth(0).selectOption("start");
  await page.getByLabel("Step type").nth(3).selectOption("end");
  for (const [i, next] of ["Pick goods", "Approve", "Paid"].entries()) {
    await page.getByLabel("Next steps").nth(i).click();
    await page.getByRole("option", { name: new RegExp(next) }).click();
    await page.keyboard.press("Escape");
  }

  const map = page.getByTestId("map");
  const groups = map.locator("[data-group-id]");
  await expect(map.locator("[data-lane-id]")).toHaveCount(3);
  await expect(groups).toHaveCount(0);

  // Three levels: departments, teams, parties.
  await page.getByRole("button", { name: "Parties" }).click();
  const sheet = page.getByRole("dialog", { name: "Parties" });
  await expect(sheet.getByLabel("Clerk sits in")).toHaveCount(0);
  await sheet.getByRole("button", { name: "3 levels" }).click();
  for (const dept of ["Finance", "Operations"]) {
    await sheet.getByLabel("New department", { exact: true }).fill(dept);
    await page.keyboard.press("Enter");
  }
  await sheet.getByLabel("New team in Finance", { exact: true }).fill("Payables");
  await page.keyboard.press("Enter");
  await sheet.getByLabel("New team in Operations", { exact: true }).fill("Warehouse");
  await page.keyboard.press("Enter");
  await expect(sheet.locator("[data-org-unit-id]")).toHaveCount(4);

  await sheet.getByLabel("Clerk sits in").selectOption({ label: "Finance › Payables" });
  await sheet.getByLabel("Approver sits in").selectOption({ label: "Finance › Payables" });
  await sheet.getByLabel("Picker sits in").selectOption({ label: "Operations › Warehouse" });
  // A unit that holds something cannot be removed.
  await expect(sheet.getByLabel("Remove team Payables")).toBeDisabled();
  await sheet.getByRole("button", { name: "Close" }).click();

  // Two department boxes and two team boxes; the Finance lanes are drawn together.
  await expect(groups).toHaveCount(4);
  for (const name of ["Finance", "Operations", "Payables", "Warehouse"]) {
    await expect(groups.filter({ hasText: name })).toHaveCount(1);
  }
  const laneNames = () => map.locator("[data-lane-id] text").allTextContents();
  await expect.poll(laneNames).toEqual(["Clerk", "Approver", "Picker"]);

  const rect = (loc: ReturnType<typeof map.locator>) =>
    loc.evaluate((el) => {
      const r = el.querySelector("rect")!;
      const n = (a: string) => Number(r.getAttribute(a));
      return { x: n("x"), y: n("y"), w: n("width"), h: n("height") };
    });
  const lane = (name: string) =>
    map.locator("[data-lane-id]").filter({ hasText: name }).locator("g[role=button]").first();
  const finance = await rect(groups.filter({ hasText: "Finance" }));
  const payables = await rect(groups.filter({ hasText: "Payables" }));
  const clerk = await rect(lane("Clerk"));
  const approver = await rect(lane("Approver"));
  // Department, then team, then the lane titles, left to right.
  expect(finance.x).toBe(0);
  expect(payables.x).toBe(finance.x + finance.w);
  expect(clerk.x).toBe(payables.x + payables.w);
  // The department box spans both of its lanes.
  expect(finance.y).toBe(clerk.y);
  expect(finance.y + finance.h).toBe(approver.y + approver.h);
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });

  // Pinned titles carry the boxes with them to the edge of the map.
  await page.getByRole("button", { name: "Pin lanes" }).click();
  const view = (await map.boundingBox())!;
  await page.mouse.move(view.x + view.width / 2, view.y + view.height / 2);
  await page.mouse.wheel(300, 0);
  const pinned = map.locator("[data-pinned-group]");
  await expect(pinned).toHaveCount(4);
  expect((await pinned.locator("rect").first().boundingBox())!.x).toBeCloseTo(view.x, 0);
  await page.mouse.wheel(-300, 0);
  await expect(pinned).toHaveCount(0);
  await page.getByRole("button", { name: "Pin lanes" }).click();

  // A department moves as a block, taking its lanes with it.
  await groups.filter({ hasText: "Finance" }).hover();
  await map.getByRole("button", { name: "Move Finance down" }).click();
  await expect.poll(laneNames).toEqual(["Picker", "Clerk", "Approver"]);
  // A lane moves only inside its team.
  await lane("Approver").hover();
  await expect(map.getByRole("button", { name: "Move lane Approver down" })).toHaveCount(0);
  await map.getByRole("button", { name: "Move lane Approver up" }).click();
  await expect.poll(laneNames).toEqual(["Picker", "Approver", "Clerk"]);

  // The exported picture has the boxes, and none of the hover controls.
  const [dl] = await Promise.all([
    page.waitForEvent("download"),
    page
      .getByRole("button", { name: "Export" })
      .click()
      .then(() => page.getByRole("menuitem", { name: "Map as SVG" }).click()),
  ]);
  const svg = await readDownload((await dl.path())!);
  for (const name of ["Finance", "Operations", "Payables", "Warehouse"])
    expect(svg).toContain(name);
  expect(svg).not.toContain("data-screen-only");
  expect(svg).not.toContain("Move lane");

  // Vertical flow puts the boxes above the titles.
  await page.getByRole("button", { name: "Toggle orientation" }).click();
  await expect(map).toHaveAttribute("data-orientation", "vertical");
  await expect.poll(async () => (await rect(groups.filter({ hasText: "Finance" }))).y).toBe(0);
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT.replace(".png", "-v.png") });

  // Two levels: the departments go, the teams stay; one level: no boxes. Nothing is lost.
  await page.getByRole("button", { name: "Parties" }).click();
  await sheet.getByRole("button", { name: "2 levels" }).click();
  await expect(groups).toHaveCount(2);
  await expect(sheet.getByLabel("Clerk sits in").locator("option:checked")).toHaveText("Payables");
  await sheet.getByRole("button", { name: "Parties only" }).click();
  await expect(groups).toHaveCount(0);
  await sheet.getByRole("button", { name: "3 levels" }).click();
  await expect(groups).toHaveCount(4);
  // The levels are named where they are picked.
  await sheet.getByLabel("Name of level 1").fill("Division");
  await page.keyboard.press("Enter");
  await expect(sheet.getByLabel("New division", { exact: true })).toBeVisible();
  await expect(sheet.getByLabel("Name of level 2")).toHaveValue("Team");
  await sheet.getByRole("button", { name: "Close" }).click();

  // It is saved with the workspace.
  await expect(page.getByTestId("save-status")).toHaveText("Saved");
  await page.reload();
  await expect(map.locator("[data-group-id]")).toHaveCount(4);
  expect(errors).toEqual([]);
});
