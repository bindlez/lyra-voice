import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";

/**
 * Real speech, not a typed transcript. The fixture is 16 kHz mono PCM of a voice
 * saying “rename total as amount”: the words Whisper hears go through the same
 * gate, repair model and surgical parser a microphone turn does, so this test
 * covers the ears as well as the brain.
 */
const FIXTURE = fileURLToPath(new URL("./fixtures/rename-total.wav", import.meta.url));

async function openPlayground(page: Page) {
  await page.goto("/");
  await page.waitForFunction(() => Boolean(window.__lyraTest));
  await expect.poll(() => page.evaluate(() => window.__lyraTest!.editorReady())).toBe(true);
  await expect.poll(() => page.evaluate(() => window.__lyraTest!.code())).toContain("function summarize");
}

test("a recorded clip is heard by Whisper and becomes a corrected draft", async ({ page }) => {
  // Two first-run downloads: Whisper base (~90 MB) and, if the gate asks, the brain (~275 MB).
  test.setTimeout(600_000);
  await openPlayground(page);

  const audio = (await readFile(FIXTURE)).toString("base64");
  const result = await page.evaluate((clip) => window.__lyraTest!.dictateAudio(clip), audio);

  const heard = `Whisper heard: "${result.transcript}" (repair model: ${result.repaired ? "used" : "not needed"})`;
  console.log(heard);
  await test.info().attach("whisper-transcript.txt", {
    body: `heard: ${result.transcript}\nrepair model used: ${result.repaired}\n`,
    contentType: "text/plain",
  });

  // Pin the ears: silence or noise would not produce these words.
  expect(result.transcript.trim()).not.toBe("");
  expect(result.transcript.toLowerCase()).toContain("total");
  expect(result.transcript.toLowerCase()).toContain("amount");

  const code = await page.evaluate(() => window.__lyraTest!.code());
  expect(code).toContain("let amount = 0;");
  expect(code).toContain("amount += item;");
  expect(code).toContain("return amount / items.length;");
  expect(code).not.toContain("let total = 0;");

  const note = await page.evaluate(() => window.__lyraTest!.draftNote());
  expect(note).toContain("Rename total");
  expect(note).toContain("amount");
});
