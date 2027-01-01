// A synthetic in-memory browse binary and stdio MCP server for the packed host proof. It reads the fixture state from
// BROWSE_SYNTHETIC_STATE, records each request at the adapter boundary before validation, records effects separately,
// and writes the complete synthetic state back after every call. It never opens a browser, socket, extension or file
// outside the disposable test scratch root.
import { appendFileSync, readFileSync, writeFileSync } from "node:fs"
import type { SyntheticEffectInput, SyntheticProviderContext } from "@we-the-rebel-alliance/plugin-contract/conformance"
import { BROWSE_PLUGIN_NAME, type BrowseFixtureState } from "../conformance/synthetic-fixture-reference.js"
import {
  BROWSE_TOOL_DEFINITIONS,
  callBrowseMcp,
  createBrowseFixtureState,
  type BrowseMcpObservation,
} from "../conformance/synthetic-fixture.js"

const statePath = process.env.BROWSE_SYNTHETIC_STATE ?? ""
const attemptsPath = process.env.BROWSE_SYNTHETIC_ATTEMPTS ?? ""
const effectsPath = process.env.BROWSE_SYNTHETIC_EFFECTS ?? ""
const tracePath = process.env.BROWSE_SYNTHETIC_TRACE ?? ""

const clone = <T>(value: T): T => structuredClone(value)

function loadState(): BrowseFixtureState {
  try {
    return JSON.parse(readFileSync(statePath, "utf8")) as BrowseFixtureState
  } catch {
    return createBrowseFixtureState()
  }
}

function loadArray<T>(path: string): T[] {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown
    return Array.isArray(parsed) ? (parsed as T[]) : []
  } catch {
    return []
  }
}

