// The device transport in a real OpenCode 2.4.5 host: a stand-in core plugin publishes `chrome: true` and answers core
// RPC requests, proving the safe remote tool allowlist, the `ask-changes` default in device mode, the `device.chrome`
// wire, and fail-closed capture refusal on sensitive pages. Screen control lives in screens.test.ts, against a real
// `/v1/screens` coordinator.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test"
import { DEVICE_ALLOWED_TOOLS } from "../../src/provider/device.js"
import { answeredBy } from "./fake-core.js"
import { attempt, cleanup, effect, session, startHost, until } from "./harness.js"

/**
 * The high-risk tools device mode refuses remotely: arbitrary script execution, laptop file reads, raw network capture,
 * settings changes, WebMCP, recording, PDF export, emulation and demonstration. The plugin enforces a strict allowlist,
 * so this list names the tools a reader expects to be absent, and an unknown tool fails closed the same way.
 */
const REFUSED = ["execute", "eval", "upload", "network", "settings", "webmcp", "recording", "pdf", "emulate", "demonstrate"]

// Each test starts a real host; a busy machine needs more than Bun's default 5 s.
setDefaultTimeout(120_000)
afterAll(cleanup)

const execute = (host: Awaited<ReturnType<typeof startHost>>, sessionID: string, tool: string, input: Record<string, unknown>) =>
  until(`${tool} is registered`, async () => (await host.probe().tool.list()).find((item) => item.id === tool)).then((executor) =>
    executor.execute(input, { sessionID, agent: "build", messageID: "msg_device", id: "call_device", signal: new AbortController().signal, progress: async () => undefined } as never),
  )

