// Screen control coordination and sensitive-field guardrails for browser tools.
//
// When a host publishes a screen coordinator (`/v1/screens`, configured by `options.screenUrl` or
// `METAL_SCREEN_URL`), an agent's browser work coordinates with the person watching or taking over that screen: a tool
// waits while a person holds the screen, and a capture tool fails closed while a sensitive hand-off is open, while the
// person holds the screen, or when the screen state cannot be read. `handoff` goes to the coordinator's own route and
// settles on its wait.
//
// In standalone stock OpenCode there is no coordinator, so every screen request here is a graceful no-op: no request is
// made and no local tool is wrapped. The sensitive-field check still applies wherever a tracker saw password,
// one-time-code or payment fields, or a recording this plugin saw start is running.
//
// The field check is a best effort over the snapshot's role and name, which carry no `type` or `autocomplete`, so the
// label patterns in `sensitive.ts` are what matches in practice. The hand-off rules do not depend on the page.
import { browseError } from "../constants.js"
import { assertDeviceToolCall } from "./device.js"
import { openHandoffOf, type ScreenClient, type ScreenHolder, type ScreenHandoffOutcome, type ScreenState, type ScreenSummary } from "./screens.js"
import {
  assertCaptureAllowed,
  assertHandoffAllowed,
  isCaptureCall,
  isSensitiveHandoff,
  tabKeyOf,
  type SensitiveTracker,
} from "./sensitive.js"

/** Result returned when a screen hand-off settles, in the coordinator's own three words. */
interface ScreenHandoffResult {
  readonly outcome: ScreenHandoffOutcome
  readonly handoffId?: string
}

/** What one permission assertion names: the session, its agent, the action and the tool call it is for. */
interface PermissionAssertion {
  readonly sessionID: string
  readonly agent?: string
  readonly action: string
  readonly resources: readonly string[]
  readonly source?: { readonly type: "tool"; readonly messageID: string; readonly id: string }
}

/** What every screen call needs: the coordinator this setup resolved, or undefined in standalone OpenCode. */
interface ScreenContext {
  /** The coordinator this setup resolved, or undefined in standalone OpenCode. */
  readonly screens?: ScreenClient | undefined
}

/** Minimal tool-transform context for wrapping local or client-mcp browser tools when a coordinator is configured. */
export interface ScreenGuardContext extends ScreenContext {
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

/** What the state a tool read means for a capture: the subset `assertCaptureAllowed` guards. */
const captureState = (state: ScreenState) => ({ handoff: state.handoff === null ? null : { sensitive: state.handoff.sensitive }, sensitiveFields: state.sensitiveFields })

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value)

/** True when a screen coordinator is configured: the only thing that turns coordination on. */
export function screenDeclared(context: ScreenContext): context is ScreenContext & { readonly screens: ScreenClient } {
  return context.screens !== undefined
}

/**
 * Reads the screen's current control holder and hand-off state from the coordinator.
 * Returns `undefined` when no coordinator is configured (graceful no-op).
 */
export async function readScreenState(
  context: ScreenContext,
  options: { readonly screen?: string; readonly signal?: AbortSignal } = {},
): Promise<ScreenState | undefined> {
  if (context.screens === undefined) return undefined
  const signal = options.signal ?? new AbortController().signal
  const summary = await context.screens.read(options.screen, signal)
  return {
    id: summary.id,
    holder: summary.holder,
    ...(summary.size === undefined ? {} : { size: summary.size }),
    handoff: openHandoffOf(summary),
    sensitiveFields: [],
  }
}

/**
 * Waits until a person no longer holds control of the screen. Parks with no short deadline (only bounded by abort and
 * the coordinator's own wait). No-op when no coordinator is configured.
 */
export async function waitForScreenControl(
  context: ScreenContext,
  options: { readonly screen?: string; readonly signal?: AbortSignal; readonly timeoutMs?: number } = {},
): Promise<void> {
  if (context.screens === undefined) return
  const signal = options.signal ?? new AbortController().signal
  const holder: ScreenHolder = (await context.screens.waitForControl(options.screen, signal, options.timeoutMs)).holder
  if (holder === "person") throw browseError("CONTROL_HELD_BY_PERSON", "A person still holds control of the screen.", "Wait for the person to hand control back, then retry.")
}

/**
 * Requests a human-in-the-loop screen hand-off through the coordinator (`POST /v1/screens/{id}/handoff`, then its
 * wait). Parks until the person completes, declines or cancels, or the turn stops.
 * Returns `undefined` when no coordinator is configured.
 */
