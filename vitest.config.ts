// The unit suite runs on Node through Vitest, so the reusable CI's `npm test` needs no Bun. The host, pack and managed
// suites stay on Bun in the `suite` job, because they run the plugin inside a real OpenCode 2.4.5 host.
import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    include: ["test/unit/**/*.test.ts"],
    testTimeout: 30_000,
  },
})
