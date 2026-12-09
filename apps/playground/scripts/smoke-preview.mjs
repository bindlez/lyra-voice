/**
 * Static deploy smoke check.
 *
 * Serves the built playground with Vite's preview server, then fetches the HTML
 * and every script/stylesheet it references. It proves the build is complete and
 * that asset URLs match the configured base path. No browser, no network access,
 * no dependencies beyond Vite itself.
 *
 *   bun run --cwd apps/playground build
 *   bun run --cwd apps/playground smoke
 */

import { preview } from "vite";

const HOST = "127.0.0.1";
const PORT = 4179;

function fail(message) {
  throw new Error(message);
}

async function main() {
  const server = await preview({
    preview: { host: HOST, port: PORT, strictPort: true, open: false },
    logLevel: "warn",
  });

  try {
    const origin = `http://${HOST}:${PORT}`;
    const base = server.config.base ?? "/";
    const url = new URL(base, origin).href;

    const page = await fetch(url);
    if (page.status !== 200) fail(`${url} returned ${page.status}`);
    const html = await page.text();
    if (!html.includes('id="root"')) fail(`${url} has no id="root"`);

    const assets = new Set();
    for (const match of html.matchAll(/<script[^>]*\ssrc="([^"]+)"/g)) assets.add(match[1]);
    for (const match of html.matchAll(/<link[^>]*\srel="stylesheet"[^>]*\shref="([^"]+)"/g)) {
      assets.add(match[1]);
    }
    for (const match of html.matchAll(/<link[^>]*\shref="([^"]+)"[^>]*\srel="stylesheet"/g)) {
      assets.add(match[1]);
    }
    if (assets.size === 0) fail("the HTML references no script or stylesheet");

    for (const asset of assets) {
      const assetUrl = new URL(asset, url).href;
      const response = await fetch(assetUrl);
      if (response.status !== 200) fail(`${assetUrl} returned ${response.status}`);
      const body = await response.arrayBuffer();
      if (body.byteLength === 0) fail(`${assetUrl} is empty`);
    }

    console.log(
      `PASS ${url} · ${assets.size} asset${assets.size === 1 ? "" : "s"} · ${html.length} bytes of HTML`,
    );
  } finally {
    await server.close();
  }
}

main().catch((error) => {
  console.error(`FAIL ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