export async function requestScreenHandoff(
  context: ScreenContext,
  input: { readonly screen?: string; readonly sessionId: string; readonly reason: string; readonly sensitive: boolean; readonly signal?: AbortSignal },
): Promise<ScreenHandoffResult | undefined> {
  if (context.screens === undefined) return undefined
  const signal = input.signal ?? new AbortController().signal
  return context.screens.handoff({
    ...(input.screen === undefined ? {} : { screenId: input.screen }),
    sessionId: input.sessionId,
    reason: input.reason,
    sensitive: input.sensitive,
    signal,
  })
}

/** What the agent is told of a hand-off's end, one sentence for each outcome. */
const HANDOFF_SUMMARY: Readonly<Record<ScreenHandoffOutcome, string>> = {
  completed: "The person completed the hand-off and returned control of the screen.",
  declined: "The person declined the hand-off request.",
  cancelled: "The hand-off request was cancelled.",
}

interface GuardToolOptions<TResult> {
  readonly context: ScreenContext
  readonly toolName: string
  readonly input: unknown
  readonly call: ToolCallContext
  readonly tracker: SensitiveTracker
  readonly run: () => Promise<TResult>
  /** When true, enforces the 13-tool safe remote allowlist and no-local-path contract before running. */
  readonly deviceMode?: boolean
  /**
   * When the tool is `handoff` and a coordinator is configured, the hand-off goes to the coordinator and `run` is not
   * called. `run` is where the server's tool asserts its permission, so `authorize` must assert that permission in its
   * place: it is called first, and a hand-off it refuses files nothing with the coordinator.
   */
  readonly delegateHandoff?: { readonly authorize: () => Promise<void> }
  readonly screen?: string
  readonly pageText?: string
}

/**
 * Coordinates one browser tool call with the screen coordinator and sensitive-field capture guardrails.
 * Graceful no-op for screen control when no coordinator is configured; still enforces sensitive capture checks.
 */
