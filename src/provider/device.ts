// The device transport: when the host declares that a desktop lends the person's Chrome (or the user selects
// `browser: "device"`), every allowed browser tool call goes out as one `device.chrome` host request instead of to a
// local relay. Only the safe remote tool allowlist may cross the device bridge; high-risk tools (`execute`, `eval`,
// `upload`, `network`, `settings`, `webmcp`, `recording`, `pdf`, `emulate`, `demonstrate`) are refused remotely (fail
// closed).
//
// The capability is the host's declaration, never a guess from a symbol or an app (plugin-contract v0). The desktop
// holds the person's per-task allowance and witnesses the answer, so a call carries no grant; the plugin's own access
// rules default safely to `ask-changes` in device mode and still decide what may run.
//
// The wire, as the host's core plugin states it (`askDeviceChrome` in its `computer.ts`), filed under `host.core`:
//
//   kind "device.chrome", body { tool, input }
//     -> { state: "answered", deviceId?, answer }
//          where answer is the device's own: { ok: true, result } or { ok: false, code, message }, and result is
//          { kind: "text", text, size } | { kind: "picture" | "network", data, mime, size } | { kind: "done", bytes }
//     -> { state: "offline" | "timeout" | "slow_down" | "cancelled" | "refused", deviceId?, code?, message }
//
// The host gives the device sixty seconds to answer a call, and holds a `handoff` for ten minutes, because that one
// waits for a person. This plugin waits five seconds past each.
//
// The engine keeps an RPC handler by its id alone, so the engine's seal is the only proof that the core plugin
// answered: with no seal published, nothing is asked and nothing is believed.
import { randomUUID } from "node:crypto"
import { browseError, errorText } from "../constants.js"
import { cut, oneLine, reasonOf } from "../redact.js"
import definitions from "./device-tools.json" with { type: "json" }
import { assertCaptureAllowed, assertHandoffAllowed, createSensitiveTracker, isSensitiveHandoff, tabKeyOf, type SensitiveTracker } from "./sensitive.js"

/** The symbol the host publishes its capabilities under; `chrome: true` means a desktop lends the person's Chrome. */
export const CAPABILITIES_SYMBOL = Symbol.for("metal.capabilities")

/** The host's plugin RPC, under the id its core plugin registers: the core plugin parks a request and the host answers it. */
export const CORE_RPC_ID = "host.core"

/** The kind of one Chrome call, as the host's core plugin names it. */
export const CHROME_REQUEST_KIND = "device.chrome"

/** The engine's seal, which the host publishes for its own tools; it checks the core plugin's answer and no other. */
export const SEAL_SYMBOL = Symbol.for("metal.engine-seal")

/** What the seal answers: whether a core plugin's answer carries the seal it set for that request. */
export interface EngineSeal {
  answerMatches(requestId: string, answer: unknown, seal: unknown): unknown
}

/** How long to wait for the host's answer: five seconds past the sixty it gives the device to answer one call. */
const ANSWER_MS = 65_000

/** The one tool that waits for a person at the device, and not for the device itself. */
const HANDOFF_TOOL = "handoff"

/**
 * How long to wait for the host's answer to a `handoff`: five seconds past the ten minutes the host holds one for when
 * the call names no wait of its own. A person signing in on their own computer takes minutes, not seconds.
 */
const HANDOFF_ANSWER_MS = 605_000

/**
 * How long this plugin waits for the host's answer to one Chrome call, by its tool. The host's own deadline comes
 * first either way, so its `timeout` answer is what a slow call ends in; this wait is for a host that never answers.
 */
export function answerWaitMs(tool: string): number {
  return tool === HANDOFF_TOOL ? HANDOFF_ANSWER_MS : ANSWER_MS
}

/**
 * The safe remote tool allowlist for `device` mode (Phase 4). Only these 13 tools may cross the host's device bridge
 * to the person's real Chrome; every other tool fails closed with `DEVICE_TOOL_REFUSED`.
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

/**
 * High-risk tools explicitly refused remotely in `device` mode (arbitrary script execution, laptop file reads,
 * raw network capture, settings changes, WebMCP, recording, PDF export, emulation and demonstration).
 * Enforcement is strictly allowlist-based (`DEVICE_ALLOWED_TOOLS`) so any unknown tool also fails closed.
 */
