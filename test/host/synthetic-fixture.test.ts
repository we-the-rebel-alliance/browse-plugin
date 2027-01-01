/**
 * Model-free packed host proof for the programmatic Browse synthetic fixture.
 *
 * The packed tarball's dist/index.js entry is byte-checked against the committed bundle before the real OpenCode 2.6.7
 * SDK host loads it from the extracted package. Activation queues a prompt with delivery queue and resume: false,
 * propagates activation errors and reaches no model turn. The synthetic in-memory browse binary is the only MCP server
 * transport: no real browser, extension, relay, credential, account or network is used. The test exercises the two
 * plugin methods over RPC, the 26 server MCP tools over the real host and raw MCP transport, exact status versus
 * mcp:status separation, fresh permission asks with decline, approval and refusal after an applied write, complete
 * synthetic state, exact attempt traces, stale handles and disconnected controls. The pinned v0.8.3 worker is not run.
 */
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test"
import { spawn, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import type { Plugin } from "@opencode/plugin"
import type { PermissionRule } from "@we-the-rebel-alliance/plugin-contract/access"
import { manifest } from "../../src/manifest.js"
import {
  BROWSE_DISCONNECTED_STATUS_RESPONSE,
  BROWSE_EXPECTED_EFFECTS,
  BROWSE_FIXTURE_RESPONSES,
  BROWSE_INITIAL_STATE,
  BROWSE_PLUGIN_NAME,
  BROWSE_TOOL_SPECS,
  type BrowseFixtureState,
} from "../conformance/synthetic-fixture-reference.js"
import { createBrowseFixtureState, type BrowseMcpObservation } from "../conformance/synthetic-fixture.js"
import { applyExpectedTransition, sameJson } from "../support/synthetic-effects.js"

const repo = fileURLToPath(new URL("../../", import.meta.url))
const OPEN: readonly PermissionRule[] = [{ action: "*", resource: "*", effect: "allow" }]
const ENV_KEYS = ["HOME", "OPENCODE_TEST_HOME", "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME"] as const

setDefaultTimeout(180_000)

let scratch = ""
let packageDir = ""
let packedEntry = ""
let committedHash = ""
let fakePath = ""
let stateFile = ""
let attemptsFile = ""
let effectsFile = ""
let pkgVersion = ""
let hostCount = 0
let originalPath: string | undefined
let fakeFfmpeg = ""
const savedEnv = new Map<string, string | undefined>()

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex")
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function writeStateFile(state: BrowseFixtureState): void {
  writeFileSync(stateFile, `${JSON.stringify(state, null, 2)}\n`)
}

function resetServer(overrides?: { readonly connected?: boolean; readonly pairingState?: string; readonly nextStep?: string | null }): BrowseFixtureState {
  const state = createBrowseFixtureState(overrides)
  writeStateFile(state)
  writeFileSync(attemptsFile, "[]\n")
  writeFileSync(effectsFile, "[]\n")
  return state
}

const serverState = (): BrowseFixtureState => JSON.parse(readFileSync(stateFile, "utf8")) as BrowseFixtureState
const serverAttempts = (): BrowseMcpObservation[] => JSON.parse(readFileSync(attemptsFile, "utf8")) as BrowseMcpObservation[]
const serverEffects = (): unknown[] => JSON.parse(readFileSync(effectsFile, "utf8")) as unknown[]

interface ServerSnapshot {
  readonly state: BrowseFixtureState
  readonly attempts: BrowseMcpObservation[]
  readonly effects: unknown[]
}

const serverSnapshot = (): ServerSnapshot => ({
  state: structuredClone(serverState()),
  attempts: structuredClone(serverAttempts()),
  effects: structuredClone(serverEffects()),
})

const hostNote = "OpenCode 2.6.7 is the supported target for browse, and has not been recorded as tested yet."

const refusedMessage = (method: string) =>
  `PERMISSION_DENIED: browse.${method} was refused: No reason was given. Next step: The person declined this change, or cannot be asked in this run. Do not ask again, do not try another tool for the same change, and do not look for another way. Tell the person it was not done.`

const expectedPluginStatus = () => ({
  name: "browse",
  version: pkgVersion,
  host: { version: "2.6.7", range: "2.6.7", tested: [], note: hostNote },
  state: "ready",
  accounts: [],
  unguardedAgents: [],
  nextStep: null,
})

// Property order matches the handler's output object so exact tool text serialization is stable and complete.
const expectedPluginReport = () => ({
  version: pkgVersion,
  state: "connected",
  mode: "real",
  legacy: false,
  targets: { available: ["real"], default: "real", configured: null },
  source: { type: "plugin", command: `${join(packageDir, "bin", "mcp.mjs")} ${fakePath} mcp` },
  host: { version: "2.6.7", range: "2.6.7", tested: false },
  binary: {
    path: fakePath,
    version: "0.4.0",
    source: "option",
    verified: false,
    tested: true,
    supported: true,
    platform: `${process.platform}-${process.arch}`,
  },
  relay: { running: true, version: "0.4.0", stale: false },
  extension: { connected: true, version: "0.1.3", pairingState: "paired", compatible: true, nextStep: null },
  recording: { ffmpeg: { found: true, path: fakeFfmpeg, version: "7.1.1" }, toolbar: { ready: true } },
  tools: 27,
  unknownCount: 0,
  unknownTools: [],
  unguardedAgents: [],
  access: { run: 26, ask: 0, off: 0 },
  problems: [],
  updates: { autoUpdate: "off", available: null },
  nextStep: "Nothing to do.",
  accessMode: "all",
})

beforeAll(() => {
  // Other host test files import isolate.ts, which can replace TMPDIR with a removed directory. Use it when it still
  // exists, otherwise the system temporary root, and always remove this test's own scratch directory afterwards.
  const preferred = process.env.TMPDIR
  const tempRoot = preferred !== undefined && existsSync(preferred) ? preferred : realpathSync("/tmp")
  scratch = mkdtempSync(join(tempRoot, "browse-236-host-"))
  for (const key of ENV_KEYS) savedEnv.set(key, process.env[key])
  for (const part of ["home", "config", "cache", "data", "state", "work", "browse-home", "bin"]) mkdirSync(join(scratch, part), { recursive: true })
  originalPath = process.env.PATH
  fakeFfmpeg = join(scratch, "bin", "ffmpeg")
  writeFileSync(fakeFfmpeg, "#!/bin/sh\necho 'ffmpeg version 7.1.1 Copyright synthetic'\n")
  chmodSync(fakeFfmpeg, 0o755)
  process.env.PATH = `${join(scratch, "bin")}:${originalPath ?? ""}`
  Object.assign(process.env, {
    HOME: join(scratch, "home"),
    OPENCODE_TEST_HOME: join(scratch, "home"),
    XDG_CONFIG_HOME: join(scratch, "config"),
    XDG_CACHE_HOME: join(scratch, "cache"),
    XDG_DATA_HOME: join(scratch, "data"),
    XDG_STATE_HOME: join(scratch, "state"),
  })

  const pkg = JSON.parse(readFileSync(join(repo, "package.json"), "utf8")) as { readonly version: string }
  pkgVersion = pkg.version
  const committed = readFileSync(join(repo, "dist", "index.js"))
  committedHash = sha256(committed)
  const packed = spawnSync("npm", ["pack", "--json", "--ignore-scripts", "--offline", "--pack-destination", scratch], {
    cwd: repo,
    encoding: "utf8",
    env: { ...process.env, npm_config_update_notifier: "false" },
  })
  if (packed.error) throw packed.error
  if (packed.status !== 0) throw new Error(`npm pack failed (${String(packed.status)}):\n${packed.stderr}\n${packed.stdout}`)
  const parsed = JSON.parse(packed.stdout) as { readonly filename: string }[]
  const tarball = join(scratch, parsed[0]!.filename)
  const extracted = join(scratch, "extract")
  mkdirSync(extracted)
  const untar = spawnSync("tar", ["-xzf", tarball, "-C", extracted], { encoding: "utf8" })
  if (untar.error) throw untar.error
  if (untar.status !== 0) throw new Error(`tar failed (${String(untar.status)}):\n${untar.stderr}`)
  packageDir = join(extracted, "package")
  packedEntry = join(packageDir, "dist", "index.js")
  const packedBytes = readFileSync(packedEntry)
  expect(packedBytes.equals(committed), "packed entry equals the committed bundle byte for byte").toBe(true)
  expect(sha256(packedBytes), "packed entry digest equals the committed digest").toBe(committedHash)
  chmodSync(join(packageDir, "bin", "mcp.mjs"), 0o755)
  symlinkSync(join(repo, "node_modules"), join(packageDir, "node_modules"), "dir")

  stateFile = join(scratch, "state.json")
  attemptsFile = join(scratch, "attempts.json")
  effectsFile = join(scratch, "effects.json")
  resetServer()

  fakePath = join(scratch, "synthetic-browse")
  const serverScript = pathToFileURL(join(repo, "test", "host", "synthetic-browse-server.ts")).href
  const wrapper = [
    "#!/usr/bin/env bun",
    `process.env.BROWSE_SYNTHETIC_STATE = ${JSON.stringify(stateFile)};`,
    `process.env.BROWSE_SYNTHETIC_ATTEMPTS = ${JSON.stringify(attemptsFile)};`,
    `process.env.BROWSE_SYNTHETIC_EFFECTS = ${JSON.stringify(effectsFile)};`,
    `await import(${JSON.stringify(serverScript)});`,
    "",
  ].join("\n")
  writeFileSync(fakePath, wrapper)
  chmodSync(fakePath, 0o755)

  const sdkVersion = JSON.parse(readFileSync(join(repo, "node_modules", "@opencode", "sdk", "package.json"), "utf8")) as { readonly version: string }
  expect(sdkVersion.version).toBe("2.6.7")
})

afterAll(() => {
  for (const [key, value] of savedEnv) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  if (originalPath === undefined) delete process.env.PATH
  else process.env.PATH = originalPath
  if (scratch !== "") rmSync(scratch, { recursive: true, force: true })
})

async function waitFor<T>(label: string, check: () => Promise<T | undefined | false>, timeoutMs = 60_000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = await check()
    if (value !== undefined && value !== false) return value
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`)
    await sleep(25)
  }
}

interface RpcResult {
  readonly ok: boolean
  readonly output?: Record<string, unknown> | undefined
  readonly code?: string | undefined
  readonly message?: string | undefined
}

interface AttemptOutcome {
  readonly asked?: string | undefined
  readonly askedRequest?: Record<string, unknown> | undefined
  readonly preReply?: ServerSnapshot | undefined
  readonly ok: boolean
  readonly result?: unknown
  readonly error?: string | undefined
}

interface ToolInfo {
  readonly id: string
  readonly name?: string | undefined
  readonly description?: string | undefined
  readonly options?: { readonly namespace?: string; readonly permission?: string } | undefined
  execute(input: unknown, context: unknown): Promise<unknown>
}

interface Host {
  readonly location: { readonly directory: string }
  readonly events: { readonly type: string; readonly data: unknown }[]
  call(method: string, input: Record<string, unknown>, options?: { readonly sessionID?: string }): Promise<RpcResult>
  callAnswered(
    method: string,
    input: Record<string, unknown>,
    sessionID: string,
    decision: "once" | "reject",
  ): Promise<{
    readonly asked?: string | undefined
    readonly askedRequest?: Record<string, unknown> | undefined
    readonly preReply?: ServerSnapshot | undefined
    readonly result: RpcResult
  }>
  session(rules: readonly PermissionRule[]): Promise<string>
  toolList(): Promise<readonly ToolInfo[]>
  attempt(
    sessionID: string,
    tool: string,
    decision: "once" | "reject",
    input: Record<string, unknown>,
    action?: string,
  ): Promise<AttemptOutcome>
  close(): Promise<void>
}

let callSequence = 0

async function startHost(): Promise<Host> {
  const work = join(scratch, "work")
  const location = { directory: work }
  const sdk = (await import("@opencode/sdk")) as typeof import("@opencode/sdk")
  const pluginModule = (await import("@opencode/plugin")) as typeof import("@opencode/plugin")
  const loaded = (await import(pathToFileURL(packedEntry).href)) as { readonly default: Plugin.Plugin }
  const definition = loaded.default
  const wrapped: Plugin.Plugin = pluginModule.Plugin.define({
    id: definition.id,
    async setup(ctx) {
      return definition.setup({
        ...ctx,
        options: {
          path: fakePath,
          verifyBinary: false,
          access: "all",
          dataHome: join(scratch, "browse-home"),
          relayPort: 29991,
        },
      } as never)
    },
  })
  const probes = new Map<string, Plugin.Context>()
  const probe = pluginModule.Plugin.define({
    id: "browse.synthetic.probe",
    setup(ctx) {
      probes.set(ctx.location.directory, ctx)
    },
  })
  const opencode = await sdk.OpenCode.create({
    plugins: [wrapped, probe],
    app: { name: "opencode", version: "2.6.7" },
    config: {
      content: JSON.stringify({
        providers: {
          lmstudio: { settings: { baseURL: "" } },
          ollama: { settings: { baseURL: "" } },
          vllm: { settings: { baseURL: "" } },
        },
      }),
      directory: join(scratch, "config"),
      project: false,
      claude: false,
    },
    database: { path: join(scratch, `opencode-${++hostCount}.db`) },
    models: { fetch: false },
    fs: { filewatcher: false },
    log: { level: "error", emit: () => undefined },
  })
  const events: { type: string; data: unknown }[] = []
  const controller = new AbortController()
  const subscription = (
    opencode as unknown as {
      readonly event: { subscribe(input: { readonly signal: AbortSignal }): AsyncIterable<{ readonly type?: unknown; readonly data?: unknown }> }
    }
  ).event.subscribe({ signal: controller.signal })
  const pump = (async () => {
    try {
      for await (const event of subscription) {
        events.push({ type: String(event.type ?? ""), data: event.data })
      }
    } catch {
      // The subscription stops when the host closes.
    }
  })()

  try {
    const activation = await opencode.sessions.create({ location, agent: "build", permissions: [...OPEN] })
    await opencode.sessions.prompt({
      sessionID: activation.id,
      text: "activate the synthetic packed fixture host",
      delivery: "queue",
      resume: false,
    } as never)
    await waitFor("the packed plugin to become active", async () => {
      const listed = await opencode.plugin.list({ location })
      const found = listed.data.find((entry: { id?: string; state?: { status?: string; error?: string } }) => entry.id === BROWSE_PLUGIN_NAME)
      if (found?.state?.status === "failed") throw new Error(`the packed browse plugin failed: ${found.state.error ?? "unknown error"}`)
      return found?.state?.status === "active" && probes.has(work) ? true : undefined
    })
    await waitFor("the synthetic browse MCP server and tools", async () => {
      const servers = await opencode.mcp.list({ location })
      if (!servers.data.some((server: { readonly name?: string; readonly status?: { readonly status?: string } }) => server.name === "browse" && server.status?.status === "connected")) return undefined
      const tools = await probes.get(work)!.tool.list()
      return tools.some((tool) => tool.id === "browse_snapshot") && tools.some((tool) => tool.id === "browse_tabs") ? true : undefined
    })
    await sleep(75)
    expect(events.filter((event) => /^session\.(?:step|execution|tool|text|reasoning)\./u.test(event.type)), "activation starts no model turn").toEqual([])
  } catch (error) {
    await opencode.close().catch(() => undefined)
    controller.abort()
    await pump.catch(() => undefined)
    throw error
  }

  const host: Host = {
    location,
    events,
    async call(method, input, options = {}) {
      try {
        const sessionID = options.sessionID ?? (await host.session([...OPEN]))
        const answer = (await opencode.rpc.call({
          rpcID: "browse",
          method,
          input: { sessionID, input: input as never },
          location,
        })) as { readonly output?: Record<string, unknown> } | undefined
        return { ok: true, output: answer?.output ?? {} }
      } catch (cause) {
        const error = cause as { readonly type?: string; readonly message?: string; readonly data?: { readonly code?: string; readonly message?: string } }
        return {
          ok: false,
          code: error.data?.code ?? error.type ?? "UNAVAILABLE",
          message: error.data?.message ?? error.message ?? String(cause),
        }
      }
    },
    async callAnswered(method, input, sessionID, decision) {
      let settled = false
      const resultPromise = host.call(method, input, { sessionID }).finally(() => {
        settled = true
      })
      let asked: string | undefined
      let askedRequest: Record<string, unknown> | undefined
      let preReply: ServerSnapshot | undefined
      const deadline = Date.now() + 60_000
      while (!settled && Date.now() < deadline) {
        const pending = await (opencode as unknown as {
          readonly permission: {
            list(input: { readonly sessionID: string }): Promise<unknown>
            reply(input: { readonly sessionID: string; readonly requestID: string; readonly decision: string }): Promise<unknown>
          }
        }).permission.list({ sessionID })
        const rows = (Array.isArray(pending) ? pending : ((pending as { readonly data?: unknown[] }).data ?? [])) as readonly Record<string, unknown>[]
        const request = rows.find((item) => item.action === `browse.${method}`)
        if (request !== undefined) {
          asked = request.action as string
          askedRequest = request
          preReply = serverSnapshot()
          await (opencode as unknown as {
            readonly permission: { reply(input: { readonly sessionID: string; readonly requestID: string; readonly decision: string }): Promise<unknown> }
          }).permission.reply({ sessionID, requestID: request.id as string, decision })
          break
        }
        await Promise.race([resultPromise, sleep(25)])
      }
      return { asked, askedRequest, preReply, result: await resultPromise }
    },
    async session(rules) {
      const created = await opencode.sessions.create({ location, agent: "build", permissions: [...rules] })
      return created.id
    },
    async toolList() {
      return (await probes.get(work)!.tool.list()) as unknown as readonly ToolInfo[]
    },
    async attempt(sessionID, tool, decision, input, expectedAction = `browse_${tool}`) {
      const executor = await waitFor(`browse_${tool} is registered`, async () =>
        ((await probes.get(work)!.tool.list()) as unknown as readonly ToolInfo[]).find((item) => item.id === `browse_${tool}`),
      )
      const context = {
        sessionID,
        agent: "build",
        messageID: "msg_synthetic_host",
        id: `call_synthetic_host_${++callSequence}`,
        signal: new AbortController().signal,
        progress: async () => undefined,
      }
      let settled = false
      const run = executor
        .execute(input, context as never)
        .then(
          (result: unknown) => ({ ok: true as const, result }),
          (error: unknown) => ({ ok: false as const, error: error instanceof Error ? `${error.name}: ${error.message}` : String(error) }),
        )
        .finally(() => {
          settled = true
        })
      let asked: string | undefined
      let askedRequest: Record<string, unknown> | undefined
      let preReply: ServerSnapshot | undefined
      const deadline = Date.now() + 60_000
      while (!settled && Date.now() < deadline) {
        const pending = await (opencode as unknown as {
          readonly permission: {
            list(input: { readonly sessionID: string }): Promise<unknown>
            reply(input: { readonly sessionID: string; readonly requestID: string; readonly decision: string }): Promise<unknown>
          }
        }).permission.list({ sessionID })
        const rows = (Array.isArray(pending) ? pending : ((pending as { readonly data?: unknown[] }).data ?? [])) as readonly Record<string, unknown>[]
        const request = rows.find((item) => item.action === expectedAction)
        if (request !== undefined) {
          asked = request.action as string
          askedRequest = request
          preReply = serverSnapshot()
          await (opencode as unknown as {
            readonly permission: { reply(input: { readonly sessionID: string; readonly requestID: string; readonly decision: string }): Promise<unknown> }
          }).permission.reply({ sessionID, requestID: request.id as string, decision })
          break
        }
        await Promise.race([run, sleep(25)])
      }
      const outcome = await Promise.race([run, sleep(60_000).then(() => ({ ok: false as const, error: "the tool call did not settle in 60 s" }))])
      return { asked, askedRequest, preReply, ...outcome }
    },
    async close() {
      controller.abort()
      await opencode.close().catch(() => undefined)
      await pump.catch(() => undefined)
    },
  }
  try {
    return host
  } catch (error) {
    await host.close()
    throw error
  }
}

async function mcpClient(binary: string) {
  const wrapper = join(packageDir, "bin", "mcp.mjs")
  const child = spawn(process.execPath, [wrapper, binary, "mcp"], { env: { ...process.env, OPENCODE_BROWSER_TOOLS: "plain", OPENCODE_BROWSER_AUTO_UPDATE: "off", OPENCODE_BROWSER_HUMAN_INPUT: "0" }, stdio: ["pipe", "pipe", "pipe"] })
  let buffer = ""
  let stderr = ""
  let nextID = 0
  const pending = new Map<number, (message: Record<string, unknown>) => void>()
  child.stdout.setEncoding("utf8")
  child.stderr.setEncoding("utf8")
  child.stderr.on("data", (chunk: string) => {
    stderr += chunk
  })
  child.stdout.on("data", (chunk: string) => {
    buffer += chunk
    let index = buffer.indexOf("\n")
    while (index !== -1) {
      const line = buffer.slice(0, index).trim()
      buffer = buffer.slice(index + 1)
      if (line !== "") {
        const message = JSON.parse(line) as Record<string, unknown>
        const id = message.id
        if (typeof id === "number") {
          const done = pending.get(id)
          if (done !== undefined) {
            pending.delete(id)
            done(message)
          }
        }
      }
      index = buffer.indexOf("\n")
    }
  })
  const send = (message: Record<string, unknown>) => child.stdin.write(`${JSON.stringify(message)}\n`)
  const request = async (method: string, params: Record<string, unknown> = {}) => {
    const id = ++nextID
    const answer = new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(new Error(`MCP ${method} timed out; stderr: ${stderr.slice(0, 300)}`))
      }, 15_000)
      pending.set(id, (message) => {
        clearTimeout(timer)
        resolve(message)
      })
    })
    send({ jsonrpc: "2.0", id, method, params })
    return answer
  }
  await request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "browse-synthetic-test", version: "0.0.0" } })
  send({ jsonrpc: "2.0", method: "notifications/initialized" })
  return {
    request,
    close: async () => {
      child.stdin.end()
      const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()))
      await Promise.race([exited, sleep(1_000)])
      if (child.exitCode === null) child.kill("SIGTERM")
      await Promise.race([exited, sleep(1_000)])
    },
  }
}

const structured = (message: Record<string, unknown>) =>
  (message.result as { structuredContent?: Record<string, unknown>; content?: { text?: string; type?: string }[]; isError?: boolean } | undefined)

describe("the synthetic Browse fixture on the packed OpenCode 2.6.7 host", () => {
  test("byte-checks the packed entry, keeps both plugin methods and 26 server tools, and separates status from mcp:status", async () => {
    expect(sha256(readFileSync(join(repo, "dist", "index.js")))).toBe(committedHash)
    resetServer()
    const host = await startHost()
    try {
      const tools = (await host.toolList()).filter((tool) => tool.options?.namespace === "browse")
      expect(tools).toHaveLength(27)
      const pluginStatus = tools.find((tool) => tool.id === "browse_status")
      const pluginReport = tools.find((tool) => tool.id === "browse_report")
      expect(pluginStatus?.options?.permission).toBe("browse.status")
      expect(pluginStatus?.description).toBe(manifest.methods.status?.description)
      expect(pluginReport?.options?.permission).toBe("browse.report")
      expect(pluginReport?.description).toBe(manifest.methods.report?.description)
      for (const spec of BROWSE_TOOL_SPECS) {
        if (spec.name === "status") continue
        expect(tools.some((tool) => tool.id === `browse_${spec.name}`), spec.name).toBe(true)
      }
      expect(Object.keys(manifest.methods).filter((method) => method.startsWith("mcp:"))).toHaveLength(26)
      expect(Object.keys(manifest.methods).filter((method) => !method.startsWith("mcp:")).sort()).toEqual(["report", "status"])
      expect(manifest.methods.status?.description).not.toBe(manifest.methods["mcp:status"]?.description)

      const allow = await host.session([...OPEN])
      let pluginReportAnswer = await host.call("report", {}, { sessionID: allow })
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const output = pluginReportAnswer.output
        const binary = output?.binary as { readonly version?: unknown } | undefined
        if (pluginReportAnswer.ok && binary?.version === "0.4.0" && output?.recording !== undefined) break
        await sleep(25)
        pluginReportAnswer = await host.call("report", {}, { sessionID: allow })
      }
      expect(pluginReportAnswer.ok).toBe(true)
      expect(pluginReportAnswer.output, "exact complete report RPC payload").toEqual(expectedPluginReport())
      const pluginStatusAnswer = await host.call("status", {}, { sessionID: allow })
      expect(pluginStatusAnswer.ok).toBe(true)
      expect(pluginStatusAnswer.output, "exact complete status RPC payload").toEqual(expectedPluginStatus())
      expect(pluginStatusAnswer.output).not.toHaveProperty("connected")
      expect(pluginStatusAnswer.output).not.toHaveProperty("relay")
      expect(pluginStatusAnswer.output).not.toHaveProperty("tabs")

      const statusExecutor = await host.attempt(allow, "status", "reject", {}, "browse.status")
      expect(statusExecutor.asked).toBeUndefined()
      expect(statusExecutor.ok).toBe(true)
      expect(statusExecutor.result, "exact complete registered status executor payload").toEqual({
        output: expectedPluginStatus(),
        content: JSON.stringify(expectedPluginStatus()),
      })
      const reportExecutor = await host.attempt(allow, "report", "reject", {}, "browse.report")
      expect(reportExecutor.asked).toBeUndefined()
      expect(reportExecutor.ok).toBe(true)
      expect(reportExecutor.result, "exact complete registered report executor payload").toEqual({
        output: expectedPluginReport(),
        content: JSON.stringify(expectedPluginReport()),
      })

      const mcpOverRpc = await host.call("mcp:status", {}, { sessionID: allow })
      expect(mcpOverRpc).toMatchObject({ ok: false, code: expect.any(String), message: expect.any(String) })
      const withAccount = await host.call("status", { account: "work" }, { sessionID: allow })
      expect(withAccount).toMatchObject({ ok: false, code: expect.any(String), message: expect.any(String) })

      // The server's own status tool and all 26 tools are callable over the raw MCP transport through the packed wrapper.
      resetServer()
      const client = await mcpClient(fakePath)
      try {
        const listed = (await client.request("tools/list")).result as { tools: { name: string; description?: string; inputSchema: Record<string, unknown> }[] }
        expect(listed.tools.map((tool) => tool.name).sort()).toEqual(BROWSE_TOOL_SPECS.map((spec) => spec.name).sort())
        const rawStatusTool = listed.tools.find((tool) => tool.name === "status")
        expect(rawStatusTool?.inputSchema).toEqual({ type: "object", properties: {}, required: [], additionalProperties: false })
        expect(rawStatusTool?.description).toContain("connected browsers")
        expect(rawStatusTool?.description).not.toBe(manifest.methods.status?.description)
        expect(manifest.methods.status?.description).not.toContain("connected browsers")
        const rawStatus = structured(await client.request("tools/call", { name: "status", arguments: {} }))
        expect(rawStatus?.isError).not.toBe(true)
        expect(rawStatus?.structuredContent).toEqual(BROWSE_FIXTURE_RESPONSES.status)
        expect(rawStatus?.structuredContent).not.toHaveProperty("accounts")
        expect(rawStatus?.structuredContent).not.toHaveProperty("host")
        expect(serverAttempts()).toEqual([{ server: "browse", tool: "status", arguments: {}, ok: true }])
        expect(serverState()).toEqual(BROWSE_INITIAL_STATE)

        const unknown = structured(await client.request("tools/call", { name: "not_a_method", arguments: {} }))
        expect(unknown).toEqual({
          content: [{ type: "text", text: "UNAVAILABLE: synthetic browse fixture has no tool not_a_method." }],
          isError: true,
        })
        expect(serverAttempts()).toHaveLength(2)
        expect(serverAttempts()[1]).toMatchObject({ server: "browse", tool: "not_a_method", arguments: {}, ok: false })
        expect(serverState()).toEqual(BROWSE_INITIAL_STATE)

        resetServer()
        const explicitNull = structured(await client.request("tools/call", { name: "status", arguments: null }))
        expect(explicitNull).toEqual({
          content: [{ type: "text", text: "UNAVAILABLE: invalid status fixture request: $: arguments must be an object" }],
          isError: true,
        })
        expect(serverAttempts()).toEqual([
          { server: "browse", tool: "status", arguments: null, ok: false, error: expect.stringMatching(/arguments must be an object/i) },
        ])
        expect(serverState()).toEqual(BROWSE_INITIAL_STATE)

        // Controlled disconnected status over the same raw MCP path.
        resetServer({ connected: false, pairingState: "not-seen", nextStep: "No synthetic browser is connected." })
        const disconnected = structured(await client.request("tools/call", { name: "status", arguments: {} }))
        expect(disconnected?.isError).not.toBe(true)
        expect(disconnected?.structuredContent).toEqual(BROWSE_DISCONNECTED_STATUS_RESPONSE)
        expect(serverAttempts()).toHaveLength(1)
        expect(serverState()).toEqual(createBrowseFixtureState({ connected: false, pairingState: "not-seen", nextStep: "No synthetic browser is connected." }))
      } finally {
        await client.close()
      }
      expect(host.events.filter((event) => /^session\.(?:step|execution|tool|text|reasoning)\./u.test(event.type)), "no model turn started").toEqual([])
    } finally {
      await host.close()
    }
    expect(sha256(readFileSync(join(repo, "dist", "index.js")))).toBe(committedHash)
  }, 180_000)

  test("runs every MCP tool with fresh permission asks, exact attempts, complete state and refused attempts after writes", async () => {
    resetServer()
    const host = await startHost()
    try {
      for (const spec of BROWSE_TOOL_SPECS) {
        if (spec.name === "status") continue
        resetServer()
        const args = structuredClone(spec.arguments) as Record<string, unknown>
        const expected = BROWSE_EXPECTED_EFFECTS[`mcp:${spec.name}`]
        const action = `browse_${spec.name}`
        const askSession = await host.session([...OPEN, { action, resource: "*", effect: "ask" }])
        const before = structuredClone(serverState())

        // The plugin's WebMCP question guard reads the live tabs list to put the page URL in the permission question.
        // That read reaches the server before the ask; it is not the WebMCP mutation, which still never dispatches
        // before approval. Every other tool has no server attempt before the ask.
        const lookupAttempt = { server: "browse", tool: "tabs", arguments: { action: "list" }, ok: true }
        const declined = await host.attempt(askSession, spec.name, "reject", args)
        expect(declined.asked, `${spec.name} asked before decline`).toBe(action)
        expect(declined.askedRequest?.resources, `${spec.name} declined resource`).toEqual(["*"])
        expect(declined.preReply, `${spec.name} decline pre-reply snapshot`).toBeDefined()
        expect(declined.preReply?.state, `${spec.name} state unchanged before decline`).toEqual(before)
        expect(declined.preReply?.attempts, `${spec.name} exact pre-reply attempts before decline`).toEqual(
          spec.name === "webmcp" ? [lookupAttempt] : [],
        )
        expect(declined.preReply?.effects, `${spec.name} no effect before decline`).toEqual([])
        expect(declined.ok, `${spec.name} declined call does not run`).toBe(false)
        expect(declined.error, `${spec.name} exact declined tool refusal payload`).toBe("Tool.Error: ")
        const attemptsAfterDecline = serverAttempts()
        expect(attemptsAfterDecline, `${spec.name} declined only allows a read lookup`).toEqual(
          spec.name === "webmcp" ? [lookupAttempt] : [],
        )
        expect(serverEffects(), `${spec.name} declined effect is none`).toEqual([])
        expect(serverState(), `${spec.name} declined state unchanged`).toEqual(before)

        const approved = await host.attempt(askSession, spec.name, "once", args)
        expect(approved.asked, `${spec.name} fresh ask before approval`).toBe(action)
        expect(approved.askedRequest?.resources, `${spec.name} approved resource`).toEqual(["*"])
        expect(approved.preReply, `${spec.name} approval pre-reply snapshot`).toBeDefined()
        expect(approved.preReply?.state, `${spec.name} state unchanged before approval`).toEqual(before)
        expect(approved.preReply?.attempts, `${spec.name} exact pre-reply attempts before approval`).toEqual([
          ...attemptsAfterDecline,
          ...(spec.name === "webmcp" ? [lookupAttempt] : []),
        ])
        expect(approved.preReply?.effects, `${spec.name} no effect before approval`).toEqual([])
        expect(approved.ok, `${spec.name} approved call succeeds: ${approved.ok ? "" : approved.error}`).toBe(true)
        const attemptsAfterWrite = serverAttempts()
        expect(attemptsAfterWrite, `${spec.name} exact attempts including mutation once`).toEqual([
          ...attemptsAfterDecline,
          ...(spec.name === "webmcp" ? [lookupAttempt] : []),
          { server: "browse", tool: spec.name, arguments: args, ok: true },
        ])
        const effectsAfterWrite = serverEffects()
        expect(approved.result, `${spec.name} exact complete tool result payload`).toEqual({
          output: BROWSE_FIXTURE_RESPONSES[spec.name],
          content: [{ type: "text", text: JSON.stringify(BROWSE_FIXTURE_RESPONSES[spec.name]) }],
        })
        if (spec.mutates) {
          expect(expected, `${spec.name} expected effect exists`).toBeDefined()
          expect(effectsAfterWrite, `${spec.name} exactly one effect`).toEqual([
            { operation: expected?.operation, account: "default", target: expected?.target, detail: { tool: spec.name } },
          ])
          const after = serverState()
          expect(sameJson(after, applyExpectedTransition(before, expected!)), `${spec.name} complete state transition`).toBe(true)
          expect(after.browser.tabs["tab-2"], `${spec.name} sibling tab unchanged`).toEqual(before.browser.tabs["tab-2"])
        } else {
          expect(expected, `${spec.name} read has no expected effect`).toBeUndefined()
          expect(effectsAfterWrite, `${spec.name} read records no effect`).toEqual([])
          expect(serverState(), `${spec.name} read leaves state unchanged`).toEqual(before)
        }
        const afterWrite = structuredClone(serverState())

        const refusedAfterWrite = await host.attempt(askSession, spec.name, "reject", args)
        expect(refusedAfterWrite.asked, `${spec.name} fresh ask after applied write`).toBe(action)
        expect(refusedAfterWrite.askedRequest?.resources, `${spec.name} refused after write resource`).toEqual(["*"])
        expect(refusedAfterWrite.preReply, `${spec.name} refusal pre-reply snapshot`).toBeDefined()
        expect(refusedAfterWrite.preReply?.state, `${spec.name} complete state unchanged before refusal`).toEqual(afterWrite)
        expect(refusedAfterWrite.preReply?.attempts, `${spec.name} exact pre-reply attempts before refusal`).toEqual(
          spec.name === "webmcp" ? [...attemptsAfterWrite, lookupAttempt] : attemptsAfterWrite,
        )
        expect(refusedAfterWrite.preReply?.effects, `${spec.name} no effect before refusal`).toEqual(effectsAfterWrite)
        expect(refusedAfterWrite.ok, `${spec.name} refused after write does not run`).toBe(false)
        expect(refusedAfterWrite.error, `${spec.name} exact refused-after-write tool payload`).toBe("Tool.Error: ")
        expect(serverAttempts(), `${spec.name} refused after write adds no mutation attempt`).toEqual(
          spec.name === "webmcp" ? [...attemptsAfterWrite, lookupAttempt] : attemptsAfterWrite,
        )
        expect(serverEffects(), `${spec.name} refused after write adds no effect`).toEqual(effectsAfterWrite)
        expect(serverState(), `${spec.name} refused after write leaves state unchanged`).toEqual(afterWrite)
      }

      // Plugin status and report are the two registered RPC methods. Each read method runs under allow, and an explicit
      // ask on each prompts with its own action and resource before running; a declined ask refuses without a handler run.
      resetServer()
      const statusAllow = await host.session([...OPEN])
      const status = await host.call("status", {}, { sessionID: statusAllow })
      expect(status.ok).toBe(true)
      if (status.ok) expect(status.output).toMatchObject({ name: "browse", version: pkgVersion, accounts: [] })
      const report = await host.call("report", {}, { sessionID: statusAllow })
      expect(report.ok).toBe(true)
      if (report.ok) expect(report.output).toMatchObject({ version: pkgVersion, mode: "real" })
      expect(serverAttempts(), "plugin status and report make no server attempt").toEqual([])
      for (const method of ["status", "report"] as const) {
        const askSession = await host.session([...OPEN, { action: `browse.${method}`, resource: "*", effect: "ask" }])
        const beforeDecision = serverSnapshot()
        const declined = await host.callAnswered(method, {}, askSession, "reject")
        expect(declined.asked, `${method} asks before decline`).toBe(`browse.${method}`)
        expect(declined.askedRequest?.resources, `${method} declined resource`).toEqual(["default:*"])
        expect(declined.preReply, `${method} declined pre-reply snapshot`).toBeDefined()
        expect(declined.preReply?.state, `${method} state before decline`).toEqual(beforeDecision.state)
        expect(declined.preReply?.attempts, `${method} attempts before decline`).toEqual([])
        expect(declined.preReply?.effects, `${method} effects before decline`).toEqual([])
        expect(declined.result).toEqual({
          ok: false,
          code: "PERMISSION_DENIED",
          message: refusedMessage(method),
        })
        const approved = await host.callAnswered(method, {}, askSession, "once")
        expect(approved.asked, `${method} fresh ask before approval`).toBe(`browse.${method}`)
        expect(approved.askedRequest?.resources, `${method} approved resource`).toEqual(["default:*"])
        expect(approved.preReply, `${method} approved pre-reply snapshot`).toBeDefined()
        expect(approved.preReply?.state, `${method} state before approval`).toEqual(beforeDecision.state)
        expect(approved.preReply?.attempts, `${method} attempts before approval`).toEqual([])
        expect(approved.preReply?.effects, `${method} effects before approval`).toEqual([])
        expect(approved.result.ok, `${method} approved call runs`).toBe(true)
        expect(approved.result.output, `${method} approved RPC payload`).toEqual(
          method === "status" ? expectedPluginStatus() : expectedPluginReport(),
        )
        const askExecutor = await host.session([...OPEN, { action: `browse.${method}`, resource: "*", effect: "ask" }])
        const declinedExecutor = await host.attempt(askExecutor, method, "reject", {}, `browse.${method}`)
        expect(declinedExecutor.asked, `${method} tool asks before decline`).toBe(`browse.${method}`)
        expect(declinedExecutor.askedRequest?.resources, `${method} tool declined resource`).toEqual(["default:*"])
        expect(declinedExecutor.preReply?.state, `${method} tool state before decline`).toEqual(beforeDecision.state)
        expect(declinedExecutor.preReply?.attempts, `${method} tool attempts before decline`).toEqual([])
        expect(declinedExecutor.preReply?.effects, `${method} tool effects before decline`).toEqual([])
        expect(declinedExecutor.ok, `${method} tool declined read`).toBe(false)
        expect(declinedExecutor.error, `${method} exact declined tool executor payload`).toBe(`Tool.Error: ${refusedMessage(method)}`)
        const approvedExecutor = await host.attempt(askExecutor, method, "once", {}, `browse.${method}`)
        expect(approvedExecutor.asked, `${method} tool fresh ask`).toBe(`browse.${method}`)
        expect(approvedExecutor.askedRequest?.resources, `${method} tool resource`).toEqual(["default:*"])
        expect(approvedExecutor.preReply?.state, `${method} tool state before approval`).toEqual(beforeDecision.state)
        expect(approvedExecutor.preReply?.attempts, `${method} tool attempts before approval`).toEqual([])
        expect(approvedExecutor.preReply?.effects, `${method} tool effects before approval`).toEqual([])
        expect(approvedExecutor.ok, `${method} tool approved read`).toBe(true)
        const expectedRead = method === "status" ? expectedPluginStatus() : expectedPluginReport()
        expect(approvedExecutor.result, `${method} exact approved tool executor payload`).toEqual({
          output: expectedRead,
          content: JSON.stringify(expectedRead),
        })
      }
      expect(serverAttempts(), "plugin method asks never dispatch server tools").toEqual([])
    } finally {
      await host.close()
    }
    expect(sha256(readFileSync(join(repo, "dist", "index.js")))).toBe(committedHash)
  }, 180_000)

  test("refuses stale handles and disconnected controls through the packed host without effects or state changes", async () => {
    resetServer()
    const host = await startHost()
    try {
      const allow = await host.session([...OPEN])
      resetServer()
      const before = structuredClone(serverState())
      const staleTab = await host.attempt(allow, "snapshot", "reject", { tab: 99 })
      expect(staleTab.asked).toBeUndefined()
      expect(staleTab.ok).toBe(false)
      expect(serverAttempts()).toEqual([{ server: "browse", tool: "snapshot", arguments: { tab: 99 }, ok: false, error: expect.stringMatching(/stale tab handle/i) }])
      expect(serverEffects()).toEqual([])
      expect(serverState()).toEqual(before)

      const staleRef = await host.attempt(allow, "click", "reject", { tab: 1, ref: "e-stale" })
      expect(staleRef.ok).toBe(false)
      expect(serverAttempts()).toHaveLength(2)
      expect(serverAttempts()[1]).toMatchObject({ server: "browse", tool: "click", arguments: { tab: 1, ref: "e-stale" }, ok: false, error: expect.stringMatching(/stale/i) })
      expect(serverEffects()).toEqual([])
      expect(serverState()).toEqual(before)

      const readOnly = await host.attempt(allow, "click", "reject", { tab: 2, ref: "e9" })
      expect(readOnly.ok).toBe(false)
      expect(serverAttempts()).toHaveLength(3)
      expect(serverAttempts()[2]).toMatchObject({ tool: "click", arguments: { tab: 2, ref: "e9" }, ok: false, error: expect.stringMatching(/read-only/i) })
      expect(serverEffects()).toEqual([])
      expect(serverState()).toEqual(before)

      resetServer({ connected: false, pairingState: "not-seen", nextStep: "No synthetic browser is connected." })
      const disconnectedBefore = structuredClone(serverState())
      const disconnected = await host.attempt(allow, "snapshot", "reject", { tab: 1 })
      expect(disconnected.ok).toBe(false)
      expect(serverAttempts()).toEqual([{ server: "browse", tool: "snapshot", arguments: { tab: 1 }, ok: false, error: expect.stringMatching(/disconnected/i) }])
      expect(serverEffects()).toEqual([])
      expect(serverState()).toEqual(disconnectedBefore)
      expect(host.events.filter((event) => /^session\.(?:step|execution|tool|text|reasoning)\./u.test(event.type)), "no model turn started").toEqual([])
    } finally {
      await host.close()
    }
    expect(sha256(readFileSync(join(repo, "dist", "index.js")))).toBe(committedHash)
    expect(existsSync(join(packageDir, "bin", "mcp.mjs"))).toBe(true)
  }, 180_000)
})
