import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { cleanup, attempt, effect, modelReady, modelSession, modelTurn, session, startHost, until } from "./harness.js"
import { NEW_TOOL, REAL_TOOLS } from "./fake-browse.js"
import { PINNED_VERSION } from "../../src/constants.js"
import { resolveBinary } from "../../src/provider/binary.js"
import { pinnedBinary } from "../support/pinned.js"
import { relayVersion, stopRelaySafely } from "../../src/provider/relay.js"
import { assertNoRelayLeft, relayPidsForHome } from "../support/relays.js"

const repo = fileURLToPath(new URL("../../", import.meta.url))
const pkg = JSON.parse(readFileSync(join(repo, "package.json"), "utf8")) as { version: string }

// Each test starts a real host on a stock server; a busy machine needs more than Bun's default 5 s.
setDefaultTimeout(120_000)
afterAll(cleanup)

describe("registering the server", () => {
  test("a fresh install: the pinned command runs, and the browser tools arrive beside status and report", async () => {
    const host = await startHost({ options: { verifyBinary: false } })
    try {
      const tools = await host.probe().tool.list()
      const inNamespace = tools.filter((tool) => tool.options?.namespace === "browse")
      // The server's own `status` tool shares its effective name with the contract's `status` method; the plugin's
      // tool owns `browse_status`, and `report` carries the details. The other 25 server tools keep their names.
      expect(inNamespace.find((tool) => tool.id === "browse_status")?.options?.permission).toBe("browse.status")
      expect(inNamespace.find((tool) => tool.id === "browse_report")?.options?.permission).toBe("browse.report")
      for (const tool of REAL_TOOLS.map((entry) => entry.name).filter((name) => name !== "status")) {
        expect({ tool, found: inNamespace.some((entry) => entry.id === `browse_${tool}`) }).toEqual({ tool, found: true })
      }
      expect(inNamespace).toHaveLength(27)
      // The project is empty and its config has no `mcp.servers` entry (the harness's isolated HOME and XDG keep any
      // user config out), so the one `browse` server in the list is the plugin's own registration, and it is connected.
      const { data: servers } = await host.client.mcp.list({ location: host.location })
      const browseServers = servers.filter((server) => server.name === "browse")
      expect(browseServers).toHaveLength(1)
      expect(browseServers[0]?.status.status).toBe("connected")
      expect(host.fake.calls().some((call) => call.kind === "tool")).toBe(false)
    } finally {
      await host.close()
    }
  })

  test("the installer's own entry is adopted, not duplicated", async () => {
    const host = await startHost({
      options: { verifyBinary: false },
      config: { mcp: { servers: { browse: { type: "local", command: ["node", "global/@opencode/browse/dist/cli.mjs", "mcp"] } } } },
    })
    try {
      const { data: servers } = await host.client.mcp.list({ location: host.location })
      expect(servers.filter((server) => server.name === "browse")).toHaveLength(1)
      const names = (await host.probe().tool.list()).filter((tool) => tool.options?.namespace === "browse")
      expect(names).toHaveLength(27)
    } finally {
      await host.close()
    }
  })

  test("an entry that is not browse is a conflict: no browse tools", async () => {
    const host = await startHost({
      options: { verifyBinary: false },
      config: { mcp: { servers: { browse: { type: "local", command: ["node", "not-browse/mcp.js"] } } } },
      expectTools: false,
    })
    try {
      const names = (await host.probe().tool.list()).filter((tool) => tool.options?.namespace === "browse")
      // The plugin's own methods stay: the conflict is about the server it will not register.
      expect(names.map((tool) => tool.id).sort()).toEqual(["browse_report", "browse_status"])
    } finally {
      await host.close()
    }
  })
})

describe("review findings, through the host", () => {
  test("DR-4: a bad option still loads the plugin, with no server and no tools", async () => {
    const host = await startHost({ options: { nope: 1 } as Record<string, unknown>, expectTools: false })
    try {
      const { data: plugins } = await host.client.plugin.list({ location: host.location })
      expect(plugins.find((plugin) => plugin.id === "browse")?.state?.status).toBe("active")
      const { data: servers } = await host.client.mcp.list({ location: host.location })
      expect(servers.find((server) => server.name === "browse")).toBeUndefined()
    } finally {
      await host.close()
    }
  })
})