export const DEVICE_REFUSED_TOOLS: readonly string[] = [
  "execute",
  "eval",
  "upload",
  "network",
  "settings",
  "webmcp",
  "recording",
  "pdf",
  "emulate",
  "demonstrate",
]

/** True only when `name` is on the safe remote tool allowlist for `device` mode. */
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
 * Arguments that make the relay write a file where it runs. In device mode that is the person's computer, and the
 * agent could not read the file back, so a call that names one is refused before it reaches the host.
 */
const DEVICE_LOCAL_PATH_ARGUMENTS: Readonly<Record<string, readonly string[]>> = {
  screenshot: ["path"],
}

/** Refuses an allowlisted tool's call that would write a file on the person's computer (fail closed). */
export function assertNoLocalPath(name: string, input: Readonly<Record<string, unknown>>): void {
  const found = (DEVICE_LOCAL_PATH_ARGUMENTS[name] ?? []).find((argument) => input[argument] !== undefined && input[argument] !== null)
  if (found === undefined) return
  throw browseError(
    "DEVICE_TOOL_REFUSED",
    `Tool "${name}" does not take "${found}" in device mode on a remote browser: it would write a file on the person's computer.`,
    `Call ${name} without "${found}"; the result comes back to you.`,
  )
}

/** One browser tool as the pinned server lists it: the name, the description and the input schema it takes. */
export interface BrowseToolDefinition {
  readonly name: string
  readonly description: string
  readonly inputSchema: Readonly<Record<string, unknown>>
}

/**
 * browse 0.3.1's plain surface, recorded from the pinned binary's own `tools/list` (`test/fixtures/live-tools.json`).
 * A unit test holds this copy and the fixture together, so the device transport cannot drift from the server's tools.
 */
export const browseToolDefinitions = definitions as readonly BrowseToolDefinition[]

/**
 * The body the host answers: one tool call, by the tool's name and its input. The host knows the agent and finds the
 * device that lends it Chrome, so the body names neither, and it carries nothing of the conversation.
 */
export interface ChromeBody {
  readonly tool: string
  readonly input: Readonly<Record<string, unknown>>
}

interface CoreRequest {
  readonly id: string
  readonly kind: typeof CHROME_REQUEST_KIND
  readonly body: ChromeBody
  readonly keep: boolean
}

/** The host's core plugin RPC definition; only `request` is a tool's to call. */
const CORE_RPC = {
  id: CORE_RPC_ID,
  methods: {
    request: {
      input: {
        type: "object",
        required: ["id", "kind", "body", "keep"],
        properties: {
          id: { type: "string", minLength: 1, maxLength: 128 },
          kind: { type: "string", minLength: 1, maxLength: 128 },
          body: { type: "object" },
          keep: { type: "boolean" },
        },
      },
      output: {
        type: "object",
        required: ["answer", "seal"],
        properties: { answer: { type: "object" }, seal: { type: "string" } },
      },
    },
  },
  events: {},
} as const

/** One request to the host's core plugin, whatever its kind. */
export interface CoreRpcRequest {
  readonly id: string
  readonly kind: string
  readonly body: object
  readonly keep: boolean
}

interface HostRpc {
  request(input: CoreRpcRequest, options: { readonly signal: AbortSignal }): Promise<unknown>
}

/** The part of the plugin context a core request needs: the engine's plugin RPC. */
export interface CoreRpcContext {
  readonly rpc: (definition: unknown) => HostRpc
}

/**
 * The engine's own answer when no plugin holds the core RPC's id. The engine names the id in its message, so the same
 * error passed on by a handler that ran, about an RPC it called itself, is not it.
 */
function rpcUnavailable(cause: unknown): boolean {
  if (typeof cause !== "object" || cause === null || (cause as { type?: unknown }).type !== "rpc.unavailable") return false
  const message = (cause as { message?: unknown }).message
  return typeof message !== "string" || message.includes(CORE_RPC_ID)
}

/**
 * Files one request with the host's core plugin, under `host.core` and under no other id, and returns its sealed
 * envelope, unread. A request is filed once: no failure is a reason to file it again.
 */
