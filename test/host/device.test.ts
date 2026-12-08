// The device transport and Phase 2 computer bridge in a real OpenCode 2.4.5 host: a stand-in core plugin publishes
// `chrome: true` and/or `computer: true` and answers core RPC requests, proving the safe remote tool allowlist, the
// `ask-changes` default in device mode, computer screen control (`await-control` / `handoff`), and fail-closed
// capture refusal on sensitive pages.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test"
import { CORE_RPC_ID, DEVICE_ALLOWED_TOOLS } from "../../src/provider/device.js"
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

describe("a host that declares computer", () => {
  test("awaits control when a person holds the screen, routes handoff, and refuses screenshot during sensitive hand-off", async () => {
    const host = await startHost({ options: { verifyBinary: false }, declareComputer: true })
    try {
      const sessionID = await session(host)
      // 1. Person holds screen control (non-sensitive) -> click awaits control before reaching the local MCP server.
      if (host.core) {
        host.core.handler = (req) => {
          if (req.kind === "computer" && req.body.op === "state") {
            return { answer: { screen: "desktop", control: { holder: "person" }, handoff: null }, seal: "stand-in-seal" }
          }
          if (req.kind === "computer" && req.body.op === "await-control") {
            return { answer: { screen: "desktop", holder: "none" }, seal: "stand-in-seal" }
          }
          if (req.kind === "computer" && req.body.op === "handoff") {
            return { answer: { handoffId: "hf_1", outcome: "completed", screen: "desktop" }, seal: "stand-in-seal" }
          }
          return { answer: { ok: true }, seal: "stand-in-seal" }
        }
      }
      const clicked = await attempt(host, sessionID, "build", "click", "once", { tab: 1, ref: "e1" })
      expect(clicked.ok).toBe(true)
      expect(host.core?.requests.map((r) => r.body.op)).toEqual(["state", "await-control"])
      expect(host.fake.tools()).toContain("click")

      // 2. Sensitive hand-off active -> screenshot fails closed with CAPTURE_REFUSED without calling the server.
      const before = host.fake.tools().length
      if (host.core) {
        host.core.handler = (req) => {
          if (req.kind === "computer" && req.body.op === "state") {
            return { answer: { screen: "desktop", control: { holder: "person" }, handoff: { id: "h_1", reason: "Sign in", sensitive: true, at: "2026-12-05T22:00:00Z" } }, seal: "stand-in-seal" }
          }
          return { answer: { ok: true }, seal: "stand-in-seal" }
        }
      }
      const refused = await attempt(host, sessionID, "build", "screenshot", "once", { tab: 1 })
      expect(refused.ok).toBe(false)
      if (!refused.ok) expect(refused.error).toContain("CAPTURE_REFUSED")
      expect(host.fake.tools()).toHaveLength(before)

      // 3. `handoff` routes to the host's computer bridge.
      host.core!.requests.length = 0
      if (host.core) {
        host.core.handler = (req) => {
          if (req.kind === "computer" && req.body.op === "handoff") {
            return { answer: { handoffId: "hf_2", outcome: "completed", screen: "desktop" }, seal: "stand-in-seal" }
          }
          return { answer: { screen: "desktop", control: { holder: "none" }, handoff: null }, seal: "stand-in-seal" }
        }
      }
      const handedOff = await attempt(host, sessionID, "build", "handoff", "once", { reason: "Enter your password" })
      expect(handedOff.ok).toBe(true)
      expect(host.core?.requests[0]).toMatchObject({
        kind: "computer",
        body: { op: "handoff", sessionId: sessionID, reason: "Enter your password", sensitive: true },
      })
      // The session goes out under the host's own name for it alone, and the agent reads the host's own outcome.
      expect(host.core?.requests[0]?.body).not.toHaveProperty("conversationId")
      if (handedOff.ok) expect(handedOff.result).toMatchObject({ output: { outcome: "completed", handoffId: "hf_2" } })
    } finally {
      await host.close()
    }
  })
})

describe("a hand-off the host answers, under the access rules", () => {
  const answering = (host: Awaited<ReturnType<typeof startHost>>) => {
    if (host.core) {
      host.core.handler = (req) =>
        req.kind === "computer" && req.body.op === "handoff"
          ? { answer: { handoffId: "hf_1", outcome: "completed", screen: "desktop" }, seal: "stand-in-seal" }
          : { answer: { screen: "desktop", control: { holder: "none" }, handoff: null }, seal: "stand-in-seal" }
    }
  }
  const filed = (host: Awaited<ReturnType<typeof startHost>>) => (host.core?.requests ?? []).filter((request) => request.body.op === "handoff").length

  test("read-only denies it, and nothing is filed with the host", async () => {
    const host = await startHost({ options: { verifyBinary: false, access: "read-only" }, declareComputer: true })
    try {
      answering(host)
      expect(await effect(host, "build", "browse_handoff")).toBe("deny")
      const refused = await attempt(host, await session(host), "build", "handoff", "once", { tab: 1, message: "Enter your password" })
      expect(refused.ok).toBe(false)
      expect(refused.asked).toBeUndefined()
      expect(filed(host)).toBe(0)
      expect(host.fake.tools()).not.toContain("handoff")
    } finally {
      await host.close()
    }
  })

  test("ask-changes asks first: a rejection files nothing, and an approval files one hand-off", async () => {
    const host = await startHost({ options: { verifyBinary: false, access: "ask-changes" }, declareComputer: true })
    try {
      answering(host)
      expect(await effect(host, "build", "browse_handoff")).toBe("ask")
      const sessionID = await session(host)
      const rejected = await attempt(host, sessionID, "build", "handoff", "reject", { tab: 1, message: "Enter your password" })
      expect(rejected.asked).toBe("browse_handoff")
      expect(rejected.ok).toBe(false)
      expect(filed(host)).toBe(0)

      const approved = await attempt(host, sessionID, "build", "handoff", "once", { tab: 1, message: "Enter your password" })
      expect(approved.asked).toBe("browse_handoff")
      expect(approved.ok).toBe(true)
      expect(filed(host)).toBe(1)
      // The server's own hand-off never ran: the host's answered in its place, once.
      expect(host.fake.tools()).not.toContain("handoff")
    } finally {
      await host.close()
    }
  })
})

