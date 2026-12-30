// The packed plugin on a fresh OpenCode 2.6.7 host, with a disposable fake browse server and a synthetic relay on
// loopback. The plugin's own `status` method answers over RPC with plugin state, host range and no accounts; the
// browse server's `status` tool (`mcp:status` in the manifest) answers over MCP with relay readiness and browsers.
// Neither transport routes to the other, and the order of calls and manifest enumeration does not change dispatch.
import "./isolate.js"
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test"
import { spawn, execFileSync } from "node:child_process"
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { findMethod, type Manifest } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { cleanup, startHost } from "./harness.js"

const repo = fileURLToPath(new URL("../../", import.meta.url))
const work = realpathSync(mkdtempSync(join(realpathSync("/tmp"), "browse-status-install-")))
const consumer = join(work, "consumer")
const tarball = join(work, "browse-plugin.tgz")
let packageRoot = ""

setDefaultTimeout(120_000)
afterAll(() => {
  cleanup()
  rmSync(work, { recursive: true, force: true })
})

beforeAll(() => {
  chmodSync(join(repo, "bin", "mcp.mjs"), 0o755)
  const packed = execFileSync("npm", ["pack", "--ignore-scripts", "--pack-destination", work], { cwd: repo, encoding: "utf8" })
  const produced = join(work, packed.trim().split("\n").at(-1)!)
  // Copy the tarball to a stable name beside the consumer so npm installs the exact packed bytes.
  copyFileSync(produced, tarball)
  mkdirSync(consumer, { recursive: true })
  writeFileSync(join(consumer, "package.json"), `${JSON.stringify({ name: "status-consumer", private: true, version: "0.0.0" }, null, 2)}\n`)
  execFileSync("npm", ["install", "--prefix", consumer, "--ignore-scripts", "--offline", "--no-audit", "--no-fund", tarball], { cwd: repo, stdio: "pipe" })
  packageRoot = join(consumer, "node_modules", "@we-the-rebel-alliance", "browse-plugin")
  // The packed bundle stays self-contained; only the host package it imports comes from the repository's install.
  symlinkSync(join(repo, "node_modules", "@opencode"), join(consumer, "node_modules", "@opencode"), "dir")
})

interface RelayState {
  connected: boolean
  pairingState: string
  nextStep: string | null
  tabs: { id: number; title: string; url: string }[]
}

/** A synthetic browse relay on an ephemeral loopback port: it answers status and version, never a real browser. */
function syntheticRelay() {
  const state: RelayState = {
    connected: true,
    pairingState: "paired",
    nextStep: null,
    tabs: [{ id: 1, title: "Synthetic fixture tab", url: "https://example.test/" }],
  }
  const requests: string[] = []
  let server: ReturnType<typeof Bun.serve>
  server = Bun.serve({
    port: 0,
    fetch(request: Request): Response {
      const url = new URL(request.url)
      requests.push(`${request.method} ${url.pathname}`)
      const base: string = `http://127.0.0.1:${server.port}`
      if (url.pathname === "/version") {
        return Response.json({ version: "0.4.0", instanceId: "synthetic-relay", pid: process.pid, managed: true, buildId: "synthetic" })
      }
      if (url.pathname === "/status") {
        const browsers = state.connected ? [{ id: "synthetic-browser", name: "Synthetic fixture", browser: "chromium" }] : []
        return Response.json({
          connected: state.connected,
          pairingState: state.pairingState,
          nextStep: state.nextStep,
          tabs: state.tabs,
          relay: { version: "0.4.0", endpoint: base, instanceId: "synthetic-relay", startedAt: "2026-12-30T00:00:00.000Z", pid: process.pid },
          extension: {
            connected: state.connected,
            browserConnected: state.connected,
            pairingState: state.pairingState,
            version: state.connected ? "0.1.3" : null,
            build: state.connected ? "0.1.3" : null,
            origin: state.connected ? "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" : null,
            protocolVersion: state.connected ? 3 : null,
            protocolCompatible: state.connected ? true : null,
            protocolLegacy: state.connected ? false : null,
            reconnecting: false,
            browsers,
            pairingFailures: 0,
            activeTargets: state.connected ? state.tabs.length : 0,
            nextStep: state.nextStep,
          },
          autoUpdate: { mode: "off", effective: "off", version: "0.4.0" },
          setup: { version: "0.4.0" },
        })
      }
      return new Response("not found", { status: 404 })
    },
  })
  return {
    port: server.port,
    url: `http://127.0.0.1:${server.port}`,
    state,
    requests,
    close: () => server.stop(true),
  }
}

