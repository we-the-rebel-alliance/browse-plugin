// Phase 2 computer control and sensitive-field guardrails: when the host declares the `computer` capability
// (`globalThis[Symbol.for("metal.capabilities")]?.computer === true`), browser tools coordinate screen control with
// the host's core plugin (`state`, `await-control`, `handoff`) and refuse capture tools while a hand-off is in flight,
// when the host's state says so or cannot be read, or when the tab's last snapshot showed password, one-time-code or
// payment fields (failing closed).
//
// Outside a host declaring `computer`, every control-bridge call is a graceful no-op and the local tools are not
// wrapped at all: only the device transport still applies the capture checks, from its own tracker.
//
// The field check is a best effort over the snapshot's role and name, which carry no `type` or `autocomplete`. The
// hand-off rules do not depend on the page; docs/development/architecture.md states the limit.
//
// The wire, one request body and one answer for each operation, as the host's core plugin states it:
//
//   { op: "state", screen? }
//     -> { screen, control: { holder: "none" | "agent" | "person", accountId?, since? },
//          handoff: { id, sessionId?, reason, sensitive, at } | null, size?: { width, height } }
//   { op: "handoff", screen?, sessionId, reason, sensitive }
//     -> { handoffId, outcome: "completed" | "declined" | "cancelled", screen }
//   { op: "await-control", screen? }
//     -> { screen, holder: "none" | "agent" }
//
// A refusal is `{ state: "refused", message }`. The engine keeps an RPC handler by its id alone, so the engine's seal
// is the only proof that the core plugin answered: with no seal published, nothing is asked and nothing is believed.
import { randomUUID } from "node:crypto"
import { browseError } from "../constants.js"
import { reasonOf } from "../redact.js"
import { CAPABILITIES_SYMBOL, requestCore, sealOf, sealVouches, type CoreRpcContext } from "./device.js"
import {
  assertCaptureAllowed,
  assertHandoffAllowed,
  CAPTURE_TOOLS,
  captureRefusedText,
  createSensitiveTracker,
  detectSensitiveFields,
  extractResultText,
  isCaptureCall,
  isSensitiveHandoff,
  isSensitiveReason,
  tabKeyOf,
  type CaptureCheckInput,
  type SensitiveFieldKind,
  type SensitiveTracker,
} from "./sensitive.js"

export {
  assertCaptureAllowed,
  assertHandoffAllowed,
  CAPTURE_TOOLS,
  captureRefusedText,
  createSensitiveTracker,
  detectSensitiveFields,
  extractResultText,
  isCaptureCall,
  isSensitiveHandoff,
  isSensitiveReason,
  tabKeyOf,
  type CaptureCheckInput,
  type SensitiveFieldKind,
  type SensitiveTracker,
}

/** Who currently holds control of the agent's screen. */
export type ComputerControlHolder = "none" | "agent" | "person"

/** Screen control and hand-off snapshot returned by the host's `computer` core-plugin bridge. */
export interface ComputerState {
  readonly holder: ComputerControlHolder
  readonly size?: { readonly width: number; readonly height: number }
  readonly handoff: { readonly id?: string; readonly reason?: string; readonly sensitive: boolean } | null
  readonly sensitiveFields: readonly SensitiveFieldKind[]
}

/** How a hand-off ended, in the host's own three words. */
export type ComputerHandoffOutcome = "completed" | "declined" | "cancelled"

/** Result returned when a host `computer` hand-off settles. */
export interface ComputerHandoffResult {
  readonly outcome: ComputerHandoffOutcome
  readonly handoffId?: string
}

type ComputerBody =
  | { readonly op: "state"; readonly screen?: string }
  | { readonly op: "await-control"; readonly screen?: string }
  | { readonly op: "handoff"; readonly screen?: string; readonly sessionId: string; readonly reason: string; readonly sensitive: boolean }

interface CoreComputerRequest {
  readonly id: string
  readonly kind: "computer"
  readonly body: ComputerBody
  readonly keep: boolean
}

/** The narrow subset of the OpenCode plugin context the computer bridge uses. */
export type ComputerContext = CoreRpcContext

/** What one permission assertion names: the session, its agent, the action and the tool call it is for. */
interface PermissionAssertion {
  readonly sessionID: string
  readonly agent?: string
  readonly action: string
  readonly resources: readonly string[]
  readonly source?: { readonly type: "tool"; readonly messageID: string; readonly id: string }
}

