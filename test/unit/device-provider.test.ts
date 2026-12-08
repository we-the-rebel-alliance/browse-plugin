// The provider's device branch: with the host's `chrome` declaration the plugin registers the browse tools itself, sends
// each call to the host, and starts no local relay, managed browser or binary download. Without the declaration it takes
// the same path it always did.
import { afterEach, beforeEach, describe, expect, test } from "vitest"
import type { Manifest } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { parseOptions } from "../../src/options.js"
import { CAPABILITIES_SYMBOL, SEAL_SYMBOL } from "../../src/provider/device.js"
import { createProvider } from "../../src/provider/index.js"
import { formatReport } from "../../src/report.js"
import { manifest } from "../../src/manifest.js"

const holder = globalThis as Record<symbol, unknown>

// A host that lends Chrome publishes the engine's seal: without one no Chrome call is filed.
beforeEach(() => {
  holder[SEAL_SYMBOL] = { answerMatches: () => true }
})
afterEach(() => {
  Reflect.deleteProperty(holder, CAPABILITIES_SYMBOL)
  Reflect.deleteProperty(holder, SEAL_SYMBOL)
})

/** A stand-in host: the transforms it ran, the tools it now lists, and the one answer it gives. */
function fakeContext(answer: Record<string, unknown> = { state: "answered", deviceId: "dvc_laptop", answer: { ok: true, result: { kind: "text", text: "The page is open.", size: 17 } } }) {
  const transforms: string[] = []
  const requests: { kind: string; body: unknown }[] = []
  const tools: { id: string; name: string; options: { namespace: string }; execute?(input: unknown, call: unknown): Promise<unknown> }[] = []
  const ctx = {
    app: { version: "2.4.5" },
    options: {},
    mcp: {
      transform: async (callback: (editor: unknown) => void) => {
        transforms.push("mcp")
        callback({ get: () => undefined, set: () => undefined, update: () => undefined })
        return { dispose: async () => undefined }
      },
    },
    tool: {
      transform: async (callback: (editor: unknown) => void) => {
        transforms.push("tool")
        callback({
          namespace: () => undefined,
          add: (tool: { name: string; options: { namespace: string }; execute(input: unknown, call: unknown): Promise<unknown> }) => {
            tools.push({ id: `browse_${tool.name}`, name: tool.name, options: tool.options, execute: tool.execute })
          },
        })
        return { dispose: async () => undefined }
      },
      list: async () => tools.map(({ id, name, options }) => ({ id, name, options })),
    },
    rpc: () => ({
      request: async (input: { kind: string; body: unknown }) => {
        requests.push(input)
        return { answer, seal: "seal" }
      },
    }),
    permission: { assert: async () => undefined },
  }
  return { ctx, transforms, requests, tools }
}

const build = (ctx: ReturnType<typeof fakeContext>["ctx"], options: Record<string, unknown> = {}) => {
  const parsed = parseOptions(options, { deviceDeclared: (holder[CAPABILITIES_SYMBOL] as { chrome?: unknown } | undefined)?.chrome === true })
  if (!parsed.ok) throw new Error(parsed.problem)
  return createProvider(ctx as never, manifest as Manifest, parsed)
}

