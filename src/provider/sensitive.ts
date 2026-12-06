// Pure sensitive-field detection and fail-closed capture guardrails, shared by both Phase 2 computer screen control
// and Phase 4 device mode. Zero host or transport dependencies.
//
// What the detection reads is the server's snapshot outline, which gives a field's role and accessible name
// (`textbox "Password"`) and never its `type` or `autocomplete`. So the label patterns below are what matches in
// practice, in English; the attribute patterns match only text that carries markup, such as a host's own page probe.
import { browseError, errorText } from "../constants.js"

/**
 * Capture tools that must fail closed during sensitive hand-offs or on pages with sensitive input fields. `pdf` is the
 * server's Labs tool: it is off by default, and a page printed to a file is a capture like any other.
 */
export const CAPTURE_TOOLS: ReadonlySet<string> = new Set(["screenshot", "screenshot_diff", "recording", "pdf"])

/** The `recording` actions that end or only inspect a capture. They are never refused: a recording can always be stopped. */
const RECORDING_PASSIVE_ACTIONS: ReadonlySet<string> = new Set(["stop", "cancel", "status"])

/**
 * Categories of sensitive page fields that block visual capture. `other` is a kind the host named that this plugin
 * does not know: it still blocks capture (fail closed).
 */
export type SensitiveFieldKind = "password" | "otp" | "payment" | "other"

/** Minimal screen-state shape needed for capture-refusal checks. */
export interface CaptureStateCheck {
  readonly handoff: { readonly sensitive: boolean } | null
  readonly sensitiveFields: readonly SensitiveFieldKind[]
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value)

/**
 * True when this call would begin or take a capture: every capture tool, except a recording's `stop`, `cancel` and
 * `status`. Refusing those three would keep a recording running across the very step it must not see. An action in any
 * other spelling, or none, counts as a capture (fail closed).
 */
export function isCaptureCall(toolName: string, input?: unknown): boolean {
  if (!CAPTURE_TOOLS.has(toolName)) return false
  if (toolName !== "recording") return true
  const action = isRecord(input) ? input.action : undefined
  return !(typeof action === "string" && RECORDING_PASSIVE_ACTIONS.has(action))
}

