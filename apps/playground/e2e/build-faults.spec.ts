import { expect, test, type Page } from "@playwright/test";

async function boot(page: Page) {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => Boolean(window.__lyraTest), undefined, { timeout: 60_000 });
  await expect.poll(() => page.evaluate(() => window.__lyraTest!.editorReady())).toBe(true);
}

async function startBuild(page: Page, text: string) {
  await page.evaluate((request) => window.__lyraTest!.startBuild(request), text);
}

async function say(page: Page, text: string) {
  return page.evaluate((request) => window.__lyraTest!.say(request), text);
}

test("Stop ends a build whose writer is still working", async ({ page }) => {
  test.setTimeout(60_000);
  await boot(page);
  await page.evaluate(() => window.__lyraTest!.setBuildFault("slow"));

  await startBuild(page, "build a function to exercise the slow path");
  await expect.poll(() => page.evaluate(() => window.__lyraTest!.buildPhase())).toBe("writing");

  await page.getByRole("button", { name: "Stop building" }).click();
  await expect.poll(() => page.evaluate(() => window.__lyraTest!.buildPhase())).toBe("cancelled");
  await expect(page.getByRole("region", { name: "Build status" })).toContainText("stopped");
  expect(await page.evaluate(() => window.__lyraTest!.draftNote())).toBeNull();
});

test("saying stop ends a pending build", async ({ page }) => {
  test.setTimeout(60_000);
  await boot(page);
  await page.evaluate(() => window.__lyraTest!.setBuildFault("slow"));

  const started = await say(page, "build a function to exercise voice stop");
  expect(started).toMatchObject({ kind: "command", commandId: "playground.build" });
  await expect.poll(() => page.evaluate(() => window.__lyraTest!.buildPhase())).toBe("writing");

  const stopped = await say(page, "stop");
  expect(stopped).toMatchObject({ commandId: "playground.stop" });
  await expect.poll(() => page.evaluate(() => window.__lyraTest!.buildPhase())).toBe("cancelled");
  await expect(page.getByRole("region", { name: "Build status" })).toContainText("stopped");
});

test("one runtime failure is repaired and reported as fixed", async ({ page }) => {
  test.setTimeout(60_000);
  await boot(page);
  await page.evaluate(() => window.__lyraTest!.setBuildFault("repair"));

  await startBuild(page, "build a function to exercise the repair path");
  await expect
    .poll(() => page.evaluate(() => window.__lyraTest!.draftNote()))
    .toContain("AI:");
  await expect
    .poll(() => page.evaluate(() => window.__lyraTest!.buildPhase()), { timeout: 20_000 })
    .toBe("done");
  await expect(page.getByRole("region", { name: "Build status" })).toContainText("Fixed");
  expect(await page.evaluate(() => window.__lyraTest!.code())).toContain("repaired");
  expect(await page.evaluate(() => window.__lyraTest!.output().join("\n"))).toContain("repaired");
});

test("a timed-out run is a failure the one repair can fix", async ({ page }) => {
  test.setTimeout(60_000);
  await boot(page);
  await page.evaluate(() => window.__lyraTest!.setBuildFault("timeout"));

  await startBuild(page, "build a function to exercise the timeout path");
  await expect
    .poll(() => page.evaluate(() => window.__lyraTest!.draftNote()))
    .toContain("AI:");
  // The 2.5s sandbox timeout plus the repair run can exceed 20s on a loaded
  // machine; the phase still has to finish, not merely report a failure.
  await expect
    .poll(() => page.evaluate(() => window.__lyraTest!.buildPhase()), { timeout: 30_000 })
    .toBe("done");
  await expect(page.getByRole("region", { name: "Build status" })).toContainText("Fixed");
  expect(await page.evaluate(() => window.__lyraTest!.code())).toContain("recovered");
  expect(await page.evaluate(() => window.__lyraTest!.output().join("\n"))).toContain("recovered");
});

test("Keep during the initial run ends the build instead of reporting done", async ({ page }) => {
  test.setTimeout(60_000);
  await boot(page);
  await page.evaluate(() => window.__lyraTest!.setBuildFault("timeout"));
  // Keep the run open long enough that the Keep click cannot race its timeout.
  await page.evaluate(() => window.__lyraTest!.setRunTimeout(5000));

  await startBuild(page, "build a function to exercise the keep race");
  await expect.poll(() => page.evaluate(() => window.__lyraTest!.draftNote())).not.toBeNull();
  await expect.poll(() => page.evaluate(() => window.__lyraTest!.buildPhase())).toBe("running");

  await page.getByRole("button", { name: "Keep draft" }).click();
  await expect.poll(() => page.evaluate(() => window.__lyraTest!.draftNote())).toBeNull();
  expect(await page.evaluate(() => window.__lyraTest!.buildPhase())).toBe("idle");

  // The timed-out run finishes after the keep; it must not resurrect the card.
  await page.waitForTimeout(5500);
  expect(await page.evaluate(() => window.__lyraTest!.buildPhase())).toBe("idle");
  await expect(page.getByRole("region", { name: "Build status" })).toHaveCount(0);
});