/** A minimal MCP stdio exchange through the installed package's wrapper and the disposable fake browse server. */
async function mcpClient(env: NodeJS.ProcessEnv, binary: string) {
  const wrapper = join(packageRoot, "bin", "mcp.mjs")
  const child = spawn(process.execPath, [wrapper, binary, "mcp"], { env, stdio: ["pipe", "pipe", "pipe"] })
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
        reject(new Error(`MCP ${method} timed out; stderr: ${stderr.slice(0, 200)}`))
      }, 10_000)
      pending.set(id, (message) => {
        clearTimeout(timer)
        resolve(message)
      })
    })
    send({ jsonrpc: "2.0", id, method, params })
    return answer
  }
  await request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "status-test", version: "0.0.0" } })
  send({ jsonrpc: "2.0", method: "notifications/initialized" })
  return {
    request,
    close: async () => {
      child.stdin.end()
      const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()))
      await Promise.race([exited, Bun.sleep(1_000)])
      if (child.exitCode === null) child.kill("SIGTERM")
      await Promise.race([exited, Bun.sleep(1_000)])
    },
  }
}

const statusOf = (message: Record<string, unknown>) => message.result as { structuredContent?: Record<string, unknown>; content?: { text?: string; type?: string }[]; isError?: boolean } | undefined