describe("the provider when the host declares chrome", () => {
  test("the device transport runs, and nothing local is started", async () => {
    holder[CAPABILITIES_SYMBOL] = { chrome: true }
    const { ctx, transforms } = fakeContext()
    const provider = await build(ctx)
    try {
      expect(provider.deviceMode).toBe(true)
      expect(provider.device?.tools).toHaveLength(13)
      expect(provider.binary).toBeUndefined()
      expect(provider.managed).toBeUndefined()
      // No MCP entry: a local relay on this machine could not reach the person's Chrome.
      expect(transforms).not.toContain("mcp")
      expect(provider.problems()).toEqual([])
    } finally {
      await provider.dispose()
    }
  })

  test("the report says device mode, defaults access to ask-changes, is connected, and lists the 13 allowlisted tools", async () => {
    holder[CAPABILITIES_SYMBOL] = { chrome: true }
    const { ctx } = fakeContext()
    const provider = await build(ctx)
    try {
      const report = await provider.report([])
      expect(report.mode).toBe("device")
      expect(report.accessMode).toBe("ask-changes")
      expect(report.state).toBe("connected")
      expect(report.nextStep).toBe("Nothing to do.")
      // The stand-in host lists only what the device transport added: the 13 safe remote tools.
      expect(report.tools).toBe(13)
      expect(report.unknownCount).toBe(0)
      expect(report.binary.path).toBeNull()
      const text = formatReport(report)
      expect(text).toContain("- Mode: device (the desktop app lends your Chrome)")
      expect(text).toContain('option access is "ask-changes"')
      expect(text).not.toContain("- Relay:")
      expect(text).not.toContain("- Managed:")
    } finally {
      await provider.dispose()
    }
  })

  test("a bad option registers no tools and is reported, as it is locally", async () => {
    holder[CAPABILITIES_SYMBOL] = { chrome: true }
    const { ctx } = fakeContext()
    const parsed = parseOptions({ nope: 1 })
    const provider = await createProvider(ctx as never, manifest as Manifest, parsed)
    try {
      expect(provider.device).toBeUndefined()
      expect(provider.problems().join(" ")).toMatch(/^OPTIONS_INVALID: /)
    } finally {
      await provider.dispose()
    }
  })

  test("an agent without the generated rules is still named in the next step", async () => {
    holder[CAPABILITIES_SYMBOL] = { chrome: true }
    const { ctx } = fakeContext()
    const provider = await build(ctx)
    try {
      const report = await provider.report(["build"])
      expect(report.unguardedAgents).toEqual(["build"])
      expect(report.nextStep).toContain("Put the default rules")
    } finally {
      await provider.dispose()
    }
  })

  test("a tool call sends one device.chrome request through the host and returns its answer", async () => {
    holder[CAPABILITIES_SYMBOL] = { chrome: true }
    const { ctx, requests, tools } = fakeContext()
    const provider = await build(ctx)
    try {
      const navigate = tools.find((tool) => tool.name === "navigate")
      expect(navigate).toBeDefined()
      if (navigate?.execute === undefined) throw new Error("navigate was not registered")
      const result = await navigate.execute({ url: "https://example.test" }, { sessionID: "ses_01", agent: "build", messageID: "msg_01", id: "call_01", signal: new AbortController().signal })
      expect(result).toEqual({ output: "The page is open.", content: "The page is open." })
      expect(requests).toEqual([{ id: expect.any(String), kind: "device.chrome", keep: false, body: { tool: "navigate", input: { url: "https://example.test" } } }])
      // The server's own `status` is the plugin's method, so it is not registered twice.
      expect(provider.device?.tools).not.toContain("status")
    } finally {
      await provider.dispose()
    }
  })
})

describe("the provider without the declaration", () => {
  test("takes the same path as before: a binary is resolved and an MCP server is registered", async () => {
    const { ctx, transforms } = fakeContext()
    // A path that does not exist fails the binary step without a download, so the test touches nothing.
    const provider = await build(ctx, { path: "/nonexistent/browse-for-the-device-test" })
    try {
      expect(provider.deviceMode).toBe(false)
      expect(provider.device).toBeUndefined()
      expect(provider.binary).toBeUndefined()
      expect(transforms).toContain("mcp")
      expect(provider.problems().join(" ")).toMatch(/^BINARY_MISSING: /)
    } finally {
      await provider.dispose()
    }
  })

  test("a chrome declaration that is false, or absent, is not the device transport", async () => {
    for (const declared of [undefined, { chrome: false }, { chrome: "yes" }, true]) {
      if (declared === undefined) Reflect.deleteProperty(holder, CAPABILITIES_SYMBOL)
      else holder[CAPABILITIES_SYMBOL] = declared
      const { ctx } = fakeContext()
      const provider = await build(ctx, { path: "/nonexistent/browse-for-the-device-test" })
      expect({ declared, device: provider.deviceMode }).toEqual({ declared, device: false })
      await provider.dispose()
    }
  })

  test("explicit browser: device without host chrome capability fails closed and starts no local relay", async () => {
    const { ctx, transforms } = fakeContext()
    const provider = await build(ctx, { browser: "device" })
    try {
      expect(provider.deviceMode).toBe(true)
      expect(provider.device).toBeUndefined()
      expect(provider.binary).toBeUndefined()
      expect(transforms).not.toContain("mcp")
      expect(provider.problems().join(" ")).toMatch(/^DEVICE_UNAVAILABLE: /)
      const report = await provider.report([])
      expect(report.mode).toBe("device")
      expect(report.accessMode).toBe("ask-changes")
      expect(report.state).toBe("failed")
    } finally {
      await provider.dispose()
    }
  })
})