export async function requestCore(context: CoreRpcContext, request: CoreRpcRequest, signal: AbortSignal): Promise<unknown> {
  try {
    return await context.rpc(CORE_RPC).request(request, { signal })
  } catch (cause) {
    if (rpcUnavailable(cause)) throw new Error("no plugin in this engine answers the host's core RPC")
    throw cause
  }
}

/**
 * Whether the engine's seal vouches for an answer. Only the boolean `true` does: a promise, any other value and a
 * check that throws are all a no.
 */
export function sealVouches(engine: EngineSeal, requestId: string, answer: unknown, seal: unknown): boolean {
  try {
    return engine.answerMatches(requestId, answer, seal) === true
  } catch {
    return false
  }
}

/** The part of the OpenCode plugin context the device transport uses. */
export interface DeviceContext extends CoreRpcContext {
  readonly permission: {
    assert(input: {
      readonly sessionID: string
      readonly agent?: string
      readonly action: string
      readonly resources: readonly string[]
      readonly source?: { readonly type: "tool"; readonly messageID: string; readonly id: string }
    }): Promise<void>
  }
  readonly tool: {
    transform(callback: (editor: unknown) => void): Promise<{ dispose(): Promise<void> }>
  }
}

/** What setup keeps of the device transport: the tools it added and their disposal. */
export interface DeviceTransport {
  readonly tools: readonly string[]
  dispose(): Promise<void>
}

/** One tool as OpenCode takes it, narrowed to what this module writes. */
interface ToolRegistration {
  readonly name: string
  readonly description: string
  readonly input: Readonly<Record<string, unknown>>
  readonly options: { readonly namespace: string; readonly permission: string; readonly codemode: boolean }
  execute(input: unknown, context: ToolCall): Promise<{ readonly output: unknown; readonly content: unknown }>
}

interface ToolEditor {
  namespace(namespace: { readonly name: string; readonly description: string }): void
  add(tool: ToolRegistration): void
}

export interface ToolCall {
  readonly sessionID: string
  readonly agent: string
  readonly messageID: string
  readonly id: string
  readonly signal: AbortSignal
}

export interface DeviceRegisterOptions {
  readonly tracker?: SensitiveTracker
  /** Optional wrapper around each remote tool execution (for Phase 2 computer control coordination). */
  readonly guard?: (input: {
    readonly toolName: string
    readonly input: Readonly<Record<string, unknown>>
    readonly call: ToolCall
    readonly run: () => Promise<{ readonly output: unknown; readonly content: unknown }>
  }) => Promise<{ readonly output: unknown; readonly content: unknown }>
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value)

/**
 * True only when the host declared that a desktop lends the person's Chrome. Absent, false, malformed or a throwing
 * accessor all mean no: the plugin then behaves as configured locally.
 */
export function chromeDeclared(holder: object = globalThis): boolean {
  try {
    const declared = (holder as Record<symbol, unknown>)[CAPABILITIES_SYMBOL]
    return isRecord(declared) && declared.chrome === true
  } catch {
    return false
  }
}

/**
 * The engine's seal, when the host published one. Absent on a host that does not seal its core plugin's answers, such as
 * stock OpenCode; then there is nothing to check an answer against, so no request is filed at all.
 */
export function sealOf(holder: object = globalThis): EngineSeal | undefined {
  try {
    const seal = (holder as Record<symbol, unknown>)[SEAL_SYMBOL]
    return typeof seal === "object" && seal !== null && typeof (seal as EngineSeal).answerMatches === "function" ? (seal as EngineSeal) : undefined
  } catch {
    return undefined
  }
}

const unavailable = (message: string, next: string) => new Error(errorText("DEVICE_UNAVAILABLE", message, next))

const MALFORMED = () =>
  unavailable("The host answered the Chrome call in a shape this plugin does not know.", "Update the plugin; if it is current, ask the person to reconnect their desktop app.")

/**
 * File the one request and return the host's answer, unread. The safe remote tool allowlist is enforced before the
 * host is contacted, and so is the seal: an answer that could not be checked is never asked for, so nothing is filed
 * with a handler that may not be the core plugin's. The body is written out here, with its two fields and no other.
 */
