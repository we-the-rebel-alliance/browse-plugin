// A consumer regression around the two read methods called `status`: the plugin's own `status` answers plugin state
// and host range, while the browse server's status tool is declared `mcp:status` and answers relay readiness and
// connected browsers. Stripping the `mcp:` prefix must not reject the inventory or route one to the other, and an
// unknown name still refuses.
import { describe, expect, test } from "vitest"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { checkManifest, findMethod, type Manifest } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { createHandlers } from "../../src/handlers/index.js"
import { manifest } from "../../src/manifest.js"

const ROOT = fileURLToPath(new URL("../..", import.meta.url))
const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { version: string; capabilities: Manifest }

interface Dispatch {
  readonly transport: "rpc" | "mcp"
  readonly address: string
  readonly description: string
}

/** A small consumer that keys methods by their exact declaration name, never by a stripped tool name. */
function consumerDispatch(entries: readonly (readonly [string, { readonly description?: string }])[]): Map<string, Dispatch | { readonly refused: true }> {
  const table = new Map<string, Dispatch | { readonly refused: true }>()
  for (const [name, item] of entries) {
    if (table.has(name)) throw new Error(`duplicate method name ${name}`)
    table.set(
      name,
      name.startsWith("mcp:")
        ? { transport: "mcp", address: name.slice("mcp:".length), description: item.description ?? "" }
        : { transport: "rpc", address: name, description: item.description ?? "" },
    )
  }
  return table
}

describe("the two status declarations", () => {
  test("the manifest validates and keeps status and mcp:status as the only two status names", () => {
    const checked = checkManifest(pkg.capabilities)
    expect(checked.ok ? [] : checked.problems).toEqual([])
    const methods = pkg.capabilities.methods
    expect(Object.keys(methods).filter((name) => name.includes("status")).sort()).toEqual(["mcp:status", "status"])
    expect(methods.status).toMatchObject({ class: "read", accounts: "none" })
    expect(methods["mcp:status"]).toMatchObject({ class: "read", accounts: "none" })
    expect(methods.status?.description).toContain("state")
    expect(methods.status?.description).toContain("host range")
    expect(methods["mcp:status"]?.description).toContain("relay state")
    expect(methods["mcp:status"]?.description).toContain("connected browsers")
    expect(methods.status?.description).not.toBe(methods["mcp:status"]?.description)
  })

  test("exact lookup finds both meanings and refuses unknown, renamed and prefix-stripped aliases", () => {
    const methods = pkg.capabilities.methods
    expect(findMethod(pkg.capabilities, "status")).toBe(methods.status)
    expect(findMethod(pkg.capabilities, "mcp:status")).toBe(methods["mcp:status"])
    for (const unknown of ["Status", "MCP:status", "mcp_status", "status ", "status2", "mcp:missing", "missing", "mcp:*", "mcp:"]) {
      expect({ unknown, found: findMethod(pkg.capabilities, unknown) }).toEqual({ unknown, found: undefined })
    }
  })

  test("enumerating the declaration forward or reversed dispatches both methods the same way", () => {
    const methods = pkg.capabilities.methods
    const entries = Object.entries(methods)
    for (const order of [entries, [...entries].reverse()]) {
      const dispatch = consumerDispatch(order)
      expect(dispatch.get("status")).toEqual({ transport: "rpc", address: "status", description: methods.status!.description })
      expect(dispatch.get("mcp:status")).toEqual({ transport: "mcp", address: "status", description: methods["mcp:status"]!.description })
      expect(dispatch.get("mcp_status")).toBeUndefined()
      expect(dispatch.get("missing")).toBeUndefined()
      expect(dispatch.size).toBe(entries.length)
    }
  })

  test("only the plugin's own methods have handlers; mcp:status stays a server-owned pass-through declaration", () => {
    const handlers = createHandlers({
      manifest,
      version: pkg.version,
      hostVersion: "2.6.7",
      report: async () => ({ problems: [], nextStep: "Nothing to do." }) as never,
    }) as Record<string, { description?: string }>
    expect(Object.keys(handlers).sort()).toEqual(["report", "status"])
    expect(handlers.status?.description).toBe(manifest.methods.status?.description)
    expect(handlers["mcp:status"]).toBeUndefined()
    expect(handlers.report?.description).toBe(manifest.methods.report?.description)
  })
})
