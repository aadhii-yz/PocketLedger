import { defineConfig } from "vitest/config";

// Phase 0: the contract suite runs against the unmodified Go reference backend.
// Set PB_URL to point it at a different reference instance; the suite itself
// never talks to Cloudflare yet.
export default defineConfig({
  test: {
    include: ["test/contract/**/*.test.ts"],
    environment: "node",
    fileParallelism: false,
    sequence: { concurrent: false },
    testTimeout: 30_000,
    hookTimeout: 60_000,
    reporters: ["default"],
  },
});