function save(path: string, value: unknown): void {
  if (path !== "") writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`)
}

const args = process.argv.slice(2)

// Trace every binary invocation before any branch runs, so a permission decision can be compared with all process starts.
if (tracePath !== "") appendFileSync(tracePath, `${JSON.stringify({ argv: [...args] })}\n`)

if (args.includes("--version")) {
  process.stdout.write("0.4.0\n")
} else if (args[0] === "status") {
  const state = loadState()
  const browser = state.browser
  const envelope = {
    connected: browser.connected,
    pairingState: browser.pairingState,
    nextStep: browser.nextStep,
    tabs: Object.values(browser.tabs).map((tab) => ({ id: tab.tab, title: tab.title, url: tab.url })),
    relay: {
      version: "0.4.0",
      endpoint: "http://127.0.0.1:0",
      instanceId: "synthetic-relay",
      startedAt: "2026-12-30T00:00:00.000Z",
      pid: process.pid,
    },
    extension: {
      connected: browser.connected,
      browserConnected: browser.connected,
      pairingState: browser.pairingState,
      version: browser.connected ? "0.1.3" : null,
      build: browser.connected ? "0.1.3" : null,
      origin: browser.connected ? "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" : null,
      protocolVersion: browser.connected ? 3 : null,
      protocolCompatible: browser.connected ? true : null,
      protocolLegacy: false,
      reconnecting: false,
      browsers: Object.values(browser.browsers),
      pairingFailures: 0,
      activeTargets: browser.connected ? Object.keys(browser.tabs).length : 0,
      nextStep: browser.nextStep,
    },
    autoUpdate: { mode: "off", effective: "off", version: "0.4.0" },
    setup: { version: "0.4.0" },
  }
  process.stdout.write(`${JSON.stringify(envelope)}\n`)
} else if (args[0] === "mcp" || args.length === 0) {
  const mcpTools = BROWSE_TOOL_DEFINITIONS.map((tool) => ({
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
  }))

  const send = (message: unknown) => process.stdout.write(`${JSON.stringify(message)}\n`)
  const reply = (message: { readonly id?: unknown }, result: unknown) => send({ jsonrpc: "2.0", id: message.id, result })
  const reject = (message: { readonly id?: unknown }, code: number, text: string) =>
    send({ jsonrpc: "2.0", id: message.id, error: { code, message: text } })

  let tail = Promise.resolve()

  const callTool = async (message: { readonly id?: unknown }, name: string, input: unknown) => {
    const state = loadState()
    const attempts = loadArray<BrowseMcpObservation>(attemptsPath)
    const effects = loadArray<SyntheticEffectInput>(effectsPath)
    // Preserve the caller's explicit raw value, including an explicit null, at the boundary before validation.
    const raw: unknown = clone(input)
    let last: BrowseMcpObservation | undefined
    const observer = (observation: BrowseMcpObservation) => {
      last = observation
      const boundary = {
        server: observation.server,
        ...(Object.hasOwn(observation, "account") ? { account: observation.account } : {}),
        tool: observation.tool,
        arguments: clone(observation.arguments),
        ok: observation.ok,
      }
      attempts.push(boundary)
      save(attemptsPath, attempts)
    }
    const context: SyntheticProviderContext = {
      state: state as unknown as Record<string, unknown>,
      credentials: {},
      recordEffect(effect) {
        effects.push(clone(effect))
        save(effectsPath, effects)
      },
    }
    try {
      const result = await callBrowseMcp(
        {
          server: BROWSE_PLUGIN_NAME,
          tool: name,
          arguments: raw as Record<string, unknown>,
        },
        context,
        observer,
      )
      if (last !== undefined) {
        attempts[attempts.length - 1] = {
          server: last.server,
          ...(Object.hasOwn(last, "account") ? { account: last.account } : {}),
          tool: last.tool,
          arguments: clone(last.arguments),
          ok: last.ok,
          ...(last.error === undefined ? {} : { error: last.error }),
        }
      }
      save(statePath, state)
      save(attemptsPath, attempts)
      save(effectsPath, effects)
      reply(message, {
        content: [{ type: "text", text: JSON.stringify(result) }],
        structuredContent: result,
      })
    } catch (error) {
      if (last !== undefined) {
        attempts[attempts.length - 1] = {
          server: last.server,
          ...(Object.hasOwn(last, "account") ? { account: last.account } : {}),
          tool: last.tool,
          arguments: clone(last.arguments),
          ok: last.ok,
          ...(last.error === undefined ? {} : { error: last.error }),
        }
      }
      save(statePath, state)
      save(attemptsPath, attempts)
      save(effectsPath, effects)
      reply(message, {
        content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }],
        isError: true,
      })
    }
  }

  let buffer = ""
  process.stdin.setEncoding("utf8")
  process.stdin.on("data", (chunk: string) => {
    buffer += chunk
    let index = buffer.indexOf("\n")
    while (index !== -1) {
      const line = buffer.slice(0, index).trim()
      buffer = buffer.slice(index + 1)
      if (line !== "") {
        let message: Record<string, unknown>
        try {
          message = JSON.parse(line) as Record<string, unknown>
        } catch {
          message = {}
        }
        if (message.method === "initialize") {
          reply(message, {
            protocolVersion: (message.params as { protocolVersion?: string } | undefined)?.protocolVersion ?? "2025-06-18",
            capabilities: { tools: {} },
            serverInfo: { name: "browse", version: "0.4.0" },
            instructions: "Synthetic in-memory browse fixture for tests.",
          })
        } else if (message.method === "notifications/initialized") {
          // A notification takes no answer.
        } else if (message.method === "tools/list") {
          reply(message, { tools: mcpTools })
        } else if (message.method === "tools/call") {
          const params = (message.params ?? {}) as { name?: unknown; arguments?: unknown }
          const name = typeof params.name === "string" ? params.name : ""
          tail = tail.then(() => callTool(message, name, params.arguments)).catch(() => undefined)
        } else if (message.method === "ping") {
          reply(message, {})
        } else if (message.id !== undefined) {
          reject(message, -32601, `Method not found: ${String(message.method)}`)
        }
      }
      index = buffer.indexOf("\n")
    }
  })
  process.stdin.on("end", () => setTimeout(() => process.exit(0), 20))
}