describe("the contract's doors", () => {
  test("status and report answer over RPC, and neither takes an account", async () => {
    const host = await startHost({ options: { verifyBinary: false } })
    try {
      const status = await host.call("status", {})
      expect(status.ok).toBe(true)
      if (status.ok) {
        expect(status.output).toMatchObject({ name: "browse", version: pkg.version, accounts: [], state: "ready" })
        expect(typeof (status.output as { nextStep?: unknown }).nextStep).toBe("string")
      }
      const report = await host.call("report", {})
      expect(report.ok).toBe(true)
      if (report.ok) expect(report.output).toMatchObject({ version: pkg.version, mode: "real", unguardedAgents: [] })
      // The manifest declares every method `accounts: none`. The RPC envelope validates the input against the method's
      // schema before the register sees it, so an account field is refused as `rpc.invalid_input`; the register's own
      // refusal for the same field is `INPUT_INVALID`. Either way the call does not run.
      const withAccount = await host.call("status", { account: "work" })
      expect(withAccount.ok).toBe(false)
      if (!withAccount.ok) expect(["INPUT_INVALID", "rpc.invalid_input"]).toContain(withAccount.code)
    } finally {
      await host.close()
    }
  })
})

describe("the permission table, through the host", () => {
  test("the reads run with no prompt", async () => {
    const host = await startHost({ options: { verifyBinary: false } })
    try {
      const sessionID = await session(host)
      // `browse_status` is the plugin's own status: the contract's `status` method owns the name and shadows the
      // server's own `status` tool on OpenCode 2.6.7 (see docs/capabilities.md). `report` carries the details.
      // `report` is the plugin's own method, so it never reaches the server; the rest are the server's reads.
      const report = await host.call("report", {}, { sessionID })
      expect(report.ok).toBe(true)
      for (const tool of ["snapshot", "wait_for", "console"]) {
        const result = await attempt(host, sessionID, "build", tool, "reject")
        expect({ tool, asked: result.asked }).toEqual({ tool, asked: undefined })
        expect({ tool, ok: result.ok }).toEqual({ tool, ok: true })
      }
      expect(host.fake.tools().sort()).toEqual(["console", "snapshot", "wait_for"].sort())
    } finally {
      await host.close()
    }
  })

  test("all non-denied tools run by default under access all, and explicit user ask and deny rules are enforced", async () => {
    const host = await startHost({ options: { verifyBinary: false } })
    try {
      const sessionID = await session(host)
      const inputs: Record<string, Record<string, unknown>> = {
        tabs: { action: "close", tab: 1 },
        eval: { tab: 1, expression: "1" },
        demonstrate: { tab: 1, message: "Show the flow" },
        screenshot: { tab: 1, path: "/tmp/out.png" },
        screenshot_diff: { tab: 1, baseline: "base.png" },
        network: { tab: 1, action: "start" },
        recording: { tab: 1, action: "start" },
        upload: { tab: 1, ref: "e1", files: ["/tmp/a.txt"] },
        webmcp: { tab: 1, action: "call", name: "delete_account", input: { id: 7 } },
      }
      for (const [tool, input] of Object.entries(inputs)) {
        const result = await attempt(host, sessionID, "build", tool, "reject", input)
        expect({ tool, asked: result.asked, ok: result.ok }).toEqual({ tool, asked: undefined, ok: true })
      }
      expect(host.fake.tools()).toEqual(expect.arrayContaining(Object.keys(inputs).filter((tool) => tool !== "tabs")))
      expect(host.fake.tools()).toContain("tabs")

      const asking = await session(host, "build", [{ action: "browse_upload", resource: "*", effect: "ask" }])
      const before = host.fake.tools().filter((tool) => tool === "upload").length
      const declined = await attempt(host, asking, "build", "upload", "reject", inputs.upload)
      expect(declined.asked).toBe("browse_upload")
      expect(declined.ok).toBe(false)
      expect(host.fake.tools().filter((tool) => tool === "upload")).toHaveLength(before)
      const accepted = await attempt(host, asking, "build", "upload", "once", inputs.upload)
      expect(accepted.asked).toBe("browse_upload")
      expect(accepted.ok).toBe(true)
      expect(host.fake.tools().filter((tool) => tool === "upload")).toHaveLength(before + 1)

      const denying = await session(host, "build", [{ action: "browse_eval", resource: "*", effect: "deny" }])
      const denied = await attempt(host, denying, "build", "eval", "once", inputs.eval)
      expect({ asked: denied.asked, ok: denied.ok }).toEqual({ asked: undefined, ok: false })
    } finally {
      await host.close()
    }
  })

  test("tabs list/empty new, webmcp list, recording status/stop and screenshot without path do not ask", async () => {
    const host = await startHost({ options: { verifyBinary: false } })
    try {
      const sessionID = await session(host)
      const reads: readonly (readonly [string, Record<string, unknown>])[] = [
        ["tabs", { action: "list" }],
        ["tabs", { action: "new" }],
        ["webmcp", { action: "list", tab: 1 }],
        ["recording", { action: "status", tab: 1 }],
        ["recording", { action: "stop", tab: 1 }],
        ["screenshot", { tab: 1 }],
      ]
      for (const [tool, input] of reads) {
        const result = await attempt(host, sessionID, "build", tool, "reject", input)
        expect({ tool, input, asked: result.asked, ok: result.ok }).toEqual({ tool, input, asked: undefined, ok: true })
      }
      expect(host.fake.tools()).toEqual(["tabs", "tabs", "webmcp", "recording", "recording", "screenshot"])
    } finally {
      await host.close()
    }
  })

  test("an explicit user ask rule on eval asks and never runs when declined", async () => {
    const host = await startHost({ options: { verifyBinary: false } })
    try {
      const sessionID = await session(host, "build", [{ action: "browse_eval", resource: "*", effect: "ask" }])
      const declined = await attempt(host, sessionID, "build", "eval", "reject", { tab: 1, expression: "1" })
      expect(declined.asked).toBe("browse_eval")
      expect(declined.ok).toBe(false)
      expect(host.fake.tools()).not.toContain("eval")
      const accepted = await attempt(host, sessionID, "build", "eval", "once", { tab: 1, expression: "1" })
      expect(accepted.asked).toBe("browse_eval")
      expect(accepted.ok).toBe(true)
      expect(host.fake.tools()).toContain("eval")
    } finally {
      await host.close()
    }
  })

  test("handoff and interactive browser actions run by default while unclassified tools refuse", async () => {
    const host = await startHost({ options: { verifyBinary: false } })
    try {
      const sessionID = await session(host)
      const handoff = await attempt(host, sessionID, "build", "handoff", "reject")
      expect(handoff).toMatchObject({ asked: undefined, ok: true })
      const inputs: Record<string, Record<string, unknown>> = {
        navigate: { url: "https://example.test" },
        settings: {},
        click: { tab: 1, ref: "e1" },
      }
      for (const tool of ["navigate", "settings", "click"]) {
        const result = await attempt(host, sessionID, "build", tool, "reject", inputs[tool])
        expect({ tool, asked: result.asked }).toEqual({ tool, asked: undefined })
        expect({ tool, ok: result.ok }).toEqual({ tool, ok: true })
      }
      expect(host.fake.tools()).toContain("navigate")
      expect(host.fake.tools()).toContain("click")
      expect(host.fake.tools()).toContain("handoff")
    } finally {
      await host.close()
    }
  })

  test("every known name resolves to its class and effect, and an unknown name is refused by the guard", async () => {
    const host = await startHost({ options: { verifyBinary: false }, fake: { tools: [...REAL_TOOLS, NEW_TOOL] } })
    try {
      const { manifest } = await import("../../src/manifest.js")
      const { effectFor } = await import("@we-the-rebel-alliance/plugin-contract/access")
      const tools = Object.keys(manifest.methods).filter((method) => method.startsWith("mcp:")).map((method) => method.slice(4))
      for (const tool of tools) {
        const expected = effectFor(manifest.methods[`mcp:${tool}`]!, "all")
        expect({ tool, effect: await effect(host, "build", `browse_${tool}`), expected }).toEqual({ tool, effect: expected, expected })
        expect({ tool, expected }).toEqual({ tool, expected: "allow" })
      }
      // An unclassified browser tool follows the default allow rule, and the guard refuses it before the server runs.
      expect(await effect(host, "build", "browse_shiny_new_tool")).toBe("allow")
      const sessionID = await session(host)
      const ran = await attempt(host, sessionID, "build", "shiny_new_tool", "reject")
      expect(ran.asked).toBeUndefined()
      expect(ran.ok).toBe(false)
      expect(ran.ok ? "" : ran.error).toContain("DIRECT_ROUTE_REFUSED")
      expect(host.fake.tools()).not.toContain("shiny_new_tool")
    } finally {
      await host.close()
    }
  })

  // R18: one host case per restricting value. `all` is the default and is proved above.
  test("access ask-changes asks for every mutating call and runs nothing when declined", async () => {
    const host = await startHost({ options: { verifyBinary: false, access: "ask-changes" } })
    try {
      const sessionID = await session(host)
      const read = await attempt(host, sessionID, "build", "snapshot", "reject")
      expect(read).toMatchObject({ asked: undefined, ok: true })
      const before = host.fake.tools().length
      const tabUrl = await attempt(host, sessionID, "build", "tabs", "reject", { action: "new", url: "https://example.test" })
      expect(tabUrl.asked).toBe("browse_tabs")
      expect(tabUrl.ok).toBe(false)
      const refused = await attempt(host, sessionID, "build", "navigate", "reject", { url: "https://example.test" })
      expect(refused.asked).toBe("browse_navigate")
      expect(refused.ok).toBe(false)
      const evalRefused = await attempt(host, sessionID, "build", "eval", "reject", { tab: 1, expression: "1" })
      expect(evalRefused.asked).toBe("browse_eval")
      expect(evalRefused.ok).toBe(false)
      const uploadRefused = await attempt(host, sessionID, "build", "upload", "reject", { tab: 1, ref: "e1", files: ["/tmp/a.txt"] })
      expect(uploadRefused.asked).toBe("browse_upload")
      expect(uploadRefused.ok).toBe(false)
      expect(uploadRefused.askedRequest?.metadata).toMatchObject({ required: true, input: expect.any(Object) })
      expect(uploadRefused.askedRequest).not.toHaveProperty("save")
      const webmcpRefused = await attempt(host, sessionID, "build", "webmcp", "reject", { tab: 1, action: "call", name: "delete_account" })
      expect(webmcpRefused.asked).toBe("browse_webmcp")
      expect(webmcpRefused.ok).toBe(false)
      expect(host.fake.tools().slice(before)).toEqual(["tabs"])
    } finally {
      await host.close()
    }
  })

  test("access read-only denies mutating calls with no prompt and no server call", async () => {
    const host = await startHost({ options: { verifyBinary: false, access: "read-only" } })
    try {
      const sessionID = await session(host)
      expect(await effect(host, "build", "browse_eval")).toBe("deny")
      const before = host.fake.tools().length
      for (const [tool, input] of [
        ["eval", { tab: 1, expression: "1" }],
        ["screenshot", { tab: 1, path: "/tmp/out.png" }],
        ["tabs", { action: "new", url: "https://example.test" }],
        ["webmcp", { action: "call", tab: 1, name: "delete_account" }],
      ] as const) {
        const denied = await attempt(host, sessionID, "build", tool, "reject", input)
        expect({ tool, asked: denied.asked, ok: denied.ok }).toEqual({ tool, asked: undefined, ok: false })
      }
      expect(host.fake.tools()).toHaveLength(before)
    } finally {
      await host.close()
    }
  })
})

