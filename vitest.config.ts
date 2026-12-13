import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["packages/*/test/**/*.test.ts", "agents-src/**/*.test.ts"],
    testTimeout: 60_000,
    hookTimeout: 60_000,
    // Git worktrees and dev servers do not like running in parallel on the same repo.
    fileParallelism: false,
  },
});
