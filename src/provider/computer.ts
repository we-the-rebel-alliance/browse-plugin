// Screen control coordination and sensitive-field guardrails for browser tools.
//
// When a host publishes a screen coordinator (`/v1/screens`, configured by `options.screenUrl` or
// `METAL_SCREEN_URL`), an agent's browser work coordinates with the person watching or taking over that screen: a tool
// waits while a person holds the screen, and a capture tool fails closed while a sensitive hand-off is open, while the
// person holds the screen, or when the screen state cannot be read. `handoff` goes to the coordinator's own route and
// settles on its wait.
//
// In standalone stock OpenCode there is no coordinator, so every screen coordination request here is a graceful no-op:
// no coordinator request is made. The guard is still installed and refuses unclassified tools with DIRECT_ROUTE_REFUSED.
// Ordinary browser actions follow the person's own OpenCode permission rules. The kit's shared MCP guard, driven by
// `classifyBrowseMcpCall` passed to `register`, forces one fresh question for uploads, exports (including `screenshot`
// with `path`), deletions, eval, non-list `webmcp` calls (with tool name, arguments and page URL), and the mutating
// calls of tabs and recording; an empty new tab, listing tabs, a screenshot without `path`, `webmcp` list and the
// passive calls of tabs and recording are reads; opening a tab with `url` is a write. The sensitive-field check still
// applies wherever a tracker saw password, one-time-code or payment fields, or a recording this plugin saw start is
// running.
//
// The field check is a best effort over the snapshot's role and name, which carry no `type` or `autocomplete`, so the
// label patterns in `sensitive.ts` are what matches in practice. The hand-off rules do not depend on the page.
import type { McpCallClassification } from "@we-the-rebel-alliance/plugin-contract/register"
import { browseError } from "../constants.js"
import { reasonOf, shortReason } from "../redact.js"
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
  readonly screenId: string
}