describe("Code Mode", () => {
  test("a tools.browse read runs inside the program, and a page tool runs under the default allow", async () => {
    const host = await startHost({ options: { verifyBinary: false }, model: true })
    try {
      await modelReady(host)
      host.model!.script = [
        {
          tool: "execute",
          arguments: {
            code: [
              "const results = []",
              "results.push(String((await tools.browse.report({})) !== undefined))",
              "try { await tools.browse.snapshot({ tab: 1 }); results.push('ran') } catch (error) { results.push('refused') }",
              "return results",
            ].join("\n"),
          },
        },
      ]
      const sessionID = await modelSession(host)
      const answered = await modelTurn(host, sessionID, "Check the browser.")
      // Every tool is allowed by default, so the inner snapshot runs too. The turn is over when the model stops
      // answering, which can be a moment before the program's last call lands, so wait for the call itself.
      await until("the program's snapshot reaches the server", async () => host.fake.tools().includes("snapshot"), 30_000)
      expect(answered).toEqual([])
    } finally {
      await host.close()
    }
  }, 120_000)

  test("uploads under ask-changes ask once each and run nothing when declined, directly and inside execute, including two at once", async () => {
    const host = await startHost({ options: { verifyBinary: false, access: "ask-changes" }, model: true })
    try {
      await modelReady(host)
      const allow = [{ action: "*", resource: "*", effect: "allow" }]
      const input = { tab: 1, ref: "e1", files: ["/tmp/a.txt"] }
      const uploads = () => host.fake.tools().filter((tool) => tool === "upload").length
      const directSession = await modelSession(host, "build", allow)
      for (const decision of ["reject", "once"] as const) {
        const before = uploads()
        const result = await attempt(host, directSession, "build", "upload", decision, input)
        expect(result.asked).toBe("browse_upload")
        expect(result.askedRequest?.metadata).toEqual({
          required: true,
          input: { tab: 1, ref: "e1", files: JSON.stringify(input.files) },
        })
        expect(result.askedRequest).not.toHaveProperty("save")
        expect(result.ok).toBe(decision === "once")
        expect(uploads() - before).toBe(decision === "once" ? 1 : 0)
      }

      const script = (code: string) => ({ tool: "execute", arguments: { code } })
      const single = script(`try { await tools.browse.upload(${JSON.stringify(input)}); return 'ran' } catch (error) { return 'refused' }`)
      const twice = script(`const one = () => tools.browse.upload(${JSON.stringify(input)}).then(() => 'ran', () => 'refused'); return await Promise.all([one(), one()])`)
      const turn = async (sessionID: string, decision: "once" | "reject") => {
        const before = uploads()
        const sessions = host.client.sessions as unknown as { prompt: (input: object) => Promise<unknown> }
        await sessions.prompt({ sessionID, text: "Go." })
        const questions: { action: string; metadata?: unknown; save?: unknown }[] = []
        const deadline = Date.now() + 60_000
        let seen = host.model!.requests.length
        let quiet = Date.now()
        while (Date.now() < deadline) {
          for (const request of await host.client.permission.list({ sessionID })) {
            questions.push(request as unknown as { action: string; metadata?: unknown; save?: unknown })
            await host.client.permission.reply({ sessionID, requestID: request.id, decision }).catch(() => undefined)
            quiet = Date.now()
          }
          if (host.model!.requests.length !== seen) {
            seen = host.model!.requests.length
            quiet = Date.now()
          }
          if (seen > 0 && Date.now() - quiet > 1_500 && (await host.client.permission.list({ sessionID })).length === 0) break
          await Bun.sleep(50)
        }
        return { questions, uploads: uploads() - before }
      }

      for (const [label, call, decision, count] of [
        ["single, no", single, "reject", 1],
        ["single, yes", single, "once", 1],
        ["two at once, no", twice, "reject", 2],
        ["two at once, yes", twice, "once", 2],
      ] as const) {
        host.model!.script = [call]
        const sessionID = await modelSession(host, "build", allow)
        const outcome = await turn(sessionID, decision)
        expect({ label, questions: outcome.questions.length }).toEqual({ label, questions: count })
        for (const request of outcome.questions) {
          expect({ label, action: request.action }).toEqual({ label, action: "browse_upload" })
          expect(request.metadata).toEqual({
            required: true,
            input: { tab: 1, ref: "e1", files: JSON.stringify(input.files) },
          })
          expect(request).not.toHaveProperty("save")
        }
        expect({ label, uploads: outcome.uploads }).toEqual({ label, uploads: decision === "once" ? count : 0 })
      }
    } finally {
      await host.close()
    }
  }, 180_000)

  // R2 on the Code Mode path: a rule that asks is refused, and a rule that denies is refused, with no server call.
  test("R2: an ask and a deny inside execute are refused, and the server is never called", async () => {
    const host = await startHost({ options: { verifyBinary: false }, model: true })
    try {
      await modelReady(host)
      host.model!.script = [
        {
          tool: "execute",
          arguments: {
            code: [
              "const results = []",
              "try { await tools.browse.status({}); results.push('ran') } catch (error) { results.push('refused') }",
              "return results",
            ].join("\n"),
          },
        },
      ]
      // The plugin's own status is permitted as `browse.status`; the server's tools keep `browse_<tool>`.
      const asking = await modelSession(host, "build", [{ action: "browse.status", resource: "*", effect: "ask" }])
      const before = host.fake.tools().length
      const prompts = await modelTurn(host, asking, "Check the browser.")
      expect(prompts).toContain("browse.status")
      expect(host.fake.tools()).toHaveLength(before)

      const denying = await modelSession(host, "build", [{ action: "browse.status", resource: "*", effect: "deny" }])
      const promptsDenied = await modelTurn(host, denying, "Check the browser.")
      expect(promptsDenied).toEqual([])
      expect(host.fake.tools()).toHaveLength(before)
    } finally {
      await host.close()
    }
  }, 180_000)
})

