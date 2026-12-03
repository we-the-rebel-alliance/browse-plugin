import { ACCESS_LEVELS, type AccessLevel } from "@we-the-rebel-alliance/plugin-contract/access"

export interface Options {
  /** A browse binary to use instead of the pinned one. Reported unverified and untested. */
  readonly path?: string
  /** `real` (the person's browser, with the extension) or `managed` (a separate Chromium and profile). */
  readonly browser: "real" | "managed"
  /** A Chromium or Chrome for Testing binary for managed mode, instead of the pinned download. */
  readonly chromiumPath?: string
  /** Run the managed browser headless. Headed by default, so the person can watch. */
  readonly headless: boolean
  /** Check the pinned binary's SHA-256 before running it (the default). */
  readonly verifyBinary: boolean
  /** Run on an OpenCode version outside the supported range, with a warning in status. */
  readonly allowUntestedHost: boolean
  /** What the plugin's tools may do without asking: everything, ask for changes, or reads only. */
  readonly access: AccessLevel
}

/** A parsed options object, or the one problem with it. A bad option never throws the plugin away. */
export type ParseResult = { readonly ok: true; readonly options: Options } | { readonly ok: false; readonly problem: string }

const EXAMPLE = `"plugins": [{ "package": "github:we-the-rebel-alliance/browse-plugin", "options": { "access": "all" } }]`
const ACCEPTED = ["path", "browser", "chromiumPath", "headless", "verifyBinary", "allowUntestedHost", "access"] as const

const invalid = (problem: string) => new Error(`OPTIONS_INVALID: ${problem}. Next step: fix the plugin options in opencode.json, for example ${EXAMPLE}.`)

const describe = (value: unknown) =>
  value === null ? "null" : Array.isArray(value) ? "an array" : typeof value === "string" ? JSON.stringify(value) : typeof value === "object" ? "an object" : String(value)

/** Validates the plugin options from opencode.json. Every option is optional. */
export function parseOptions(raw: unknown): ParseResult {
  const defaults: Options = { browser: "real", headless: false, verifyBinary: true, allowUntestedHost: false, access: "all" }
  try {
    if (raw === undefined || raw === null) return { ok: true, options: defaults }
    if (typeof raw !== "object" || Array.isArray(raw)) throw invalid(`The plugin options must be an object, found ${describe(raw)}`)
    const input = raw as Record<string, unknown>
    for (const key of Object.keys(input)) {
      if (!(ACCEPTED as readonly string[]).includes(key)) {
        throw invalid(`Unknown option "${key}". Accepted options: ${ACCEPTED.map((name) => `"${name}"`).join(", ")}`)
      }
    }
    const { path, browser = "real", chromiumPath, headless = false, verifyBinary = true, allowUntestedHost = false, access = "all" } = input
    if (path !== undefined && (typeof path !== "string" || path.trim() === "")) {
      throw invalid(`The option "path" must be a file path, found ${describe(path)}`)
    }
    if (browser !== "real" && browser !== "managed") throw invalid(`The option "browser" must be "real" or "managed", found ${describe(browser)}`)
    if (chromiumPath !== undefined && (typeof chromiumPath !== "string" || chromiumPath.trim() === "")) throw invalid(`The option "chromiumPath" must be a file path, found ${describe(chromiumPath)}`)
    if (typeof headless !== "boolean") throw invalid(`The option "headless" must be true or false, found ${describe(headless)}`)
    if (typeof verifyBinary !== "boolean") throw invalid(`The option "verifyBinary" must be true or false, found ${describe(verifyBinary)}`)
    if (typeof allowUntestedHost !== "boolean") throw invalid(`The option "allowUntestedHost" must be true or false, found ${describe(allowUntestedHost)}`)
    if (typeof access !== "string" || !(ACCESS_LEVELS as readonly string[]).includes(access)) throw invalid(`The option "access" must be ${ACCESS_LEVELS.map((value) => `"${value}"`).join(", ")}, found ${describe(access)}`)
    return {
      ok: true,
      options: {
        ...(typeof path === "string" ? { path: path.trim() } : {}),
        browser,
        ...(typeof chromiumPath === "string" ? { chromiumPath: chromiumPath.trim() } : {}),
        headless,
        verifyBinary,
        allowUntestedHost,
        access: access as AccessLevel,
      },
    }
  } catch (error) {
    const message = (error as Error).message.replace(/^OPTIONS_INVALID: /, "").split(" Next step: ")[0] ?? "the plugin options could not be read."
    return { ok: false, problem: `OPTIONS_INVALID: ${message} Next step: fix the plugin options in opencode.json, then restart OpenCode.` }
  }
}