describe("the packed plugin's two status methods", () => {
  test("a fresh host from the installed package exposes both exact names and each answers only through its own transport", async () => {
    const installed = JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8")) as {
      version: string
      capabilities: Manifest
    }
    const methods = installed.capabilities.methods
    expect(Object.hasOwn(methods, "status")).toBe(true)
    expect(Object.hasOwn(methods, "mcp:status")).toBe(true)
    expect(methods.status).toMatchObject({ class: "read", accounts: "none" })
    expect(methods["mcp:status"]).toMatchObject({ class: "read", accounts: "none" })
    expect(methods.status.description).not.toBe(methods["mcp:status"].description)
    expect(methods.status.description).toContain("host range")
    expect(methods["mcp:status"].description).toContain("relay state")
    expect(methods["mcp:status"].description).toContain("connected browsers")
    expect(findMethod(installed.capabilities, "status")).toBe(methods.status)
    expect(findMethod(installed.capabilities, "mcp:status")).toBe(methods["mcp:status"])
    for (const unknown of ["Status", "mcp_status", "status2", "mcp:unknown", "unknown", "mcp:"]) {
      expect({ unknown, found: findMethod(installed.capabilities, unknown) }).toEqual({ unknown, found: undefined })
    }
    // A consumer that enumerates the declaration forward or reversed keeps the two transports distinct and has no
    // route for an unknown name.
    const dispatch = (entries: readonly (readonly [string, { description?: string }])[]) => {
      const table = new Map<string, { transport: "rpc" | "mcp"; address: string; description: string }>()
      for (const [name, item] of entries) {
        expect(table.has(name)).toBe(false)
        table.set(
          name,
          name.startsWith("mcp:")
            ? { transport: "mcp", address: name.slice("mcp:".length), description: item.description ?? "" }
            : { transport: "rpc", address: name, description: item.description ?? "" },
        )
      }
      return table
    }
    for (const entries of [Object.entries(methods), Object.entries(methods).reverse()]) {
      const table = dispatch(entries)
      expect(table.get("status")).toEqual({ transport: "rpc", address: "status", description: methods.status.description ?? "" })
      expect(table.get("mcp:status")).toEqual({ transport: "mcp", address: "status", description: methods["mcp:status"].description ?? "" })
      expect(table.get("mcp_status")).toBeUndefined()
      expect(table.get("missing")).toBeUndefined()
    }

    const relay = syntheticRelay()
    const dataHome = join(work, "relay-home")
    const host = await startHost({
      pluginEntry: join(packageRoot, "dist", "index.js"),
      fake: { statusFromRelay: true },
      options: { relayPort: relay.port, dataHome },
    })
    try {
      const mcpEnv: NodeJS.ProcessEnv = {
        ...process.env,
        OPENCODE_BROWSER_TOOLS: "plain",
        OPENCODE_BROWSER_AUTO_UPDATE: "off",
        OPENCODE_BROWSER_HUMAN_INPUT: "0",
        OPENCODE_BROWSER_PORT: String(relay.port),
        OPENCODE_BROWSER_HOME: dataHome,
      }
      const client = await mcpClient(mcpEnv, host.fake.path)
      try {
        const listed = (await client.request("tools/list")).result as { tools: { name: string; inputSchema: Record<string, unknown> }[] }
        const statusTool = listed.tools.find((tool) => tool.name === "status")
        expect(statusTool).toBeDefined()
        expect(statusTool?.inputSchema).toEqual({ type: "object", properties: {}, required: [], additionalProperties: false })
        expect(Object.keys((statusTool?.inputSchema.properties ?? {}) as Record<string, unknown>)).toEqual([])

        const pluginStatus = async () => {
          const answer = await host.call("status", {})
          expect(answer.ok).toBe(true)
          if (!answer.ok) throw new Error(`status RPC failed: ${answer.code} ${answer.message}`)
          return answer.output as Record<string, unknown>
        }
        const serverStatus = async () => {
          const answer = await client.request("tools/call", { name: "status", arguments: {} })
          const result = statusOf(answer)
          expect(result?.isError).not.toBe(true)
          const structured = result?.structuredContent
          expect(structured).toBeDefined()
          return structured as Record<string, unknown>
        }

        // Both call orders: each method keeps its own shape and never routes to the other.
        for (const order of [["status", "mcp:status"], ["mcp:status", "status"]] as const) {
          for (const method of order) {
            if (method === "status") {
              const answer = await pluginStatus()
              expect(Object.keys(answer).sort()).toEqual(["accounts", "host", "name", "nextStep", "state", "unguardedAgents", "version"])
              expect(answer).toMatchObject({
                name: "browse",
                version: installed.version,
                accounts: [],
                unguardedAgents: [],
                state: "ready",
                host: { version: "2.6.7", range: "2.6.7", tested: [], note: expect.any(String) },
              })
              expect(answer).not.toHaveProperty("connected")
              expect(answer).not.toHaveProperty("relay")
              expect(answer).not.toHaveProperty("tabs")
            } else {
              const answer = await serverStatus()
              expect(answer).toMatchObject({
                connected: true,
                pairingState: "paired",
                nextStep: null,
                tabs: [{ id: 1, title: "Synthetic fixture tab", url: "https://example.test/" }],
                relay: { version: "0.4.0", endpoint: relay.url },
                extension: { connected: true, pairingState: "paired", browsers: [{ id: "synthetic-browser", name: "Synthetic fixture" }] },
              })
              expect(answer).not.toHaveProperty("accounts")
              expect(answer).not.toHaveProperty("account")
              expect(answer).not.toHaveProperty("host")
              expect(answer).not.toHaveProperty("unguardedAgents")
            }
          }
        }
        expect(relay.requests.filter((entry) => entry === "GET /status").length).toBeGreaterThanOrEqual(2)

        // An account field is refused by the plugin's RPC status; an unknown RPC method and an unknown MCP tool refuse.
        const withAccount = await host.call("status", { account: "work" })
        expect(withAccount.ok).toBe(false)
        if (!withAccount.ok) expect(["INPUT_INVALID", "rpc.invalid_input"]).toContain(withAccount.code)
        const mcpOverRpc = await host.call("mcp:status", {})
        expect(mcpOverRpc.ok).toBe(false)
        const unknownTool = statusOf(await client.request("tools/call", { name: "not_a_method", arguments: {} }))
        expect(unknownTool?.isError).toBe(true)
        expect(unknownTool?.content?.[0]?.text).toContain("Unknown tool")

        // The synthetic relay changes independently: mcp:status reflects relay readiness, while status keeps its shape.
        Object.assign(relay.state, { connected: false, pairingState: "not-seen", nextStep: "No synthetic browser is connected.", tabs: [] })
        const disconnected = await serverStatus()
        expect(disconnected).toMatchObject({ connected: false, pairingState: "not-seen", nextStep: "No synthetic browser is connected.", tabs: [], extension: { connected: false, browsers: [] } })
        const afterRelayChange = await pluginStatus()
        expect(Object.keys(afterRelayChange).sort()).toEqual(["accounts", "host", "name", "nextStep", "state", "unguardedAgents", "version"])
        expect(afterRelayChange).toMatchObject({ name: "browse", version: installed.version, accounts: [] })

        // The host's own agent tool keeps the plugin's status permission; the server's status tool is not a second
        // `browse_status` tool alias.
        const tools = (await host.probe().tool.list()).filter((tool) => tool.id === "browse_status")
        expect(tools).toHaveLength(1)
        expect(tools[0]?.options?.permission).toBe("browse.status")
        expect(tools[0]?.description).toBe(methods.status.description ?? "")
        expect(host.fake.tools()).toContain("status")
      } finally {
        await client.close()
      }
    } finally {
      await host.close()
      relay.close()
    }
  })

  test("a packed install unpacks the executable wrapper and both declaration rows", () => {
    expect(existsSync(join(packageRoot, "bin", "mcp.mjs"))).toBe(true)
    expect(existsSync(join(packageRoot, "dist", "index.js"))).toBe(true)
    const installed = JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8")) as { capabilities: { methods: Record<string, unknown> } }
    expect(Object.keys(installed.capabilities.methods).filter((name) => name === "status" || name === "mcp:status").sort()).toEqual(["mcp:status", "status"])
  })
})
