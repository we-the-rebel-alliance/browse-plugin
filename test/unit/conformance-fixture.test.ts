// The trusted synthetic provider fixture for the conformance gate: it supplies a controlled mock MCP backend with the
// exact browse tool surface and one measured effect/state transition per mutating declaration, so T1 proves the
// permission path without a browser, a relay or any network. The fixture preserves the server's own status tool beside
// the plugin's status method rather than aliasing one to the other.
import { describe, expect, test } from "vitest"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { runConformance } from "@we-the-rebel-alliance/plugin-contract/conformance"
import { browseConformanceFixture, browseFixtureArguments } from "../support/conformance-fixture.js"

const ROOT = fileURLToPath(new URL("../..", import.meta.url))
const live = JSON.parse(readFileSync(join(ROOT, "test", "fixtures", "live-tools.json"), "utf8")) as {
  readonly tools: readonly { readonly name: string; readonly inputSchema: Schema }[]
}

interface Schema {
  readonly type?: string | readonly string[]
  readonly enum?: readonly unknown[]
  readonly anyOf?: readonly Schema[]
  readonly properties?: Readonly<Record<string, Schema>>
  readonly required?: readonly string[]
  readonly additionalProperties?: boolean
  readonly items?: Schema
  readonly minimum?: number
  readonly maximum?: number
}

/** The subset of JSON Schema the recorded tool input schemas use: enough to reject a wrong enum, type or key. */
function problemsOf(schema: Schema, value: unknown, path = "$"): string[] {
  if (schema.anyOf !== undefined) {
    return schema.anyOf.some((branch) => problemsOf(branch, value, path).length === 0) ? [] : [`${path}: does not match anyOf`]
  }
  if (schema.enum !== undefined && !schema.enum.some((entry) => Object.is(entry, value))) {
    return [`${path}: ${JSON.stringify(value)} is not one of ${JSON.stringify(schema.enum)}`]
  }
  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type]
    const matches = types.some((type) => {
      if (type === "object") return typeof value === "object" && value !== null && !Array.isArray(value)
      if (type === "array") return Array.isArray(value)
      if (type === "integer") return typeof value === "number" && Number.isInteger(value)
      if (type === "number") return typeof value === "number" && Number.isFinite(value)
      return typeof value === type
    })
    if (!matches) return [`${path}: expected ${types.join(" or ")}`]
  }
  const problems: string[] = []
  if (typeof value === "number") {
    if (schema.minimum !== undefined && value < schema.minimum) problems.push(`${path}: below minimum ${schema.minimum}`)
    if (schema.maximum !== undefined && value > schema.maximum) problems.push(`${path}: above maximum ${schema.maximum}`)
  }
  if (Array.isArray(value)) {
    if (schema.items !== undefined) for (const [index, item] of value.entries()) problems.push(...problemsOf(schema.items, item, `${path}[${index}]`))
  } else if (typeof value === "object" && value !== null) {
    const record = value as Record<string, unknown>
    const properties = schema.properties ?? {}
    for (const key of schema.required ?? []) if (!Object.hasOwn(record, key)) problems.push(`${path}.${key}: missing`)
    for (const [key, item] of Object.entries(record)) {
      const property = properties[key]
      if (property === undefined) {
        if (schema.additionalProperties === false) problems.push(`${path}.${key}: not allowed`)
      } else {
        problems.push(...problemsOf(property, item, `${path}.${key}`))
      }
    }
  }
  return problems
}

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

  test("every fixture argument is valid against the recorded live-tool input schema", () => {
    expect(Object.keys(browseFixtureArguments).sort()).toEqual(live.tools.map((tool) => tool.name).sort())
    for (const tool of live.tools) {
      expect({ tool: tool.name, problems: problemsOf(tool.inputSchema, browseFixtureArguments[tool.name]) }).toEqual({ tool: tool.name, problems: [] })
    }
    expect(browseFixtureArguments.settings).toEqual({ set: { humanInput: "off" } })
  })
})
