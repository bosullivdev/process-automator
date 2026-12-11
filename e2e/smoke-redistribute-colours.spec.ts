import { expect, test } from "@playwright/test";

test("redistribute colours after deleting a party", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  await page.goto("/");
  await page.evaluate(() => indexedDB.deleteDatabase("process-mapper"));
  await page.reload();

  await page.getByRole("button", { name: "Parties" }).click();
  const sheet = page.getByRole("dialog", { name: "Parties" });
  const row = sheet.getByTestId("colour-redistribute");
  const button = row.getByRole("button", { name: "Redistribute colours" });

  // Twelve parties take the twelve plain colours: nothing to offer.
  for (let i = 1; i <= 12; i++) {
    await sheet.getByLabel("New party name").fill(`Party ${i}`);
    await sheet.getByRole("button", { name: "Add" }).click();
  }
  await expect(sheet.locator("[data-party-id]")).toHaveCount(12);
  await expect(row).toHaveCount(0);

  // The thirteenth is striped and no plain colour is free for it.
  await sheet.getByLabel("New party name").fill("Party 13");
  await sheet.getByRole("button", { name: "Add" }).click();
  await expect(sheet.locator(".stripe-pattern")).toHaveCount(1);
  await expect(row).toContainText("1 of 13 party colours is striped or dotted");
  await expect(button).toBeDisabled();

  // Deleting a party frees a plain colour.
  await sheet.getByLabel("Delete Party 4").click();
  await expect(sheet.locator("[data-party-id]")).toHaveCount(12);
  await expect(row).toContainText("Redistributing leaves none");
  await sheet.getByRole("button", { name: "Close" }).click();

  // The thirteenth party's lane is striped on the map until the colours are redistributed.
  await page.getByTestId("add-step").click();
  await page.getByLabel("Step name").nth(0).fill("A");
  await page.getByLabel("Owner").nth(0).fill("Party 13");
  await page.keyboard.press("Enter");
  const laneStripes = page.locator('svg [fill="url(#lane-stripe)"]');
  await expect(laneStripes).toHaveCount(1);

  await page.getByRole("button", { name: "Parties" }).click();
  await button.click();
  await expect(laneStripes).toHaveCount(0);
  await expect(sheet.locator(".stripe-pattern")).toHaveCount(0);
  await expect(row).toHaveCount(0);

  expect(errors).toEqual([]);
});
