// The remote device contract for OpenCode 2.6.7 (Decision 0054): when `browser: "device"` is configured, a desktop
// app lends the person's Chrome directly over OpenCode's `/api/experimental/client-mcp` WebSocket transport
// (`name: "browse"`). No local relay, binary or managed browser runs beside the engine.
//
// Only the 13-tool safe remote allowlist may cross `/api/experimental/client-mcp` to the person's Chrome; high-risk
// tools (`execute`, `eval`, `upload`, `network`, `settings`, `webmcp`, `recording`, `pdf`, `emulate`, `demonstrate`),
// tools outside the allowlist such as `console`, and local-path arguments (`screenshot` with `path`) are refused
// remotely (fail closed with `DEVICE_TOOL_REFUSED`).
import { browseError } from "../constants.js"
import definitions from "./device-tools.json" with { type: "json" }

/**
 * The safe remote tool allowlist for `device` mode over OpenCode 2.6.7 `/api/experimental/client-mcp` (Decision 0054).
 * Only these 13 tools may be exposed or called on a remote desktop browser; every other tool, including `console`,
 * fails closed with `DEVICE_TOOL_REFUSED`.
 */
export const DEVICE_ALLOWED_TOOLS: readonly string[] = [
  "navigate",
  "snapshot",
  "click",
  "fill",
  "type",
  "press",
  "select",
  "hover",
  "scroll",
  "wait_for",
  "screenshot",
  "tabs",
  "handoff",
]

const DEVICE_ALLOWED_SET: ReadonlySet<string> = new Set(DEVICE_ALLOWED_TOOLS)

/** True only when `name` is on the 13-tool safe remote allowlist for `device` mode. */
export function isDeviceToolAllowed(name: string): boolean {
  return DEVICE_ALLOWED_SET.has(name)
}

/** Refuses any tool outside the safe remote tool allowlist (fail closed). */
export function assertDeviceToolAllowed(name: string): void {
  if (!isDeviceToolAllowed(name)) {
    throw browseError(
      "DEVICE_TOOL_REFUSED",
      `Tool "${name}" is not permitted in device mode on a remote browser.`,
      "Use one of the allowed remote browser tools, or run in local real or managed mode when the task requires it.",
    )
  }
}

/**
 * Arguments that make the server write a file where it runs. In device mode that is the person's computer, and the
 * agent could not read the file back, so a call that names one is refused (fail closed).
 */
const DEVICE_LOCAL_PATH_ARGUMENTS: Readonly<Record<string, readonly string[]>> = {
  screenshot: ["path"],
}

/** Refuses an allowlisted tool's call that would write a file on the person's computer (fail closed). */
export function assertNoDeviceLocalPath(name: string, input: Readonly<Record<string, unknown>>): void {
  const found = (DEVICE_LOCAL_PATH_ARGUMENTS[name] ?? []).find((argument) => input[argument] !== undefined && input[argument] !== null)
  if (found === undefined) return
  throw browseError(
    "DEVICE_TOOL_REFUSED",
    `Tool "${name}" does not take "${found}" in device mode on a remote browser: it would write a file on the person's computer.`,
    `Call ${name} without "${found}"; the result comes back to you.`,
  )
}

/** Enforces both the 13-tool remote allowlist and the local-path prohibition for one device call. */
export function assertDeviceToolCall(name: string, input: Readonly<Record<string, unknown>> = {}): void {
  assertDeviceToolAllowed(name)
  assertNoDeviceLocalPath(name, input)
}

/** One browser tool as the pinned server lists it: the name, the description and the input schema it takes. */
interface BrowseToolDefinition {
  readonly name: string
  readonly description: string
  readonly inputSchema: Readonly<Record<string, unknown>>
}

/**
 * browse 0.4.0's plain surface, recorded from the pinned binary's own `tools/list` (`test/fixtures/live-tools.json`).
 * A unit test holds this copy and the fixture together, so the remote allowlist contract stays pinned to the server's
 * schemas.
 */
export const browseToolDefinitions = definitions as readonly BrowseToolDefinition[]

/**
 * The 13 allowlisted tool definitions that a remote desktop browser exposes over OpenCode 2.6.7
 * `/api/experimental/client-mcp` (`name: "browse"`). Disallowed high-risk tools (`execute`, `eval`, `upload`,
 * `network`, `settings`, `webmcp`, `recording`, `pdf`, `emulate`, `demonstrate`) and `status` are excluded.
 */
export function deviceToolDefinitions(): readonly BrowseToolDefinition[] {
  return browseToolDefinitions.filter((tool) => isDeviceToolAllowed(tool.name))
}
