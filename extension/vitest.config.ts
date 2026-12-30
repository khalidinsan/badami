import { defineConfig } from "vitest/config";

export default defineConfig({
  define: { FIREFOX: "true" },
  test: { root: __dirname, environment: "jsdom", include: ["src/**/*.test.ts"] },
});
