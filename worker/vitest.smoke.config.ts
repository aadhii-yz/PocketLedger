import { defineConfig } from "vitest/config";

// Read-only cutover smoke test. It must run against an already-imported and
// seeded Worker (local or staging); it never creates or deletes records.
export default defineConfig({
  test: {
    include: ["test/cutover/**/*.test.ts"],
    environment: "node",
    fileParallelism: false,
    sequence: { concurrent: false },
    testTimeout: 30_000,
    hookTimeout: 60_000,
    reporters: ["default"],
  },
});