// Patterns for detecting password, one-time-code (OTP/2FA) and payment fields in HTML, accessibility snapshots and DOM probes.
const PASSWORD_PATTERNS: readonly RegExp[] = [
  /\btype\s*=\s*["']?password\b/i,
  /\bautocomplete\s*=\s*["']?(?:current|new)-password\b/i,
  /\b(?:textbox|input|password|combobox|searchbox)\b[^\n]{0,120}\b(?:password|passphrase|passcode|pin\s+code)\b/i,
  /\b(?:password|passphrase|passcode)\b[^\n]{0,60}\b(?:textbox|input|field)\b/i,
]

const OTP_PATTERNS: readonly RegExp[] = [
  /\bautocomplete\s*=\s*["']?one-time-code\b/i,
  /\bone-time-code\b/i,
  /\b(?:textbox|input|spinbutton)\b[^\n]{0,120}\b(?:one[- ]time[- ]code|otp|2fa|two[- ]factor|mfa|verification\s+code|security\s+code|authenticator\s+code|totp|sms\s+code|passcode)\b/i,
  /\b(?:one[- ]time[- ]code|otp|2fa|two[- ]factor|verification\s+code|authenticator\s+code|security\s+code)\b[^\n]{0,60}\b(?:textbox|input|spinbutton|field)\b/i,
]

const PAYMENT_PATTERNS: readonly RegExp[] = [
  /\bautocomplete\s*=\s*["']?cc-(?:number|exp|exp-month|exp-year|csc|name|type)\b/i,
  /\b(?:textbox|input|combobox|spinbutton)\b[^\n]{0,120}\b(?:card\s+number|credit\s+card|debit\s+card|cvv|cvc|security\s+code|card\s+security|expir(?:ation|y)\s+date|cardholder|iban|routing\s+number|bank\s+account|sort\s+code)\b/i,
  /\b(?:card\s+number|credit\s+card|debit\s+card|cvv|cvc|iban|routing\s+number)\b[^\n]{0,60}\b(?:textbox|input|field)\b/i,
  /\b(?:js\.stripe\.com|checkout\.stripe\.com|elements\.stripe\.com|js\.braintreegateway\.com|pay\.google\.com|checkoutshopper-live\.adyen\.com|paypal\.com\/checkout)\b/i,
]

const SENSITIVE_REASON_PATTERN =
  /\b(?:log\s?in|sign\s?in|authenticate|authentication|password|passphrase|passkey|2fa|mfa|otp|one[- ]time|two[- ]factor|authenticator|verification\s+code|security\s+code|payment|checkout|credit\s+card|debit\s+card|cvv|cvc|billing|bank|secret|credential|api\s+key|ssn|social\s+security)\b/i

/** True when a hand-off reason describes a login, secret, 2FA/OTP or payment step. */
export function isSensitiveReason(reason: string): boolean {
  return SENSITIVE_REASON_PATTERN.test(reason)
}

/**
 * Whether a hand-off pauses capture. It does unless the caller passes the boolean `sensitive: false`, and even then
 * when its `reason` or `message` reads like a login, a code or a payment (fail closed). The server's `handoff` takes
 * no `sensitive` argument, and a hand-off is by its nature a step only the person may do, so the default is to pause.
 */
export function isSensitiveHandoff(input: unknown): boolean {
  const raw = isRecord(input) ? input : {}
  if (raw.sensitive !== false) return true
  return [raw.reason, raw.message].some((value) => typeof value === "string" && isSensitiveReason(value))
}

/** Detects password, one-time-code (OTP) and payment fields from a page snapshot or DOM snippet. */
export function detectSensitiveFields(text: string): readonly SensitiveFieldKind[] {
  if (text.trim() === "") return []
  const kinds: SensitiveFieldKind[] = []
  if (PASSWORD_PATTERNS.some((pattern) => pattern.test(text))) kinds.push("password")
  if (OTP_PATTERNS.some((pattern) => pattern.test(text))) kinds.push("otp")
  if (PAYMENT_PATTERNS.some((pattern) => pattern.test(text))) kinds.push("payment")
  return kinds
}

const KIND_LABELS: Record<SensitiveFieldKind, string> = {
  password: "password",
  otp: "one-time-code",
  payment: "payment",
  other: "sensitive",
}

function formatKinds(kinds: readonly SensitiveFieldKind[]): string {
  const unique = [...new Set(kinds)].map((kind) => KIND_LABELS[kind])
  if (unique.length === 1) return unique[0]!
  return `${unique.slice(0, -1).join(", ")} and ${unique.at(-1)}`
}

/** Extracts the text content from a tool result (either string, `{ content }`, or MCP content blocks). */
export function extractResultText(result: unknown): string {
  if (typeof result === "string") return result
  if (!isRecord(result)) return ""
  const parts: string[] = []
  const push = (value: unknown) => {
    if (typeof value === "string") {
      parts.push(value)
    } else if (Array.isArray(value)) {
      for (const item of value) {
        if (typeof item === "string") parts.push(item)
        else if (isRecord(item) && typeof item.text === "string") parts.push(item.text)
      }
    }
  }
  push(result.content)
  push(result.output)
  return parts.join("\n")
}

/**
 * Stable tab key from a tool input record (`input.tab`), or `"default"` when omitted. The server takes a tab's number
 * as a number or as a digit string, so both give one key, with or without leading zeros; a chosen id is compared
 * without case. A tab's number and its chosen id are still two keys: this plugin cannot tell that they name one tab.
 */
export function tabKeyOf(input: unknown): string {
  if (!isRecord(input)) return "default"
  const tab = input.tab
  if (typeof tab === "number" && Number.isFinite(tab)) return String(tab)
  if (typeof tab === "string" && tab.trim() !== "") {
    const text = tab.trim()
    return /^\d+$/.test(text) ? text.replace(/^0+(?=\d)/, "") : text.toLowerCase()
  }
  return "default"
}

/**
 * Tracks in-flight sensitive hand-offs, hand-offs that ended without an answer, running recordings and per-tab
 * sensitive fields observed from page snapshots.
 */
export interface SensitiveTracker {
  enterSensitiveHandoff(): () => void
  isActiveSensitiveHandoff(): boolean
  /** A sensitive hand-off on this tab ended with an error, so whether the person is still at it is unknown. */
  markUnsettledHandoff(tabKey: string): void
  /** A hand-off on this tab was answered: the unknown is over. */
  settleHandoff(tabKey: string): void
  hasUnsettledHandoff(tabKey: string): boolean
  /** The tabs with a recording this plugin saw start and has not seen end, oldest first. */
  activeRecordings(): readonly string[]
  recordTabFields(tabKey: string, kinds: readonly SensitiveFieldKind[]): void
  sensitiveFieldsFor(tabKey: string): readonly SensitiveFieldKind[]
  clearTab(tabKey: string): void
  observeToolResult(toolName: string, input: unknown, result: unknown): void
  /** A tool that threw: a recording's `stop`, `cancel` or `status` that finds none running ends the tracked one. */
  observeToolError(toolName: string, input: unknown, error: unknown): void
}

const recordingAction = (input: unknown): string | undefined => (isRecord(input) && typeof input.action === "string" ? input.action : undefined)

/** The server's own words when a tab has no recording, or when one ended by itself, as an error or as a status result. */
const NO_RECORDING = /no recording is running|"recording"\s*:\s*false|"endedBecause"/i

export function createSensitiveTracker(): SensitiveTracker {
  let activeSensitiveHandoffs = 0
  const tabs = new Map<string, readonly SensitiveFieldKind[]>()
  const unsettled = new Set<string>()
  const recordings = new Set<string>()
  return {
    enterSensitiveHandoff() {
      activeSensitiveHandoffs += 1
      let released = false
      return () => {
        if (released) return
        released = true
        activeSensitiveHandoffs = Math.max(0, activeSensitiveHandoffs - 1)
      }
    },
    isActiveSensitiveHandoff: () => activeSensitiveHandoffs > 0,
    markUnsettledHandoff(tabKey) {
      unsettled.add(tabKey)
    },
    settleHandoff(tabKey) {
      unsettled.delete(tabKey)
    },
    hasUnsettledHandoff: (tabKey) => unsettled.has(tabKey),
    activeRecordings: () => [...recordings],
    recordTabFields(tabKey, kinds) {
      if (kinds.length === 0) tabs.delete(tabKey)
      else tabs.set(tabKey, [...new Set(kinds)])
    },
    sensitiveFieldsFor(tabKey) {
      return tabs.get(tabKey) ?? []
    },
    clearTab(tabKey) {
      tabs.delete(tabKey)
    },
    observeToolResult(toolName, input, result) {
      const key = tabKeyOf(input)
      if (toolName === "snapshot" || toolName === "navigate") {
        const text = extractResultText(result)
        const kinds = detectSensitiveFields(text)
        if (kinds.length === 0) tabs.delete(key)
        else tabs.set(key, kinds)
      }
      // A fresh read of the page is what ends the unknown a failed hand-off left; its own fields then decide.
      if (toolName === "snapshot") unsettled.delete(key)
      if (toolName === "recording") {
        const action = recordingAction(input)
        if (action === "start") recordings.add(key)
        else if (action === "stop" || action === "cancel") recordings.delete(key)
        else if (action === "status" && NO_RECORDING.test(extractResultText(result))) recordings.delete(key)
      }
    },
    observeToolError(toolName, input, error) {
      if (toolName !== "recording") return
      const action = recordingAction(input)
      if (action !== "stop" && action !== "cancel" && action !== "status") return
      const message = error instanceof Error ? error.message : typeof error === "string" ? error : ""
      if (NO_RECORDING.test(message)) recordings.delete(tabKeyOf(input))
    },
  }
}

export interface CaptureCheckInput {
  readonly toolName: string
  /** The call's own input: a recording's `stop`, `cancel` or `status` is not a capture. Omitted, the call counts as one. */
  readonly toolInput?: unknown
  readonly tabKey?: string
  readonly state?: CaptureStateCheck | undefined
  readonly tracker?: SensitiveTracker | undefined
  readonly pageText?: string | undefined
  /** Set true when `computer` is declared and `state` could not be verified: capture fails closed. */
  readonly stateUnavailable?: boolean
}

/**
 * Enforces fail-closed capture refusal for `screenshot`, `screenshot_diff` and `recording`.
 * Throws a structured `CAPTURE_REFUSED` error if a sensitive hand-off is active, if the page holds password,
 * one-time-code or payment fields, or if screen state could not be verified while `computer` is declared.
 */
export function assertCaptureAllowed(input: CaptureCheckInput): void {
  if (!isCaptureCall(input.toolName, input.toolInput)) return

  if (input.tracker?.isActiveSensitiveHandoff() || input.state?.handoff?.sensitive === true) {
    throw browseError(
      "CAPTURE_REFUSED",
      `Capture tool "${input.toolName}" is refused while a sensitive hand-off is active.`,
      "Wait until the person completes the sensitive step and hands control back, then retry.",
    )
  }

  if (input.tracker?.hasUnsettledHandoff(input.tabKey ?? "default")) {
    throw browseError(
      "CAPTURE_REFUSED",
      `Capture tool "${input.toolName}" is refused because a sensitive hand-off on this tab ended without an answer, so the person may still be at it (failing closed).`,
      "Take a snapshot of the tab to read the page again, then retry.",
    )
  }

  const kinds = new Set<SensitiveFieldKind>()
  if (input.state !== undefined) {
    for (const kind of input.state.sensitiveFields) kinds.add(kind)
  }
  if (input.tracker !== undefined) {
    for (const kind of input.tracker.sensitiveFieldsFor(input.tabKey ?? "default")) kinds.add(kind)
  }
  if (typeof input.pageText === "string" && input.pageText !== "") {
    for (const kind of detectSensitiveFields(input.pageText)) kinds.add(kind)
  }
  if (kinds.size > 0) {
    const label = formatKinds([...kinds])
    throw browseError(
      "CAPTURE_REFUSED",
      `Capture tool "${input.toolName}" is refused on a page holding ${label} fields.`,
      "Use handoff so the person completes the sensitive step, or navigate away from the sensitive form before capturing.",
    )
  }

  if (input.stateUnavailable === true) {
    throw browseError(
      "CAPTURE_REFUSED",
      `Capture tool "${input.toolName}" is refused because screen state could not be verified (failing closed).`,
      "Check that the host's computer control bridge is reachable, then retry.",
    )
  }
}

/**
 * Refuses a sensitive hand-off while a recording this plugin saw start is still running: the recording would capture
 * the very step the hand-off exists to keep out of it. The recording is never stopped behind the agent's back.
 */
export function assertHandoffAllowed(input: { readonly tracker: SensitiveTracker; readonly sensitive: boolean }): void {
  if (!input.sensitive) return
  const recording = input.tracker.activeRecordings()
  if (recording.length === 0) return
  throw browseError(
    "CAPTURE_REFUSED",
    `The hand-off is refused while tab ${recording.join(", ")} is being recorded: the recording would capture the person's sensitive step.`,
    'Stop or cancel the recording with the recording tool (action "stop" or "cancel") on that tab, then hand off again.',
  )
}

/** Formats a structured error message when a capture refusal must be constructed directly. */
export const captureRefusedText = (message: string, nextStep: string) => errorText("CAPTURE_REFUSED", message, nextStep)