/** What one permission assertion names: the session, its agent, the action and the tool call it is for. */
interface PermissionAssertion {
  readonly sessionID: string
  readonly agent?: string
  readonly action: string
  readonly resources: readonly string[]
  readonly metadata?: Readonly<Record<string, unknown>>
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
  description?: string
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

/** True when a failed standalone hand-off invocation was stopped by the permission gate before anything was filed. */
function isPermissionRefusal(error: unknown): boolean {
  if (isRecord(error) && error.code === "PERMISSION_DENIED") return true
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : ""
  return /PERMISSION_DENIED\b|Permission denied:|needs approval|rejected the permission/i.test(message)
}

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
   * A forced permission question checked after screen-state checks and before a lease or the tool runs. Used for
   * uploads, exports, deletions and admin tools so every call asks with metadata.required true and no saved answer.
   */
  readonly authorize?: () => Promise<void>
  /**
   * When the tool is `handoff` and a coordinator is configured, the hand-off goes to the coordinator and `run` is not
   * called. `run` is where the server's tool asserts its permission, so `authorize` must assert that permission in its
   * place: it is called before anything is filed, and a hand-off it refuses files nothing with the coordinator.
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
  const screens = context.screens
  const hasScreens = screenDeclared(context)
  const isCapture = isCaptureCall(toolName, input)
  const check = { toolName, toolInput: input, tabKey, tracker, ...(pageText === undefined ? {} : { pageText }) }

  // Fast fail-closed check against local tracker and any supplied page text before contacting the coordinator.
  if (isCapture) assertCaptureAllowed(check)

  interface ObservedScreen {
    readonly id: string
    readonly holder: ScreenHolder
    readonly handoff: { readonly id?: string; readonly reason?: string; readonly sensitive: boolean } | null
  }

  const inspectScreens = async (): Promise<{
    readonly targetId: string
    readonly target: ScreenState
    readonly all: readonly ObservedScreen[]
  }> => {
    if (screens === undefined) {
      throw browseError("SCREEN_UNAVAILABLE", "The screen coordinator did not return a screen state.", "Check that the host's screen coordinator is running and retry.")
    }
    const listed: readonly ScreenSummary[] | undefined = await screens.list(call.signal)
    const targetId = screen ?? screens.resolveFrom(listed)
    const target = await readScreenState({ screens }, { screen: targetId, signal: call.signal })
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

  if (toolName === "handoff") {
    const raw = isRecord(input) ? input : {}
    const reason = typeof raw.reason === "string" && raw.reason.trim() !== "" ? raw.reason.trim() : typeof raw.message === "string" && raw.message.trim() !== "" ? raw.message.trim() : "A step needs your attention."
    const sensitive = isSensitiveHandoff(raw)
    assertHandoffAllowed({ tracker, sensitive })
    // A hand-off fails closed while a person holds any screen, a sensitive hand-off is active, or screen state cannot
    // be verified. Check this before the permission ask so a call that cannot proceed does not prompt unnecessarily.
    if (screens !== undefined) {
      let snapshot: Awaited<ReturnType<typeof inspectScreens>>
      try {
        snapshot = await inspectScreens()
      } catch (error) {
        throw browseError(
          "CAPTURE_REFUSED",
          `The hand-off is refused because the screen state could not be verified (failing closed; ${reasonOf(error)}).`,
          "Check that the host's screen coordinator is running and METAL_SCREEN_URL points at it, then retry.",
        )
      }
      const person = snapshot.all.find((entry) => entry.holder === "person")
      if (person !== undefined) {
        throw browseError(
          "CAPTURE_REFUSED",
          `The hand-off is refused while a person holds control of screen "${person.id}".`,
          "Wait until the person hands control back, then retry the hand-off.",
        )
      }
      const active = snapshot.all.find((entry) => entry.handoff?.sensitive === true)
      if (active !== undefined) {
        throw browseError(
          "CAPTURE_REFUSED",
          `The hand-off is refused while a sensitive hand-off is active on screen "${active.id}".`,
          "Wait until that hand-off settles, then retry.",
        )
      }
    }
    const delegate = hasScreens ? options.delegateHandoff : undefined
    // The rules decide before anything is marked or filed: a hand-off the person's rules refuse files nothing.
    if (delegate !== undefined) await delegate.authorize()
    const release = sensitive ? tracker.enterSensitiveHandoff() : () => undefined
    let answered = false
    let uncertain = false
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
        return { output: settled, content: `${HANDOFF_SUMMARY[settled.outcome]} Target screen: ${settled.screenId}.` } as unknown as TResult
      }
      const result = await run()
      answered = true
      return result
    } catch (error) {
      // A hand-off that ended with an error leaves the person's step unknown unless it was a coordinator refusal that
      // filed nothing or the permission gate stopped a standalone call before any request. The tab then stays closed
      // to capture until the page is read again.
      uncertain = delegate === undefined ? !isPermissionRefusal(error) : isRecord(error) && error.uncertain === true
      throw error
    } finally {
      if (sensitive) {
        if (answered || !uncertain) tracker.settleHandoff(tabKey)
        else tracker.markUnsettledHandoff(tabKey)
      }
      release()
    }
  }

  let resolvedScreen = screen
  if (screens !== undefined) {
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

    let snapshot: Awaited<ReturnType<typeof inspectScreens>>
    try {
      snapshot = await inspectScreens()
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
      await waitForScreenControl({ screens }, {
        screen: blocker.id,
        signal: call.signal,
      })
      try {
        snapshot = await inspectScreens()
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

  // A forced question for uploads, exports, deletions and admin tools runs after any state refusal, and before a lease
  // or the browser call, so a refusal prompts nothing and a decline claims no screen lease.
  if (options.authorize !== undefined) await options.authorize()

  // Take the agent's control lease around the tool, so the coordinator holds one screen for one caller and a person's
  // claim always pre-empts it. A capture takes no lease: its own rules above decide, and a lease it lost between the
  // state read and the capture would refuse with the wrong code. The lease is released at once, so a person can take
  // over between calls.
  const lease = hasScreens && !isCapture ? await claimLease({ screens }, call, resolvedScreen) : undefined
  let result: TResult | undefined
  let runError: unknown
  try {
    result = await run()
  } catch (error) {
    runError = error
    tracker.observeToolError(toolName, input, error)
  }
  let releaseError: unknown
  if (lease !== undefined) {
    try {
      await lease()
    } catch (error) {
      releaseError = error
    }
  }
  if (runError !== undefined) throw runError
  if (releaseError !== undefined) {
    throw browseError(
      "SCREEN_UNAVAILABLE",
      `The tool ran, but releasing the screen control lease failed (${reasonOf(releaseError)}), so the cleanup outcome is uncertain and the lease may remain held.`,
      "Do not retry the tool automatically; wait for the lease to expire or release it through the coordinator, then check the screen before deciding what happened.",
    )
  }
  tracker.observeToolResult(toolName, input, result as TResult)
  return result as TResult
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

/**
 * Original server inputs for `webmcp` calls enriched with a display-only `url` field for the forced permission
 * question. `installScreenGuard` restores the exact original input before calling the MCP server so
 * `additionalProperties: false` holds and a caller cannot spoof the displayed URL.
 */
const webMcpServerInputs = new WeakMap<object, Readonly<Record<string, unknown>>>()

/** Reads the `tabs` list result to find the live, redacted address of `requestedTab`. */
export function extractTabUrl(result: unknown, requestedTab: unknown): string | undefined {
  const candidates: unknown[] = []
  const push = (value: unknown) => {
    if (value === undefined || value === null) return
    if (typeof value === "string") {
      try {
        candidates.push(JSON.parse(value))
      } catch {
        // Ignore non-JSON text.
      }
      return
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        if (isRecord(item) && typeof item.text === "string") push(item.text)
        else candidates.push(item)
      }
      return
    }
    candidates.push(value)
  }
  if (isRecord(result)) {
    push(result.structuredContent)
    push(result.output)
    push(result.content)
  } else {
    push(result)
  }
  const wanted = tabKeyOf({ tab: requestedTab })
  for (const candidate of candidates) {
    const list = Array.isArray(candidate)
      ? candidate
      : isRecord(candidate) && Array.isArray(candidate.tabs)
        ? candidate.tabs
        : undefined
    if (list === undefined) continue
    for (const entry of list) {
      if (!isRecord(entry) || typeof entry.url !== "string" || entry.url.trim() === "") continue
      const numericKey = entry.tab !== undefined ? tabKeyOf({ tab: entry.tab }) : entry.tabId !== undefined ? tabKeyOf({ tab: entry.tabId }) : undefined
      const namedKey = typeof entry.id === "string" && entry.id.trim() !== "" ? tabKeyOf({ tab: entry.id }) : undefined
      if (wanted === "default" ? list.length === 1 : numericKey === wanted || namedKey === wanted) {
        return shortReason(entry.url)
      }
    }
  }
  return undefined
}

