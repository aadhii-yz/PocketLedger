import { defineConfig } from "vitest/config";

// Gate 2: custom-route parity against a local `wrangler dev` with the
// snapshot imported and worker/scripts/seed-users.mjs applied.
export default defineConfig({
  test: {
    include: ["test/phase2/**/*.test.ts"],
    environment: "node",
    fileParallelism: false,
    sequence: { concurrent: false },
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