export async function guardToolCall<TResult>(options: GuardToolOptions<TResult>): Promise<TResult> {
  const { context, toolName, input, call, tracker, run, screen, pageText, deviceMode } = options
  if (deviceMode === true) {
    assertDeviceToolCall(toolName, isRecord(input) ? input : {})
  }
  const tabKey = tabKeyOf(input)
  const hasScreens = screenDeclared(context)
  const isCapture = isCaptureCall(toolName, input)
  const check = { toolName, toolInput: input, tabKey, tracker, ...(pageText === undefined ? {} : { pageText }) }

  // Fast fail-closed check against local tracker and any supplied page text before contacting the coordinator.
  if (isCapture) assertCaptureAllowed(check)

  if (toolName === "handoff") {
    const raw = isRecord(input) ? input : {}
    const reason = typeof raw.reason === "string" && raw.reason.trim() !== "" ? raw.reason.trim() : typeof raw.message === "string" && raw.message.trim() !== "" ? raw.message.trim() : "A step needs your attention."
    const sensitive = isSensitiveHandoff(raw)
    assertHandoffAllowed({ tracker, sensitive })
    const delegate = hasScreens ? options.delegateHandoff : undefined
    // The rules decide before anything is marked or filed: a hand-off the person's rules refuse never reaches the host.
    if (delegate !== undefined) await delegate.authorize()
    const release = sensitive ? tracker.enterSensitiveHandoff() : () => undefined
    let answered = false
    try {
      const settled =
        delegate === undefined
          ? undefined
          : await requestScreenHandoff(context, {
              ...(screen === undefined ? {} : { screen }),
              sessionId: call.sessionID,
              reason,
              sensitive,
              signal: call.signal,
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

  let resolvedScreen = screen
  if (hasScreens) {
    interface ObservedScreen {
      readonly id: string
      readonly holder: ScreenHolder
      readonly handoff: { readonly id?: string; readonly reason?: string; readonly sensitive: boolean } | null
    }

    const inspect = async (): Promise<{
      readonly targetId: string
      readonly target: ScreenState
      readonly all: readonly ObservedScreen[]
    }> => {
      const listed: readonly ScreenSummary[] | undefined = await context.screens.list(call.signal)
      const targetId = screen ?? context.screens.resolveFrom(listed)
      const target = await readScreenState(context, { screen: targetId, signal: call.signal })
      if (target === undefined) {
        throw browseError("SCREEN_UNAVAILABLE", "The screen coordinator did not return a screen state.", "Check that the host's screen coordinator is running and retry.")
      }
      const actualId = target.id ?? targetId
      const peers: readonly ObservedScreen[] = (listed ?? [])
        .filter((entry) => entry.id !== actualId)
        .map((entry) => ({ id: entry.id, holder: entry.holder, handoff: openHandoffOf(entry) }))
      return {
        targetId: actualId,
        target,
        all: [{ id: actualId, holder: target.holder, handoff: target.handoff }, ...peers],
      }
    }

    const assertSnapshotCapture = (snapshot: { readonly target: ScreenState; readonly all: readonly ObservedScreen[] }) => {
      const sensitiveBlocker = snapshot.all.find((entry) => entry.handoff?.sensitive === true)
      const personBlocker = snapshot.all.find((entry) => entry.holder === "person")
      const effectiveHandoff = sensitiveBlocker !== undefined ? sensitiveBlocker.handoff : snapshot.target.handoff
      assertCaptureAllowed({
        ...check,
        state: captureState({
          holder: snapshot.target.holder,
          handoff: effectiveHandoff,
          sensitiveFields: snapshot.target.sensitiveFields,
        }),
        holder: personBlocker?.holder ?? snapshot.target.holder,
      })
    }

    let snapshot: Awaited<ReturnType<typeof inspect>>
    try {
      snapshot = await inspect()
    } catch (error) {
      if (isCapture) assertCaptureAllowed({ ...check, stateUnavailable: true })
      throw error
    }
    resolvedScreen = snapshot.targetId

    if (isCapture) assertSnapshotCapture(snapshot)

    // A person holding any screen on the host, or an active sensitive hand-off on any screen, parks the tool until
    // the coordinator says the person handed back: the person always pre-empts an agent. A peer screen held by an
    // agent (for example, `computer-plugin` holding `default` while browse holds `cdp`) does not block and causes
    // zero lease contention.
    const waited = new Set<string>()
    let blocker = snapshot.all.find((entry) => entry.holder === "person") ?? snapshot.all.find((entry) => entry.handoff?.sensitive === true)
    while (blocker !== undefined && !waited.has(blocker.id)) {
      waited.add(blocker.id)
      await waitForScreenControl(context, {
        screen: blocker.id,
        signal: call.signal,
      })
      try {
        snapshot = await inspect()
      } catch (error) {
        if (isCapture) assertCaptureAllowed({ ...check, stateUnavailable: true })
        throw error
      }
      if (isCapture) assertSnapshotCapture(snapshot)
      blocker = snapshot.all.find((entry) => entry.holder === "person") ?? snapshot.all.find((entry) => entry.handoff?.sensitive === true)
    }

    const finalPerson = snapshot.all.find((entry) => entry.holder === "person")
    if (finalPerson !== undefined) {
      throw browseError("CONTROL_HELD_BY_PERSON", "A person still holds control of the screen.", "Wait for the person to hand control back, then retry.")
    }
    const finalSensitive = snapshot.all.find((entry) => entry.handoff?.sensitive === true)
    if (finalSensitive !== undefined) {
      throw browseError("SENSITIVE_HANDOFF_ACTIVE", "A sensitive hand-off is active on the screen, so the agent did not take control.", "Wait for the person to finish the sensitive step and hand back, then retry.")
    }
  }

  // Take the agent's control lease around the tool, so the coordinator holds one screen for one caller and a person's
  // claim always pre-empts it. A capture takes no lease: its own rules above decide, and a lease it lost between the
  // state read and the capture would refuse with the wrong code. The lease is released at once, so a person can take
  // over between calls.
  const lease = hasScreens && !isCapture ? await claimLease(context, call, resolvedScreen) : undefined
  let result: TResult
  try {
    result = await run()
  } catch (error) {
    tracker.observeToolError(toolName, input, error)
    throw error
  } finally {
    if (lease !== undefined) await lease().catch(() => undefined)
  }
  tracker.observeToolResult(toolName, input, result)
  return result
}

/**
 * Claims the agent's lease for one tool call, and returns its release. A person holding the screen or an open sensitive
 * hand-off is the coordinator's own `409`, and each becomes its own fail-closed code.
 */
async function claimLease(context: ScreenContext, call: ToolCallContext, screen: string | undefined): Promise<() => Promise<void>> {
  if (context.screens === undefined) return async () => undefined
  await context.screens.claim(screen, call.sessionID, call.signal)
  return () => context.screens === undefined ? Promise.resolve() : context.screens.release(screen, call.sessionID, call.signal)
}

const SKIP_WRAP = new Set(["status", "report"])

/**
 * Wraps browser tools in `namespace` with screen control and capture guardrails.
 * Called ONLY when a coordinator is configured; a standalone host registers nothing and runs unmodified.
 */
export async function installScreenGuard(
  context: ScreenGuardContext,
  namespace: string,
  tracker: SensitiveTracker,
  options: { readonly screen?: string; readonly deviceMode?: boolean } = {},
): Promise<{ dispose(): Promise<void> }> {
  if (!screenDeclared(context)) {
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
            ...(options.deviceMode === undefined ? {} : { deviceMode: options.deviceMode }),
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
            run: () => original(input, call),
          })
      })
    }
  })
  return { dispose: () => registration.dispose() }
}