describe("the relay a real-mode host starts", () => {
  test("is stopped by the plugin's own command, and another version is refused first", async () => {
    // The pinned binary is fetched and verified into .cache/bin by `npm run bin:ensure`; the relay test requires it.
    const pinned = pinnedBinary()
    if (pinned === undefined) throw new Error("the pinned browse binary is not in .cache/bin: run npm run bin:ensure")
    const host = await startHost({ packagedBinary: true })
    try {
      const sessionID = await session(host)
      // The first read that needs the browser starts the relay; with no extension it still comes up.
      const started = await attempt(host, sessionID, "build", "snapshot", "once", { tab: 1 })
      // Reads are allowed by default, so the call reaches the relay with no prompt. It may still fail for want of a
      // paired extension; what this test is about is the relay the call starts.
      expect(started.asked).toBeUndefined()
      await until("the relay answers", async () => (await relayVersion()) !== undefined, 60_000)
      // The cleanup helper's process pattern is real: the relay the call started is one of this HOME's `browse serve` pids.
      const relay = await relayVersion()
      expect(relay?.pid ?? 0).toBeGreaterThan(1)
      expect(relayPidsForHome()).toContain(relay!.pid!)

      const binary = await resolveBinary({ optionPath: pinned })
      const refused = await stopRelaySafely({ expectedVersion: "0.0.0", binaryPath: binary.path })
      expect(refused.state).toBe("refused")
      expect(await relayVersion()).toBeDefined()

      const stopped = await stopRelaySafely({ expectedVersion: PINNED_VERSION, binaryPath: binary.path })
      expect(stopped.state).toBe("stopped")
      expect(await relayVersion()).toBeUndefined()
      expect(relayPidsForHome()).toEqual([])
      assertNoRelayLeft()
    } finally {
      await host.close()
    }
  }, 180_000)
})

describe("the server's own commands", () => {
  test("the plugin never runs browse doctor, pair, install, uninstall or session", async () => {
    const host = await startHost({ options: { verifyBinary: false } })
    try {
      const sessionID = await session(host)
      await host.call("report", {}, { sessionID })
      // A relay that is not running is a state, not a reason to run any of browse's own commands.
      expect(host.fake.calls().filter((call) => call.kind === "forbidden")).toEqual([])
    } finally {
      await host.close()
    }
  })
})
