import { expect, test, type Page } from "@playwright/test";

async function boot(page: Page) {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => Boolean(window.__lyraTest), undefined, { timeout: 60_000 });
  await expect.poll(() => page.evaluate(() => window.__lyraTest!.editorReady())).toBe(true);
  // Speech is not under test here; end each utterance immediately so the voice
  // queue cannot hold a command open in headless Chromium.
  await page.evaluate(() => {
    const synth = window.speechSynthesis;
    if (!synth) return;
    synth.speak = (utterance: SpeechSynthesisUtterance) => {
      window.setTimeout(() => {
        utterance.onend?.(new Event("end") as SpeechSynthesisEvent);
      }, 0);
    };
  });
}

async function startBuild(page: Page, request: string) {
  await page.evaluate((line) => window.__lyraTest!.startBuild(line), request);
}

async function waitForPhase(page: Page, phase: string, timeout = 30_000) {
  await expect
    .poll(() => page.evaluate(() => window.__lyraTest!.buildPhase()), { timeout })
    .toBe(phase);
}

async function waitForDraft(page: Page, timeout = 30_000) {
  await expect
    .poll(() => page.evaluate(() => window.__lyraTest!.draftNote()), { timeout })
    .not.toBeNull();
}

async function keep(page: Page) {
  const result = await page.evaluate(() => window.__lyraTest!.say("keep"));
  expect(result).toMatchObject({ kind: "command", commandId: "playground.keepDraft" });
  await expect.poll(() => page.evaluate(() => window.__lyraTest!.draftNote())).toBeNull();
}

async function buildAndKeep(page: Page, request: string) {
  await startBuild(page, request);
  await waitForDraft(page);
  await waitForPhase(page, "done");
  await keep(page);
}

test("a recipe build proves its sample before Keep, and Prove runs it again", async ({ page }) => {
  test.setTimeout(90_000);
  await boot(page);

  await startBuild(page, "make a function that adds two numbers");
  await waitForDraft(page);
  await waitForPhase(page, "done");

  const checks = await page.evaluate(() => window.__lyraTest!.buildChecks());
  expect(checks).toMatchObject({ total: 1, passed: 1, failed: 0 });
  expect(checks?.results[0]).toMatchObject({
    label: "add gives the sample answer",
    passed: true,
    expected: "5",
    actual: "5",
  });
  await expect(page.getByRole("region", { name: "Build status" })).toContainText("1/1 passed");
  expect(await page.evaluate(() => window.__lyraTest!.code())).toContain("function add(a, b)");

  // The draft is the current build, even before Keep.
  await page.evaluate(() => window.__lyraTest!.tryBuild(null, "5, 7"));
  await expect
    .poll(() => page.evaluate(() => window.__lyraTest!.output().join("\n")))
    .toContain("12");

  await keep(page);
  expect(await page.evaluate(() => window.__lyraTest!.workspace().records)).toHaveLength(1);
  await page.evaluate(() => window.__lyraTest!.proveBuild());
  await expect
    .poll(() => page.evaluate(() => window.__lyraTest!.output().join("\n")))
    .toContain("✓ add gives the sample answer");
});

test("a failed check is named with expected and actual, and Fix retries from the failure", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await boot(page);
  await page.evaluate(() => window.__lyraTest!.setBuildFault("checkFail"));

  await startBuild(page, "answer the question");
  await waitForDraft(page);
  await waitForPhase(page, "failed");

  const failed = await page.evaluate(() => window.__lyraTest!.buildChecks());
  expect(failed).toMatchObject({ total: 1, passed: 0, failed: 1 });
  expect(failed?.results[0]).toMatchObject({ expected: "42", actual: "41" });
  await expect(page.getByRole("region", { name: "Build status" })).toContainText(
    "expected 42, got 41",
  );

  await page.evaluate(() => window.__lyraTest!.setBuildFault("checkFix"));
  await page.locator(".build-card__fix").click();
  await waitForPhase(page, "done");
  const fixed = await page.evaluate(() => window.__lyraTest!.buildChecks());
  expect(fixed).toMatchObject({ total: 1, passed: 1, failed: 0 });
  expect(await page.evaluate(() => window.__lyraTest!.code())).toContain("return 42");
});

