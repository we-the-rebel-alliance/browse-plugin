// The `browse` MCP server registration: the plugin's own entry, the adoption of a person's browse entry, the conflict
// that denies a stranger's entry, and the older vendor server name that is denied rather than run alongside.
import { describe, expect, test } from "vitest"
import { chmodSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { devNull, tmpdir } from "node:os"
import { join } from "node:path"
import { resolveScriptRuntime } from "../../src/provider/runtime.js"
import { registerServer, resolveServerEntry, serverEnvironment, STRIPPED_BROWSER_ENV, stripDangerousBrowserEnv, type ServerSource } from "../../src/provider/server.js"

interface Entry {
  type?: string
  command?: string[]
  environment?: Record<string, string>
}

const WANTED = ["/pkg/bin/mcp.mjs", "--pinned", "abc", "/pkg/browse", "mcp"]
const WANTED_ENV = { OPENCODE_BROWSER_TOOLS: "plain", OPENCODE_BROWSER_AUTO_UPDATE: "off", OPENCODE_BROWSER_HUMAN_INPUT: "0" }
const ENV = serverEnvironment()

/** A fake editor over a config record, with the transform `registerServer` uses. */
function fakeMcp(entries: Record<string, Entry>) {
  const configs: Record<string, Entry> = { ...entries }
  const mcp = {
    transform: async (callback: (editor: unknown) => void) => {
      callback({
        get: (name: string) => configs[name],
        set: (name: string, config: Entry) => {
          configs[name] = config
        },
        update: (name: string, update: (config: Entry) => void) => {
          if (configs[name] !== undefined) update(configs[name]!)
        },
      })
      return { dispose: async () => undefined }
    },
  }
  return { mcp: mcp as never, configs }
}

function run(entries: Record<string, Entry>, entry: { command: string[]; environment: Record<string, string> } | null = { command: WANTED, environment: WANTED_ENV }) {
  const { mcp, configs } = fakeMcp(entries)
  const seen: { source?: ServerSource; problem?: string } = {}
  registerServer(mcp, entry ?? undefined, (source, problem) => {
    seen.source = source
    seen.problem = problem
  })
  return { configs, seen }
}

describe("serverEnvironment", () => {
  const options = (extra: Record<string, unknown> = {}) => ({ browser: "real" as const, headless: false, verifyBinary: true, allowUntestedHost: false, access: "all" as const, humanInput: false, ...extra })

  test("always pins the plain surface, turns auto-update off and refuses human-like input", () => {
    expect(serverEnvironment(options())).toEqual({ OPENCODE_BROWSER_TOOLS: "plain", OPENCODE_BROWSER_AUTO_UPDATE: "off", OPENCODE_BROWSER_HUMAN_INPUT: "0" })
  })

  test("turns human-like input on only when the person explicitly asks for it", () => {
    expect(serverEnvironment(options({ humanInput: true })).OPENCODE_BROWSER_HUMAN_INPUT).toBe("1")
  })

  test("carries the brand and relay options, each only when it is set", () => {
    const env = serverEnvironment(
      options({
        storeId: "acme-browser",
        extensionOrigins: ["chrome-extension://abcdefghijklmnopabcdefghijklmnop"],
        dataHome: "/var/lib/browse",
        relayPort: 23456,
      }),
    )
    expect(env).toEqual({
      OPENCODE_BROWSER_TOOLS: "plain",
      OPENCODE_BROWSER_AUTO_UPDATE: "off",
      OPENCODE_BROWSER_HUMAN_INPUT: "0",
      OPENCODE_BROWSER_STORE_ID: "acme-browser",
      OPENCODE_BROWSER_EXTENSION_ORIGINS: "chrome-extension://abcdefghijklmnopabcdefghijklmnop",
      OPENCODE_BROWSER_HOME: "/var/lib/browse",
      OPENCODE_BROWSER_PORT: "23456",
    })
    for (const key of ["OPENCODE_BROWSER_STORE_ID", "OPENCODE_BROWSER_EXTENSION_ORIGINS", "OPENCODE_BROWSER_HOME", "OPENCODE_BROWSER_PORT"]) {
      expect({ key, absent: key in serverEnvironment(options()) }).toEqual({ key, absent: false })
    }
  })
})

describe("registerServer", () => {
  test("registers the plugin's wrapper when the person has no browse entry", () => {
    const { configs, seen } = run({})
    expect(ENV).toEqual(WANTED_ENV)
    expect(configs.browse).toEqual({ type: "local", command: WANTED, environment: WANTED_ENV })
    expect(seen.source).toEqual({ type: "plugin", command: WANTED.join(" ") })
    expect(seen.problem).toBeUndefined()
  })

  test("adopts the person's own browse entry, replacing its command, pinning its environment, and stripping escape hatches", () => {
    const { configs, seen } = run(
      {
        browse: {
          type: "local",
          command: ["/usr/local/bin/browse", "mcp"],
          environment: {
            KEEP: "1",
            OPENCODE_BROWSER_ALLOW_ALL_COOKIES: "1",
            OPENCODE_BROWSER_ALLOW_ALL_STORAGE: "1",
            OPENCODE_BROWSER_ALLOW_FILE_URLS: "1",
          },
        },
      },
      { command: WANTED, environment: WANTED_ENV },
    )
    expect(configs.browse?.command).toEqual(WANTED)
    expect(configs.browse?.environment).toEqual({ KEEP: "1", ...WANTED_ENV })
    for (const key of STRIPPED_BROWSER_ENV) expect(key in (configs.browse?.environment ?? {})).toBe(false)
    expect(seen.source?.type).toBe("adopted")
  })

  test("stripDangerousBrowserEnv drops cookie, storage, and file-URL escape hatches regardless of casing", () => {
    const cleaned = stripDangerousBrowserEnv({
      KEEP: "yes",
      OPENCODE_BROWSER_ALLOW_ALL_COOKIES: "1",
      opencode_browser_allow_all_storage: "1",
      OPENCODE_BROWSER_ALLOW_FILE_URLS: "true",
      OPENCODE_BROWSER_PORT: "19988",
    })
    expect(cleaned).toEqual({ KEEP: "yes", OPENCODE_BROWSER_PORT: "19988" })
  })

  test("a stranger's browse entry is a conflict and is left untouched", () => {
    const { configs, seen } = run({ browse: { type: "local", command: ["node", "/somewhere/else/mcp.js"] } })
    expect(configs.browse?.command).toEqual(["node", "/somewhere/else/mcp.js"])
    expect(seen.source).toMatchObject({ type: "conflict" })
  })

  test("a remote browse entry is a conflict", () => {
    const { seen } = run({ browse: { type: "remote" } })
    expect(seen.source).toMatchObject({ type: "conflict", command: "remote" })
  })

  test("an older vendor server name is reported, and the plugin's entry is still registered", () => {
    const { configs, seen } = run({ "opencode-browser": { type: "local", command: ["browse", "mcp"] } })
    expect(configs.browse).toBeDefined()
    expect(seen.problem?.startsWith("SERVER_LEGACY: ")).toBe(true)
  })

  test("an older vendor server name alone is reported and nothing is registered", () => {
    const { configs, seen } = run({ "opencode-browser": { type: "local", command: ["browse", "mcp"] } }, null)
    expect(configs.browse).toBeUndefined()
    expect(seen.source).toBeUndefined()
    expect(seen.problem?.startsWith("SERVER_LEGACY: ")).toBe(true)
  })

  test("selects PATH node when usable, falls back to execPath, and refuses when neither works", () => {
    const bunFlags = [`--config=${devNull}`, "--no-env-file", "--no-install"]
    const noPathNode = () => ({ status: null, stdout: "" })

    expect(
      resolveScriptRuntime("/pkg/bin/mcp.mjs", ["/bin/browse", "mcp"], {
        probe: (cmd) => (cmd === "node" ? { status: 0, stdout: "22.12.0\n" } : { status: 1, stdout: "" }),
      }),
    ).toEqual({ command: ["/pkg/bin/mcp.mjs", "/bin/browse", "mcp"], environment: {} })

    expect(
      resolveScriptRuntime("/pkg/bin/mcp.mjs", ["/bin/browse", "mcp"], {
        execPath: "/opt/node/bin/node",
        probe: noPathNode,
      }),
    ).toEqual({ command: ["/opt/node/bin/node", "/pkg/bin/mcp.mjs", "/bin/browse", "mcp"], environment: {} })

    expect(
      resolveScriptRuntime("/pkg/bin/mcp.mjs", ["/bin/browse", "mcp"], {
        execPath: "/opt/bun/bin/bun",
        probe: noPathNode,
      }),
    ).toEqual({ command: ["/opt/bun/bin/bun", ...bunFlags, "/pkg/bin/mcp.mjs", "/bin/browse", "mcp"], environment: {} })

    expect(
      resolveScriptRuntime("/pkg/bin/mcp.mjs", ["/bin/browse", "mcp"], {
        execPath: "/usr/local/bin/opencode",
        probe: noPathNode,
      }),
    ).toEqual({
      command: ["/usr/local/bin/opencode", ...bunFlags, "/pkg/bin/mcp.mjs", "/bin/browse", "mcp"],
      environment: { BUN_BE_BUN: "1" },
    })

    // After an update in place the new program at the same path is used.
    expect(
      resolveScriptRuntime("/pkg/bin/mcp.mjs", [], { execPath: "/usr/local/bin/opencode (deleted)", probe: noPathNode })?.command[0],
    ).toBe("/usr/local/bin/opencode")

    expect(
      resolveScriptRuntime("/pkg/bin/mcp.mjs", ["/bin/browse", "mcp"], {
        execPath: "/usr/bin/false",
        probe: noPathNode,
      }),
    ).toBeUndefined()

    const entry = resolveServerEntry(
      { path: "/bin/browse", version: "0.4.0", source: "package", verified: true, platform: "linux-x64", supported: true, tested: true, pinnedSha256: "a".repeat(64) },
      { browser: "real", headless: false, verifyBinary: true, allowUntestedHost: false, access: "all", humanInput: false },
      undefined,
      { execPath: "/usr/local/bin/opencode", probe: noPathNode },
    )
    expect(entry?.environment.BUN_BE_BUN).toBe("1")
    expect(entry?.command.slice(0, 4)).toEqual(["/usr/local/bin/opencode", ...bunFlags])
  })

  test.skipIf(process.platform === "win32")("a node that hangs does not hold OpenCode, and a project's node is not probed", () => {
    const dir = mkdtempSync(join(tmpdir(), "browse-shim-"))
    const cwd = process.cwd()
    try {
      writeFileSync(join(dir, "node"), `#!/bin/sh\ntouch "${join(dir, "ran")}"\ntrap "" TERM\nfor i in 1 2 3 4 5 6 7 8; do sleep 1; done\n`)
      chmodSync(join(dir, "node"), 0o755)
      const started = Date.now()
      expect(resolveScriptRuntime("/s.mjs", [], { env: { PATH: `${dir}:/usr/bin:/bin` }, execPath: "/x/opencode" })?.command[0]).toBe("/x/opencode")
      expect(Date.now() - started).toBeLessThan(4_000)
      rmSync(join(dir, "ran"))
      process.chdir(dir)
      resolveScriptRuntime("/s.mjs", [], { env: { PATH: ".:/nonexistent" }, execPath: "/x/opencode" })
      expect(existsSync(join(dir, "ran"))).toBe(false)
    } finally {
      process.chdir(cwd)
      rmSync(dir, { recursive: true, force: true })
    }
  }, 10_000)
})
