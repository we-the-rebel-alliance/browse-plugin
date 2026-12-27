import { spawnSync } from "node:child_process"
import { devNull } from "node:os"
import { basename, extname } from "node:path"
import { packageRoot } from "../package.js"

interface ScriptRuntime {
  readonly command: readonly string[]
  readonly environment: Readonly<Record<string, string>>
}

export interface RuntimeDeps {
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly execPath?: string
  readonly minNodeMajor?: number
  readonly probe?: (
    command: string,
    args: readonly string[],
    env: Readonly<Record<string, string | undefined>>,
  ) => { readonly status: number | null; readonly stdout: string }
}

const DEFAULT_MIN_NODE_MAJOR = 20

function defaultProbe(
  command: string,
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): { readonly status: number | null; readonly stdout: string } {
  const result = spawnSync(command, [...args], {
    // Not the project: a relative PATH entry, or Windows, would find a program of the project there.
    cwd: packageRoot,
    env: { ...env },
    encoding: "utf8",
    // This blocks OpenCode, and a version manager's shim may hang and ignore SIGTERM.
    timeout: 2_000,
    killSignal: "SIGKILL",
    stdio: ["ignore", "pipe", "ignore"],
  })
  return { status: result.status, stdout: result.stdout ?? "" }
}

function majorOf(versionText: string): number | undefined {
  const match = /^v?(\d+)\./.exec(versionText.trim())
  return match ? Number(match[1]) : undefined
}

/**
 * Choose how to launch a local `.mjs` MCP starter script once, at registration time.
 *
 * 1. If a usable `node` is on `PATH`, return `[scriptPath, ...args]` unchanged so existing setups see zero change.
 * 2. Otherwise fall back to `process.execPath`:
 *    - `node` / `nodejs`: `[execPath, scriptPath, ...args]`
 *    - `bun`: `[execPath, --config=<devNull>, --no-env-file, --no-install, scriptPath, ...args]`
 *    - OpenCode (or any Bun-compiled binary that accepts `BUN_BE_BUN=1`): same flags with `BUN_BE_BUN: "1"`.
 * 3. If neither works, return `undefined` so the caller refuses to register a broken server.
 */
export function resolveScriptRuntime(
  scriptPath: string,
  args: readonly string[],
  deps: RuntimeDeps = {},
): ScriptRuntime | undefined {
  const env = deps.env ?? process.env
  // After an update in place Linux adds " (deleted)"; the new program is at the same path.
  const execPath = (deps.execPath ?? process.execPath).replace(/ \(deleted\)$/, "")
  const minMajor = deps.minNodeMajor ?? DEFAULT_MIN_NODE_MAJOR
  const probe = deps.probe ?? defaultProbe

  const pathNode = probe("node", ["-p", "process.versions.node"], env)
  const pathMajor = pathNode.status === 0 ? majorOf(pathNode.stdout) : undefined
  if (pathMajor !== undefined && pathMajor >= minMajor) {
    return { command: [scriptPath, ...args], environment: {} }
  }

  if (execPath === "") return undefined
  const name = basename(execPath, extname(execPath)).toLowerCase()
  const bunFlags = [`--config=${devNull}`, "--no-env-file", "--no-install"]

  if (name === "node" || name === "nodejs") {
    return { command: [execPath, scriptPath, ...args], environment: {} }
  }
  if (name === "bun") {
    return { command: [execPath, ...bunFlags, scriptPath, ...args], environment: {} }
  }
  if (name === "opencode" || name.startsWith("opencode-")) {
    return { command: [execPath, ...bunFlags, scriptPath, ...args], environment: { BUN_BE_BUN: "1" } }
  }

  const bunProbe = probe(execPath, [...bunFlags, "-e", "process.stdout.write(process.versions.bun || '')"], {
    ...env,
    BUN_BE_BUN: "1",
  })
  if (bunProbe.status === 0 && bunProbe.stdout.trim() !== "") {
    return { command: [execPath, ...bunFlags, scriptPath, ...args], environment: { BUN_BE_BUN: "1" } }
  }

  return undefined
}