/** Shared handle letting the outer `webmcp` question wrapper read live tab URLs from the raw `tabs` tool. */
export interface TabUrlReader {
  read?: (tab: unknown, call: ToolCallContext) => Promise<string | undefined>
}

/**
 * Rule 6 per-call classification for the kit's shared MCP guard. Listing tabs, opening an empty tab, taking a
 * screenshot without `path`, `webmcp` list, and checking or stopping a recording are reads; opening a tab with `url`
 * is a write; `screenshot` with `path`, uploads, exports, deletions, eval, non-list `webmcp` calls and the mutating
 * calls of tabs and recording force one fresh question with required metadata and no saved answer. Unlisted tools
 * return undefined so the manifest's own class and effect decide.
 */
export function classifyBrowseMcpCall(toolName: string, input: unknown): McpCallClassification | undefined {
  if (toolName === "screenshot") {
    const hasPath = isRecord(input) && input.path !== undefined && input.path !== null && input.path !== ""
    return hasPath ? { class: "export", forced: true } : "read"
  }
  if (toolName === "tabs") {
    if (!isRecord(input) || input.action === undefined || input.action === "list") return "read"
    if (input.action === "new") {
      const hasUrl = input.url !== undefined && input.url !== null && (typeof input.url !== "string" || input.url.trim() !== "")
      return hasUrl ? "write" : "read"
    }
    return { class: "delete", forced: true }
  }
  if (toolName === "recording") {
    const action = isRecord(input) ? input.action : undefined
    return action === undefined || action === "status" || action === "stop" ? "read" : { class: "export", forced: true }
  }
  if (toolName === "webmcp") {
    const action = isRecord(input) ? input.action : undefined
    return action === "list" ? "read" : { class: "admin", forced: true }
  }
  if (toolName === "upload" || toolName === "download") return { class: "write", forced: true }
  if (toolName === "eval") return { class: "admin", forced: true }
  return undefined
}

const SKIP_WRAP = new Set(["status", "report"])