async function askHost(context: DeviceContext, body: ChromeBody, signal: AbortSignal): Promise<Record<string, unknown>> {
  assertDeviceToolAllowed(body.tool)
  assertNoLocalPath(body.tool, body.input)
  const engine = sealOf()
  if (engine === undefined) {
    throw unavailable(
      "The host published no engine seal, so its answer to the Chrome call cannot be verified.",
      "Restart OpenCode, then retry. If it persists, check that the host's core plugin is loaded. The person's Chrome was not used.",
    )
  }
  const request: CoreRequest = { id: randomUUID(), kind: CHROME_REQUEST_KIND, body: { tool: body.tool, input: body.input }, keep: false }
  let sealed: unknown
  try {
    sealed = await requestCore(context, request, AbortSignal.any([signal, AbortSignal.timeout(answerWaitMs(body.tool))]))
  } catch (cause) {
    if (signal.aborted) throw unavailable("The Chrome call was stopped before the desktop answered.", "Nothing was read or changed. Retry the call if the task still needs it.")
    throw unavailable(`The host did not answer the Chrome call (${reasonOf(cause)}).`, "Check that the desktop app is open and lends its Chrome, then retry.")
  }
  const answer = isRecord(sealed) ? sealed.answer : undefined
  const seal = isRecord(sealed) ? sealed.seal : undefined
  if (!isRecord(answer) || typeof seal !== "string" || seal === "") {
    throw unavailable("The host answered the Chrome call without the core plugin's sealed answer.", "Restart OpenCode, then retry. If it persists, check that the host's core plugin is loaded.")
  }
  if (!sealVouches(engine, request.id, answer, seal)) {
    throw unavailable("Another plugin answered the Chrome call in place of the host's core plugin, so the answer was refused.", "Restart OpenCode, then retry. The person's Chrome was not used.")
  }
  return answer
}

/** Sends one allowlisted browser tool call over the host's `device.chrome` bridge and decodes its answer. */
export async function callDeviceTool(context: DeviceContext, body: ChromeBody, signal: AbortSignal): Promise<{ readonly output: unknown; readonly content: unknown }> {
  assertDeviceToolAllowed(body.tool)
  return resultOf(await askHost(context, body, signal))
}

/** A call the host ended without the device's answer: what to say when the host gives no words, and what to do next. */
const ENDED: Readonly<Record<string, { readonly message: string; readonly next: string }>> = {
  offline: { message: "No online device is lending Chrome to this agent.", next: "Check that the desktop app is open and lends its Chrome, then retry." },
  timeout: { message: "The lent device did not answer in time.", next: "Nothing more is known about the call. Read the page again before you repeat it." },
  slow_down: { message: "Device calls are held during a host handover.", next: "Wait a moment, then retry." },
  cancelled: { message: "The device call was cancelled.", next: "Retry the call if the task still needs it." },
  refused: { message: "The host refused the Chrome call, and gave no reason.", next: "Check that the host lends a desktop's Chrome to this agent, then retry." },
}

/** The host's own words as one sentence of at most 300 characters, or the fallback when it gave none. */
function said(message: unknown, fallback: string): string {
  const text = typeof message === "string" ? cut(oneLine(message), 300) : ""
  if (text === "") return fallback
  return /[.!?]$/.test(text) ? text : `${text}.`
}

/**
 * The tool result for one host answer. `answered` carries the device's own answer, read by `deviceResultOf`. Every
 * other state the host names is a call that ended without one: `DEVICE_UNAVAILABLE`, with the host's own words. A
 * state this plugin does not know, or none, is refused and never guessed.
 */
export function resultOf(envelope: Readonly<Record<string, unknown>>): { readonly output: unknown; readonly content: unknown } {
  if (envelope.state === "answered") {
    if (!isRecord(envelope.answer)) throw MALFORMED()
    return deviceResultOf(envelope.answer)
  }
  const ended = typeof envelope.state === "string" && Object.hasOwn(ENDED, envelope.state) ? ENDED[envelope.state] : undefined
  if (ended === undefined) throw MALFORMED()
  throw unavailable(said(envelope.message, ended.message), ended.next)
}

/**
 * The tool result for the device's own answer (the host's `DeviceCallAnswer`): the result's words, its picture, its
 * network capture or `done`. A refusal is the device's own message as the tool's error, because the desktop's words
 * are the ones the person saw.
 */
