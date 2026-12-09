import { expect, test, type Page } from "@playwright/test";

async function openPlayground(page: Page) {
  await page.goto("/");
  await page.waitForFunction(() => Boolean(window.__lyraTest));
  await expect.poll(() => page.evaluate(() => window.__lyraTest!.editorReady())).toBe(true);
  await expect
    .poll(() => page.evaluate(() => window.__lyraTest!.code()))
    .toContain("function summarize");
}

test("Ctrl+K searches the real registry and runs the command it finds", async ({ page }) => {
  test.setTimeout(120_000);
  await openPlayground(page);

  // A typed append is a real surgical edit, so it opens a reviewable draft.
  await page.evaluate(() =>
    window.__lyraTest!.dictate('append console.log("from the palette");', "typed"),
  );
  await expect
    .poll(() => page.evaluate(() => window.__lyraTest!.draftNote()))
    .not.toBeNull();

  await expect(page.getByRole("region", { name: "Coding workflow" })).toContainText(
    "Draft ready",
  );

  await page.keyboard.press("Control+k");
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await expect(palette).toBeVisible();
  await palette.getByRole("combobox").fill("keep the draft");
  // The best match sorts first and Enter runs it.
  const first = palette.getByRole("option").first();
  await expect(first).toContainText("Keep draft");
  await page.keyboard.press("Enter");

  await expect(palette).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => window.__lyraTest!.draftNote())).toBeNull();
  expect(await page.evaluate(() => window.__lyraTest!.code())).toContain(
    'console.log("from the palette");',
  );
});

test("gated follow-ups say why they cannot run", async ({ page }) => {
  test.setTimeout(90_000);
  await openPlayground(page);

  await page.keyboard.press("Control+k");
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await expect(palette).toBeVisible();

  await palette.getByRole("combobox").fill("prove it");
  const row = palette.getByRole("option").first();
  await expect(row).toContainText("not available now");

  // The row is aria-disabled; force the click to prove the handler still guards
  // against falling through to dictation.
  await row.click({ force: true });
  await expect(palette).toBeVisible();
  expect(await page.evaluate(() => window.__lyraTest!.draftNote())).toBeNull();

  await page.keyboard.press("Escape");
  await expect(palette).toHaveCount(0);
});

test("Ctrl+Enter inside the palette cannot run the app behind it", async ({ page }) => {
  test.setTimeout(90_000);
  await openPlayground(page);

  const before = await page.evaluate(() => window.__lyraTest!.output());
  await page.keyboard.press("Control+k");
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await expect(palette).toBeVisible();

  await page.keyboard.press("Control+Enter");

  // The modal swallows the app's run shortcut and does not treat the modified
  // Enter as "run the active row".
  await expect(palette).toBeVisible();
  expect(await page.evaluate(() => window.__lyraTest!.output())).toEqual(before);

  await page.keyboard.press("Escape");
  await expect(palette).toHaveCount(0);
});

test("a miss offers to build the request, and Escape closes the palette", async ({ page }) => {
  test.setTimeout(90_000);
  await openPlayground(page);

  await page.keyboard.press("Control+k");
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await expect(palette).toBeVisible();

  await palette.getByRole("combobox").fill("zzzzz");
  await expect(palette.getByText("No command matches “zzzzz”.")).toBeVisible();
  await expect(palette.getByRole("button", { name: /Build “zzzzz”/ })).toBeVisible();
  await expect(palette.getByText("Use the build action above")).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(palette).toHaveCount(0);
});
