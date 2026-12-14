// The provider's device branch (`browser: "device"`): no local relay, binary or managed browser is started;
// OpenCode's `/api/experimental/client-mcp` attaches the remote browser tools directly, `access` defaults to
// `ask-changes`, and disallowed tools reported under namespace `browse` fail closed with `DEVICE_TOOL_REFUSED`.
import { describe, expect, test } from "vitest"
import type { Manifest } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { parseOptions } from "../../src/options.js"
import { DEVICE_ALLOWED_TOOLS } from "../../src/provider/device.js"
import { createProvider } from "../../src/provider/index.js"
import { formatReport } from "../../src/report.js"
import { manifest } from "../../src/manifest.js"

/** A stand-in host: the transforms it ran, the MCP servers and tools it lists. */
function fakeContext(options: {
  readonly servers?: readonly { name: string; status: { status: "connected" | "failed" | "disabled" } }[]
  readonly tools?: readonly { id: string; name: string; options: { namespace: string } }[]
} = {}) {
  const transforms: string[] = []
  const ctx = {
    app: { version: "2.5.1" },
    options: {},
    mcp: {
      transform: async (callback: (editor: unknown) => void) => {
        transforms.push("mcp")
        callback({ get: () => undefined, set: () => undefined, update: () => undefined })
        return { dispose: async () => undefined }
      },
      list: async () => ({ data: options.servers ?? [] }),
    },
    tool: {
      transform: async (callback: (editor: unknown) => void) => {
        transforms.push("tool")
        callback({ list: () => [], update: () => undefined })
        return { dispose: async () => undefined }
      },
      list: async () => options.tools ?? [],
    },
    permission: { assert: async () => undefined },
  }
  return { ctx, transforms }
}

const build = (ctx: ReturnType<typeof fakeContext>["ctx"], options: Record<string, unknown> = {}) => {
  const parsed = parseOptions(options)
  if (!parsed.ok) throw new Error(parsed.problem)
  return createProvider(ctx as never, manifest as Manifest, parsed)
}

describe("the provider when browser is device", () => {
  test("starts no local MCP server, binary or managed browser", async () => {
    const { ctx, transforms } = fakeContext()
    const provider = await build(ctx, { browser: "device" })
    try {
      expect(provider.deviceMode).toBe(true)
      expect(provider.binary).toBeUndefined()
      expect(provider.managed).toBeUndefined()
      expect(transforms).not.toContain("mcp")
      expect(provider.problems()).toEqual([])
    } finally {
      await provider.dispose()
    }
  })

  test("the report awaits /api/experimental/client-mcp when no remote client is connected yet", async () => {
    const { ctx } = fakeContext({
      tools: [
        { id: "browse_status", name: "status", options: { namespace: "browse" } },
        { id: "browse_report", name: "report", options: { namespace: "browse" } },
      ],
    })
    const provider = await build(ctx, { browser: "device" })
    try {
      const report = await provider.report([])
      expect(report.mode).toBe("device")
      expect(report.accessMode).toBe("ask-changes")
      expect(report.state).toBe("not_configured")
      expect(report.nextStep).toContain("/api/experimental/client-mcp")
      expect(report.tools).toBe(2)
      expect(report.binary.path).toBeNull()
      const text = formatReport(report)
      expect(text).toContain("- Mode: device (remote browser over /api/experimental/client-mcp)")
      expect(text).toContain('option access is "ask-changes"')
      expect(text).not.toContain("- Relay:")
      expect(text).not.toContain("- Managed:")
    } finally {
      await provider.dispose()
    }
  })

  test("the report is connected when /api/experimental/client-mcp attaches the 13 allowlisted tools", async () => {
    const remoteTools = DEVICE_ALLOWED_TOOLS.map((name) => ({ id: `browse_${name}`, name, options: { namespace: "browse" } }))
    const { ctx } = fakeContext({
      servers: [{ name: "browse", status: { status: "connected" } }],
      tools: [
        { id: "browse_status", name: "status", options: { namespace: "browse" } },
        { id: "browse_report", name: "report", options: { namespace: "browse" } },
        ...remoteTools,
      ],
    })
    const provider = await build(ctx, { browser: "device" })
    try {
      const report = await provider.report([])
      expect(report.mode).toBe("device")
      expect(report.state).toBe("connected")
      expect(report.nextStep).toBe("Nothing to do.")
      expect(report.tools).toBe(15)
      expect(report.unknownCount).toBe(0)
    } finally {
      await provider.dispose()
    }
  })

  test("flags disallowed high-risk tools if an attached client-mcp server exposes one", async () => {
    const { ctx } = fakeContext({
      servers: [{ name: "browse", status: { status: "connected" } }],
      tools: [
        { id: "browse_status", name: "status", options: { namespace: "browse" } },
        { id: "browse_report", name: "report", options: { namespace: "browse" } },
        { id: "browse_eval", name: "eval", options: { namespace: "browse" } },
      ],
    })
    const provider = await build(ctx, { browser: "device" })
    try {
      const report = await provider.report([])
      expect(report.state).toBe("failed")
      expect(report.problems.join(" ")).toContain("DEVICE_TOOL_REFUSED:")
    } finally {
      await provider.dispose()
    }
  })

  test("a bad option reports OPTIONS_INVALID in device mode too", async () => {
    const { ctx } = fakeContext()
    const parsed = parseOptions({ nope: 1 })
    const provider = await createProvider(ctx as never, manifest as Manifest, parsed)
    try {
      expect(provider.problems().join(" ")).toMatch(/^OPTIONS_INVALID: /)
    } finally {
      await provider.dispose()
    }
  })

  test("an agent without the generated rules is named in the next step when connected", async () => {
    const { ctx } = fakeContext({ servers: [{ name: "browse", status: { status: "connected" } }] })
    const provider = await build(ctx, { browser: "device" })
    try {
      const report = await provider.report(["build"])
      expect(report.unguardedAgents).toEqual(["build"])
      expect(report.nextStep).toContain("Put the default rules")
    } finally {
      await provider.dispose()
    }
  })
})

describe("the provider in local mode", () => {
  test("resolves a binary and registers an MCP server", async () => {
    const { ctx, transforms } = fakeContext()
    const provider = await build(ctx, { path: "/nonexistent/browse-for-the-device-test" })
    try {
      expect(provider.deviceMode).toBe(false)
      expect(provider.binary).toBeUndefined()
      expect(transforms).toContain("mcp")
      expect(provider.problems().join(" ")).toMatch(/^BINARY_MISSING: /)
    } finally {
      await provider.dispose()
    }
  })
})
