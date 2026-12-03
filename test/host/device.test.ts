// The device transport in a real OpenCode 2.4.1 host: a stand-in core plugin publishes `chrome: true` and answers the
// one `chrome` request, exactly as a host that lends a desktop's Chrome does. No MCP server is registered, the plugin's
// own tools carry the browse server's names, and a call comes back as the answer the stand-in gave.
import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test"
import { cleanup, session, startHost, until } from "./harness.js"
import { REAL_TOOLS } from "./fake-browse.js"

// Each test starts a real host; a busy machine needs more than Bun's default 5 s.
setDefaultTimeout(120_000)
afterAll(cleanup)

const execute = (host: Awaited<ReturnType<typeof startHost>>, sessionID: string, tool: string, input: Record<string, unknown>) =>
  until(`${tool} is registered`, async () => (await host.probe().tool.list()).find((item) => item.id === tool)).then((executor) =>
    executor.execute(input, { sessionID, agent: "build", messageID: "msg_device", id: "call_device", signal: new AbortController().signal, progress: async () => undefined } as never),
  )

describe("a host that declares chrome", () => {
  test("registers the browse tools itself, answers each call with the host's answer, and starts no MCP server", async () => {
    const host = await startHost({ options: {}, declareChrome: true, expectTools: false })
    try {
      const { data: servers } = await host.client.mcp.list({ location: host.location })
      expect(servers.find((server) => server.name === "browse")).toBeUndefined()
      const tools = (await host.probe().tool.list()).filter((tool) => tool.options?.namespace === "browse")
      const names = tools.map((tool) => tool.id).sort()
      expect(names).toContain("browse_status")
      expect(names).toContain("browse_report")
      for (const tool of REAL_TOOLS.map((entry) => entry.name).filter((name) => name !== "status")) {
        expect({ tool, found: names.includes(`browse_${tool}`) }).toEqual({ tool, found: true })
      }
      // No local browse binary ran, so the fake never saw a tool call.
      expect(host.fake.calls().filter((call) => call.kind === "tool")).toEqual([])

      const sessionID = await session(host)
      const result = (await execute(host, sessionID, "browse_navigate", { url: "https://example.test" })) as { content?: unknown }
      expect(result.content).toBe("The page is open.")
      expect(host.core?.requests).toHaveLength(1)
      expect(host.core?.requests[0]).toMatchObject({ kind: "chrome", body: { conversationId: sessionID, name: "navigate", input: { url: "https://example.test" } } })
      expect(String(host.core?.requests[0]?.body.task).length).toBeGreaterThan(0)
    } finally {
      await host.close()
    }
  })

  test("status and report answer in device mode, with no binary, relay or extension", async () => {
    const host = await startHost({ options: {}, declareChrome: true, expectTools: false })
    try {
      const report = await host.call("report", {})
      expect(report.ok).toBe(true)
      if (report.ok) {
        // The plugin's status and report, and the server's 25 plain tools less `status`, which the method takes.
        expect(report.output).toMatchObject({ mode: "device", state: "connected", tools: REAL_TOOLS.length + 1, unknownCount: 0 })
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

  test("a refused call is the host's own message as the tool's error", async () => {
    const host = await startHost({ options: {}, declareChrome: true, expectTools: false })
    try {
      if (host.core) host.core.answer = { answer: { ok: false, code: "refused", message: "The person did not allow Chrome for this task." }, seal: "stand-in-seal" }
      const sessionID = await session(host)
      await expect(execute(host, sessionID, "browse_navigate", { url: "https://example.test" })).rejects.toThrow("The person did not allow Chrome for this task.")
    } finally {
      await host.close()
    }
  })

  test("the five commands that install, diagnose or stop a local relay are not offered", async () => {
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