test("the toolbox keeps records, targets a non-latest build, and calls it with values", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await boot(page);

  await buildAndKeep(page, "make a function that adds two numbers");
  await buildAndKeep(page, "make a function that averages two numbers");

  const workspace = await page.evaluate(() => window.__lyraTest!.workspace());
  expect(workspace.records.map((record) => record.name)).toEqual(["add", "average"]);
  const add = workspace.records.find((record) => record.name === "add")!;
  expect(workspace.activeId).toBe(workspace.records[1]!.id);

  await page.evaluate((id) => window.__lyraTest!.selectBuild(id), add.id);
  expect(await page.evaluate(() => window.__lyraTest!.workspace().activeId)).toBe(add.id);

  // A deterministic rename proves the target, not the latest block, was replaced.
  await startBuild(page, "rename it to combine");
  await waitForDraft(page);
  await waitForPhase(page, "done");
  const code = await page.evaluate(() => window.__lyraTest!.code());
  expect(code).toContain("function combine(a, b)");
  expect(code).toContain("function average(a, b)");
  expect(code).not.toContain("function add(a, b)");
  await keep(page);

  await page.evaluate((id) => window.__lyraTest!.tryBuild(id, "2, 3"), add.id);
  await expect
    .poll(() => page.evaluate(() => window.__lyraTest!.output().join("\n")))
    .toContain("5");
  await expect(page.getByRole("region", { name: "Toolbox" })).toContainText("combine");
});

test("a reload restores the file and the kept build workspace", async ({ page }) => {
  test.setTimeout(90_000);
  await boot(page);
  await buildAndKeep(page, "make a function that adds two numbers");
  await page.waitForTimeout(400);

  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => Boolean(window.__lyraTest), undefined, { timeout: 60_000 });
  await expect.poll(() => page.evaluate(() => window.__lyraTest!.editorReady())).toBe(true);

  expect(await page.evaluate(() => window.__lyraTest!.code())).toContain("function add(a, b)");
  const workspace = await page.evaluate(() => window.__lyraTest!.workspace());
  expect(workspace.records).toHaveLength(1);
  expect(workspace.records[0]).toMatchObject({ name: "add", runnable: true });
});

test("a reload restores an open draft and its review trail", async ({ page }) => {
  test.setTimeout(90_000);
  await boot(page);

  await startBuild(page, "make a function that adds two numbers");
  await waitForDraft(page);
  await waitForPhase(page, "done");
  await page.waitForTimeout(500);

  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => Boolean(window.__lyraTest), undefined, { timeout: 60_000 });
  await expect.poll(() => page.evaluate(() => window.__lyraTest!.editorReady())).toBe(true);

  expect(await page.evaluate(() => window.__lyraTest!.draftNote())).not.toBeNull();
  expect(await page.evaluate(() => window.__lyraTest!.code())).toContain("function add(a, b)");
  await expect(page.getByRole("region", { name: "Voice draft review" })).toBeVisible();

  await page.locator(".patch__discard").click();
  await expect.poll(() => page.evaluate(() => window.__lyraTest!.draftNote())).toBeNull();
  expect(await page.evaluate(() => window.__lyraTest!.code())).not.toContain("function add(a, b)");
  await page.waitForTimeout(500);

  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => Boolean(window.__lyraTest), undefined, { timeout: 60_000 });
  await expect.poll(() => page.evaluate(() => window.__lyraTest!.editorReady())).toBe(true);
  expect(await page.evaluate(() => window.__lyraTest!.drafts().count)).toBeGreaterThan(0);
});

test("keeping a restored draft commits its build, checks and target", async ({ page }) => {
  test.setTimeout(90_000);
  await boot(page);

  await startBuild(page, "make a function that adds two numbers");
  await waitForDraft(page);
  await waitForPhase(page, "done");
  await page.waitForTimeout(500);

  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => Boolean(window.__lyraTest), undefined, { timeout: 60_000 });
  await expect.poll(() => page.evaluate(() => window.__lyraTest!.editorReady())).toBe(true);

  await page.locator(".patch__keep").click();
  await expect.poll(() => page.evaluate(() => window.__lyraTest!.draftNote())).toBeNull();
  const workspace = await page.evaluate(() => window.__lyraTest!.workspace());
  expect(workspace.records).toHaveLength(1);
  expect(workspace.records[0]).toMatchObject({ name: "add", runnable: true });
  expect(workspace.records[0]?.checks).toMatchObject({ total: 1, passed: 1, failed: 0 });

  await page.evaluate(() => window.__lyraTest!.tryBuild(null, "5, 7"));
  await expect
    .poll(() => page.evaluate(() => window.__lyraTest!.output().join("\n")))
    .toContain("12");
});