describe("a host that declares computer and publishes no engine seal", () => {
  test("is asked nothing: a tool fails closed and the server is never called", async () => {
    const host = await startHost({ options: { verifyBinary: false }, declareComputer: true, publishSeal: false })
    try {
      if (host.core) host.core.handler = () => ({ answer: { screen: "desktop", control: { holder: "none" }, handoff: null }, seal: "stand-in-seal" })
      const sessionID = await session(host)
      const clicked = await attempt(host, sessionID, "build", "click", "once", { tab: 1, ref: "e1" })
      expect(clicked.ok).toBe(false)
      if (!clicked.ok) expect(clicked.error).toContain("COMPUTER_UNAVAILABLE: The host published no engine seal")
      const shot = await attempt(host, sessionID, "build", "screenshot", "once", { tab: 1 })
      expect(shot.ok).toBe(false)
      if (!shot.ok) expect(shot.error).toContain("CAPTURE_REFUSED")
      const handedOff = await attempt(host, sessionID, "build", "handoff", "once", { tab: 1, message: "Sign in" })
      expect(handedOff.ok).toBe(false)
      expect(host.core?.requests).toEqual([])
      expect(host.fake.tools()).toEqual([])
    } finally {
      await host.close()
    }
  })

  test("an answer the seal does not vouch for is refused", async () => {
    const host = await startHost({ options: { verifyBinary: false }, declareComputer: true })
    try {
      if (host.core) host.core.handler = () => ({ answer: { screen: "desktop", control: { holder: "none" }, handoff: null }, seal: "another-plugins-seal" })
      const clicked = await attempt(host, await session(host), "build", "click", "once", { tab: 1, ref: "e1" })
      expect(clicked.ok).toBe(false)
      if (!clicked.ok) expect(clicked.error).toContain("COMPUTER_UNAVAILABLE: Another plugin answered")
      expect(host.fake.tools()).toEqual([])
    } finally {
      await host.close()
    }
  })
})

describe("the host's core RPC", () => {
  test("is host.core for a Chrome call and for screen control alike", async () => {
    expect(CORE_RPC_ID).toBe("host.core")
    const chrome = await startHost({ options: { access: "all" }, declareChrome: true, expectTools: false })
    try {
      const sessionID = await session(chrome)
      const snapshot = (await execute(chrome, sessionID, "browse_snapshot", {})) as { content?: unknown }
      expect(snapshot.content).toBe("The page is open.")
      expect(chrome.core?.requests).toHaveLength(1)
      // A screenshot that names a file to save on the person's computer never reaches the host.
      await expect(execute(chrome, sessionID, "browse_screenshot", { tab: 1, path: "shot.png" })).rejects.toThrow(/DEVICE_TOOL_REFUSED/)
      expect(chrome.core?.requests).toHaveLength(1)
    } finally {
      await chrome.close()
    }

    const computer = await startHost({ options: { verifyBinary: false }, declareComputer: true })
    try {
      if (computer.core) computer.core.handler = () => ({ answer: { screen: "desktop", control: { holder: "none" }, handoff: null }, seal: "stand-in-seal" })
      const clicked = await attempt(computer, await session(computer), "build", "click", "once", { tab: 1, ref: "e1" })
      expect(clicked.ok).toBe(true)
      expect(computer.core?.requests.map((request) => request.body.op)).toEqual(["state"])
      expect(computer.fake.tools()).toContain("click")
    } finally {
      await computer.close()
    }
  })

  test("a core plugin under any other id is never asked, for a Chrome call or for screen control", async () => {
    const chrome = await startHost({ options: { access: "all" }, declareChrome: true, expectTools: false, coreRpcId: "another.core" })
    try {
      await expect(execute(chrome, await session(chrome), "browse_snapshot", { tab: 1 })).rejects.toThrow(/DEVICE_UNAVAILABLE: The host did not answer the Chrome call \(no plugin in this engine answers the host's core RPC\)/)
      expect(chrome.core?.requests).toEqual([])
    } finally {
      await chrome.close()
    }

    const computer = await startHost({ options: { verifyBinary: false }, declareComputer: true, coreRpcId: "another.core" })
    try {
      if (computer.core) computer.core.handler = () => ({ answer: { screen: "desktop", control: { holder: "none" }, handoff: null }, seal: "stand-in-seal" })
      const clicked = await attempt(computer, await session(computer), "build", "click", "once", { tab: 1, ref: "e1" })
      expect(clicked.ok).toBe(false)
      if (!clicked.ok) expect(clicked.error).toContain("COMPUTER_UNAVAILABLE")
      expect(computer.core?.requests).toEqual([])
      expect(computer.fake.tools()).toEqual([])
    } finally {
      await computer.close()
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
