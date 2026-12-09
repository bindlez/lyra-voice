/**
 * Post-build:
 *  1. copy the stylesheet next to the React build
 *  2. add `.js` to relative specifiers so the emitted ESM also runs under Node,
 *     not only inside a bundler
 */

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

mkdirSync("dist/react", { recursive: true });
copyFileSync("src/react/styles.css", "dist/react/styles.css");
// Older builds also emitted dist/styles.css; exports only use dist/react/styles.css.
rmSync("dist/styles.css", { force: true });

const SPECIFIER = /(\bfrom\s*|\bimport\s*\(\s*)(["'])(\.[^"']*)\2/g;

function rewrite(file) {
  const source = readFileSync(file, "utf8");
  const next = source.replace(SPECIFIER, (whole, prefix, quote, specifier) => {
    if (/\.(js|mjs|cjs|json|css)$/.test(specifier)) return whole;
    const target = resolve(dirname(file), specifier);
    if (existsSync(`${target}.js`)) return `${prefix}${quote}${specifier}.js${quote}`;
    if (existsSync(target) && statSync(target).isDirectory()) {
      return `${prefix}${quote}${specifier}/index.js${quote}`;
    }
    return whole;
  });
  if (next !== source) writeFileSync(file, next);
}

function walk(directory) {
  for (const entry of readdirSync(directory)) {
    const full = join(directory, entry);
    if (statSync(full).isDirectory()) walk(full);
    else if (/\.(js|d\.ts)$/.test(full)) rewrite(full);
  }
}

walk("dist");
