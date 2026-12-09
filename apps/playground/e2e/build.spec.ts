import { expect, test } from "@playwright/test";

test("a spoken build writes, runs and stages a reviewable draft", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => Boolean(window.__lyraTest), undefined, { timeout: 60_000 });
  await expect.poll(() => page.evaluate(() => window.__lyraTest!.editorReady())).toBe(true);

  await page.evaluate(() => {
    const synth = window.speechSynthesis;
    synth.speak = (utterance: SpeechSynthesisUtterance) => {
      window.setTimeout(() => {
        utterance.onend?.(new Event("end") as SpeechSynthesisEvent);
      }, 0);
    };
  });

  const result = await page.evaluate(() =>
    window.__lyraTest!.say("build a function that adds two numbers and logs the result"),
  );
  expect(result).toMatchObject({ kind: "command", commandId: "playground.build" });
  expect(result.slots?.request).toContain("adds two numbers");

  await expect
    .poll(() => page.evaluate(() => window.__lyraTest!.draftNote()), { timeout: 30_000 })
    .toContain("AI:");
  await expect
    .poll(() => page.evaluate(() => window.__lyraTest!.buildPhase()), { timeout: 30_000 })
    .toBe("done");
  await expect(page.getByRole("region", { name: "Build status" })).toContainText("ready");

  const code = await page.evaluate(() => window.__lyraTest!.code());
  expect(code).toContain("function add(a, b)");
  expect(code).toContain("console.log(add(2, 3));");
  expect(code).toContain("function summarize(items)");

  const output = await page.evaluate(() => window.__lyraTest!.output());
  expect(output.join("\n")).toContain("5");
  expect(output.join("\n")).not.toContain("error:");

  const kept = await page.evaluate(() => window.__lyraTest!.say("keep"));
  expect(kept).toMatchObject({ kind: "command", commandId: "playground.keepDraft" });
  await expect.poll(() => page.evaluate(() => window.__lyraTest!.draftNote())).toBeNull();
  expect(await page.evaluate(() => window.__lyraTest!.code())).toContain("function add(a, b)");
  expect(await page.evaluate(() => window.__lyraTest!.buildPhase())).toBe("idle");
});

test("an ordinary written sentence is dictated, not built", async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => Boolean(window.__lyraTest), undefined, { timeout: 60_000 });
  await expect.poll(() => page.evaluate(() => window.__lyraTest!.editorReady())).toBe(true);

  const result = await page.evaluate(() =>
    window.__lyraTest!.say("write a comment saying hello"),
  );
  expect(result.commandId).not.toBe("playground.build");
  expect(await page.evaluate(() => window.__lyraTest!.buildPhase())).toBe("idle");

  await expect.poll(() => page.evaluate(() => window.__lyraTest!.draftNote())).not.toBeNull();
  expect(await page.evaluate(() => window.__lyraTest!.draftNote())).not.toContain("AI:");
  const code = await page.evaluate(() => window.__lyraTest!.code());
  expect(code).not.toContain("function greet");
  expect(code).toContain("write a comment saying hello");
});
