// Device mode on the real OpenCode 2.6.4 host (Decision 0054): when `browser: "device"` is configured, no local
// `browse` binary, relay or MCP server is started, `access` defaults safely to `ask-changes`, local relay commands are
// omitted, and remote Chrome lending uses OpenCode 2.6.4's `/api/experimental/client-mcp` WebSocket contract with the
// 13-tool safe remote allowlist (`DEVICE_ALLOWED_TOOLS`).
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test"
import { connectClientMcp } from "@opencode/client/mcp"
import { assertDeviceToolCall, DEVICE_ALLOWED_TOOLS, deviceToolDefinitions } from "../../src/provider/device.js"
import { cleanup, effect, startHost } from "./harness.js"

/**
 * The high-risk tools device mode refuses remotely: arbitrary script execution, laptop file reads, raw network capture,
 * settings changes, WebMCP, recording, PDF export, emulation and demonstration.
 */
const REFUSED = ["execute", "eval", "upload", "network", "settings", "webmcp", "recording", "pdf", "emulate", "demonstrate"]

setDefaultTimeout(120_000)
afterAll(cleanup)

describe("device mode on OpenCode 2.6.4", () => {
  test("starts no local MCP server or binary, defaults access to ask-changes, and omits local relay commands", async () => {
    const host = await startHost({ options: { browser: "device" }, expectTools: false })
    try {
      const { data: servers } = await host.client.mcp.list({ location: host.location })
      expect(servers.find((server) => server.name === "browse")).toBeUndefined()
      expect(host.fake.calls().filter((call) => call.kind === "tool")).toEqual([])

      // Default access in device mode is `ask-changes`: reads run, writes ask.
      expect(await effect(host, "build", "browse_snapshot")).toBe("allow")
      expect(await effect(host, "build", "browse_navigate")).toBe("ask")

      const tools = (await host.probe().tool.list()).filter((tool) => tool.options?.namespace === "browse")
      expect(tools.map((tool) => tool.id).sort()).toEqual(["browse_report", "browse_status"])

      const commands = (await host.client.command.list({ location: host.location })).data.map((command) => command.name)
      expect(commands).toContain("browse-status")
      for (const gone of ["browse-doctor", "browse-install", "browse-install-browser", "browse-stop-relay"]) {
        expect({ gone, listed: commands.includes(gone) }).toEqual({ gone, listed: false })
      }
    } finally {
      await host.close()
    }
  })

  test("status and report answer in device mode awaiting /api/experimental/client-mcp", async () => {
    const host = await startHost({ options: { browser: "device" }, expectTools: false })
    try {
      const report = await host.call("report", {})
      expect(report.ok).toBe(true)
      if (report.ok) {
        expect(report.output).toMatchObject({
          mode: "device",
          accessMode: "ask-changes",
          state: "not_configured",
          tools: 2,
          unknownCount: 0,
        })
        expect((report.output as { binary: { path: unknown } }).binary.path).toBeNull()
        expect((report.output as { nextStep: unknown }).nextStep).toContain("/api/experimental/client-mcp")
      }
      const status = await host.call("status", {})
      expect(status.ok).toBe(true)
      if (status.ok) expect(status.output).toMatchObject({ name: "browse", state: "ready" })
    } finally {
      await host.close()
    }
  })

  test("connectClientMcp exposes the exact 13-tool safe remote allowlist over /api/experimental/client-mcp", async () => {
    const receivedPaths: string[] = []
    const calledTools: { name: string; args: Record<string, unknown> }[] = []
    const server = Bun.serve({
      port: 0,
      fetch(req, srv) {
        const url = new URL(req.url)
        receivedPaths.push(`${url.pathname}${url.search}`)
        if (url.pathname === "/api/experimental/client-mcp" && srv.upgrade(req)) return undefined
        return new Response("not found", { status: 404 })
      },
      websocket: {
        message(ws, raw) {
          const msg = JSON.parse(String(raw)) as { id?: number; method: string; params?: Record<string, unknown> }
          if (msg.method === "initialize") {
            ws.send(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: "opencode", version: "2.6.4" } } }))
          } else if (msg.method === "tools/list") {
            ws.send(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: {} }))
          }
        },
        open(ws) {
          // Exercise the client-mcp server side by asking it for initialize, tools/list and tools/call.
          ws.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25" } }))
          ws.send(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }))
          ws.send(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }))
          ws.send(JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "snapshot", arguments: { tab: 1 } } }))
        },
      },
    })

    const replies: { id?: number; result?: unknown; error?: unknown }[] = []
    const serverWithCollect = Bun.serve({
      port: 0,
      fetch(req, srv) {
        const url = new URL(req.url)
        receivedPaths.push(`${url.pathname}${url.search}`)
        if (url.pathname === "/api/experimental/client-mcp" && srv.upgrade(req)) return undefined
        return new Response("not found", { status: 404 })
      },
      websocket: {
        open(ws) {
          ws.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25" } }))
        },
        message(ws, raw) {
          const msg = JSON.parse(String(raw)) as { id?: number; result?: unknown; error?: unknown }
          replies.push(msg)
          if (msg.id === 1) {
            ws.send(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }))
            ws.send(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }))
          } else if (msg.id === 2) {
            ws.send(JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "snapshot", arguments: { tab: 1 } } }))
          }
        },
      },
    })
    server.stop(true)

    const tools = deviceToolDefinitions().map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema,
      async handler(args: Record<string, unknown>) {
        assertDeviceToolCall(tool.name, args)
        calledTools.push({ name: tool.name, args })
        return { content: [{ type: "text" as const, text: "The page is open." }] }
      },
    }))

    const connection = connectClientMcp({
      url: `http://127.0.0.1:${serverWithCollect.port}`,
      name: "browse",
      tools,
    })

    try {
      const deadline = Date.now() + 5_000
      while (replies.length < 3 && Date.now() < deadline) await Bun.sleep(20)
      expect(receivedPaths.some((p) => p.startsWith("/api/experimental/client-mcp?name=browse"))).toBe(true)
      const listed = replies.find((r) => r.id === 2)?.result as { tools: { name: string }[] }
      expect(listed.tools.map((t) => t.name).sort()).toEqual([...DEVICE_ALLOWED_TOOLS].sort())
      for (const refused of REFUSED) {
        expect(listed.tools.some((t) => t.name === refused)).toBe(false)
      }
      expect(calledTools).toEqual([{ name: "snapshot", args: { tab: 1 } }])
      expect(() => assertDeviceToolCall("eval", {})).toThrow(/^DEVICE_TOOL_REFUSED: /)
      expect(() => assertDeviceToolCall("screenshot", { tab: 1, path: "/tmp/out.png" })).toThrow(/^DEVICE_TOOL_REFUSED: /)
    } finally {
      await connection.close()
      serverWithCollect.stop(true)
    }
  })
})

describe("real mode unchanged", () => {
  test("takes the local relay path", async () => {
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