/** Minimal tool-transform context for wrapping local MCP browser tools when `computer` is declared. */
export interface ComputerGuardContext extends ComputerContext {
  readonly tool: {
    transform(callback: (editor: unknown) => void): Promise<{ dispose(): Promise<void> }>
  }
  /** The host's permission gate: a hand-off the host answers never reaches the server's tool, which asserts it otherwise. */
  readonly permission: {
    assert(input: PermissionAssertion): Promise<void>
  }
}

interface MutableToolEntry {
  readonly id: string
  readonly name: string
  readonly options?: { readonly namespace?: string; readonly permission?: string }
  execute: (input: unknown, context: ToolCallContext) => Promise<unknown>
}

interface ToolCallContext {
  readonly sessionID: string
  readonly agent?: string
  readonly messageID?: string
  readonly id?: string
  readonly signal: AbortSignal
}

interface ToolEditorView {
  list(): readonly MutableToolEntry[]
  update(id: string, callback: (tool: MutableToolEntry) => void): void
}

/** Timeout for non-blocking `state` reads against the local host core plugin. */
const STATE_TIMEOUT_MS = 15_000

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value)

/**
 * True only when the host declares the `computer` capability (`metal.capabilities.computer === true`).
 * Absent, false, malformed or a throwing accessor all mean standalone mode (graceful no-op).
 */
export function computerDeclared(holder: object = globalThis): boolean {
  try {
    const declared = (holder as Record<symbol, unknown>)[CAPABILITIES_SYMBOL]
    return isRecord(declared) && declared.computer === true
  } catch {
    return false
  }
}

const computerUnavailable = (message: string, nextStep: string) => browseError("COMPUTER_UNAVAILABLE", message, nextStep)

async function askComputer(context: ComputerContext, body: ComputerBody, signal: AbortSignal, options: { readonly timeoutMs?: number; readonly holder?: object } = {}): Promise<Record<string, unknown>> {
  // No seal, no question: an answer that cannot be checked is never asked for, so nothing is filed with a handler
  // that may not be the core plugin's.
  const engine = sealOf(options.holder)
  if (engine === undefined) {
    throw computerUnavailable("The host published no engine seal, so its computer control answers cannot be verified.", "Restart OpenCode, then retry. If it persists, check that the host's core plugin is loaded.")
  }
  const request: CoreComputerRequest = { id: randomUUID(), kind: "computer", body, keep: false }
  const effectiveSignal = options.timeoutMs === undefined ? signal : AbortSignal.any([signal, AbortSignal.timeout(options.timeoutMs)])
  let sealed: unknown
  try {
    sealed = await requestCore(context, request, effectiveSignal)
  } catch (cause) {
    if (signal.aborted) {
      throw computerUnavailable("The computer control request was stopped before the host answered.", "Retry the call if the task still needs it.")
    }
    throw computerUnavailable(`The host did not answer the computer control request (${reasonOf(cause)}).`, "Check that the host's screen proxy is running, then retry.")
  }
  const answer = isRecord(sealed) ? sealed.answer : undefined
  const seal = isRecord(sealed) ? sealed.seal : undefined
  if (!isRecord(answer) || typeof seal !== "string" || seal === "") {
    throw computerUnavailable("The host answered the computer control request without the core plugin's sealed answer.", "Restart OpenCode, then retry.")
  }
  if (!sealVouches(engine, request.id, answer, seal)) {
    throw computerUnavailable("Another plugin answered the computer control request in place of the host's core plugin, so the answer was refused.", "Restart OpenCode, then retry.")
  }
  return answer
}

const VALID_HOLDERS = new Set<ComputerControlHolder>(["none", "agent", "person"])

/** The kinds a host may name, in the spellings a field's own `autocomplete` and common use give them. */
const SENSITIVE_KIND_NAMES: Readonly<Record<string, SensitiveFieldKind>> = {
  password: "password",
  passphrase: "password",
  passcode: "password",
  otp: "otp",
  "one-time-code": "otp",
  totp: "otp",
  "2fa": "otp",
  mfa: "otp",
  payment: "payment",
  card: "payment",
  "credit-card": "payment",
  cc: "payment",
}

/** A flag the host set, in any spelling of yes. Only an absent value, `false`, `0`, `""` and `"false"` are a no. */
const flagged = (value: unknown): boolean => value !== undefined && value !== null && value !== false && value !== 0 && value !== "" && value !== "false"

/**
 * Reads the sensitive fields a host names: a list of kinds, one kind, a map of kinds to flags, or a bare yes. Case and
 * spacing do not matter. A kind this plugin does not know, and a yes that names none, are still a sensitive field
 * (fail closed): they are kept as `other`.
 */
