import { fileURLToPath, URL } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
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
