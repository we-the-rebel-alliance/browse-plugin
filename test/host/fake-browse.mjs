#!/usr/bin/env node
// A stand-in for the pinned browse binary, for the host and pack tests. It speaks the same stdio MCP protocol and the
// same few CLI commands this plugin runs, and it never touches a browser, a relay or an extension.
//
//   browse --version            prints config.version
//   browse mcp                  stdio JSON-RPC: initialize, server/discover, tools/list (config.tools), tools/call, ping
//   browse status --json        prints the status envelope (config.status, or the synthetic relay when statusFromRelay)
//
// Its config sits beside it as fake-browse.json: { version, tools, status, statusFromRelay, statusExit, calls }.
// Every call is appended to calls.jsonl in the same folder, one JSON object a line.
import { appendFileSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const here = dirname(fileURLToPath(import.meta.url))
const configPath = join(here, "fake-browse.json")
const callsPath = join(here, "calls.jsonl")

const load = () => {
  try {
    return JSON.parse(readFileSync(configPath, "utf8"))
  } catch {
    return {}
  }
}
const record = (entry) => appendFileSync(callsPath, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`)

const config = load()
const version = config.version ?? "0.0.14"
const args = process.argv.slice(2)

/** The synthetic relay's status envelope, when this fixture is told to read it. */
async function relayStatus() {
  if (config.statusFromRelay !== true) return undefined
  const port = process.env.OPENCODE_BROWSER_PORT
  if (!port) return undefined
  try {
    const response = await fetch(`http://127.0.0.1:${port}/status`, { signal: AbortSignal.timeout(2_000) })
    return response.ok ? await response.json() : undefined
  } catch {
    return undefined
  }
}

if (args.length === 0 || args.includes("--version")) {
  process.stdout.write(`${version}\n`)
  process.exit(0)
}

if (args[0] === "mcp") {
  const tools = Array.isArray(config.tools) ? config.tools : []
  const names = new Set(tools.map((tool) => tool.name))
  const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`)
  const reply = (message, result) => send({ jsonrpc: "2.0", id: message.id, result })
  const callTool = async (message, name, input) => {
    record({ kind: "tool", tool: name, input })
    if (!names.has(name)) {
      reply(message, { content: [{ type: "text", text: `${name} failed: Unknown tool: ${name}` }], isError: true })
      return
    }
    if (name === "status") {
      const relay = await relayStatus()
      const status = relay ?? {
        connected: false,
        pairingState: "not-seen",
        nextStep: "No synthetic browser is connected.",
        tabs: [],
      }
      reply(message, { content: [{ type: "text", text: JSON.stringify(status) }], structuredContent: status })
      return
    }
    const call = config.calls?.[name]
    if (call === "error") {
      reply(message, { content: [{ type: "text", text: "Upstream refused https://files.example/a.pdf?signature=abc123\nsecond line" }], isError: true })
    } else {
      reply(message, { content: [{ type: "text", text: `called ${name}` }], structuredContent: { tool: name, arguments: input } })
    }
  }
  let buffer = ""
  process.stdin.setEncoding("utf8")
  process.stdin.on("data", (chunk) => {
    buffer += chunk
    let index = buffer.indexOf("\n")
    while (index !== -1) {
      const line = buffer.slice(0, index).trim()
      buffer = buffer.slice(index + 1)
      if (!line) {
        index = buffer.indexOf("\n")
        continue
      }
      let message
      try {
        message = JSON.parse(line)
      } catch {
        continue
      }
      if (message.method === "initialize") {
        reply(message, { protocolVersion: message.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "browse", version }, instructions: "Fake browse for tests." })
      } else if (message.method === "notifications/initialized") {
        // A notification takes no answer.
      } else if (message.method === "tools/list") {
        reply(message, { tools })
      } else if (message.method === "tools/call") {
        void callTool(message, message.params?.name ?? "", message.params?.arguments ?? {})
      } else if (message.method === "ping") {
        reply(message, {})
      } else if (message.id !== undefined) {
        send({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: `Method not found: ${message.method}` } })
      }
      index = buffer.indexOf("\n")
    }
  })
  process.stdin.on("end", () => process.exit(0))
} else if (args[0] === "status") {
  const status = config.status ?? (await relayStatus()) ?? {
    relay: { version: "0.3.1", endpoint: "http://127.0.0.1:19988", instanceId: "fake", startedAt: "now", pid: 1 },
    extension: { connected: false, pairingState: "not-seen", version: null, protocolCompatible: null, nextStep: null },
    tabs: [],
    autoUpdate: { mode: "on", effective: "off" },
    setup: { installed: false, version, executable: "/fake/browse", agents: [] },
  }
  process.stdout.write(`${JSON.stringify(status, null, 2)}\n`)
  if (config.statusReason) process.stderr.write(`${config.statusReason}\n`)
  process.exit(config.statusExit ?? 0)
} else if (args[0] === "install" || args[0] === "update" || args[0] === "pair" || args[0] === "uninstall" || args[0] === "doctor" || args[0] === "session") {
  record({ kind: "forbidden", command: args[0] })
  process.stderr.write(`the plugin must never run browse ${args[0]}\n`)
  process.exit(9)
} else {
  process.stderr.write(`fake browse: unsupported ${args.join(" ")}\n`)
  process.exit(2)
}