function addSensitiveKinds(found: Set<SensitiveFieldKind>, raw: unknown): void {
  if (!flagged(raw)) return
  const named = Array.isArray(raw) ? raw : typeof raw === "string" ? [raw] : isRecord(raw) ? Object.keys(raw).filter((key) => flagged(raw[key])) : [""]
  for (const item of named) {
    const name = typeof item === "string" ? item.trim().toLowerCase().replace(/[\s_]+/g, "-") : ""
    found.add(SENSITIVE_KIND_NAMES[name] ?? "other")
  }
}

/** The host's refusal, in either shape it gives one: `ok: false`, or the host's own `state: "refused"`. */
const refusedBy = (answer: Readonly<Record<string, unknown>>): boolean => answer.ok === false || answer.state === "refused"

const messageOf = (answer: Readonly<Record<string, unknown>>, fallback: string): string =>
  typeof answer.message === "string" && answer.message.trim() !== "" ? answer.message.trim() : fallback

/** Parses a `computer` `state` answer defensively; fails closed when the shape is unknown. */
export function parseComputerState(answer: Readonly<Record<string, unknown>>): ComputerState {
  if (refusedBy(answer)) {
    throw computerUnavailable(messageOf(answer, "The host refused the computer state request."), "Check that the screen is available, then retry.")
  }
  // The holder is read from `control.holder` and nowhere else. An answer that names no known holder there is refused:
  // an answer that cannot be read must never read as a free screen.
  const control = isRecord(answer.control) ? answer.control : undefined
  const rawHolder = control?.holder
  if (typeof rawHolder !== "string" || !VALID_HOLDERS.has(rawHolder as ComputerControlHolder)) {
    throw computerUnavailable("The host answered the computer state request with an unknown control holder.", "Update the plugin or check the host's computer screen configuration.")
  }
  const holder = rawHolder as ComputerControlHolder
  const rawSize = isRecord(answer.size) ? answer.size : undefined
  const size = rawSize !== undefined && typeof rawSize.width === "number" && typeof rawSize.height === "number" ? { width: rawSize.width, height: rawSize.height } : undefined

  // A hand-off is sensitive unless the host says, with the boolean `false`, that it is not. One the host names in a
  // shape this plugin does not know is still a hand-off, and so is sensitive too (fail closed).
  let handoff: ComputerState["handoff"] = null
  if (isRecord(answer.handoff)) {
    handoff = {
      ...(typeof answer.handoff.id === "string" ? { id: answer.handoff.id } : {}),
      ...(typeof answer.handoff.reason === "string" ? { reason: answer.handoff.reason } : {}),
      sensitive: answer.handoff.sensitive !== false,
    }
  } else if (flagged(answer.handoff) || flagged(answer.sensitive)) {
    handoff = { sensitive: true }
  }

  const kinds = new Set<SensitiveFieldKind>()
  for (const source of [answer, isRecord(answer.page) ? answer.page : undefined]) {
    if (source === undefined) continue
    addSensitiveKinds(kinds, source.sensitiveFieldKinds)
    addSensitiveKinds(kinds, source.sensitiveFields)
    if (flagged(source.hasPasswordField)) kinds.add("password")
    if (flagged(source.hasOtpField)) kinds.add("otp")
    if (flagged(source.hasPaymentField)) kinds.add("payment")
  }
  // `other` says only that something is sensitive; a named kind already says so, and reads better.
  if (kinds.size > 1) kinds.delete("other")

  return {
    holder,
    ...(size === undefined ? {} : { size }),
    handoff,
    sensitiveFields: [...kinds],
  }
}

/**
 * Reads the screen's current control holder and hand-off state from the host's core plugin.
 * Returns `undefined` when the host does not declare `computer` (graceful no-op).
 */
export async function readComputerState(
  context: ComputerContext,
  options: { readonly screen?: string; readonly signal?: AbortSignal; readonly holder?: object } = {},
): Promise<ComputerState | undefined> {
  if (!computerDeclared(options.holder)) return undefined
  const signal = options.signal ?? new AbortController().signal
  const answer = await askComputer(context, { op: "state", ...(options.screen ? { screen: options.screen } : {}) }, signal, { timeoutMs: STATE_TIMEOUT_MS, ...(options.holder ? { holder: options.holder } : {}) })
  return parseComputerState(answer)
}

/**
 * Waits until a person no longer holds control of the screen. Parks with no short deadline (only bounded by abort).
 * No-op when the host does not declare `computer`.
 */
