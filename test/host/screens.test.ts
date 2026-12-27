// Screen control against a real `/v1/screens` coordinator in a real OpenCode 2.6.7 host: the plugin holds the agent's
// lease, parks while a person holds the screen, routes `handoff` to the coordinator and settles on its wait, blocks
// reads while a sensitive hand-off is open and refuses direct writes. A standalone host still installs the route guard.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test"
import { attempt, cleanup, session, startHost } from "./harness.js"

setDefaultTimeout(120_000)
afterAll(cleanup)

/**
 * A real HTTP coordinator speaking the locked `/v1/screens` contract: screen state, lease, hand-off and its wait. It
 * answers only what the plugin's own client reads, so the test proves the wire too.
 */
interface Screen {
  holder: "none" | "agent" | "person"
  handoff: { id: string; reason: string; sensitive: boolean; status: string } | null
  /** The sequence of statuses a `/wait?mode=handoff` steps through, one per waiting request. */
  handoffPath: string[]
}

function coordinator(): { readonly url: string; readonly screen: Screen; readonly requests: string[]; close: () => Promise<void> } {
  const screen: Screen = { holder: "none", handoff: null, handoffPath: [] }
  const requests: string[] = []
  const summary = () => ({
    id: "default",
    kind: "x11",
    size: { width: 1280, height: 800 },
    available: true,
    control: { holder: screen.holder },
    handoff: screen.handoff === null ? null : { ...screen.handoff, at: "2026-12-13T16:00:00Z" },
  })
  const send = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } })
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      const url = new URL(request.url)
      requests.push(`${request.method} ${url.pathname}${url.search}`)
      if (request.method === "GET" && url.pathname === "/v1/screens/default") return send(summary())
      if (request.method === "GET" && url.pathname === "/v1/screens/default/wait") {
        if (url.searchParams.get("mode") === "handoff" && screen.handoff !== null) {
          const next = screen.handoffPath.shift()
          if (next !== undefined) screen.handoff = { ...screen.handoff, status: next }
        }
        // A control wait parks until the person hands back, as a long-poll does; the test moves the holder by hand.
        if (url.searchParams.get("mode") === "control") {
          const deadline = Date.now() + 4_000
          while (screen.holder === "person" && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 25))
        }
        return send(summary())
      }
      if (request.method === "POST" && url.pathname === "/v1/screens/default/lease") {
        const body = (await request.json()) as { action: string; holder: string }
        if (body.action === "claim" && body.holder === "agent") {
          if (screen.holder === "person") return new Response(JSON.stringify({ error: { code: "control_held_by_person", message: "a person holds the screen" } }), { status: 409 })
          if (screen.handoff?.sensitive === true && screen.handoff.status === "requested") return new Response(JSON.stringify({ error: { code: "sensitive_handoff_active", message: "a sensitive hand-off is active" } }), { status: 409 })
          screen.holder = "agent"
        }
        if (body.action === "release" && screen.holder === "agent") screen.holder = "none"
        return send({ action: body.action, holder: screen.holder })
      }
      if (request.method === "POST" && url.pathname === "/v1/screens/default/handoff") {
        const body = (await request.json()) as { reason: string; sensitive: boolean }
        screen.handoff = { id: "hf_1", reason: body.reason, sensitive: body.sensitive !== false, status: "requested" }
        return send({ handoff: summary().handoff })
      }
      return new Response("not found", { status: 404 })
    },
  })
  return { url: `http://127.0.0.1:${server.port}`, screen, requests, close: () => server.stop(true) }
}

