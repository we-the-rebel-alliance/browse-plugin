import { ACCESS_LEVELS, type AccessLevel } from "@we-the-rebel-alliance/plugin-contract/access"

/** Which browser transport mode this plugin runs in. */
type BrowserMode = "real" | "managed" | "device"

/**
 * A surface a browser call can drive. `real` is the person's own browser through the extension, `managed` a separate
 * Chromium this plugin starts, `device` a lent Chrome reached through the host's device bridge, and `host` the host's
 * own desktop screen that a hosted coordinator leases (see `screenUrl`).
 */
type BrowserTarget = "host" | "real" | "managed" | "device"

const BROWSER_TARGETS: readonly BrowserTarget[] = ["host", "real", "managed", "device"]

/** Every option this plugin reads. All are optional; the defaults are the narrowest that work. */
export interface Options {
  /** A browse binary to use instead of the pinned one. Reported unverified and untested. */
  readonly path?: string
  /** `real` (the person's browser, with the extension), `managed` (a separate Chromium and profile), or `device` (a lent Chrome over the host's device bridge). */
  readonly browser: BrowserMode
  /** A Chromium or Chrome for Testing binary for managed mode, instead of the pinned download. */
  readonly chromiumPath?: string
  /** Run the managed browser headless. Headed by default, so the person can watch. */
  readonly headless: boolean
  /** Check the pinned binary's SHA-256 before running it (the default). */
  readonly verifyBinary: boolean
  /** Run on an OpenCode version outside the supported range, with a warning in status. */
  readonly allowUntestedHost: boolean
  /** What the plugin's tools may do without asking: everything, ask for changes, or reads only. Defaults to `ask-changes` in `device` mode. */
  readonly access: AccessLevel
  /**
   * A browser store id the relay accepts a store extension from (`OPENCODE_BROWSER_STORE_ID`). Omitted, the relay's
   * own list applies. Set it when the extension is published under an operator's own store id.
   */
  readonly storeId?: string
  /**
   * The extension origins the relay accepts (`OPENCODE_BROWSER_EXTENSION_ORIGINS`, comma-separated). Each is
   * `chrome-extension://<id>` with the 32 letters a-p Chrome derives from a key. Omitted, the relay's own list applies.
   */
  readonly extensionOrigins?: readonly string[]
  /** browse's data root, where the relay token and pairing codes live (`OPENCODE_BROWSER_HOME`). */
  readonly dataHome?: string
  /** The relay's port (`OPENCODE_BROWSER_PORT`). Omitted, browse's default 19988. */
  readonly relayPort?: number
  /**
   * Let the relay move the pointer and type like a person (`OPENCODE_BROWSER_HUMAN_INPUT`). Off by default: an agent
   * that pretends to be a person is a stealth default this plugin refuses (decision 0054, rule 5.1).
   */
  readonly humanInput: boolean
  /** The target a new tab binds to. Omitted, the target the mode implies. */
  readonly defaultTarget?: BrowserTarget
  /** A coordinator's `/v1/screens` base URL, such as `http://127.0.0.1:8788` (`METAL_SCREEN_URL` when omitted). */
  readonly screenUrl?: string
  /** The coordinator's screen id for this host's desktop screen, when its URL does not name one. */
  readonly screenId?: string
}

/** A parsed options object, or the one problem with it. A bad option never throws the plugin away. */
export type ParseResult = { readonly ok: true; readonly options: Options } | { readonly ok: false; readonly problem: string }

/** Extra context for parsing options, such as whether the host declared the `chrome` device capability. */
interface ParseContext {
  readonly deviceDeclared?: boolean
}

const EXAMPLE = `"plugins": [{ "package": "github:we-the-rebel-alliance/browse-plugin", "options": { "access": "all" } }]`
const ACCEPTED = [
  "path",
  "browser",
  "chromiumPath",
  "headless",
  "verifyBinary",
  "allowUntestedHost",
  "access",
  "storeId",
  "extensionOrigins",
  "dataHome",
  "relayPort",
  "humanInput",
  "defaultTarget",
  "screenUrl",
  "screenId",
] as const

const invalid = (problem: string) => new Error(`OPTIONS_INVALID: ${problem}. Next step: fix the plugin options in opencode.json, for example ${EXAMPLE}.`)