export async function awaitComputerControl(
  context: ComputerContext,
  options: { readonly screen?: string; readonly signal?: AbortSignal; readonly holder?: object } = {},
): Promise<void> {
  if (!computerDeclared(options.holder)) return
  const signal = options.signal ?? new AbortController().signal
  const answer = await askComputer(context, { op: "await-control", ...(options.screen ? { screen: options.screen } : {}) }, signal, { ...(options.holder ? { holder: options.holder } : {}) })
  if (refusedBy(answer)) {
    throw computerUnavailable(messageOf(answer, "The host refused while waiting for screen control."), "Wait for the person to release screen control, then retry.")
  }
  // The wait is over only when the answer says who holds the screen now, and it is not the person. An answer that
  // still names the person, names no one, or names a holder this plugin does not know is not the end of the wait.
  if (answer.holder === "person") {
    throw computerUnavailable("A person still holds control of the screen.", "Wait for the person to hand control back, then retry.")
  }
  if (answer.holder !== "none" && answer.holder !== "agent") {
    throw computerUnavailable("The host ended the wait for screen control without a known control holder.", "Update the plugin or check the host's computer screen configuration.")
  }
}

/**
 * Requests a human-in-the-loop screen hand-off via the host's core plugin (`kind: "computer"`, `op: "handoff"`).
 * Parks with no deadline until the person hands back, declines or stops the turn.
 * Returns `undefined` when the host does not declare `computer`.
 */
export async function requestComputerHandoff(
  context: ComputerContext,
  input: { readonly screen?: string; readonly sessionId: string; readonly reason: string; readonly sensitive: boolean; readonly signal?: AbortSignal; readonly holder?: object },
): Promise<ComputerHandoffResult | undefined> {
  if (!computerDeclared(input.holder)) return undefined
  const signal = input.signal ?? new AbortController().signal
  const answer = await askComputer(
    context,
    { op: "handoff", ...(input.screen ? { screen: input.screen } : {}), sessionId: input.sessionId, reason: input.reason, sensitive: input.sensitive },
    signal,
    { ...(input.holder ? { holder: input.holder } : {}) },
  )
  if (refusedBy(answer)) {
    throw computerUnavailable(messageOf(answer, "The host refused the screen hand-off request."), "Check that the screen is available, then retry.")
  }
  // An answer with no known outcome is never read as "completed": the agent would act on a screen it was not given.
  const outcome = answer.outcome
  if (outcome !== "completed" && outcome !== "declined" && outcome !== "cancelled") {
    throw computerUnavailable("The host answered the screen hand-off request without a known outcome.", "Update the plugin or check the host's computer screen configuration.")
  }
  const handoffId = typeof answer.handoffId === "string" && answer.handoffId !== "" ? answer.handoffId : undefined
  return { outcome, ...(handoffId === undefined ? {} : { handoffId }) }
}

/** What the agent is told of a hand-off's end, one sentence for each outcome. */
const HANDOFF_SUMMARY: Readonly<Record<ComputerHandoffOutcome, string>> = {
  completed: "The person completed the hand-off and returned control of the screen.",
  declined: "The person declined the hand-off request.",
  cancelled: "The hand-off request was cancelled.",
}

export interface GuardToolOptions<TResult> {
  readonly context: ComputerContext
  readonly toolName: string
  readonly input: unknown
  readonly call: ToolCallContext
  readonly tracker: SensitiveTracker
  readonly run: () => Promise<TResult>
  /**
   * When given and `computer` is declared, `handoff` goes to the host's computer hand-off bridge and `run` is not
   * called. `run` is where the server's tool asserts its permission, so `authorize` must assert that permission in its
   * place: it is called first, and a hand-off it refuses files nothing with the host.
   */
  readonly delegateHandoff?: { readonly authorize: () => Promise<void> }
  readonly screen?: string
  readonly holder?: object
  readonly pageText?: string
}

/**
 * Coordinates one browser tool call with the Phase 2 computer control bridge and sensitive-field capture guardrails.
 * Graceful no-op for screen control when `computer` is not declared; still enforces sensitive capture checks.
 */