test("a genuinely vague build asks one question with concrete choices", async ({ page }) => {
  test.setTimeout(90_000);
  await boot(page);
  // Keep the eventual writer pending so answering does not load the model.
  await page.evaluate(() => window.__lyraTest!.setBuildFault("slow"));

  await startBuild(page, "make a game");
  await expect
    .poll(() => page.evaluate(() => window.__lyraTest!.clarification()), { timeout: 10_000 })
    .not.toBeNull();

  const pending = await page.evaluate(() => window.__lyraTest!.clarification());
  expect(pending?.question).toBe("What kind of game?");
  expect(pending?.options).toContain("a dice roller");
  await expect(page.getByRole("region", { name: "Clarify the build" })).toContainText(
    "What kind of game?",
  );

  await page.evaluate(() => window.__lyraTest!.answerClarification("a dice roller"));
  expect(await page.evaluate(() => window.__lyraTest!.clarification())).toBeNull();
  await waitForPhase(page, "writing");
  await page.getByRole("button", { name: "Stop building" }).click();
  await waitForPhase(page, "cancelled");
});

test("a fix hint reaches the next repair", async ({ page }) => {
  test.setTimeout(90_000);
  await boot(page);
  await page.evaluate(() => window.__lyraTest!.setBuildFault("failOnce"));

  await startBuild(page, "build a function to exercise guided repair");
  await waitForDraft(page);
  await waitForPhase(page, "failed");

  await page.evaluate(() => window.__lyraTest!.setBuildFault("hint"));
  await page.locator("#build-fix-hint").fill("use a loop");
  await page.getByRole("button", { name: "Fix with hint" }).click();
  await waitForPhase(page, "done");

  expect(await page.evaluate(() => window.__lyraTest!.lastFixHint())).toBe("use a loop");
  await expect(page.getByRole("region", { name: "Build status" })).toContainText("use a loop");
  expect(await page.evaluate(() => window.__lyraTest!.code())).toContain("hint fix");
});

test("walk me through it explains the real build, its proof and the next move", async ({ page }) => {
  test.setTimeout(90_000);
  await boot(page);

  await startBuild(page, "make a function that adds two numbers");
  await waitForDraft(page);
  await waitForPhase(page, "done");

  const result = await page.evaluate(() => window.__lyraTest!.say("walk me through it"));
  expect(result).toMatchObject({ kind: "command", commandId: "playground.walkthrough" });
  await expect
    .poll(() => page.evaluate(() => window.__lyraTest!.walkthrough()), { timeout: 10_000 })
    .not.toBeNull();

  const walk = await page.evaluate(() => window.__lyraTest!.walkthrough());
  expect(walk?.title).toContain("add");
  expect(walk?.steps.join(" ")).toContain("All 1 check passed");
  expect(walk?.steps.join(" ")).toContain("prove it");
  await expect(page.getByRole("region", { name: "Build walkthrough" })).toContainText("add");
});

test("partial acceptance keeps only the selected hunk", async ({ page }) => {
  test.setTimeout(90_000);
  await boot(page);
  await page.evaluate(() => window.__lyraTest!.setBuildFault("hunks"));

  await startBuild(page, "change two separate things");
  await waitForDraft(page);
  await waitForPhase(page, "done");

  const hunks = await page.evaluate(() => window.__lyraTest!.hunks());
  expect(hunks).toHaveLength(2);

  // Drop the first-line edit, keep the appended log.
  await page.locator(".patch__hunk input").first().uncheck();
  await page.getByRole("button", { name: /Keep selected/ }).click();
  await expect.poll(() => page.evaluate(() => window.__lyraTest!.draftNote())).toBeNull();

  const code = await page.evaluate(() => window.__lyraTest!.code());
  expect(code).toContain("// Press Run");
  expect(code).not.toContain("// Changed first line");
  expect(code).toContain("extra hunk");

  const record = (await page.evaluate(() => window.__lyraTest!.workspace())).records[0];
  expect(record).toMatchObject({ runnable: false });
  expect(record?.checks).toBeUndefined();
});

test("the review can drop added logs without the extra sample", async ({ page }) => {
  test.setTimeout(90_000);
  await boot(page);
  await page.evaluate(() => window.__lyraTest!.setBuildFault("hunks"));

  await startBuild(page, "change two separate things");
  await waitForDraft(page);
  await waitForPhase(page, "done");

  await expect(page.getByRole("button", { name: "Drop added logs" })).toBeVisible();
  await page.getByRole("button", { name: "Drop added logs" }).click();
  await expect.poll(() => page.evaluate(() => window.__lyraTest!.draftNote())).toBeNull();

  const code = await page.evaluate(() => window.__lyraTest!.code());
  expect(code).toContain("// Changed first line");
  expect(code).not.toContain("extra hunk");
});