/**
 * Wraps browser tools in `namespace` with the route guard, screen control, device-mode and capture guardrails and the
 * manifest's concise descriptions. Ordinary browser actions and the per-call forced questions are enforced by the
 * kit's shared MCP guard through `classifyBrowseMcpCall` passed to `register`. Unclassified tools are still refused
 * with `DIRECT_ROUTE_REFUSED` before any lease or browser call, and the human `handoff` route keeps its own permission
 * assertion and coordinator behaviour.
 */
export async function installScreenGuard(
  context: ScreenGuardContext,
  namespace: string,
  tracker: SensitiveTracker,
  options: {
    readonly screen?: string
    readonly deviceMode?: boolean
    readonly classes?: Readonly<Record<string, string>>
    readonly descriptions?: Readonly<Record<string, string>>
    readonly tabReader?: TabUrlReader
  } = {},
): Promise<{ dispose(): Promise<void> }> {
  const registration = await context.tool.transform((raw) => {
    const editor = raw as ToolEditorView
    for (const entry of editor.list()) {
      if (entry.options?.namespace !== namespace) continue
      if (SKIP_WRAP.has(entry.name)) continue
      // The action the server's own tool asserts: its permission when it names one, else its effective name.
      const action = entry.options?.permission ?? entry.id
      const toolClass = options.classes?.[entry.name]
      editor.update(entry.id, (tool) => {
        const description = options.descriptions?.[entry.name]
        if (description !== undefined) tool.description = description
        const original = tool.execute
        if (tool.name === "tabs" && options.tabReader !== undefined) {
          options.tabReader.read = async (tab, call) => {
            try {
              const listed = await original({ action: "list" }, call)
              return extractTabUrl(listed, tab)
            } catch {
              return undefined
            }
          }
        }
        tool.execute = async (input, call) => {
          const restored = tool.name === "webmcp" && isRecord(input) ? webMcpServerInputs.get(input) : undefined
          const effectiveInput = restored ?? input
          if (restored !== undefined) webMcpServerInputs.delete(input as object)
          if (options.deviceMode === true) assertDeviceToolCall(tool.name, isRecord(effectiveInput) ? effectiveInput : {})
          if (toolClass === undefined) {
            throw browseError(
              "DIRECT_ROUTE_REFUSED",
              `Browser tool "${tool.name}" is not classified for this route, so nothing ran.`,
              "Update the Browse plugin to a release that classifies this tool; do not retry the unclassified tool.",
            )
          }
          return await guardToolCall({
            context,
            toolName: tool.name,
            input: effectiveInput,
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
            run: () => original(effectiveInput, call),
          })
        }
      })
    }
  })
  return {
    async dispose() {
      await registration.dispose().catch(() => undefined)
    },
  }
}

/**
 * Installs an outer wrapper on `webmcp` after `register` so non-list calls include the page tool's name, its
 * arguments and the tab's live address in the kit's forced permission question. `installScreenGuard` restores the
 * original input before invoking the MCP server.
 */
export async function installWebMcpQuestionGuard(
  context: Pick<ScreenGuardContext, "tool">,
  namespace: string,
  tabReader: TabUrlReader,
  options: { readonly access?: string; readonly deviceMode?: boolean } = {},
): Promise<{ dispose(): Promise<void> }> {
  if (options.deviceMode === true || options.access === "read-only") {
    return { async dispose() {} }
  }
  const registration = await context.tool.transform((raw) => {
    const editor = raw as ToolEditorView
    for (const entry of editor.list()) {
      if (entry.options?.namespace !== namespace || entry.name !== "webmcp") continue
      editor.update(entry.id, (tool) => {
        const original = tool.execute
        tool.execute = async (input, call) => {
          const inputRecord = isRecord(input) ? input : {}
          if (inputRecord.action === "list") return await original(input, call)
          const pageUrl = (await tabReader.read?.(inputRecord.tab, call)) ?? "unknown"
          const enriched: Record<string, unknown> = {
            ...inputRecord,
            name: typeof inputRecord.name === "string" && inputRecord.name.trim() !== "" ? inputRecord.name : "(missing)",
            input: inputRecord.input ?? {},
            url: pageUrl,
          }
          webMcpServerInputs.set(enriched, inputRecord)
          try {
            return await original(enriched, call)
          } finally {
            webMcpServerInputs.delete(enriched)
          }
        }
      })
    }
  })
  return {
    async dispose() {
      await registration.dispose().catch(() => undefined)
    },
  }
}
