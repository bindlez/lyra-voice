import { expect, test, type Page } from "@playwright/test";

const PHRASE = "renaim total too amount";

async function openPlayground(page: Page) {
  await page.goto("/");
  await page.waitForFunction(() => Boolean(window.__lyraTest));
  await expect.poll(() => page.evaluate(() => window.__lyraTest!.editorReady())).toBe(true);
  await expect.poll(() => page.evaluate(() => window.__lyraTest!.code())).toContain("function summarize");
}

/** The model loads from a CDN; retry only a failed fetch, never a successful repair. */
async function dictateWithModel(page: Page, text: string) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await page.evaluate((phrase) => window.__lyraTest!.dictate(phrase, "voice"), text);
    await expect
      .poll(() => page.evaluate(() => window.__lyraTest!.brainState()), { timeout: 90_000 })
      .toMatch(/^(ready|error)$/);
    if ((await page.evaluate(() => window.__lyraTest!.brainState())) === "ready") return;

    await page.evaluate(() => localStorage.removeItem("lyra.playground.workspace.v1"));
    await openPlayground(page);
  }
  expect(await page.evaluate(() => window.__lyraTest!.brainState())).toBe("ready");
}

test("a misheard spoken rename reaches the real local model and becomes a corrected draft", async ({
  page,
}) => {
  // First run downloads the repaired model (~275 MB). Later runs use the browser cache.
  test.setTimeout(300_000);
  await openPlayground(page);

  const before = await page.evaluate(() => window.__lyraTest!.brainState());
  expect(before).toBe("idle");

  await dictateWithModel(page, PHRASE);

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

  // Phase two: “scroes” is not a name in the file, and the few-shot example does
  // not contain “scores” either — so this only passes if the editor context (the
  // names list plus the deterministic “probably means” hint) reaches the model.
  // A reload starts from the starter file and reuses the cached weights. Clear
  // the durable workspace first: otherwise the previous draft would be restored
  // and phase two would inspect the already-renamed file.
  await page.evaluate(() => localStorage.removeItem("lyra.playground.workspace.v1"));
  await page.reload();
  await page.waitForFunction(() => Boolean(window.__lyraTest));
  await expect.poll(() => page.evaluate(() => window.__lyraTest!.editorReady())).toBe(true);
  await expect.poll(() => page.evaluate(() => window.__lyraTest!.brainState())).toBe("idle");

  await dictateWithModel(page, "renaim scroes too amount");
  const second = await page.evaluate(() => window.__lyraTest!.code());
  const after = await page.evaluate(() => ({
    note: window.__lyraTest!.draftNote(),
    notice: window.__lyraTest!.notice(),
  }));
  console.log(`phase two: note=${after.note ?? "-"} notice=${after.notice ?? "-"}`);
  expect(second).toContain("const amount = [12, 8, 19, 4];");
  expect(second).toContain("summarize(amount)");
  expect(second).not.toContain("scroes");
  // The corrected code proves the editor context reached the model. The note
  // is model prose and varies between runs ("Rename scores" vs. the target
  // phrasing), so assert only that it names the rename target.
  expect((await page.evaluate(() => window.__lyraTest!.draftNote()))?.toLowerCase()).toContain(
    "amount",
  );
});

test("plain spoken prose stays literal and never loads the model", async ({ page }) => {
  await openPlayground(page);

  // The second sentence is a generic verb beside a real variable: it used to
  // pass the gate on the name alone and load the repair model.
  const phrases = ["hello there this is a quick note", "make sure the total is right"];
  for (const prose of phrases) {
    await page.evaluate((text) => window.__lyraTest!.dictate(text, "voice"), prose);
  }

  // Nothing async should start: give a runaway model turn a moment to show up.
  await page.waitForTimeout(400);
  expect(await page.evaluate(() => window.__lyraTest!.brainState())).toBe("idle");

  const code = await page.evaluate(() => window.__lyraTest!.code());
  for (const prose of phrases) expect(code).toContain(prose);
  expect(code).toContain("let total = 0;");
  expect(await page.evaluate(() => window.__lyraTest!.notice())).toBeNull();
});

test("typed dictation stays literal and never loads the model", async ({ page }) => {
  await openPlayground(page);

  await page.evaluate((text) => window.__lyraTest!.dictate(text, "typed"), PHRASE);

  expect(await page.evaluate(() => window.__lyraTest!.brainState())).toBe("idle");
  const code = await page.evaluate(() => window.__lyraTest!.code());
  expect(code).toContain(PHRASE);
  expect(code).not.toContain("let amount = 0;");
});
