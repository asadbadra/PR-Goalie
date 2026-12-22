import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      // The page runs in a browser, where these tests cannot reach it.
      exclude: ["src/dashboard/public/**"],
      reporter: ["text", "lcov"],
      reportsDirectory: "coverage",
    },
  },
});