const describe = (value: unknown) =>
  value === null ? "null" : Array.isArray(value) ? "an array" : typeof value === "string" ? JSON.stringify(value) : typeof value === "object" ? "an object" : String(value)

/** A store id: letters, digits, `_` and `-`, the shape a browser store uses for an extension's id in a listing. */
const STORE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/
/** One extension origin: `chrome-extension://` and the 32 letters a-p Chrome derives from an extension key. */
const EXTENSION_ORIGIN = /^chrome-extension:\/\/[a-p]{32}$/

/**
 * Reads the extension origins from a list, a comma-separated string or `OPENCODE_BROWSER_EXTENSION_ORIGINS`'s own
 * spelling. Every entry is checked; the first bad one names itself.
 */
function originsOf(value: unknown): { readonly ok: true; readonly origins: readonly string[] } | { readonly ok: false; readonly problem: string } {
  const named = Array.isArray(value) ? value : typeof value === "string" ? value.split(",") : undefined
  if (named === undefined) return { ok: false, problem: `the option "extensionOrigins" must be a list of extension origins, found ${describe(value)}` }
  const origins: string[] = []
  for (const item of named) {
    if (typeof item !== "string") return { ok: false, problem: `the option "extensionOrigins" holds ${describe(item)}, not an origin` }
    const origin = item.trim().replace(/\/+$/, "")
    if (origin === "") continue
    if (!EXTENSION_ORIGIN.test(origin)) return { ok: false, problem: `the option "extensionOrigins" holds ${JSON.stringify(origin)}, not "chrome-extension://" and 32 letters a to p` }
    if (!origins.includes(origin)) origins.push(origin)
  }
  if (origins.length === 0) return { ok: false, problem: 'the option "extensionOrigins" names no origin' }
  return { ok: true, origins }
}

/** A URL a coordinator's screens route can answer: http or https, no query and no fragment. */
function urlProblem(name: string, value: unknown): string | undefined {
  if (typeof value !== "string" || value.trim() === "") return `the option "${name}" must be a URL, found ${describe(value)}`
  try {
    const url = new URL(value.trim())
    if (url.protocol !== "http:" && url.protocol !== "https:") return `the option "${name}" must be an http or https URL, found ${JSON.stringify(url.protocol)}`
    if (url.search !== "" || url.hash !== "") return `the option "${name}" must not carry a query or a fragment`
    return undefined
  } catch {
    return `the option "${name}" is not a URL: ${describe(value)}`
  }
}

