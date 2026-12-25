import react from "@vitejs/plugin-react";
import { defineConfig } from "electron-vite";

export default defineConfig({
  main: {
    build: {
      outDir: "dist/main",
      emptyOutDir: true,
      externalizeDeps: {
        exclude: ["@critiqs/core", "@critiqs/server", "@critiqs/backend"],
      },
      rollupOptions: {
        input: "src/main/index.ts",
        external: [
          "electron",
          "node:sqlite",
          "bun:sqlite",
          "bun",
          "pg",
          "yaml",
          "zod",
          "ai",
          /^@ai-sdk\//,
          /^node:/,
        ],
      },
    },
  },
  preload: {
    build: {
      outDir: "dist/preload",
      emptyOutDir: true,
      rollupOptions: {
        input: {
          shell: "src/preload/shell.ts",
        },
        output: {
          format: "cjs",
          entryFileNames: "[name].cjs",
        },
        external: ["electron", /^node:/],
      },
    },
  },
  renderer: {
    root: ".",
    plugins: [react()],
    build: {
      outDir: "dist/renderer",
      emptyOutDir: true,
      rollupOptions: {
        input: "index.html",
      },
    },
  },
});