test("a spoken first-change keep and a spoken fix hint both reach their actions", async ({ page }) => {
  test.setTimeout(90_000);
  await boot(page);
  await page.evaluate(() => window.__lyraTest!.setBuildFault("hunks"));

  await startBuild(page, "change two separate things");
  await waitForDraft(page);
  await waitForPhase(page, "done");

  const first = await page.evaluate(() => window.__lyraTest!.say("keep the first change"));
  expect(first).toMatchObject({ kind: "command", commandId: "playground.keepFirstChange" });
  await expect.poll(() => page.evaluate(() => window.__lyraTest!.draftNote())).toBeNull();
  expect(await page.evaluate(() => window.__lyraTest!.code())).toContain("// Changed first line");
  expect(await page.evaluate(() => window.__lyraTest!.code())).not.toContain("extra hunk");

  await page.evaluate(() => window.__lyraTest!.setBuildFault("failOnce"));
  await startBuild(page, "build a function to exercise guided repair");
  await waitForDraft(page);
  await waitForPhase(page, "failed");
  await page.evaluate(() => window.__lyraTest!.setBuildFault("hint"));

  const hint = await page.evaluate(() => window.__lyraTest!.say("fix it with a loop"));
  expect(hint).toMatchObject({ kind: "command", commandId: "playground.fixWithHint" });
  await waitForPhase(page, "done");
  expect(await page.evaluate(() => window.__lyraTest!.lastFixHint())).toBe("a loop");
  expect(await page.evaluate(() => window.__lyraTest!.code())).toContain("hint fix");
});

test("dropping a log from one bundled hunk keeps the function", async ({ page }) => {
  test.setTimeout(90_000);
  await boot(page);
  await page.evaluate(() => window.__lyraTest!.setBuildFault("bundle"));

  await startBuild(page, "build a helper and its sample");
  await waitForDraft(page);
  await waitForPhase(page, "done");

  const result = await page.evaluate(() => window.__lyraTest!.say("drop the extra log"));
  expect(result).toMatchObject({ kind: "command", commandId: "playground.keepWithoutLog" });
  await expect.poll(() => page.evaluate(() => window.__lyraTest!.draftNote())).toBeNull();

  const code = await page.evaluate(() => window.__lyraTest!.code());
  expect(code).toContain("function helper()");
  expect(code).not.toContain("console.log(helper());");
});

test("line-level review can uncheck a log inside the function's hunk", async ({ page }) => {
  test.setTimeout(90_000);
  await boot(page);
  await page.evaluate(() => window.__lyraTest!.setBuildFault("bundle"));

  await startBuild(page, "build a helper and its sample");
  await waitForDraft(page);
  await waitForPhase(page, "done");

  await page
    .getByRole("checkbox", { name: /Keep added line.*console\.log\(helper\(\)\)/ })
    .uncheck();
  const hunkBox = page.getByRole("checkbox", { name: /^Include / });
  await expect(hunkBox).not.toBeChecked();
  expect(await hunkBox.evaluate((element) => (element as HTMLInputElement).indeterminate)).toBe(
    true,
  );
  await page.getByRole("button", { name: /Keep selected/ }).click();
  await expect.poll(() => page.evaluate(() => window.__lyraTest!.draftNote())).toBeNull();

  const code = await page.evaluate(() => window.__lyraTest!.code());
  expect(code).toContain("function helper()");
  expect(code).not.toContain("console.log(helper());");
});

test("palette keep-and-run honors the review's unchecked line", async ({ page }) => {
  test.setTimeout(90_000);
  await boot(page);
  await page.evaluate(() => window.__lyraTest!.setBuildFault("bundle"));

  await startBuild(page, "build a helper and its sample");
  await waitForDraft(page);
  await waitForPhase(page, "done");

  await page
    .getByRole("checkbox", { name: /Keep added line.*console\.log\(helper\(\)\)/ })
    .uncheck();

  await page.keyboard.press("Control+k");
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await palette.getByRole("combobox").fill("keep and run");
  await palette.getByRole("option", { name: /Keep draft and run/ }).click();

  await expect.poll(() => page.evaluate(() => window.__lyraTest!.draftNote())).toBeNull();
  const code = await page.evaluate(() => window.__lyraTest!.code());
  expect(code).toContain("function helper()");
  expect(code).not.toContain("console.log(helper());");
});

