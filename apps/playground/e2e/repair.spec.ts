import { expect, test, type Page } from "@playwright/test";

const PHRASE = "renaim total too amount";

async function openPlayground(page: Page) {
  await page.goto("/");
  await page.waitForFunction(() => Boolean(window.__lyraTest));
  await expect.poll(() => page.evaluate(() => window.__lyraTest!.editorReady())).toBe(true);
  await expect.poll(() => page.evaluate(() => window.__lyraTest!.code())).toContain("function summarize");
}

test("a misheard spoken rename reaches the real local model and becomes a corrected draft", async ({
  page,
}) => {
  // First run downloads the repaired model (~275 MB). Later runs use the browser cache.
  test.setTimeout(300_000);
  await openPlayground(page);

  const before = await page.evaluate(() => window.__lyraTest!.brainState());
  expect(before).toBe("idle");

  await page.evaluate((text) => window.__lyraTest!.dictate(text, "voice"), PHRASE);

  expect(await page.evaluate(() => window.__lyraTest!.brainState())).toBe("ready");

  const code = await page.evaluate(() => window.__lyraTest!.code());
  expect(code).toContain("let amount = 0;");
  expect(code).toContain("amount += item;");
  expect(code).toContain("return amount / items.length;");
  expect(code).not.toContain("let total = 0;");
  expect(code).not.toContain("total += item;");
  expect(code).not.toContain("return total /");

  const note = await page.evaluate(() => window.__lyraTest!.draftNote());
  expect(note).toBeTruthy();
  expect(note).toContain("Rename total");
  expect(note).toContain("amount");
});

test("typed dictation stays literal and never loads the model", async ({ page }) => {
  await openPlayground(page);

  await page.evaluate((text) => window.__lyraTest!.dictate(text, "typed"), PHRASE);

  expect(await page.evaluate(() => window.__lyraTest!.brainState())).toBe("idle");
  const code = await page.evaluate(() => window.__lyraTest!.code());
  expect(code).toContain(PHRASE);
  expect(code).not.toContain("let amount = 0;");
});
