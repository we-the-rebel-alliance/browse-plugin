// The manifest is the source of truth: the contract validates it, the package name derives from the plugin name, and
// the plain browser tools the browse server lists are exactly the ones the methods table classifies.
import { describe, expect, test } from "vitest"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { checkManifest, readInstalledManifest } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { assertHost, missingHostApis } from "@we-the-rebel-alliance/plugin-contract/register"

const root = fileURLToPath(new URL("../..", import.meta.url))
const read = (path: string) => readFileSync(join(root, path), "utf8")
const pkg = JSON.parse(read("package.json")) as { name: string; version: string; capabilities: Record<string, unknown> }
const live = JSON.parse(read("test/fixtures/live-tools.json")) as { tools: { name: string }[] }

/**
 * The class each pass-through tool has. The pinned browse's plain surface: reads, the input tools, the captures, and
 * `eval`, which runs page JavaScript and is therefore admin. `tabs`, `screenshot` and `recording` are read in the
 * manifest because their mutating actions are classified per call by `classifyBrowseMcpCall`.
 */
const CLASSES: Readonly<Record<string, string>> = {
  status: "read",
  tabs: "read",
  handoff: "write",
  demonstrate: "export",
  settings: "write",
  navigate: "write",
  snapshot: "read",
  click: "write",
  fill: "write",
  type: "write",
  press: "write",
  select: "write",
  hover: "write",
  drag: "write",
  scroll: "write",
  eval: "admin",
  wait_for: "read",
  dialog: "write",
  upload: "write",
  emulate: "write",
  webmcp: "write",
  screenshot: "read",
  screenshot_diff: "export",
  network: "export",
  console: "read",
  recording: "read",
}

const methods = () => pkg.capabilities.methods as Record<string, { class: string; accounts?: string }>

/**
 * The class table `docs/reference/access.md` shows a person, parsed back into tool names. It is hand-written prose, so
 * this is the only thing that holds it to the manifest.
 */
function documentedClasses(): Record<string, string> {
  const lines = read("docs/reference/access.md").split("\n")
  const start = lines.findIndex((line) => line.startsWith("| Class | Tools |"))
  if (start < 0) throw new Error("docs/reference/access.md has no class table")
  const classes: Record<string, string> = {}
  for (const line of lines.slice(start + 1)) {
    if (!line.startsWith("|")) break
    const cells = line.split("|").map((cell) => cell.trim())
    const cls = /^`([a-z]+)`$/.exec(cells[1] ?? "")?.[1]
    if (cls === undefined) continue
    for (const tool of (cells[2] ?? "").split(",")) classes[tool.trim().replaceAll("`", "")] = cls
  }
  return classes
}

describe("the capabilities manifest", () => {
  test("is the contract's, valid and hashed from the installed package", () => {
    const checked = checkManifest(pkg.capabilities)
    expect(checked.ok ? [] : checked.problems).toEqual([])
    const installed = readInstalledManifest(root)
    expect(installed.ok).toBe(true)
    if (installed.ok) {
      expect(installed.value.package).toBe("@we-the-rebel-alliance/browse-plugin")
      expect(installed.value.hash.startsWith("sha256:")).toBe(true)
      expect(installed.value.manifest.plugin.name).toBe("browse")
    }
  })

  test("names one plugin, one namespace and one RPC id", () => {
    expect(pkg.name).toBe("@we-the-rebel-alliance/browse-plugin")
    expect((pkg.capabilities.plugin as { name: string }).name).toBe("browse")
  })

  test("keeps the namespace line within the fixed-context budget, on one line", () => {
    const summary = (pkg.capabilities.plugin as { summary: string }).summary
    expect(summary.length).toBeLessThanOrEqual(400)
    expect(summary).not.toMatch(/[\r\n]/)
  })

  test("declares no accounts, no sources, no actions and no bus events", () => {
    expect("accounts" in pkg.capabilities).toBe(false)
    expect(pkg.capabilities.sources).toEqual([])
    expect(pkg.capabilities.actions).toEqual([])
    expect(pkg.capabilities.events).toEqual({})
  })

  test("classifies every tool the browse server lists, and nothing else", () => {
    const declared = Object.keys(methods()).filter((method) => method.startsWith("mcp:")).map((method) => method.slice(4))
    expect(declared.sort()).toEqual(live.tools.map((tool) => tool.name).sort())
    for (const [tool, cls] of Object.entries(CLASSES)) expect({ tool, class: methods()[`mcp:${tool}`]?.class }).toEqual({ tool, class: cls })
  })

  test("the access page's class table is the manifest's, tool for tool", () => {
    const declared: Record<string, string> = {}
    for (const [method, spec] of Object.entries(methods())) if (method.startsWith("mcp:")) declared[method.slice(4)] = spec.class
    expect(documentedClasses()).toEqual(declared)
  })

  test("declares its own two methods as reads, with no account", () => {
    expect(methods().status).toMatchObject({ class: "read", accounts: "none" })
    expect(methods().report).toMatchObject({ class: "read", accounts: "none" })
  })

  test("declares the same tool names the pinned fixture recorded", () => {
    const fixture = JSON.parse(read("test/fixtures/live-tools.json")) as { serverInfo: { version: string }; surface: string; tools: { name: string }[] }
    expect(fixture.serverInfo.version).toBe("0.4.0")
    expect(fixture.surface).toBe("plain")
    expect(fixture.tools).toHaveLength(26)
  })

  test("drops the tools the pinned browse does not have: the sessions, the flight recorder and the secrets", () => {
    for (const gone of ["session_new", "session_use", "session_adopt", "session_reset", "session_delete", "session_allowlist", "session_list", "tabs_cleanup", "flight_recorder", "secrets_list", "secrets_status", "secrets_run", "secrets_refresh", "execute"]) {
      expect({ gone, declared: `mcp:${gone}` in methods() }).toEqual({ gone, declared: false })
    }
  })

  test("keeps the access and host options the contract requires", () => {
    const options = pkg.capabilities.options as { properties: Record<string, { enum?: string[]; default?: unknown }> }
    expect(options.properties.access?.enum).toEqual(["all", "ask-changes", "read-only"])
    expect(options.properties.access?.default).toBe("all")
    expect(options.properties.allowUntestedHost?.default).toBe(false)
    expect(Object.keys(options.properties)).not.toContain("accounts")
    // The pinned browse has no sessions, so nothing pins the server to one.
    expect(Object.keys(options.properties)).not.toContain("scope")
  })
})

describe("the host gate", () => {
  test("starts on every release, reports untested status and refuses only a missing required API", () => {
    const exact = assertHost({ app: { version: "2.6.7" }, options: { allowUntestedHost: false } }, pkg.capabilities as never)
    expect(exact.tested).toBe(false)
    expect(exact.note).toContain("has not been recorded as tested yet")
    for (const version of ["2.6.4", "2.7.0", "3.0.0"]) {
      const status = assertHost({ app: { version }, options: { allowUntestedHost: true } }, pkg.capabilities as never)
      expect(status.version).toBe(version)
      expect(status.tested).toBe(false)
      expect(status.note).toContain("untested")
    }
    const missing = { app: { version: "2.7.0" }, options: { allowUntestedHost: true }, agent: {} }
    expect(missingHostApis(missing)).toContain("ctx.permission.assert")
    expect(() => assertHost(missing, pkg.capabilities as never)).toThrow(/^UNAVAILABLE: browse needs .*ctx\.rpc\.register/)
  })
})
