import { fileURLToPath, URL } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

/**
 * Host the build under a subpath (for example `/lyra/`) without editing code.
 * Vite wants a leading and a trailing slash, so accept `lyra`, `/lyra` or
 * `/lyra/` and normalize them. A full CDN URL is passed through unchanged.
 */
function normalizeBase(raw: string | undefined): string {
  if (!raw || raw === "/") return "/";
  if (/^https?:\/\//.test(raw)) return raw.endsWith("/") ? raw : `${raw}/`;
  const withLeading = raw.startsWith("/") ? raw : `/${raw}`;
  return withLeading.endsWith("/") ? withLeading : `${withLeading}/`;
}

export default defineConfig({
  // Defaults to the site root; set VITE_BASE when the host serves a subpath.
  base: normalizeBase(process.env.VITE_BASE),
  plugins: [react()],
  resolve: {
    alias: [
      {
        find: /^@lyra\/voice\/styles\.css$/,
        replacement: fileURLToPath(new URL("../../packages/voice-sdk/src/react/styles.css", import.meta.url)),
      },
      {
        find: /^@lyra\/voice\/react$/,
        replacement: fileURLToPath(new URL("../../packages/voice-sdk/src/react/index.ts", import.meta.url)),
      },
      {
        find: /^@lyra\/voice$/,
        replacement: fileURLToPath(new URL("../../packages/voice-sdk/src/index.ts", import.meta.url)),
      },
    ],
  },
  server: {
    host: "127.0.0.1",
    port: 5183,
    strictPort: true,
  },
});
