import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  // GitHub Pages serves the site from /<repo>/; set BASE_PATH there.
  base: process.env.BASE_PATH ?? "/",
  resolve: {
    // Use workspace TypeScript sources directly so the app needs no package build step.
    alias: {
      "@sorocron/sdk": fileURLToPath(new URL("../packages/sdk/src/index.ts", import.meta.url)),
      "@sorocron/react": fileURLToPath(new URL("../packages/react/src/index.ts", import.meta.url)),
    },
  },
  define: { global: "globalThis" },
});