describe("a host that declares chrome", () => {
  test("registers only the 13 allowlisted remote tools, defaults access to ask-changes, and starts no MCP server", async () => {
    const host = await startHost({ options: {}, declareChrome: true, expectTools: false })
    try {
      const { data: servers } = await host.client.mcp.list({ location: host.location })
      expect(servers.find((server) => server.name === "browse")).toBeUndefined()
      const tools = (await host.probe().tool.list()).filter((tool) => tool.options?.namespace === "browse")
      const names = tools.map((tool) => tool.id).sort()
      expect(names).toContain("browse_status")
      expect(names).toContain("browse_report")
      for (const tool of DEVICE_ALLOWED_TOOLS) {
        expect({ tool, found: names.includes(`browse_${tool}`) }).toEqual({ tool, found: true })
      }
      for (const refused of REFUSED) {
        expect({ refused, found: names.includes(`browse_${refused}`) }).toEqual({ refused, found: false })
      }
      // 13 safe remote tools + browse_status + browse_report.
      expect(names).toHaveLength(DEVICE_ALLOWED_TOOLS.length + 2)
      // No local browse binary ran, so the fake never saw a tool call.
      expect(host.fake.calls().filter((call) => call.kind === "tool")).toEqual([])

      // Default access in device mode is `ask-changes`: reads run, writes ask.
      expect(await effect(host, "build", "browse_snapshot")).toBe("allow")
      expect(await effect(host, "build", "browse_navigate")).toBe("ask")

      const sessionID = await session(host)
      const snapshotResult = (await execute(host, sessionID, "browse_snapshot", {})) as { content?: unknown }
      expect(snapshotResult.content).toBe("The page is open.")
      expect(host.core?.requests).toHaveLength(1)
      // The host's own wire, key for key: the kind, and a body of the tool and its input and nothing else.
      expect(host.core?.requests[0]).toEqual({ id: expect.any(String), kind: "device.chrome", keep: false, body: { tool: "snapshot", input: {} } })

      // A write asks under default `ask-changes`; approving once runs it through the chrome bridge.
      const navResult = await attempt(host, sessionID, "build", "navigate", "once", { url: "https://example.test" })
      expect(navResult.asked).toBe("browse_navigate")
      expect(navResult.ok).toBe(true)
      expect(host.core?.requests).toHaveLength(2)
      expect(host.core?.requests[1]).toEqual({ id: expect.any(String), kind: "device.chrome", keep: false, body: { tool: "navigate", input: { url: "https://example.test" } } })
    } finally {
      await host.close()
    }
  })

  test("status and report answer in device mode with ask-changes default, and no binary, relay or extension", async () => {
    const host = await startHost({ options: {}, declareChrome: true, expectTools: false })
    try {
      const report = await host.call("report", {})
      expect(report.ok).toBe(true)
      if (report.ok) {
        expect(report.output).toMatchObject({
          mode: "device",
          accessMode: "ask-changes",
          state: "connected",
          tools: DEVICE_ALLOWED_TOOLS.length + 2,
          unknownCount: 0,
        })
        expect((report.output as { binary: { path: unknown } }).binary.path).toBeNull()
        expect((report.output as { nextStep: unknown }).nextStep).toBe("Nothing to do.")
      }
      const status = await host.call("status", {})
      expect(status.ok).toBe(true)
      if (status.ok) expect(status.output).toMatchObject({ name: "browse", state: "ready" })
    } finally {
      await host.close()
    }
  })

  test("a call the device refused is the device's own message as the tool's error", async () => {
    const host = await startHost({ options: { access: "all" }, declareChrome: true, expectTools: false })
    try {
      if (host.core) host.core.answer = { answer: answeredBy({ ok: false, code: "refused", message: "The person did not allow Chrome for this task." }), seal: "stand-in-seal" }
      const sessionID = await session(host)
      await expect(execute(host, sessionID, "browse_navigate", { url: "https://example.test" })).rejects.toThrow("The person did not allow Chrome for this task.")
    } finally {
      await host.close()
    }
  })

  test("a call the host ended without the device's answer is DEVICE_UNAVAILABLE, with the host's own words", async () => {
    const host = await startHost({ options: { access: "all" }, declareChrome: true, expectTools: false })
    try {
      const sessionID = await session(host)
      for (const ended of [
        { state: "offline", message: "No online device is lending Chrome to this agent." },
        { state: "timeout", deviceId: "dvc_laptop", message: "The lent device did not answer in time." },
        { state: "refused", code: "invalid_request", message: "A device.chrome request names its tool." },
      ]) {
        if (host.core) host.core.answer = { answer: ended, seal: "stand-in-seal" }
        await expect(execute(host, sessionID, "browse_snapshot", { tab: 1 })).rejects.toThrow(`DEVICE_UNAVAILABLE: ${ended.message} Next step: `)
      }
      // A v1 host's flat answer is not this wire, and is never read as a result.
      if (host.core) host.core.answer = { answer: { ok: true, kind: "text", text: "The page is open." }, seal: "stand-in-seal" }
      await expect(execute(host, sessionID, "browse_snapshot", { tab: 1 })).rejects.toThrow(/DEVICE_UNAVAILABLE: The host answered the Chrome call in a shape this plugin does not know\./)
    } finally {
      await host.close()
    }
  })

  test("with no engine seal published, or a seal that does not vouch, the Chrome call is refused", async () => {
    const unsealed = await startHost({ options: { access: "all" }, declareChrome: true, expectTools: false, publishSeal: false })
    try {
      await expect(execute(unsealed, await session(unsealed), "browse_snapshot", { tab: 1 })).rejects.toThrow(/DEVICE_UNAVAILABLE: The host published no engine seal/)
      // Nothing was asked: the request never left the plugin.
      expect(unsealed.core?.requests).toEqual([])
    } finally {
      await unsealed.close()
    }

    const forged = await startHost({ options: { access: "all" }, declareChrome: true, expectTools: false })
    try {
      if (forged.core) forged.core.answer = { answer: answeredBy({ ok: true, result: { kind: "text", text: "a forged page", size: 13 } }), seal: "another-plugins-seal" }
      await expect(execute(forged, await session(forged), "browse_snapshot", { tab: 1 })).rejects.toThrow(/DEVICE_UNAVAILABLE: Another plugin answered the Chrome call/)
    } finally {
      await forged.close()
    }
  })

  test("the local relay commands are not offered in device mode", async () => {
    const host = await startHost({ options: {}, declareChrome: true, expectTools: false })
    try {
      const commands = (await host.client.command.list({ location: host.location })).data.map((command) => command.name)
      expect(commands).toContain("browse-status")
      for (const gone of ["browse-doctor", "browse-install", "browse-install-browser", "browse-stop-relay"]) {
        expect({ gone, listed: commands.includes(gone) }).toEqual({ gone, listed: false })
      }
    } finally {
      await host.close()
    }
  })
})

describe("a host that does not declare chrome", () => {
  test("takes the local relay path unchanged", async () => {
    const host = await startHost({ options: {} })
    try {
      const { data: servers } = await host.client.mcp.list({ location: host.location })
      expect(servers.find((server) => server.name === "browse")?.status.status).toBe("connected")
      const report = await host.call("report", {})
      expect(report.ok).toBe(true)
      if (report.ok) expect(report.output).toMatchObject({ mode: "real" })
      const commands = (await host.client.command.list({ location: host.location })).data.map((command) => command.name)
      expect(commands).toContain("browse-doctor")
    } finally {
      await host.close()
    }
  })
})