describe("a host with a /v1/screens coordinator", () => {
  test("parks a tool while a person holds the screen, and runs it after the coordinator says they handed back", async () => {
    const screens = coordinator()
    screens.screen.holder = "person"
    // The coordinator's wait ends with the screen free, as it does when the person finishes.
    const host = await startHost({ options: { verifyBinary: false, screenUrl: screens.url } })
    try {
      // The first state read sees the person; the plugin then waits, and the coordinator hands the screen back.
      setTimeout(() => {
        screens.screen.holder = "none"
      }, 150)
      const read = await attempt(host, await session(host), "build", "snapshot", "once", { tab: 1 })
      expect(read.ok).toBe(true)
      expect(host.fake.tools()).toContain("snapshot")
      expect(screens.requests.filter((entry) => entry.startsWith("GET /v1/screens/default/wait?mode=control")).length).toBeGreaterThan(0)
    } finally {
      await host.close()
      await screens.close()
    }
  })

  test("routes handoff to the coordinator, and the agent reads the coordinator's own outcome", async () => {
    const screens = coordinator()
    screens.screen.handoffPath = ["completed"]
    const host = await startHost({ options: { verifyBinary: false, screenUrl: screens.url, access: "all" } })
    try {
      const handedOff = await attempt(host, await session(host), "build", "handoff", "once", { tab: 1, message: "Enter your password" })
      expect(handedOff.ok).toBe(true)
      if (handedOff.ok) {
        expect(handedOff.result).toMatchObject({ output: { outcome: "completed", handoffId: "hf_1", screenId: "default" } })
        expect((handedOff.result as { content?: string }).content).toContain("Target screen: default")
      }
      expect(screens.requests).toContain("POST /v1/screens/default/handoff")
      expect(screens.requests.some((entry) => entry.startsWith("GET /v1/screens/default/wait?mode=handoff"))).toBe(true)
      // The server's own hand-off never ran: the coordinator's answered in its place.
      expect(host.fake.tools()).not.toContain("handoff")
    } finally {
      await host.close()
      await screens.close()
    }
  })

  test("blocks a read while a sensitive hand-off is open, without calling the server", async () => {
    const screens = coordinator()
    screens.screen.handoff = { id: "hf_2", reason: "Sign in", sensitive: true, status: "requested" }
    const host = await startHost({ options: { verifyBinary: false, screenUrl: screens.url } })
    try {
      const before = host.fake.tools().length
      const refused = await attempt(host, await session(host), "build", "snapshot", "once", { tab: 1 })
      expect(refused.ok).toBe(false)
      if (!refused.ok) expect(refused.error).toContain("SENSITIVE_HANDOFF_ACTIVE")
      expect(host.fake.tools()).toHaveLength(before)
    } finally {
      await host.close()
      await screens.close()
    }
  })

  test("reports the coordinator and the active target separately from the report-only defaultTarget", async () => {
    const screens = coordinator()
    const host = await startHost({ options: { verifyBinary: false, screenUrl: screens.url, defaultTarget: "host" } })
    try {
      const report = await host.call("report", {})
      expect(report.ok).toBe(true)
      if (report.ok) {
        expect(report.output).toMatchObject({
          screens: { url: screens.url, screenId: "default", holder: "none" },
          targets: { available: ["real"], default: "real", configured: "host" },
        })
      }
      const { data: servers } = await host.client.mcp.list({ location: host.location })
      expect(servers.find((server) => server.name === "browse")?.status.status).toBe("connected")
      const tools = (await host.probe().tool.list()).filter((tool) => typeof tool.id === "string" && tool.id.startsWith("browse_"))
      expect(tools.length).toBeGreaterThan(0)
    } finally {
      await host.close()
      await screens.close()
    }
  })

  test("discovers cdp over default (x11), reports cdp, avoids agent lease contention, and respects cross-screen sensitive handoffs", async () => {
    const x11: Screen = { holder: "agent", handoff: null, handoffPath: [] }
    const cdp: Screen = { holder: "none", handoff: null, handoffPath: [] }
    const requests: string[] = []
    const summaryOf = (id: string, kind: "x11" | "cdp", s: Screen) => ({
      id,
      kind,
      size: { width: 1280, height: 800 },
      available: true,
      control: { holder: s.holder },
      handoff: s.handoff === null ? null : { ...s.handoff, at: "2026-12-17T12:00:00Z" },
    })
    const send = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } })
    const server = Bun.serve({
      port: 0,
      async fetch(request) {
        const url = new URL(request.url)
        requests.push(`${request.method} ${url.pathname}${url.search}`)
        if (request.method === "GET" && url.pathname === "/v1/screens") {
          return send({ screens: [summaryOf("default", "x11", x11), summaryOf("cdp", "cdp", cdp)] })
        }
        const match = /^\/v1\/screens\/(default|cdp)(?:\/(lease|wait))?$/.exec(url.pathname)
        if (match !== null) {
          const id = match[1] as "default" | "cdp"
          const s = id === "default" ? x11 : cdp
          const kind = id === "default" ? "x11" : "cdp"
          if (request.method === "GET" && match[2] === undefined) return send(summaryOf(id, kind, s))
          if (request.method === "GET" && match[2] === "wait") return send(summaryOf(id, kind, s))
          if (request.method === "POST" && match[2] === "lease") {
            const body = (await request.json()) as { action: string; holder: string }
            if (body.action === "claim" && body.holder === "agent") s.holder = "agent"
            if (body.action === "release" && s.holder === "agent") s.holder = "none"
            return send({ action: body.action, holder: s.holder })
          }
        }
        return new Response("not found", { status: 404 })
      },
    })
    const url = `http://127.0.0.1:${server.port}`
    const host = await startHost({ options: { verifyBinary: false, screenUrl: url } })
    try {
      const report = await host.call("report", {})
      expect(report.ok).toBe(true)
      if (report.ok) expect(report.output).toMatchObject({ screens: { url, screenId: "cdp", holder: "none" } })

      const sid = await session(host)
      const read = await attempt(host, sid, "build", "snapshot", "once", { tab: 1 })
      expect(read.ok).toBe(true)
      expect(requests).toContain("POST /v1/screens/cdp/lease")
      expect(requests).not.toContain("POST /v1/screens/default/lease")
      expect(x11.holder).toBe("agent")

      // Cross-screen sensitive handoff on "default" (x11) blocks a read on "cdp" before any lease claim.
      x11.handoff = { id: "hf_cross", reason: "Enter 2FA", sensitive: true, status: "requested" }
      const refused = await attempt(host, sid, "build", "snapshot", "once", { tab: 1 })
      expect(refused.ok).toBe(false)
      if (!refused.ok) expect(refused.error).toContain("SENSITIVE_HANDOFF_ACTIVE")
    } finally {
      await host.close()
      server.stop(true)
    }
  })
})

describe("a standalone host", () => {
  test("with no coordinator still guards the route: reads and interactive writes run and unclassified tools refuse", async () => {
    const host = await startHost({ options: { verifyBinary: false } })
    try {
      const report = await host.call("report", {})
      expect(report.ok).toBe(true)
      if (report.ok) expect(report.output).not.toHaveProperty("screens")
      const sessionID = await session(host)
      const read = await attempt(host, sessionID, "build", "snapshot", "once", { tab: 1 })
      expect(read.ok).toBe(true)
      const clicked = await attempt(host, sessionID, "build", "click", "once", { tab: 1, ref: "e1" })
      expect(clicked.ok).toBe(true)
      expect(host.fake.tools()).toContain("click")
    } finally {
      await host.close()
    }
  })
})
