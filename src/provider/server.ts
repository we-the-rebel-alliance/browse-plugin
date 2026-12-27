// The `browse` MCP server: the one local server this plugin owns, whose command is the verifying wrapper around the
// pinned binary. The vendor's server owns its tools; this module registers it with OpenCode and adopts the entry a
// person already has, so one `browse` server is configured and the pinned binary is what runs.
import type { Plugin } from "@opencode/plugin"
import { join } from "node:path"
import { errorText, SERVER_NAME } from "../constants.js"
import type { Options } from "../options.js"
import { packageRoot } from "../package.js"
import { reasonOf } from "../redact.js"
import type { BinaryInfo } from "./binary.js"
import type { RelaySettings } from "./paths.js"
import { resolveScriptRuntime, type RuntimeDeps } from "./runtime.js"

/** The MCP entry: a wrapper that re-verifies the pinned binary at every spawn. */
const wrapperPath = () => join(packageRoot, "bin", "mcp.mjs")

/** The MCP command for a resolved binary: the wrapper, the pin it must match, the binary and `mcp`. */
const serverCommand = (info: BinaryInfo): string[] => [wrapperPath(), ...(info.pinnedSha256 === undefined ? [] : ["--pinned", info.pinnedSha256]), info.path, "mcp"]

/** Resolve the full server command and environment using Node on PATH or OpenCode's built-in runtime. */
export function resolveServerEntry(
  info: BinaryInfo,
  options: Options,
  relay?: RelaySettings,
  deps?: RuntimeDeps,
): { readonly command: readonly string[]; readonly environment: Record<string, string> } | undefined {
  const [, ...args] = serverCommand(info)
  const runtime = resolveScriptRuntime(wrapperPath(), args, deps)
  if (runtime === undefined) return undefined
  return {
    command: runtime.command,
    environment: { ...serverEnvironment(options, relay), ...runtime.environment },
  }
}

/**
 * Environment switches that weaken cookie, storage, or file-URL isolation in `browse` (Decision 0062 / Gate A7).
 * Stripped from adopted MCP server configs and every `browse` subprocess environment.
 */
export const STRIPPED_BROWSER_ENV = [
  "OPENCODE_BROWSER_ALLOW_ALL_COOKIES",
  "OPENCODE_BROWSER_ALLOW_ALL_STORAGE",
  "OPENCODE_BROWSER_ALLOW_FILE_URLS",
] as const

const STRIPPED_BROWSER_ENV_SET = new Set<string>(STRIPPED_BROWSER_ENV)

/** Returns a shallow copy of `env` with dangerous cookie, storage, and file-URL escape hatches removed. */
export function stripDangerousBrowserEnv<T extends Readonly<Record<string, string | undefined>>>(env: T): Record<string, string | undefined> {
  const clean: Record<string, string | undefined> = {}
  for (const [key, value] of Object.entries(env)) {
    if (!STRIPPED_BROWSER_ENV_SET.has(key.toUpperCase())) clean[key] = value
  }
  return clean
}

/**
 * The entry's environment. `TOOLS=plain` pins the surface this plugin classifies (browse's plain browser tools, the
 * ones an OpenCode agent composes, rather than the `execute` tool it gives clients without Code Mode), and
 * `AUTO_UPDATE=off` stops the relay from replacing the pinned file (`rust/crates/browse-relay/src/surface.rs` and
 * `update.rs`).
 *
 * The rest come from the options, and each is browse's own switch:
 *
 * - `HUMAN_INPUT=0` is always written unless the person sets `humanInput: true`. The relay's human-like pointer and
 *   typing exist to look like a person to a page, and an agent that pretends to be one is the stealth default this
 *   plugin refuses (decision 0054, rule 5.1).
 * - `STORE_ID` and `EXTENSION_ORIGINS` let an operator run an extension published under their own store, instead of
 *   the vendor's list. Every origin is `chrome-extension://` and 32 letters a to p, checked by `parseOptions`.
 * - `HOME` is browse's data root (its relay token and pairing codes), and `PORT` its relay port. The provider passes
 *   the mode's resolved relay settings, so real and managed modes explicitly select separate relays.
 */