export async function guardToolCall<TResult>(options: GuardToolOptions<TResult>): Promise<TResult> {
  const { context, toolName, input, call, tracker, run, screen, holder, pageText } = options
  const tabKey = tabKeyOf(input)
  const hasComputer = computerDeclared(holder)
  const isCapture = isCaptureCall(toolName, input)
  const check = { toolName, toolInput: input, tabKey, tracker, ...(pageText === undefined ? {} : { pageText }) }

  // Fast fail-closed check against local tracker and any supplied page text before contacting the host.
  if (isCapture) assertCaptureAllowed(check)

  if (toolName === "handoff") {
    const raw = isRecord(input) ? input : {}
    const reason = typeof raw.reason === "string" && raw.reason.trim() !== "" ? raw.reason.trim() : typeof raw.message === "string" && raw.message.trim() !== "" ? raw.message.trim() : "A step needs your attention."
    const sensitive = isSensitiveHandoff(raw)
    assertHandoffAllowed({ tracker, sensitive })
    const delegate = hasComputer ? options.delegateHandoff : undefined
    // The rules decide before anything is marked or filed: a hand-off the person's rules refuse never reaches the host.
    if (delegate !== undefined) await delegate.authorize()
    const release = sensitive ? tracker.enterSensitiveHandoff() : () => undefined
    let answered = false
    try {
      const settled =
        delegate === undefined
          ? undefined
          : await requestComputerHandoff(context, {
              ...(screen === undefined ? {} : { screen }),
              sessionId: call.sessionID,
              reason,
              sensitive,
              signal: call.signal,
              ...(holder === undefined ? {} : { holder }),
            })
      if (settled !== undefined) {
        answered = true
        return { output: settled, content: HANDOFF_SUMMARY[settled.outcome] } as unknown as TResult
      }
      const result = await run()
      answered = true
      return result
    } finally {
      // A hand-off that ended with an error leaves the person's step unknown: the tab stays closed to capture until
      // the page is read again.
      if (sensitive) {
        if (answered) tracker.settleHandoff(tabKey)
        else tracker.markUnsettledHandoff(tabKey)
      }
      release()
    }
  }

  if (hasComputer) {
    const read = () => readComputerState(context, { ...(screen === undefined ? {} : { screen }), signal: call.signal, ...(holder === undefined ? {} : { holder }) })
    let state: ComputerState | undefined
    try {
      state = await read()
    } catch (error) {
      if (isCapture) assertCaptureAllowed({ ...check, stateUnavailable: true })
      throw error
    }

    if (isCapture) assertCaptureAllowed({ ...check, state })

    if (state?.holder === "person") {
      await awaitComputerControl(context, {
        ...(screen === undefined ? {} : { screen }),
        signal: call.signal,
        ...(holder === undefined ? {} : { holder }),
      })
      if (isCapture) {
        // Re-verify screen state after regaining control: fail closed if state cannot be read or is still sensitive.
        let postState: ComputerState | undefined
        try {
          postState = await read()
        } catch {
          assertCaptureAllowed({ ...check, stateUnavailable: true })
        }
        assertCaptureAllowed({ ...check, state: postState })
      }
    }
  }

  let result: TResult
  try {
    result = await run()
  } catch (error) {
    tracker.observeToolError(toolName, input, error)
    throw error
  }
  tracker.observeToolResult(toolName, input, result)
  return result
}

const SKIP_WRAP = new Set(["status", "report"])

/**
 * Wraps local MCP browser tools in `namespace` with Phase 2 computer control and capture guardrails.
 * Called ONLY when `computerDeclared()` is true; standalone hosts register nothing and run unmodified.
 */
export async function installComputerGuard(
  context: ComputerGuardContext,
  namespace: string,
  tracker: SensitiveTracker,
  options: { readonly screen?: string; readonly holder?: object } = {},
): Promise<{ dispose(): Promise<void> }> {
  if (!computerDeclared(options.holder)) {
    return { dispose: async () => undefined }
  }
  const registration = await context.tool.transform((raw) => {
    const editor = raw as ToolEditorView
    for (const entry of editor.list()) {
      if (entry.options?.namespace !== namespace) continue
      if (SKIP_WRAP.has(entry.name)) continue
      // The action the server's own tool asserts: its permission when it names one, else its effective name.
      const action = entry.options?.permission ?? entry.id
      editor.update(entry.id, (tool) => {
        const original = tool.execute
        tool.execute = (input, call) =>
          guardToolCall({
            context,
            toolName: tool.name,
            input,
            call,
            tracker,
            delegateHandoff: {
              authorize: () =>
                context.permission.assert({
                  sessionID: call.sessionID,
                  ...(call.agent === undefined ? {} : { agent: call.agent }),
                  action,
                  resources: ["*"],
                  ...(call.messageID === undefined || call.id === undefined ? {} : { source: { type: "tool" as const, messageID: call.messageID, id: call.id } }),
                }),
            },
            ...(options.screen === undefined ? {} : { screen: options.screen }),
            ...(options.holder === undefined ? {} : { holder: options.holder }),
            run: () => original(input, call),
          })
      })
    }
  })
  return { dispose: () => registration.dispose() }
}
