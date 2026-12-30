// The trusted synthetic provider fixture for the conformance gate: it supplies a controlled mock MCP backend with the
// exact browse tool surface and one measured effect/state transition per mutating declaration, so T1 proves the
// permission path without a browser, a relay or any network. The fixture preserves the server's own status tool beside
// the plugin's status method rather than aliasing one to the other.
import { describe, expect, test } from "vitest"
import { fileURLToPath } from "node:url"
import { runConformance } from "@we-the-rebel-alliance/plugin-contract/conformance"
import { browseConformanceFixture } from "../support/conformance-fixture.js"

const ROOT = fileURLToPath(new URL("../..", import.meta.url))

describe("the conformance fixture", () => {
  test("proves T1.mcp-mutations and T1.synthetic-fixture with no unproven check", async () => {
    const report = await runConformance(ROOT, { fixture: browseConformanceFixture })
    expect(report.findings).toEqual([])
    expect(report.unproven).toEqual([])
    expect(report.ok).toBe(true)
    expect(report.checks).toContain("T1.mcp-mutations")
    expect(report.checks).toContain("T1.synthetic-fixture")
    expect(browseConformanceFixture.expectedEffects).not.toHaveProperty("status")
    expect(browseConformanceFixture.expectedEffects).not.toHaveProperty("mcp:status")
    expect(browseConformanceFixture.expectedEffects).toHaveProperty("mcp:navigate")
    expect(browseConformanceFixture.expectedEffects).toHaveProperty("mcp:handoff")
  }, 120_000)
})
