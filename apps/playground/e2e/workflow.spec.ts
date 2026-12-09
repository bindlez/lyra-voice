import { expect, test, type Page } from "@playwright/test";

async function openPlayground(page: Page) {
  await page.goto("/");
  await page.waitForFunction(() => Boolean(window.__lyraTest));
  await expect.poll(() => page.evaluate(() => window.__lyraTest!.editorReady())).toBe(true);
}

test("the workflow strip builds a typed request and hands it to the review card", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await openPlayground(page);

  const workflow = page.getByRole("region", { name: "Coding workflow" });
  await workflow
    .getByRole("textbox", { name: "Describe a change or a function" })
    .fill("build a function that adds two numbers");
  await workflow.getByRole("button", { name: "Build", exact: true }).click();

  await expect
    .poll(() => page.evaluate(() => window.__lyraTest!.buildPhase()), { timeout: 30_000 })
    .toBe("done");
  await expect(workflow).toContainText("Draft ready");
  await expect(workflow.getByRole("button", { name: "Keep & run" })).toHaveCount(0);

  await workflow.getByRole("button", { name: "Review changes" }).click();
  await expect(page.locator(".patch__keep")).toBeFocused();
  expect(await page.evaluate(() => window.__lyraTest!.draftNote())).not.toBeNull();
});
