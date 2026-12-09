import { expect, test, type Page } from "@playwright/test";

interface SpokenWindow {
  __spoken: string[];
}

async function openPlayground(page: Page) {
  await page.goto("/");
  await page.waitForFunction(() => Boolean(window.__lyraTest));
  await expect.poll(() => page.evaluate(() => window.__lyraTest!.editorReady())).toBe(true);
  await expect.poll(() => page.evaluate(() => window.__lyraTest!.code())).toContain("function summarize");
}

/** Say something through the real voice dispatch: commands first, then dictation. */
async function say(page: Page, text: string) {
  return page.evaluate((line) => window.__lyraTest!.say(line), text);
}

async function clearSpoken(page: Page) {
  await page.evaluate(() => {
    (window as unknown as SpokenWindow).__spoken.length = 0;
  });
}

async function spoken(page: Page) {
  return page.evaluate(() => (window as unknown as SpokenWindow).__spoken.join(" "));
}

test("a spoken outcome or position reads any archived draft", async ({ page }) => {
  await openPlayground(page);

  // Capture what the app asks speech synthesis to say. Real audio is not needed;
  // ending the utterance immediately also releases the SDK's speech queue.
  await page.evaluate(() => {
    const holder = window as unknown as SpokenWindow;
    holder.__spoken = [];
    const synth = window.speechSynthesis;
    synth.speak = (utterance: SpeechSynthesisUtterance) => {
      holder.__spoken.push(utterance.text);
      window.setTimeout(() => {
        utterance.onend?.(new Event("end") as SpeechSynthesisEvent);
      }, 0);
    };
  });

  // Two archived reviews: one kept, then one discarded (the discard restores the file).
  await say(page, "delete line 2");
  await say(page, "keep");
  await say(page, "delete line 2");
  await say(page, "discard");
  expect(await page.evaluate(() => window.__lyraTest!.drafts())).toEqual({
    count: 2,
    statuses: ["discarded", "kept"],
  });
  expect(await page.evaluate(() => window.__lyraTest!.draftNote())).toBeNull();

  const read = async (phrase: string) => {
    await clearSpoken(page);
    const result = await page.evaluate((line) => window.__lyraTest!.say(line), phrase);
    expect(result.kind, phrase).toBe("command");
    expect(result.commandId, phrase).toBe("playground.describeDraft");
    await expect.poll(() => spoken(page), { message: phrase }).toContain("draft");
    return spoken(page);
  };

  // Positions count from the newest row of the Drafts card: 1 is the discard,
  // 2 is the kept edit — so the second read must reach past the latest entry.
  expect(await read("what changed in the first draft")).toContain("Latest draft, discarded");
  expect(await read("what changed in the second draft")).toContain("Second draft, kept");

  // Outcomes name the same entries; the answer also confirms which row it read.
  expect(await read("what changed in the kept draft")).toContain("Second draft, kept");
  expect(await read("what changed in the last discarded draft")).toContain(
    "Latest draft, discarded",
  );
  expect(await read("what changed in the latest kept draft")).toContain("Second draft, kept");

  // A missing outcome and an out-of-range position explain themselves instead of
  // silently reading the latest draft.
  expect(await read("what changed in the reverted draft")).toContain("no reverted draft");
  expect(await read("what changed in the fifth draft")).toContain("only 2 drafts");

  // With a fresh edit still open, an explicit outcome still means the archive:
  // the live draft is not in the trail yet, and the answer says “Kept”, not “Live”.
  await say(page, "delete line 2");
  expect(await page.evaluate(() => window.__lyraTest!.draftNote())).not.toBeNull();
  expect(await read("what changed in the kept draft")).toContain("Second draft, kept");

  // The card's own “Read diff” button must still review the live draft: it is a
  // click handler, not a selector.
  await clearSpoken(page);
  await page.locator(".patch__read").click();
  await expect.poll(() => spoken(page)).toContain("Live draft");

  await clearSpoken(page);
  await say(page, "read the draft");
  await expect.poll(() => spoken(page)).toContain("Live draft");

  await clearSpoken(page);
  await say(page, "read the draft aloud");
  await expect.poll(() => spoken(page)).toContain("Live draft");

  await clearSpoken(page);
  await say(page, "read this draft out loud");
  await expect.poll(() => spoken(page)).toContain("Live draft");
  await say(page, "discard");
  expect(await page.evaluate(() => window.__lyraTest!.draftNote())).toBeNull();
});
