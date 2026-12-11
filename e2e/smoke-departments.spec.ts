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

test("the Dept column makes the same owner name a separate party in each department", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  await page.setViewportSize({ width: 1500, height: 900 });
  await page.goto("/");
  await page.evaluate(() => indexedDB.deleteDatabase("process-mapper"));
  await page.reload();

  const rows: Array<[name: string, owner: string, dept: string]> = [
    ["Raise request", "HR", "Faculty"],
    ["Check request", "HR", "Central"],
    ["Fund", "Finance", "Faculty"],
    ["Done", "Finance", "Faculty"],
  ];
  await page.getByTestId("add-step").click();
  // Nothing to put in a department until the step has an owner.
  await expect(page.getByLabel("Dept").nth(0)).toBeDisabled();
  for (const [i, [name, owner, dept]] of rows.entries()) {
    await page.getByLabel("Step name").nth(i).fill(name);
    await page.getByLabel("Owner").nth(i).fill(owner);
    await page.keyboard.press("Enter");
    await page.getByLabel("Dept").nth(i).fill(dept);
    await page.keyboard.press("Enter");
    await expect(page.getByLabel("Dept").nth(i)).toHaveValue(dept);
    if (i < rows.length - 1) {
      await page.getByLabel("Step name").nth(i).focus();
      await page.keyboard.press("Enter");
    }
  }
  await page.getByLabel("Step type").nth(0).selectOption("start");
  await page.getByLabel("Step type").nth(3).selectOption("end");
  for (const [i, next] of ["Check request", "Fund", "Done"].entries()) {
    await page.getByLabel("Next steps").nth(i).click();
    await page.getByRole("option", { name: new RegExp(next) }).click();
    await page.keyboard.press("Escape");
  }

  // Three parties, not four and not two: HR twice, Finance once.
  const map = page.getByTestId("map");
  const groups = map.locator("[data-group-id]");
  await expect(map.locator("[data-lane-id]")).toHaveCount(3);
  await expect(groups).toHaveCount(2);
  for (const name of ["Faculty", "Central"])
    await expect(groups.filter({ hasText: name })).toHaveCount(1);
  // The Faculty lanes are drawn together under their box; each HR lane is just "HR".
  const laneNames = () => map.locator("[data-lane-id] text").allTextContents();
  await expect.poll(laneNames).toEqual(["HR", "Finance", "HR"]);

  // The owner list tells the two HRs apart, and picking one fills in its department.
  await page.getByLabel("Owner").nth(3).fill("HR");
  await expect(page.getByRole("option", { name: "HR · Faculty", exact: true })).toBeVisible();
  await page.getByRole("option", { name: "HR · Central", exact: true }).click();
  await expect(page.getByLabel("Dept").nth(3)).toHaveValue("Central");
  await expect(map.locator("[data-lane-id]")).toHaveCount(3);
  // Typing a department that exists offers it rather than making another.
  await page.getByLabel("Dept").nth(3).fill("faculty");
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("Dept").nth(3)).toHaveValue("Faculty");
  await expect(page.getByLabel("Owner").nth(3)).toHaveValue("HR");
  await expect(map.locator("[data-lane-id]")).toHaveCount(3);

  // The Parties sheet lists the departments and each party's place.
  await page.getByRole("button", { name: "Parties" }).click();
  const sheet = page.getByRole("dialog", { name: "Parties" });
  await expect(sheet.locator("[data-party-id]")).toHaveCount(3);
  await expect(sheet.locator("[data-department-id]")).toHaveCount(2);
  await expect(sheet.getByLabel("Remove department Faculty")).toBeDisabled();
  await expect(sheet.getByRole("button", { name: /levels/ })).toHaveCount(0);
  // Two parties of one name cannot share a department.
  await sheet.getByLabel("Department of HR · Central").selectOption({ label: "Faculty" });
  await expect(page.getByText(/already a party called HR in Faculty/)).toBeVisible();
  await expect(sheet.getByLabel("Department of HR · Central").locator("option:checked")).toHaveText(
    "Central",
  );
  // Renaming a department renames it on the map.
  await sheet.getByLabel("Name of department Central").fill("Central Services");
  await page.keyboard.press("Enter");
  await sheet.getByRole("button", { name: "Close" }).click();
  await expect(groups.filter({ hasText: "Central Services" })).toHaveCount(1);
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });

  // A department moves as a block, taking its lanes with it.
  await groups.filter({ hasText: "Faculty" }).hover();
  await map.getByRole("button", { name: "Move Faculty down" }).click();
  await expect.poll(laneNames).toEqual(["HR", "HR", "Finance"]);

  // The exported picture has the boxes, and its legend says which HR is which.
  const [dl] = await Promise.all([
    page.waitForEvent("download"),
    page
      .getByRole("button", { name: "Export" })
      .click()
      .then(() => page.getByRole("menuitem", { name: "Map as SVG" }).click()),
  ]);
  const svg = await readDownload((await dl.path())!);
  for (const name of ["Faculty", "HR · Central Services", "HR · Faculty"])
    expect(svg).toContain(name);

  // It is saved with the workspace.
  await expect(page.getByTestId("save-status")).toHaveText("Saved");
  await page.reload();
  await expect(map.locator("[data-group-id]")).toHaveCount(2);
  await expect(page.getByLabel("Dept").nth(1)).toHaveValue("Central Services");
  expect(errors).toEqual([]);
});