test("line-level review explains an empty selection and disables log drop when invalid", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await boot(page);
  await page.evaluate(() => window.__lyraTest!.setBuildFault("bundle"));

  await startBuild(page, "build a helper and its sample");
  await waitForDraft(page);
  await waitForPhase(page, "done");

  const lineBoxes = page.getByRole("checkbox", { name: /^Keep added line/ });
  for (const box of await lineBoxes.all()) await box.uncheck();
  await expect(page.getByText("No changes are selected.")).toBeVisible();
  await expect(page.getByRole("button", { name: /Keep selected/ })).toBeDisabled();
  await expect(page.getByRole("checkbox", { name: /^Include / })).not.toBeChecked();

  // A spoken keep must refuse the same empty selection without rewriting the
  // file or clearing the draft.
  const unchanged = await page.evaluate(() => window.__lyraTest!.code());
  const spokenKeep = await page.evaluate(() => window.__lyraTest!.say("keep"));
  expect(spokenKeep).toMatchObject({ kind: "command", commandId: "playground.keepDraft" });
  expect(await page.evaluate(() => window.__lyraTest!.draftNote())).not.toBeNull();
  expect(await page.evaluate(() => window.__lyraTest!.code())).toBe(unchanged);

  // The palette reaches the same command and must refuse it too.
  await page.keyboard.press("Control+k");
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await palette.getByRole("combobox").fill("keep the draft");
  await expect(palette.getByRole("option").first()).toContainText("Keep draft");
  await palette.getByRole("option").first().click();
  await expect(palette).toHaveCount(0);
  expect(await page.evaluate(() => window.__lyraTest!.draftNote())).not.toBeNull();
  expect(await page.evaluate(() => window.__lyraTest!.code())).toBe(unchanged);

  await page.getByRole("checkbox", { name: /^Include / }).check();
  await expect(page.getByRole("button", { name: /^Keep (draft|selected)/ })).toBeEnabled();
  await page.getByRole("checkbox", { name: /Keep added line.*: \}$/ }).uncheck();
  await expect(page.getByRole("alert")).toContainText("does not parse");
  await expect(page.getByRole("button", { name: "Drop added logs" })).toBeDisabled();
});

test("partial replacement review keeps and explains the removed original", async ({ page }) => {
  test.setTimeout(90_000);
  await boot(page);
  await page.evaluate(() => window.__lyraTest!.setBuildFault("replace"));

  await startBuild(page, "replace the scores list");
  await waitForDraft(page);
  await waitForPhase(page, "done");

  await page
    .getByRole("checkbox", { name: /Keep added line.*console\.log\(points\)/ })
    .uncheck();
  await expect(page.getByText(/removed original lines stay too/)).toBeVisible();
  await page.getByRole("button", { name: /Keep selected/ }).click();
  await expect.poll(() => page.evaluate(() => window.__lyraTest!.draftNote())).toBeNull();

  const code = await page.evaluate(() => window.__lyraTest!.code());
  expect(code).toContain("const scores");
  expect(code).toContain("const points");
  expect(code).not.toContain("console.log(points);");
});

test("trying a draft function runs against the live file and its helpers", async ({ page }) => {
  test.setTimeout(90_000);
  await boot(page);
  await page.evaluate(() => window.__lyraTest!.setBuildFault("compose"));

  await startBuild(page, "build a function to exercise composition");
  await waitForDraft(page);
  await waitForPhase(page, "done");

  await page.evaluate(() => window.__lyraTest!.tryBuild(null, "[1, 3]"));
  await expect
    .poll(() => page.evaluate(() => window.__lyraTest!.output().join("\n")))
    .toContain("4");
  expect(await page.evaluate(() => window.__lyraTest!.output().join("\n"))).not.toContain(
    "summarize is not defined",
  );
});

test("drop logs respects an unchecked hunk in a mixed review", async ({ page }) => {
  test.setTimeout(90_000);
  await boot(page);
  await page.evaluate(() => window.__lyraTest!.setBuildFault("mixed"));

  await startBuild(page, "change two separate things");
  await waitForDraft(page);
  await waitForPhase(page, "done");

  const hunks = await page.evaluate(() => window.__lyraTest!.hunks());
  expect(hunks).toHaveLength(2);
  await page.locator(".patch__hunk input").first().uncheck();
  await page.getByRole("button", { name: "Drop added logs" }).click();
  await expect.poll(() => page.evaluate(() => window.__lyraTest!.draftNote())).toBeNull();

  const code = await page.evaluate(() => window.__lyraTest!.code());
  expect(code).toContain("function helper()");
  expect(code).not.toContain("// Changed first line");
  expect(code).not.toContain("console.log(helper());");
});
