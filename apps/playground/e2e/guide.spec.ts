import { expect, test } from "@playwright/test";

test("what's next speaks one concrete edit sentence", async ({ page }) => {
  test.setTimeout(240_000);
  page.on("console", (message) => {
    if (message.text().includes("[lyra]")) console.log(message.text());
  });
  await page.goto("/");
  await page.waitForFunction(() => Boolean(window.__lyraTest));
  await expect.poll(() => page.evaluate(() => window.__lyraTest!.editorReady())).toBe(true);

  await page.evaluate(() => {
    const holder = window as unknown as { __spoken: string[] };
    holder.__spoken = [];
    const synth = window.speechSynthesis;
    synth.speak = (utterance: SpeechSynthesisUtterance) => {
      holder.__spoken.push(utterance.text);
      window.setTimeout(() => {
        utterance.onend?.(new Event("end") as SpeechSynthesisEvent);
      }, 0);
    };
  });

  await page.evaluate(() => window.__lyraTest!.say("what's next"));

  await expect
    .poll(
      () =>
        page.evaluate(
          () => (window as unknown as { __spoken: string[] }).__spoken[0] ?? "",
        ),
      { timeout: 180_000, intervals: [500] },
    )
    .not.toBe("");

  const answer = await page.evaluate(
    () => (window as unknown as { __spoken: string[] }).__spoken[0]!,
  );

  // One sentence, not a paragraph, and an edit rather than a review.
  expect(answer.replace(/[.!?]+$/, "")).not.toMatch(/[.!?]\s/);
  expect(answer).toMatch(
    /^(?:Add|Append|Change|Check|Clear|Comment|Convert|Delete|Drop|Duplicate|Extract|Guard|Handle|Indent|Insert|Join|Log|Make|Move|Outdent|Prepend|Remove|Rename|Replace|Return|Reverse|Rewrite|Select|Set|Simplify|Sort|Split|Swap|Type|Uncomment|Update|Use|Validate|Wrap)\b/,
  );
  // Concrete: it names code that is actually in the starter file.
  expect(answer).toMatch(/\b(?:summarize|items|scores|total|item)\b/);
  expect(answer).not.toContain("console.print");
});