/** Validates the plugin options from opencode.json. Every option is optional; `device` mode defaults safely to `ask-changes`. */
export function parseOptions(raw: unknown, context: ParseContext = {}): ParseResult {
  const deviceDeclared = context.deviceDeclared === true
  const defaultBrowser: BrowserMode = deviceDeclared ? "device" : "real"
  const defaultAccess: AccessLevel = deviceDeclared ? "ask-changes" : "all"
  const defaults: Options = { browser: defaultBrowser, headless: false, verifyBinary: true, allowUntestedHost: false, access: defaultAccess, humanInput: false }
  try {
    if (raw === undefined || raw === null) return { ok: true, options: defaults }
    if (typeof raw !== "object" || Array.isArray(raw)) throw invalid(`The plugin options must be an object, found ${describe(raw)}`)
    const input = raw as Record<string, unknown>
    for (const key of Object.keys(input)) {
      if (!(ACCEPTED as readonly string[]).includes(key)) {
        throw invalid(`Unknown option "${key}". Accepted options: ${ACCEPTED.map((name) => `"${name}"`).join(", ")}`)
      }
    }
    const { path, browser = defaultBrowser, chromiumPath, headless = false, verifyBinary = true, allowUntestedHost = false, humanInput = false } = input
    if (path !== undefined && (typeof path !== "string" || path.trim() === "")) {
      throw invalid(`The option "path" must be a file path, found ${describe(path)}`)
    }
    if (browser !== "real" && browser !== "managed" && browser !== "device") {
      throw invalid(`The option "browser" must be "real", "managed" or "device", found ${describe(browser)}`)
    }
    if (chromiumPath !== undefined && (typeof chromiumPath !== "string" || chromiumPath.trim() === "")) throw invalid(`The option "chromiumPath" must be a file path, found ${describe(chromiumPath)}`)
    if (typeof headless !== "boolean") throw invalid(`The option "headless" must be true or false, found ${describe(headless)}`)
    if (typeof verifyBinary !== "boolean") throw invalid(`The option "verifyBinary" must be true or false, found ${describe(verifyBinary)}`)
    if (typeof allowUntestedHost !== "boolean") throw invalid(`The option "allowUntestedHost" must be true or false, found ${describe(allowUntestedHost)}`)
    if (typeof humanInput !== "boolean") throw invalid(`The option "humanInput" must be true or false, found ${describe(humanInput)}`)

    const { storeId, dataHome, relayPort, defaultTarget, screenUrl, screenId } = input
    if (storeId !== undefined && (typeof storeId !== "string" || !STORE_ID.test(storeId.trim()))) {
      throw invalid(`The option "storeId" must be a store id of letters, digits, "_" and "-", found ${describe(storeId)}`)
    }
    if (dataHome !== undefined && (typeof dataHome !== "string" || dataHome.trim() === "")) throw invalid(`The option "dataHome" must be a folder path, found ${describe(dataHome)}`)
    let port: number | undefined
    if (relayPort !== undefined) {
      port = typeof relayPort === "number" ? relayPort : typeof relayPort === "string" && /^\d+$/.test(relayPort.trim()) ? Number(relayPort) : Number.NaN
      if (!Number.isInteger(port) || port <= 0 || port > 65_535) throw invalid(`The option "relayPort" must be a port from 1 to 65535, found ${describe(relayPort)}`)
    }
    if (defaultTarget !== undefined && !(BROWSER_TARGETS as readonly unknown[]).includes(defaultTarget)) {
      throw invalid(`The option "defaultTarget" must be ${BROWSER_TARGETS.map((value) => `"${value}"`).join(", ")}, found ${describe(defaultTarget)}`)
    }
    const screenUrlProblem = screenUrl === undefined ? undefined : urlProblem("screenUrl", screenUrl)
    if (screenUrlProblem !== undefined) throw invalid(screenUrlProblem)
    if (screenId !== undefined && (typeof screenId !== "string" || screenId.trim() === "" || /[/\\?#\s]/.test(screenId.trim()))) {
      throw invalid(`The option "screenId" must be a screen id with no "/", "?" or space, found ${describe(screenId)}`)
    }
    const origins = input.extensionOrigins === undefined ? undefined : originsOf(input.extensionOrigins)
    if (origins !== undefined && !origins.ok) throw invalid(origins.problem)

    const effectiveDevice = deviceDeclared || browser === "device"
    const access = input.access === undefined ? (effectiveDevice ? "ask-changes" : "all") : input.access
    if (typeof access !== "string" || !(ACCESS_LEVELS as readonly string[]).includes(access)) {
      throw invalid(`The option "access" must be ${ACCESS_LEVELS.map((value) => `"${value}"`).join(", ")}, found ${describe(access)}`)
    }
    return {
      ok: true,
      options: {
        ...(typeof path === "string" ? { path: path.trim() } : {}),
        browser: effectiveDevice ? "device" : browser,
        ...(typeof chromiumPath === "string" ? { chromiumPath: chromiumPath.trim() } : {}),
        headless,
        verifyBinary,
        allowUntestedHost,
        access: access as AccessLevel,
        ...(typeof storeId === "string" ? { storeId: storeId.trim() } : {}),
        ...(origins?.ok ? { extensionOrigins: origins.origins } : {}),
        ...(typeof dataHome === "string" ? { dataHome: dataHome.trim() } : {}),
        ...(port === undefined ? {} : { relayPort: port }),
        humanInput,
        ...(typeof defaultTarget === "string" ? { defaultTarget: defaultTarget as BrowserTarget } : {}),
        ...(typeof screenUrl === "string" ? { screenUrl: screenUrl.trim().replace(/\/+$/, "") } : {}),
        ...(typeof screenId === "string" ? { screenId: screenId.trim() } : {}),
      },
    }
  } catch (error) {
    const message = (error as Error).message.replace(/^OPTIONS_INVALID: /, "").split(" Next step: ")[0] ?? "the plugin options could not be read."
    return { ok: false, problem: `OPTIONS_INVALID: ${message} Next step: fix the plugin options in opencode.json, then restart OpenCode.` }
  }
}
