/**
 * Render the 1200×630 social preview card.
 *
 * The card is plain HTML and CSS, captured with the same Edge install the
 * browser suite uses. Run it after a brand, tagline or URL change:
 *
 *   bun run --cwd apps/playground og
 */

import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const here = dirname(fileURLToPath(import.meta.url));
const out = resolve(here, "../public/og.png");
await mkdir(dirname(out), { recursive: true });

const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; }
  html, body { margin: 0; width: 1200px; height: 630px; overflow: hidden; }
  body {
    background:
      radial-gradient(52% 62% at 82% 32%, rgba(139, 92, 246, 0.28), transparent 68%),
      radial-gradient(46% 50% at 96% 92%, rgba(34, 211, 238, 0.14), transparent 70%),
      #06070c;
    color: #f5f3ff;
    font-family: "Segoe UI", "Inter", ui-sans-serif, system-ui, sans-serif;
    position: relative;
  }
  body::before {
    content: "";
    position: absolute;
    inset: 0;
    background-image: radial-gradient(rgba(255,255,255,0.1) 1px, transparent 1px);
    background-size: 26px 26px;
    opacity: 0.22;
    mask-image: linear-gradient(90deg, #000, transparent 60%);
  }
  .frame {
    position: absolute;
    inset: 0;
    padding: 56px 64px 44px;
    display: flex;
    flex-direction: column;
  }
  .top { display: flex; align-items: center; gap: 18px; }
  .mark {
    position: relative;
    width: 62px; height: 62px;
    border-radius: 18px;
    background: conic-gradient(from 210deg, #a78bfa, #22d3ee, #8b5cf6, #a78bfa);
    box-shadow: 0 0 46px rgba(139, 92, 246, 0.5);
  }
  .mark::after {
    content: "";
    position: absolute;
    inset: 9px;
    border-radius: 11px;
    background: #0a0c14;
  }
  .brand { display: grid; gap: 2px; }
  .brand strong { font-size: 30px; letter-spacing: -0.02em; }
  .brand span {
    font-family: ui-monospace, "Cascadia Code", Consolas, monospace;
    font-size: 12px; letter-spacing: 0.18em; text-transform: uppercase;
    color: #a5b4cf;
  }
  .version {
    margin-left: auto;
    display: inline-flex; align-items: center; gap: 9px;
    padding: 8px 14px;
    border-radius: 999px;
    border: 1px solid rgba(167, 139, 250, 0.35);
    background: rgba(139, 92, 246, 0.12);
    color: #ddd6fe;
    font-family: ui-monospace, "Cascadia Code", Consolas, monospace;
    font-size: 13px; letter-spacing: 0.06em;
  }
  .version i { width: 7px; height: 7px; border-radius: 50%; background: #34d399; box-shadow: 0 0 9px #34d399; }
  .main { margin-top: 58px; display: flex; align-items: center; gap: 40px; }
  .copy { width: 720px; }
  .eyebrow {
    margin: 0 0 16px;
    font-family: ui-monospace, "Cascadia Code", Consolas, monospace;
    font-size: 13px; letter-spacing: 0.18em; text-transform: uppercase; color: #a78bfa;
  }
  h1 {
    margin: 0;
    font-size: 88px;
    line-height: 0.98;
    letter-spacing: -0.045em;
    font-weight: 650;
    color: #f8f7ff;
  }
  h1 em { font-style: normal; color: #c4b5fd; }
  .sub {
    margin: 26px 0 0;
    max-width: 650px;
    font-size: 23px;
    line-height: 1.4;
    color: #a8b3c9;
  }
  .orb-wrap { position: relative; width: 300px; height: 300px; margin-left: auto; }
  .orb {
    position: absolute; inset: 18px;
    border-radius: 50%;
    background: radial-gradient(circle at 32% 27%, #ede9fe 0%, #c4b5fd 13%, #8b5cf6 42%, #4c1d95 72%, #1e1b4b 100%);
    box-shadow:
      0 0 90px rgba(139, 92, 246, 0.55),
      0 0 180px rgba(34, 211, 238, 0.12),
      inset -24px -34px 70px rgba(0, 0, 0, 0.4);
  }
  .ring {
    position: absolute; inset: 0; border-radius: 50%;
    border: 1px solid rgba(167, 139, 250, 0.35);
  }
  .ring.two { inset: -18px; border-color: rgba(34, 211, 238, 0.18); }
  .wave {
    position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; gap: 7px;
  }
  .wave b { width: 4px; height: 26px; border-radius: 3px; background: rgba(255,255,255,0.85); }
  .wave b:nth-child(2) { height: 48px; } .wave b:nth-child(3) { height: 70px; }
  .wave b:nth-child(4) { height: 40px; } .wave b:nth-child(5) { height: 20px; }
  .bottom {
    margin-top: auto;
    display: flex; align-items: center;
    padding-top: 22px;
    border-top: 1px solid rgba(255, 255, 255, 0.12);
    font-family: ui-monospace, "Cascadia Code", Consolas, monospace;
    font-size: 15px;
    color: #9aa7bd;
  }
  .bottom strong { color: #e8ecf6; font-weight: 500; }
  .bottom .right { margin-left: auto; color: #7f8aa3; }
</style>
</head>
<body>
  <div class="frame">
    <div class="top">
      <div class="mark"></div>
      <div class="brand"><strong>Lyra</strong><span>Voice SDK</span></div>
      <div class="version"><i></i> v1.0.0</div>
    </div>
    <div class="main">
      <div class="copy">
        <p class="eyebrow">The 80% a microphone button misses</p>
        <h1>Drop-in voice<br /><em>for your app.</em></h1>
        <p class="sub">Turn-taking, command routing, code-aware dictation and streaming speech in one small SDK.</p>
      </div>
      <div class="orb-wrap">
        <div class="ring two"></div>
        <div class="ring"></div>
        <div class="orb"></div>
        <div class="wave"><b></b><b></b><b></b><b></b><b></b></div>
      </div>
    </div>
    <div class="bottom">
      <strong>lyra-aj0b28.freebuff.site</strong>
      <span class="right">MIT licensed</span>
    </div>
  </div>
</body>
</html>`;

const browser = await chromium.launch({
  channel: process.env.PLAYWRIGHT_CHANNEL ?? "msedge",
});
try {
  const page = await browser.newPage({
    viewport: { width: 1200, height: 630 },
    deviceScaleFactor: 1,
  });
  await page.setContent(html, { waitUntil: "load" });
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: out });
  console.log(`PASS social card · ${out}`);
} finally {
  await browser.close();
}
