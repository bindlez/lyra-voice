/**
 * Capture the five playground screenshots used by the README and launch post.
 *
 * Start the dev server first (the build card shot uses the development-only
 * test seam for a failed check):
 *
 *   bun run --cwd apps/playground dev -- --host 127.0.0.1 --port 5183
 *   bun run --cwd apps/playground shots
 */

import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const here = dirname(fileURLToPath(import.meta.url));
const outDir = resolve(here, "../public/shots");
const base = process.env.PLAYGROUND_URL ?? "http://127.0.0.1:5183";
const channel =
  process.env.PLAYWRIGHT_CHANNEL ?? (process.platform === "win32" ? "msedge" : undefined);

await mkdir(outDir, { recursive: true });

const browser = await chromium.launch({ channel, headless: true });

async function openPage(viewport) {
  const page = await browser.newPage({ viewport, deviceScaleFactor: 1 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(base, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => Boolean(window.__lyraTest));
  await page.waitForFunction(() => window.__lyraTest.editorReady());
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(400);
  return page;
}

async function shot(target, name, options = {}) {
  const path = resolve(outDir, name);
  await target.screenshot({ path, ...options });
  console.log(`PASS ${name} · ${path}`);
}

async function startBuild(page, request) {
  const workflow = page.getByRole("region", { name: "Coding workflow" });
  await workflow
    .getByRole("textbox", { name: "Describe a change or a function" })
    .fill(request);
  await workflow.getByRole("button", { name: "Build", exact: true }).click();
  return workflow;
}

try {
  // 1. Hero: starter file, workflow strip, voice dock, live status.
  {
    const page = await openPage({ width: 1280, height: 800 });
    await page.evaluate(() => document.activeElement?.blur());
    await shot(page, "hero.png");
    await page.close();
  }

  // 2. Command palette, searching for the run command.
  {
    const page = await openPage({ width: 1280, height: 800 });
    await page.keyboard.press("Control+k");
    const palette = page.getByRole("dialog", { name: "Command palette" });
    await palette.waitFor();
    await palette.getByRole("combobox").fill("run code");
    await palette.getByRole("option").first().waitFor();
    await page.waitForTimeout(200);
    await shot(page, "command-palette.png");
    await page.close();
  }

  // 3. Review card: a real build, its diff, and the keep/discard actions.
  {
    const page = await openPage({ width: 1280, height: 850 });
    const workflow = await startBuild(page, "build a function that adds two numbers");
    await page.waitForFunction(() => window.__lyraTest.buildPhase() === "done", null, {
      timeout: 60_000,
    });
    await page.waitForFunction(() => window.__lyraTest.draftNote() !== null, null, {
      timeout: 30_000,
    });
    await workflow.getByRole("button", { name: "Review changes" }).click();
    await page.locator("#draft-review .patch__keep").waitFor();
    await page.waitForTimeout(500);
    await shot(page, "review.png");
    await page.close();
  }

  // 4. Build card with a failed check, Why? and Fix it.
  {
    const page = await openPage({ width: 1280, height: 800 });
    await page.evaluate(() => window.__lyraTest.setBuildFault("checkFail"));
    await startBuild(page, "build a function that answers 42");
    await page.waitForFunction(() => window.__lyraTest.buildPhase() === "failed", null, {
      timeout: 60_000,
    });
    const card = page.getByRole("region", { name: "Build status" });
    await card.waitFor();
    await card.scrollIntoViewIfNeeded();
    await page.waitForTimeout(400);
    await shot(card, "build.png");
    await page.close();
  }

  // 5. Phone: the workflow and editor at 390 × 780. The rail, including the
  // voice dock, follows the console, so the dock sits below this viewport.
  {
    const page = await openPage({ width: 390, height: 780 });
    await page.evaluate(() => document.activeElement?.blur());
    // The document must fit; the code editor keeps its own horizontal scroll.
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    if (overflow > 0) throw new Error(`phone layout overflows by ${overflow}px`);
    await shot(page, "phone.png");
    await page.close();
  }
} finally {
  await browser.close();
}
