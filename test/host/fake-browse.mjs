#!/usr/bin/env node
// A stand-in for the pinned browse binary, for the host and pack tests. It speaks the same stdio MCP protocol and the
// same few CLI commands this plugin runs, and it never touches a browser, a relay or an extension.
//
//   browse --version            prints config.version
//   browse mcp                  stdio JSON-RPC: initialize, server/discover, tools/list (config.tools), tools/call, ping
//   browse status --json        prints the status envelope (config.status), exit config.statusExit
//
// Its config sits beside it as fake-browse.json: { version, tools, status, statusExit, calls }.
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

if (args.length === 0 || args.includes("--version")) {
  process.stdout.write(`${version}\n`)
  process.exit(0)
}

if (args[0] === "mcp") {
  const tools = Array.isArray(config.tools) ? config.tools : []
  const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`)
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
      const reply = (result) => send({ jsonrpc: "2.0", id: message.id, result })
      if (message.method === "initialize") {
        reply({ protocolVersion: message.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "browse", version }, instructions: "Fake browse for tests." })
      } else if (message.method === "notifications/initialized") {
        // A notification takes no answer.
      } else if (message.method === "tools/list") {
        reply({ tools })
      } else if (message.method === "tools/call") {
        const name = message.params?.name ?? ""
        const input = message.params?.arguments ?? {}
        record({ kind: "tool", tool: name, input })
        const call = config.calls?.[name]
        if (call === "error") {
          reply({ content: [{ type: "text", text: "Upstream refused https://files.example/a.pdf?signature=abc123\nsecond line" }], isError: true })
        } else {
          reply({ content: [{ type: "text", text: `called ${name}` }], structuredContent: { tool: name, arguments: input } })
        }
      } else if (message.method === "ping") {
        reply({})
      } else if (message.id !== undefined) {
        send({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: `Method not found: ${message.method}` } })
      }
    }
  })
  process.stdin.on("end", () => process.exit(0))
} else if (args[0] === "status") {
  const status = config.status ?? {
    relay: { version: "0.1.5", endpoint: "http://127.0.0.1:19988", instanceId: "fake", startedAt: "now", pid: 1 },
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