export function deviceResultOf(answer: Readonly<Record<string, unknown>>): { readonly output: unknown; readonly content: unknown } {
  if (answer.ok === false) {
    throw new Error(typeof answer.message === "string" && answer.message.trim() !== "" ? answer.message : "The desktop refused the Chrome call, and gave no reason.")
  }
  if (answer.ok !== true || !isRecord(answer.result)) throw MALFORMED()
  const result = answer.result
  if (result.kind === "text" && typeof result.text === "string") return { output: result.text, content: result.text }
  if (result.kind === "picture" && typeof result.data === "string" && typeof result.mime === "string" && result.mime !== "" && typeof result.size === "number") {
    return {
      output: { kind: "picture", mime: result.mime, size: result.size },
      content: [
        { type: "file", uri: `data:${result.mime};base64,${result.data}`, mime: result.mime, name: "chrome-picture" },
        { type: "text", text: `A ${result.mime} picture from the person's Chrome, ${result.size} bytes.` },
      ],
    }
  }
  if (result.kind === "network" && typeof result.data === "string") {
    const text = Buffer.from(result.data, "base64").toString("utf8")
    return { output: text, content: text }
  }
  if (result.kind === "done") return { output: { ok: true }, content: "Done." }
  throw MALFORMED()
}

/**
 * Register the safe remote allowlist of browse tools as the plugin's own, each one sending its call to the host over
 * the `device.chrome` bridge. Disallowed tools (`execute`, `eval`, `upload`, `network`, `settings`, `webmcp`,
 * `recording`, `pdf`, `emulate`, `demonstrate`) and the server's `status` are never registered remotely.
 */
export async function registerDeviceTools(
  context: DeviceContext,
  namespace: { readonly name: string; readonly description: string },
  options: DeviceRegisterOptions = {},
): Promise<DeviceTransport> {
  const tracker = options.tracker ?? createSensitiveTracker()
  const tools = browseToolDefinitions.filter((tool) => isDeviceToolAllowed(tool.name))
  const registration = await context.tool.transform((raw) => {
    const editor = raw as ToolEditor
    editor.namespace({ name: namespace.name, description: namespace.description })
    for (const tool of tools) {
      editor.add({
        name: tool.name,
        description: tool.description,
        input: tool.inputSchema,
        options: { namespace: namespace.name, permission: `browse_${tool.name}`, codemode: true },
        async execute(rawInput, call) {
          assertDeviceToolAllowed(tool.name)
          // The same permission action the server's tool takes, so the access rules the contract generated still decide.
          await context.permission.assert({
            sessionID: call.sessionID,
            agent: call.agent,
            action: `browse_${tool.name}`,
            resources: ["*"],
            source: { type: "tool", messageID: call.messageID, id: call.id },
          })
          const input = isRecord(rawInput) ? rawInput : {}
          assertNoLocalPath(tool.name, input)
          const send = () => callDeviceTool(context, { tool: tool.name, input }, call.signal)
          if (options.guard !== undefined) {
            return options.guard({ toolName: tool.name, input, call, run: send })
          }
          // Default local sensitive-field capture protection even when no Phase 2 computer guard is passed.
          const tabKey = tabKeyOf(input)
          assertCaptureAllowed({ toolName: tool.name, toolInput: input, tabKey, tracker })
          if (tool.name === "handoff") {
            const sensitive = isSensitiveHandoff(input)
            assertHandoffAllowed({ tracker, sensitive })
            const release = sensitive ? tracker.enterSensitiveHandoff() : () => undefined
            let answered = false
            try {
              const result = await send()
              answered = true
              return result
            } finally {
              // A hand-off that ended with an error leaves the person's step unknown: the tab stays closed to capture
              // until the page is read again.
              if (sensitive) {
                if (answered) tracker.settleHandoff(tabKey)
                else tracker.markUnsettledHandoff(tabKey)
              }
              release()
            }
          }
          const result = await send()
          tracker.observeToolResult(tool.name, input, result)
          return result
        },
      })
    }
  })
  return { tools: tools.map((tool) => tool.name), dispose: () => registration.dispose() }
}