export function serverEnvironment(
  options: Options = { browser: "real", headless: false, verifyBinary: true, allowUntestedHost: false, access: "all", humanInput: false },
  relay?: RelaySettings,
): Record<string, string> {
  return {
    OPENCODE_BROWSER_TOOLS: "plain",
    OPENCODE_BROWSER_AUTO_UPDATE: "off",
    OPENCODE_BROWSER_HUMAN_INPUT: options.humanInput ? "1" : "0",
    ...(options.storeId === undefined ? {} : { OPENCODE_BROWSER_STORE_ID: options.storeId }),
    ...(options.extensionOrigins === undefined || options.extensionOrigins.length === 0 ? {} : { OPENCODE_BROWSER_EXTENSION_ORIGINS: options.extensionOrigins.join(",") }),
    ...(relay === undefined
      ? {
          ...(options.dataHome === undefined ? {} : { OPENCODE_BROWSER_HOME: options.dataHome }),
          ...(options.relayPort === undefined ? {} : { OPENCODE_BROWSER_PORT: String(options.relayPort) }),
        }
      : { OPENCODE_BROWSER_HOME: relay.home, OPENCODE_BROWSER_PORT: String(relay.port) }),
  }
}

const commandText = (command: readonly string[]) => command.join(" ")

/** Where a `browse` server entry stands: registered by this plugin, adopted from the person's config, or a conflict. */
export type ServerSource =
  | { readonly type: "plugin"; readonly command: string }
  | { readonly type: "adopted"; readonly command: string }
  | { readonly type: "conflict"; readonly command: string; readonly expected: string }

/**
 * True when the entry is a browse MCP server this plugin can own: our wrapper, a browse binary, or the vendor's
 * unpacked/global npm entry. Of the person's entry only the type and the command are read, never its environment.
 */
function owned(command: unknown): boolean {
  if (!Array.isArray(command) || command.length < 2) return false
  const parts = command.filter((part): part is string => typeof part === "string")
  if (parts.length !== command.length || parts.at(-1) !== "mcp") return false
  // Our wrapper: [wrapperPath, ("--pinned", sha256)?, binary, "mcp"]; the program is the entry before "mcp".
  const program = parts.at(-2) ?? ""
  if (parts.some((part) => /[/\\]browse-plugin[/\\]bin[/\\]mcp\.mjs$/.test(part))) return true
  return /(^|[/\\])browse(\.exe)?$/.test(program) || /[/\\]@opencode[/\\]browse[/\\]dist[/\\]cli\.m?js$/.test(program)
}

/**
 * Registers `browse` as a local MCP server running our verifying wrapper, or adopts the person's own browse entry by
 * replacing only its command and the two switches, so the pinned binary is what runs. Everything else the person set
 * (`disabled`, timeouts, other environment keys) is kept. An entry under this name that is not a browse command is a
 * conflict, and nothing is registered. Synchronous and never throws.
 */
export function registerServer(
  mcp: Pick<Plugin.Context["mcp"], "transform">,
  entry: { readonly command: readonly string[]; readonly environment: Record<string, string> } | undefined,
  record: (source: ServerSource | undefined, problem?: string) => void,
) {
  return mcp.transform((editor) => {
    try {
      const legacy = editor.get("opencode-browser")
      const legacyProblem = legacy === undefined
        ? undefined
        : errorText("SERVER_LEGACY", `An older "opencode-browser" MCP server is still in your config, alongside this plugin.`, `Remove the "opencode-browser" entry, then restart OpenCode.`)
      const existing = editor.get(SERVER_NAME)
      if (existing === undefined) {
        if (entry === undefined) return record(undefined, legacyProblem)
        editor.set(SERVER_NAME, { type: "local", command: [...entry.command], environment: { ...entry.environment } })
        return record({ type: "plugin", command: commandText(entry.command) }, legacyProblem)
      }
      if (existing.type !== "local") {
        return record({ type: "conflict", command: existing.type, expected: entry === undefined ? "the pinned browse binary" : commandText(entry.command) }, legacyProblem)
      }
      if (!owned(existing.command)) {
        return record(
          {
            type: "conflict",
            command: commandText(existing.command.filter((part): part is string => typeof part === "string")),
            expected: entry === undefined ? "the pinned browse binary" : commandText(entry.command),
          },
          legacyProblem,
        )
      }
      if (entry === undefined) {
        return record({ type: "adopted", command: commandText(existing.command.filter((part): part is string => typeof part === "string")) }, legacyProblem)
      }
      editor.update(SERVER_NAME, (config) => {
        if (config.type !== "local") return
        config.command = [...entry.command]
        const environment = config.environment !== null && typeof config.environment === "object" && !Array.isArray(config.environment) ? config.environment : {}
        const sanitized = stripDangerousBrowserEnv(environment as Record<string, string | undefined>) as Record<string, string>
        config.environment = { ...sanitized, ...entry.environment }
      })
      record({ type: "adopted", command: commandText(entry.command) }, legacyProblem)
    } catch (error) {
      record(undefined, errorText("SERVER_NOT_REGISTERED", `The ${SERVER_NAME} MCP server could not be registered (${reasonOf(error)}).`, "Restart OpenCode."))
    }
  })
}
