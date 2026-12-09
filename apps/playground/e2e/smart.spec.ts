import { expect, test, type Page } from "@playwright/test";

interface SpokenWindow {
  __spoken: string[];
}

async function boot(page: Page) {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => Boolean(window.__lyraTest), undefined, { timeout: 60_000 });
  await expect.poll(() => page.evaluate(() => window.__lyraTest!.editorReady())).toBe(true);
}

async function stubSpeech(page: Page) {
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
}

async function clearSpoken(page: Page) {
  await page.evaluate(() => {
    (window as unknown as SpokenWindow).__spoken.length = 0;
  });
}

async function spoken(page: Page) {
  return page.evaluate(() => (window as unknown as SpokenWindow).__spoken.join(" "));
}

async function say(page: Page, text: string) {
  return page.evaluate((line) => window.__lyraTest!.say(line), text);
}

test("a follow-up revises the function the last build wrote", async ({ page }) => {
  test.setTimeout(90_000);
  await boot(page);
  await stubSpeech(page);

  const built = await say(page, "build a function that reverses a string");
  expect(built).toMatchObject({ kind: "command", commandId: "playground.build" });
  await expect
    .poll(() => page.evaluate(() => window.__lyraTest!.buildPhase()), { timeout: 30_000 })
    .toBe("done");
  expect(await page.evaluate(() => window.__lyraTest!.code())).toContain("function reverse(text)");

  expect((await say(page, "keep")).commandId).toBe("playground.keepDraft");
  await expect.poll(() => page.evaluate(() => window.__lyraTest!.draftNote())).toBeNull();

  const follow = await say(page, "rename it to flip");
  expect(follow).toMatchObject({ kind: "command", commandId: "playground.revise" });
  const card = page.getByRole("region", { name: "Build status" });
  await expect(card).toContainText("Following up on");
  await expect(card).toContainText("reverses a string");
  await expect.poll(() => page.evaluate(() => window.__lyraTest!.buildPhase())).toBe("done");

  const code = await page.evaluate(() => window.__lyraTest!.code());
  expect(code).toContain("function flip(text)");
  expect(code).not.toContain("function reverse(text)");
  // The method on the string is not a call to the old function: a dumb rename
  // would turn `.reverse()` into `.flip()` and break the function.
  expect(code).toContain('.reverse().join("")');
  expect(code).toContain('console.log(flip("hello world"));');
  expect(code.match(/function flip\(/g)).toHaveLength(1);

  const output = await page.evaluate(() => window.__lyraTest!.output().join("\n"));
  expect(output).toContain("dlrow olleh");
  expect(output).not.toContain("error:");
});

test("a failed follow-up is fixed in place instead of appending a second function", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await boot(page);
  await stubSpeech(page);

  await say(page, "build a function that reverses a string");
  await expect
    .poll(() => page.evaluate(() => window.__lyraTest!.buildPhase()), { timeout: 30_000 })
    .toBe("done");
  expect((await say(page, "keep")).commandId).toBe("playground.keepDraft");
  await expect.poll(() => page.evaluate(() => window.__lyraTest!.draftNote())).toBeNull();

  await page.evaluate(() => window.__lyraTest!.setBuildFault("failOnce"));
  const follow = await say(page, "make it async");
  expect(follow).toMatchObject({ kind: "command", commandId: "playground.revise" });
  await expect
    .poll(() => page.evaluate(() => window.__lyraTest!.buildPhase()), { timeout: 30_000 })
    .toBe("failed");

  const card = page.getByRole("region", { name: "Build status" });
  await expect(card.getByRole("button", { name: "Fix it" })).toBeVisible();
  await card.getByRole("button", { name: "Fix it" }).click();
  await expect
    .poll(() => page.evaluate(() => window.__lyraTest!.buildPhase()), { timeout: 30_000 })
    .toBe("done");

  const code = await page.evaluate(() => window.__lyraTest!.code());
  expect(code).toContain("function fixed()");
  expect(code).not.toContain("function reverse(text)");
  expect(code.match(/function fixed\(/g)).toHaveLength(1);
  expect(await page.evaluate(() => window.__lyraTest!.output().join("\n"))).toContain("42");
});

test("Fix it never discards a draft the person repaired by hand", async ({ page }) => {
  test.setTimeout(90_000);
  await boot(page);
  await stubSpeech(page);
  await page.evaluate(() => window.__lyraTest!.setBuildFault("failOnce"));

  await page.evaluate(() => window.__lyraTest!.startBuild("build a function to exercise manual recovery"));
  await expect
    .poll(() => page.evaluate(() => window.__lyraTest!.buildPhase()), { timeout: 30_000 })
    .toBe("failed");
  expect(await page.evaluate(() => window.__lyraTest!.draftNote())).not.toBeNull();

  await page.evaluate(() => window.__lyraTest!.replaceCode('console.log("manual fix");'));
  await page.evaluate(() => window.__lyraTest!.runCode());
  await expect
    .poll(() => page.evaluate(() => window.__lyraTest!.output().join("\n")), { timeout: 30_000 })
    .toContain("manual fix");

  // A successful manual run resolves the failed build; the card and its Fix
  // action are gone, and the repaired draft was never archived or reverted.
  await expect(page.getByRole("region", { name: "Build status" })).toHaveCount(0);
  expect(await page.evaluate(() => window.__lyraTest!.buildPhase())).toBe("idle");
  expect(await page.evaluate(() => window.__lyraTest!.code())).toBe('console.log("manual fix");');
  expect(await page.evaluate(() => window.__lyraTest!.draftNote())).not.toBeNull();
});

test("an edited keep follows the edited function instead of an older one", async ({ page }) => {
  test.setTimeout(90_000);
  await boot(page);
  await stubSpeech(page);

  await say(page, "build a function that reverses a string");
  await expect
    .poll(() => page.evaluate(() => window.__lyraTest!.buildPhase()), { timeout: 30_000 })
    .toBe("done");
  expect((await say(page, "keep")).commandId).toBe("playground.keepDraft");
  await expect.poll(() => page.evaluate(() => window.__lyraTest!.draftNote())).toBeNull();
  expect(await page.evaluate(() => window.__lyraTest!.buildMemory())).toContain("reverses");

  await say(page, "build a function that adds two numbers");
  await expect
    .poll(() => page.evaluate(() => window.__lyraTest!.buildPhase()), { timeout: 30_000 })
    .toBe("done");
  await page.evaluate(() =>
    window.__lyraTest!.replaceCode('function custom() {\n  return 1;\n}\n\nconsole.log(custom());'),
  );
  expect((await say(page, "keep")).commandId).toBe("playground.keepDraft");
  await expect.poll(() => page.evaluate(() => window.__lyraTest!.draftNote())).toBeNull();

  // The kept edit no longer contains the built block, but the edited function
  // is addressable; the older reverse build must not become the target.
  const memory = await page.evaluate(() => window.__lyraTest!.buildMemory());
  expect(memory).toContain("adds two numbers");
  expect(memory).not.toContain("reverses");
  expect(await page.evaluate(() => window.__lyraTest!.code())).toContain("function custom");

  // A natural follow-up must start a revision, never insert the sentence as
  // literal code. A slow writer lets us verify the dispatch and stop cleanly.
  await page.evaluate(() => window.__lyraTest!.setBuildFault("slow"));
  const follow = await say(page, "make it async");
  expect(follow).toMatchObject({ kind: "command", commandId: "playground.revise" });
  await expect.poll(() => page.evaluate(() => window.__lyraTest!.buildPhase())).toBe("writing");
  expect((await say(page, "stop")).commandId).toBe("playground.stop");
  await expect.poll(() => page.evaluate(() => window.__lyraTest!.buildPhase())).toBe("cancelled");
  expect(await page.evaluate(() => window.__lyraTest!.code())).not.toContain("make it async");
});

test("Fix it is not kept alive after the failed draft is discarded", async ({ page }) => {
  test.setTimeout(90_000);
  await boot(page);
  await stubSpeech(page);
  await page.evaluate(() => window.__lyraTest!.setBuildFault("failOnce"));

  await page.evaluate(() => window.__lyraTest!.startBuild("build a function to exercise discard recovery"));
  await expect
    .poll(() => page.evaluate(() => window.__lyraTest!.buildPhase()), { timeout: 30_000 })
    .toBe("failed");
  await page.getByRole("button", { name: "Discard", exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.__lyraTest!.draftNote())).toBeNull();

  await clearSpoken(page);
  expect((await say(page, "fix it")).commandId).toBe("playground.fixFailure");
  await expect.poll(() => spoken(page), { timeout: 10_000 }).toContain("no failing run");
  expect(await page.evaluate(() => window.__lyraTest!.buildPhase())).toBe("idle");
  expect(await page.evaluate(() => window.__lyraTest!.code())).not.toContain("function fixed");
});

test("Fix it is not kept alive after an edited failed draft is kept", async ({ page }) => {
  test.setTimeout(90_000);
  await boot(page);
  await stubSpeech(page);
  await page.evaluate(() => window.__lyraTest!.setBuildFault("failOnce"));

  await page.evaluate(() => window.__lyraTest!.startBuild("build a function to exercise edited keep"));
  await expect
    .poll(() => page.evaluate(() => window.__lyraTest!.buildPhase()), { timeout: 30_000 })
    .toBe("failed");
  await page.evaluate(() => window.__lyraTest!.replaceCode('console.log("kept edit");'));
  expect((await say(page, "keep")).commandId).toBe("playground.keepDraft");
  await expect.poll(() => page.evaluate(() => window.__lyraTest!.draftNote())).toBeNull();

  await clearSpoken(page);
  expect((await say(page, "fix it")).commandId).toBe("playground.fixFailure");
  await expect.poll(() => spoken(page), { timeout: 10_000 }).toContain("no failing run");
  expect(await page.evaluate(() => window.__lyraTest!.buildPhase())).toBe("idle");
  const code = await page.evaluate(() => window.__lyraTest!.code());
  expect(code).toBe('console.log("kept edit");');
});

test("discarding an unrelated draft keeps a kept failure fixable", async ({ page }) => {
  test.setTimeout(90_000);
  await boot(page);
  await stubSpeech(page);
  await page.evaluate(() => window.__lyraTest!.setBuildFault("failOnce"));

  await page.evaluate(() => window.__lyraTest!.startBuild("build a function to exercise unrelated discard"));
  await expect
    .poll(() => page.evaluate(() => window.__lyraTest!.buildPhase()), { timeout: 30_000 })
    .toBe("failed");
  expect((await say(page, "keep")).commandId).toBe("playground.keepDraft");
  await expect.poll(() => page.evaluate(() => window.__lyraTest!.draftNote())).toBeNull();

  await page.evaluate(() => window.__lyraTest!.dictate("const note = 1;", "typed"));
  await expect.poll(() => page.evaluate(() => window.__lyraTest!.draftNote())).not.toBeNull();
  expect((await say(page, "discard")).commandId).toBe("playground.discardDraft");
  await expect.poll(() => page.evaluate(() => window.__lyraTest!.draftNote())).toBeNull();

  expect((await say(page, "fix it")).commandId).toBe("playground.fixFailure");
  await expect
    .poll(() => page.evaluate(() => window.__lyraTest!.buildPhase()), { timeout: 30_000 })
    .toBe("done");
  const code = await page.evaluate(() => window.__lyraTest!.code());
  expect(code).toContain("function fixed()");
  expect(code).not.toContain("const note");
  expect(await page.evaluate(() => window.__lyraTest!.output().join("\n"))).toContain("42");
});

test("Fix it still works after keeping the failed code unchanged", async ({ page }) => {
  test.setTimeout(90_000);
  await boot(page);
  await stubSpeech(page);
  await page.evaluate(() => window.__lyraTest!.setBuildFault("failOnce"));

  await page.evaluate(() => window.__lyraTest!.startBuild("build a function to exercise kept recovery"));
  await expect
    .poll(() => page.evaluate(() => window.__lyraTest!.buildPhase()), { timeout: 30_000 })
    .toBe("failed");
  expect((await say(page, "keep")).commandId).toBe("playground.keepDraft");
  await expect.poll(() => page.evaluate(() => window.__lyraTest!.draftNote())).toBeNull();

  expect((await say(page, "fix it")).commandId).toBe("playground.fixFailure");
  await expect
    .poll(() => page.evaluate(() => window.__lyraTest!.buildPhase()), { timeout: 30_000 })
    .toBe("done");
  const code = await page.evaluate(() => window.__lyraTest!.code());
  expect(code).toContain("function fixed()");
  expect(code).not.toContain("throw new Error");
  expect(await page.evaluate(() => window.__lyraTest!.output().join("\n"))).toContain("42");
  const card = page.getByRole("region", { name: "Build status" });
  await expect(card).toContainText("Fix the failed function");
  await expect(card).not.toContainText("The run failed");
});

test("a palette row that goes stale can never dictate into the file", async ({ page }) => {
  test.setTimeout(120_000);
  await boot(page);
  await stubSpeech(page);

  await say(page, "build a function that reverses a string");
  await expect
    .poll(() => page.evaluate(() => window.__lyraTest!.buildPhase()), { timeout: 30_000 })
    .toBe("done");
  expect((await say(page, "keep")).commandId).toBe("playground.keepDraft");
  await expect.poll(() => page.evaluate(() => window.__lyraTest!.draftNote())).toBeNull();

  await page.keyboard.press("Control+k");
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await palette.getByRole("combobox").fill("make it async");
  const row = palette.getByRole("option", { name: /Revise the build/ });
  await expect(row).toBeVisible();

  // Remove the kept block while the palette is still open: the row's snapshot
  // is now stale. Clicking it must not fall through to dictation.
  await page.evaluate(() =>
    window.__lyraTest!.replaceCode("function custom() {\n  return 1;\n}\n\nconsole.log(custom());"),
  );
  await row.click();

  await expect(palette).toBeVisible();
  expect(await page.evaluate(() => window.__lyraTest!.draftNote())).toBeNull();
  expect(await page.evaluate(() => window.__lyraTest!.code())).not.toContain("make it async");
});

test("a failed build explains the error and can be fixed again", async ({ page }) => {
  test.setTimeout(90_000);
  await boot(page);
  await stubSpeech(page);
  await page.evaluate(() => window.__lyraTest!.setBuildFault("failOnce"));

  await page.evaluate(() => window.__lyraTest!.startBuild("build a function to exercise recovery"));
  await expect
    .poll(() => page.evaluate(() => window.__lyraTest!.buildPhase()), { timeout: 30_000 })
    .toBe("failed");

  const card = page.getByRole("region", { name: "Build status" });
  await expect(card).toContainText("failed");
  await expect(card.getByRole("button", { name: "Why?" })).toBeVisible();
  await expect(card.getByRole("button", { name: "Fix it" })).toBeVisible();

  await clearSpoken(page);
  const why = await say(page, "why did it fail");
  expect(why).toMatchObject({ kind: "command", commandId: "playground.whyFailure" });
  await expect.poll(() => spoken(page), { timeout: 10_000 }).toContain("planned failure");

  await card.getByRole("button", { name: "Fix it" }).click();
  await expect
    .poll(() => page.evaluate(() => window.__lyraTest!.buildPhase()), { timeout: 30_000 })
    .toBe("done");

  const code = await page.evaluate(() => window.__lyraTest!.code());
  expect(code).toContain("function fixed()");
  expect(await page.evaluate(() => window.__lyraTest!.output().join("\n"))).toContain("42");
  expect(await page.evaluate(() => window.__lyraTest!.draftNote())).not.toBeNull();
  // The failed draft is not silently committed; it is archived as discarded.
  expect(await page.evaluate(() => window.__lyraTest!.drafts())).toEqual({
    count: 1,
    statuses: ["discarded"],
  });
});
