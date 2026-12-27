// The host's screen coordinator: the `/v1/screens` HTTP contract that a hosted coordinator (a desktop or a managed
// host runtime) publishes, so browser tools coordinate screen control with the person watching or taking over.
//
// It is activated by a configured base URL, `options.screenUrl` or `METAL_SCREEN_URL`, and nothing else. In standalone
// OpenCode there is neither, so every call here is a graceful no-op and no request is made.
//
// The contract, one route per operation, as the screen coordinator states it:
//
//   GET  /v1/screens                          -> { screens: ScreenSummary[] } | ScreenSummary[]
//        lists advertised screens (`kind: "x11" | "cdp"`); 404/405/501 falls back cleanly to single-screen mode
//   GET  /v1/screens/{id}                     -> ScreenSummary
//        { id, kind: "x11" | "cdp", display, size: { width, height }, available,
//          control: { holder: "none" | "agent" | "person", principal?, since? },
//          handoff: { id, sessionId, reason, sensitive, status, at } | null }
//   POST /v1/screens/{id}/lease               -> { action: "claim" | "release" | "renew", holder: "agent" | "person",
//                                                sessionId?, ttlSeconds? }
//        a `person` claim always pre-empts an `agent`; an `agent` claim answers 409 with `control_held_by_person` or
//        `sensitive_handoff_active` while the person holds the screen or a sensitive hand-off is active
//   POST /v1/screens/{id}/handoff             -> { action: "request" | "complete" | "decline" | "cancel",
//                                                sessionId?, reason?, sensitive?, handoffId? }
//        `sensitive: true` sets `privacyPaused`, revokes the agent's lease and writes an audit row
//   GET  /v1/screens/{id}/wait?mode=control|handoff&handoffId=…&timeoutMs=…  -> the summary when the wait ends
//
// A screen state that cannot be read fails closed: a capture is refused rather than taken blind. `Authorization:
// Bearer <METAL_SCREEN_TOKEN>` is sent when the coordinator's token is set, and the token never reaches a log, a
// message or a report.
import { browseError } from "../constants.js"
import { reasonOf } from "../redact.js"
import type { SensitiveFieldKind } from "./sensitive.js"

/** How long one state read or lease may take before it is given up. */
const STATE_TIMEOUT_MS = 10_000
/** How long a hand-off may take: a person signing in takes minutes, not seconds. */
const HANDOFF_TIMEOUT_MS = 610_000
/** How long an auto-discovered browser screen id stays cached before re-checking `GET /v1/screens`. */
const RESOLVE_TTL_MS = 15_000

/** Who holds the screen's control lease. */
export type ScreenHolder = "none" | "agent" | "person"

/** A sensitive hand-off, as the coordinator states it. */
interface ScreenHandoff {
  readonly id: string
  readonly sessionId?: string
  readonly reason?: string
  readonly sensitive: boolean
  readonly status: string
}

/** One screen as `/v1/screens/{id}` or `/v1/screens` answers it, in the fields this plugin reads. */
export interface ScreenSummary {
  readonly id: string
  readonly kind: "x11" | "cdp" | null
  readonly size?: { readonly width: number; readonly height: number }
  readonly available: boolean
  readonly holder: ScreenHolder
  readonly handoff: ScreenHandoff | null
}

/** How a hand-off ended, in the coordinator's own three words. */
export type ScreenHandoffOutcome = "completed" | "declined" | "cancelled"

/** Where the coordinator is, and the token one request carries. */
interface ScreenConfig {
  /** The coordinator's base URL, such as `http://127.0.0.1:8787`. No trailing slash. */
  readonly url: string
  /** The coordinator's screen id for this host's browser screen (or fallback before discovery), defaulting to `default`. */
  readonly screenId?: string
  /** True when `options.screenId` or `METAL_BROWSER_SCREEN_ID` explicitly pinned the screen id, disabling discovery. */
  readonly explicitScreenId?: boolean
  /** The bearer token, when the coordinator wants one. Never logged. */
  readonly token?: string
  /** The network seam. Tests pass a fake; the default is the global fetch. */
  readonly fetchImpl?: typeof fetch
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value)

const VALID_HOLDERS = new Set<ScreenHolder>(["none", "agent", "person"])

/** The screen id a call names: its own, the configured one, or `default` when neither names one. */
const DEFAULT_SCREEN_ID = "default"

const nonEmpty = (value: string | undefined): string | undefined => {
  if (value === undefined) return undefined
  const trimmed = value.trim()
  return trimmed === "" ? undefined : trimmed
}

/** Well-known global bridge symbol published by Metal's `env-guard` for `/v1/screens` coordination. */
const SCREEN_BRIDGE_SYMBOL = "opencode.plugin.screen"

interface ScreenBridge {
  readonly baseUrl: string
  readonly fetch: typeof fetch
}

/** Reads the sealed Metal screen bridge from `globalThis[Symbol.for("opencode.plugin.screen")]`, when present. */
function readScreenBridge(scope: object = globalThis): ScreenBridge | undefined {
  try {
    const candidate = (scope as Record<symbol, unknown>)[Symbol.for(SCREEN_BRIDGE_SYMBOL)]
    if (!isRecord(candidate)) return undefined
    const baseUrl = nonEmpty(typeof candidate.baseUrl === "string" ? candidate.baseUrl : undefined)
    if (baseUrl === undefined || typeof candidate.fetch !== "function") return undefined
    let url: URL
    try {
      url = new URL(baseUrl)
    } catch {
      return undefined
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined
    const boundFetch: typeof fetch = Object.assign(
      (input: string | URL | Request, init?: RequestInit) =>
        Reflect.apply(candidate.fetch as (input: string | URL | Request, init?: RequestInit) => Promise<Response>, candidate, [input, init]),
      { preconnect: fetch.preconnect },
    ) as typeof fetch
    return { baseUrl: `${url.origin}${url.pathname}`.replace(/\/+$/, ""), fetch: boundFetch }
  } catch {
    return undefined
  }
}

/**
 * The coordinator this host publishes, or undefined. `options.screenUrl` wins over `METAL_SCREEN_URL`, which wins over
 * `globalThis[Symbol.for("opencode.plugin.screen")]`; a value that is not an http or https URL is ignored, so a
 * malformed environment never points a request at a file or a socket.
 *
 * Screen id precedence:
 * 1. Explicit `options.screenId` (`explicitScreenId: true`)
 * 2. `env.METAL_BROWSER_SCREEN_ID` (`explicitScreenId: true`)
 * 3. Otherwise (`explicitScreenId: false`), fallback `env.METAL_SCREEN_ID ?? "default"`, while `ScreenClient` discovers
 *    an available `kind: "cdp"` screen via `GET /v1/screens` on first use.
 */
export function screenConfigOf(
  options: { readonly screenUrl?: string; readonly screenId?: string } = {},
  env: Readonly<Record<string, string | undefined>> = process.env,
  scope: object = globalThis,
): ScreenConfig | undefined {
  const explicitUrl = options.screenUrl ?? env.METAL_SCREEN_URL
  const bridge = explicitUrl === undefined || explicitUrl.trim() === "" ? readScreenBridge(scope) : undefined
  const raw = explicitUrl !== undefined && explicitUrl.trim() !== "" ? explicitUrl : bridge?.baseUrl
  if (raw === undefined || raw.trim() === "") return undefined
  let url: URL
  try {
    url = new URL(raw.trim())
  } catch {
    return undefined
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined
  const base = `${url.origin}${url.pathname}`.replace(/\/+$/, "")
  const explicitId = nonEmpty(options.screenId) ?? nonEmpty(env.METAL_BROWSER_SCREEN_ID)
  const screenId = explicitId ?? nonEmpty(env.METAL_SCREEN_ID) ?? DEFAULT_SCREEN_ID
  const explicitScreenId = explicitId !== undefined
  return {
    url: base,
    screenId,
    explicitScreenId,
    ...(env.METAL_SCREEN_TOKEN === undefined || env.METAL_SCREEN_TOKEN === "" ? {} : { token: env.METAL_SCREEN_TOKEN }),
    ...(bridge === undefined ? {} : { fetchImpl: bridge.fetch }),
  }
}

/** The one error shape: `CODE: What happened. Next step: What to do.`, with the code the contract names. */
const screenError = (code: "SCREEN_UNAVAILABLE", message: string, nextStep: string) => browseError(code, message, nextStep)

/** An error after a hand-off request may have been filed: the outcome is uncertain, never a safe retry. */
const uncertainHandoffError = (message: string) =>
  Object.assign(screenError("SCREEN_UNAVAILABLE", message, "Check the screen or ask the person what happened before filing a new hand-off request."), { uncertain: true })

/** A refusal the coordinator named, as its error code and text. */
interface ScreenRefusal {
  readonly status: number
  readonly code: string
  readonly message: string
}

/**
 * One request to the coordinator. A refusal the coordinator names comes back as `{ refusal }`; a network failure, a
 * timeout or an answer that is not JSON is a `SCREEN_UNAVAILABLE` error, because a screen state that cannot be read
 * must never be read as a free screen.
 */
async function request(config: ScreenConfig, path: string, init: RequestInit, signal: AbortSignal, timeoutMs: number): Promise<Response | { readonly refusal: ScreenRefusal }> {
  const fetchImpl = config.fetchImpl ?? fetch
  try {
    const response = await fetchImpl(`${config.url}${path}`, {
      ...init,
      headers: {
        accept: "application/json",
        ...(init.body === undefined ? {} : { "content-type": "application/json" }),
        ...(config.token === undefined ? {} : { authorization: `Bearer ${config.token}` }),
        ...(isRecord(init.headers) ? (init.headers as Record<string, string>) : {}),
      },
      signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
    })
    if (response.ok) return response
    // The coordinator's error body: Metal 0.1.0 `{ code, message, details: { code } }`, `{ error: { code, message } }`, or plain text.
    let code = `http_${response.status}`
    let message = `the coordinator answered HTTP ${response.status}`
    try {
      const body: unknown = await response.json()
      if (isRecord(body)) {
        const error = isRecord(body.error) ? body.error : body
        const errorDetails = isRecord(error.details) ? error.details : undefined
        const bodyDetails = isRecord(body.details) ? body.details : undefined
        const detailCode =
          typeof errorDetails?.code === "string" && errorDetails.code !== ""
            ? errorDetails.code
            : typeof bodyDetails?.code === "string" && bodyDetails.code !== ""
              ? bodyDetails.code
              : undefined
        const fallbackCode =
          typeof error.code === "string" && error.code !== ""
            ? error.code
            : typeof body.code === "string" && body.code !== ""
              ? body.code
              : undefined
        if (detailCode !== undefined) code = detailCode
        else if (fallbackCode !== undefined) code = fallbackCode
        if (typeof error.message === "string" && error.message !== "") message = error.message
        else if (typeof body.message === "string" && body.message !== "") message = body.message
      }
    } catch {
      // A body that is not JSON leaves the status's own words.
    }
    return { refusal: { status: response.status, code, message: reasonOf(message, message) } }
  } catch (cause) {
    if (signal.aborted) throw screenError("SCREEN_UNAVAILABLE", "The screen request was stopped before the coordinator answered.", "Retry the call if the task still needs it.")
    throw screenError("SCREEN_UNAVAILABLE", `The screen coordinator did not answer (${reasonOf(cause)}).`, "Check that the host's screen coordinator is running and METAL_SCREEN_URL points at it, then retry.")
  }
}

const refused = (result: Awaited<ReturnType<typeof request>>): result is { readonly refusal: ScreenRefusal } => "refusal" in result

/** Parses a summary defensively: a holder this plugin does not know is a summary it cannot read. */
export function parseScreenSummary(raw: unknown, fallbackId = DEFAULT_SCREEN_ID): ScreenSummary {
  if (!isRecord(raw)) throw screenError("SCREEN_UNAVAILABLE", "The coordinator answered the screen state in a shape this plugin does not know.", "Update the plugin, or check the host's screen coordinator.")
  // A summary may be the screen itself or `{ screen: {...} }`.
  const value = isRecord(raw.screen) ? raw.screen : raw
  const control = isRecord(value.control) ? value.control : undefined
  const rawHolder = control?.holder
  if (typeof rawHolder !== "string" || !VALID_HOLDERS.has(rawHolder as ScreenHolder)) {
    throw screenError("SCREEN_UNAVAILABLE", "The coordinator answered a screen state with no known control holder.", "Update the plugin, or check the host's screen coordinator.")
  }
  const size = isRecord(value.size) && typeof value.size.width === "number" && typeof value.size.height === "number" ? { width: value.size.width, height: value.size.height } : undefined
  // A hand-off is sensitive unless the coordinator says, with the boolean `false`, that it is not (fail closed).
  let handoff: ScreenHandoff | null = null
  if (isRecord(value.handoff)) {
    const sessionId =
      typeof value.handoff.sessionId === "string"
        ? value.handoff.sessionId
        : typeof value.handoff.session_id === "string"
          ? value.handoff.session_id
          : undefined
    handoff = {
      id: typeof value.handoff.id === "string" ? value.handoff.id : "",
      ...(sessionId === undefined ? {} : { sessionId }),
      ...(typeof value.handoff.reason === "string" ? { reason: value.handoff.reason } : {}),
      sensitive: value.handoff.sensitive !== false,
      status: typeof value.handoff.status === "string" ? value.handoff.status : "requested",
    }
  }
  return {
    id: typeof value.id === "string" && value.id !== "" ? value.id : fallbackId,
    kind: value.kind === "x11" || value.kind === "cdp" ? value.kind : null,
    ...(size === undefined ? {} : { size }),
    available: value.available !== false,
    holder: rawHolder as ScreenHolder,
    handoff,
  }
}

/** The screen summary a tool call resolves to, in the shape `computer.ts` already guards against. */
export interface ScreenState {
  readonly id?: string
  readonly holder: ScreenHolder
  readonly size?: { readonly width: number; readonly height: number }
  readonly handoff: { readonly id?: string; readonly reason?: string; readonly sensitive: boolean } | null
  readonly sensitiveFields: readonly SensitiveFieldKind[]
}

/** True when a hand-off the coordinator reports is still open: requested, or handed to the person and not settled. */
const handoffOpen = (handoff: ScreenHandoff | null): boolean => handoff !== null && handoff.status !== "completed" && handoff.status !== "declined" && handoff.status !== "cancelled"

/** True when the state a tool read means the person is at the screen or a hand-off is open. */
/** The open hand-off of a summary, in the shape a guard reads: a settled one is not active. */
export const openHandoffOf = (summary: ScreenSummary): ScreenState["handoff"] =>
  !handoffOpen(summary.handoff) || summary.handoff === null
    ? null
    : {
        ...(summary.handoff.id === "" ? {} : { id: summary.handoff.id }),
        ...(summary.handoff.reason === undefined ? {} : { reason: summary.handoff.reason }),
        sensitive: summary.handoff.sensitive,
      }

/** Chooses the browser's `kind: "cdp"` screen from `/v1/screens`, preferring `cdp`, then `browser`, then first available. */
function selectBrowserScreen(screens: readonly ScreenSummary[]): string | undefined {
  const cdp = screens.filter((screen) => screen.kind === "cdp" && screen.available)
  if (cdp.length === 0) return undefined
  return cdp.find((screen) => screen.id === "cdp")?.id ?? cdp.find((screen) => screen.id === "browser")?.id ?? cdp[0]?.id
}

/** The client one plugin instance shares: the same base URL, id and token for every call of a turn. */
export class ScreenClient {
  private readonly config: ScreenConfig
  private readonly explicit: boolean
  private readonly fallbackScreenId: string
  private currentScreenId: string
  private resolvedAt: number | undefined

  constructor(config: ScreenConfig) {
    this.config = config
    const configured = nonEmpty(config.screenId)
    this.fallbackScreenId = configured ?? DEFAULT_SCREEN_ID
    this.explicit = config.explicitScreenId ?? configured !== undefined
    this.currentScreenId = this.fallbackScreenId
  }

  /** The screen id every call defaults to (configured or most recently discovered). */
  get screenId(): string {
    return this.currentScreenId
  }

  /** Where the coordinator is, for a status row. Never carries the token. */
  get url(): string {
    return this.config.url
  }

  private path(id: string, route = ""): string {
    return `/v1/screens/${encodeURIComponent(id)}${route}`
  }

  /**
   * `GET /v1/screens`: lists all screens advertised by the coordinator (`{ screens: [...] }` or a bare array).
   * Returns `undefined` on 404/405/501 so minimal single-screen coordinators remain compatible; throws
   * `SCREEN_UNAVAILABLE` on network failure, server error, or malformed non-JSON payloads so captures fail closed.
   */
  async list(signal: AbortSignal): Promise<readonly ScreenSummary[] | undefined> {
    const result = await request(this.config, "/v1/screens", { method: "GET" }, signal, STATE_TIMEOUT_MS)
    if (refused(result)) {
      if (result.refusal.status === 404 || result.refusal.status === 405 || result.refusal.status === 501) return undefined
      throw screenError(
        "SCREEN_UNAVAILABLE",
        `The coordinator refused the screen list (${result.refusal.code}: ${result.refusal.message}).`,
        "Check the host's screen coordinator and token, then retry.",
      )
    }
    const body: unknown = await result.json().catch(() => undefined)
    const raw = Array.isArray(body) ? body : isRecord(body) && Array.isArray(body.screens) ? body.screens : undefined
    if (raw === undefined) {
      throw screenError(
        "SCREEN_UNAVAILABLE",
        "The coordinator answered the screen list in a shape this plugin does not know.",
        "Update the plugin, or check the host's screen coordinator.",
      )
    }
    return raw.map((item) => parseScreenSummary(item))
  }

  /** Updates the resolved screen id from a previously fetched `/v1/screens` list when not explicitly pinned. */
  resolveFrom(screens: readonly ScreenSummary[] | undefined): string {
    if (this.explicit) return this.currentScreenId
    const selected = screens === undefined ? undefined : selectBrowserScreen(screens)
    this.currentScreenId = selected ?? this.fallbackScreenId
    this.resolvedAt = Date.now()
    return this.currentScreenId
  }

  /**
   * Resolves and caches the browser's screen id (15 s TTL) unless explicitly pinned via `options.screenId` or
   * `METAL_BROWSER_SCREEN_ID`.
   */
  async resolveScreenId(signal: AbortSignal): Promise<string> {
    if (this.explicit) return this.currentScreenId
    if (this.resolvedAt !== undefined && Date.now() - this.resolvedAt < RESOLVE_TTL_MS) {
      return this.currentScreenId
    }
    const screens = await this.list(signal)
    return this.resolveFrom(screens)
  }

  /** `GET /v1/screens/{id}`: the screen's control and hand-off state. */
  async read(screenId: string | undefined, signal: AbortSignal): Promise<ScreenSummary> {
    const id = screenId ?? (await this.resolveScreenId(signal))
    const result = await request(this.config, this.path(id), { method: "GET" }, signal, STATE_TIMEOUT_MS)
    if (refused(result)) throw screenError("SCREEN_UNAVAILABLE", `The coordinator refused the screen state (${result.refusal.code}: ${result.refusal.message}).`, "Check the screen id and the coordinator's token, then retry.")
    return parseScreenSummary(await result.json().catch(() => undefined), id)
  }

  /**
   * `POST /v1/screens/{id}/lease` for the agent. The coordinator answers 409 `control_held_by_person` while a person
   * holds the screen and 409 `sensitive_handoff_active` while a sensitive hand-off is open, and each becomes its own
   * fail-closed code so an agent can say why it stopped.
   */
  async claim(screenId: string | undefined, sessionId: string, signal: AbortSignal, ttlSeconds?: number): Promise<void> {
    const id = screenId ?? (await this.resolveScreenId(signal))
    const body = { action: "claim", holder: "agent", sessionId, ...(ttlSeconds === undefined ? {} : { ttlSeconds }) }
    const result = await request(this.config, this.path(id, "/lease"), { method: "POST", body: JSON.stringify(body) }, signal, STATE_TIMEOUT_MS)
    if (!refused(result)) return
    if (result.refusal.code === "control_held_by_person") {
      throw browseError("CONTROL_HELD_BY_PERSON", "A person holds control of the screen, so the agent did not take it.", "Wait for the person to hand control back, then retry, or call handoff so they know what is waiting.")
    }
    if (result.refusal.code === "sensitive_handoff_active") {
      throw browseError("SENSITIVE_HANDOFF_ACTIVE", "A sensitive hand-off is active on the screen, so the agent did not take control.", "Wait for the person to finish the sensitive step and hand back, then retry.")
    }
    throw screenError("SCREEN_UNAVAILABLE", `The coordinator refused the agent's control lease (${result.refusal.code}: ${result.refusal.message}).`, "Check the screen is available and the coordinator's token, then retry.")
  }

  /** `POST /v1/screens/{id}/lease` with `release`, so the person's pre-emption is not held open by this agent. */
  async release(screenId: string | undefined, sessionId: string, signal: AbortSignal): Promise<void> {
    const id = screenId ?? (await this.resolveScreenId(signal))
    const body = { action: "release", holder: "agent", sessionId }
    const result = await request(this.config, this.path(id, "/lease"), { method: "POST", body: JSON.stringify(body) }, signal, STATE_TIMEOUT_MS)
    if (!refused(result)) return
    // A release loses no work: a screen already held by the person is what the release wanted.
    if (result.refusal.code === "control_held_by_person") return
    throw screenError("SCREEN_UNAVAILABLE", `The coordinator refused to release the agent's control lease (${result.refusal.code}: ${result.refusal.message}).`, "Retry once; if it persists, check the host's screen coordinator.")
  }

  /**
   * `GET /v1/screens/{id}/wait?mode=control`: parks until the person no longer holds the screen. The coordinator
   * answers the summary the wait ended on; a summary that still names the person is not the end of the wait.
   */
  async waitForControl(screenId: string | undefined, signal: AbortSignal, timeoutMs = STATE_TIMEOUT_MS): Promise<ScreenSummary> {
    const id = screenId ?? (await this.resolveScreenId(signal))
    const query = `?mode=control&timeoutMs=${Math.max(0, Math.trunc(timeoutMs))}`
    const result = await request(this.config, this.path(id, `/wait${query}`), { method: "GET" }, signal, timeoutMs + 5_000)
    if (refused(result)) throw screenError("SCREEN_UNAVAILABLE", `The coordinator refused the wait for control (${result.refusal.code}: ${result.refusal.message}).`, "Retry once; if it persists, check the host's screen coordinator.")
    const summary = parseScreenSummary(await result.json().catch(() => undefined), id)
    if (summary.holder === "person") {
      throw browseError("CONTROL_HELD_BY_PERSON", "A person still holds control of the screen.", "Wait for the person to hand control back, then retry.")
    }
    return summary
  }

  /**
   * `POST /v1/screens/{id}/handoff` with `request`, then `GET /v1/screens/{id}/wait?mode=handoff&handoffId=…` until the
   * person completes, declines or cancels it. A sensitive hand-off pauses capture on the coordinator's side too.
   */
  async handoff(
    input: { readonly screenId?: string; readonly sessionId: string; readonly reason: string; readonly sensitive: boolean; readonly signal: AbortSignal; readonly timeoutMs?: number },
  ): Promise<{ readonly outcome: ScreenHandoffOutcome; readonly handoffId?: string; readonly screenId: string }> {
    const id = input.screenId ?? (await this.resolveScreenId(input.signal))
    const timeoutMs = input.timeoutMs ?? HANDOFF_TIMEOUT_MS
    const body = { action: "request", sessionId: input.sessionId, reason: input.reason, sensitive: input.sensitive }
    let asked: Awaited<ReturnType<typeof request>>
    try {
      asked = await request(this.config, this.path(id, "/handoff"), { method: "POST", body: JSON.stringify(body) }, input.signal, STATE_TIMEOUT_MS)
    } catch (error) {
      throw uncertainHandoffError(`The hand-off request on screen ${id} could not be confirmed; the outcome is uncertain (${reasonOf(error)}). Do not retry automatically.`)
    }
    if (refused(asked)) {
      throw screenError(
        "SCREEN_UNAVAILABLE",
        `The coordinator refused the hand-off request on screen ${id} (${asked.refusal.code}: ${asked.refusal.message}); nothing was filed.`,
        "Check the screen is available and the person's rules allow the hand-off, then retry.",
      )
    }
    const requested = (await asked.json().catch(() => undefined)) as unknown
    const handoff = isRecord(requested) && isRecord(requested.handoff) ? (requested.handoff as Record<string, unknown>) : isRecord(requested) ? (requested as Record<string, unknown>) : undefined
    const handoffId = typeof handoff?.id === "string" && handoff.id !== "" ? handoff.id : undefined
    // A coordinator that already answers the outcome (a declined request, say) needs no wait.
    const immediate = typeof handoff?.status === "string" ? handoff.status : undefined
    const settled = outcomeOf(immediate)
    if (settled !== undefined) return { outcome: settled, screenId: id, ...(handoffId === undefined ? {} : { handoffId }) }
    if (handoffId === undefined) {
      throw uncertainHandoffError(
        `The coordinator accepted the hand-off request on screen ${id} but named no hand-off to wait on; the outcome is uncertain. Do not retry automatically.`,
      )
    }
    const query = `?mode=handoff&handoffId=${encodeURIComponent(handoffId)}&timeoutMs=${Math.max(0, Math.trunc(timeoutMs))}`
    let waited: Awaited<ReturnType<typeof request>>
    try {
      waited = await request(this.config, this.path(id, `/wait${query}`), { method: "GET" }, input.signal, timeoutMs + 5_000)
    } catch (error) {
      throw uncertainHandoffError(
        `The hand-off request ${handoffId} on screen ${id} was filed, but its wait failed; the outcome is uncertain (${reasonOf(error)}). Do not retry automatically.`,
      )
    }
    if (refused(waited)) {
      throw uncertainHandoffError(
        `The hand-off request ${handoffId} on screen ${id} was filed, but the coordinator refused the wait (${waited.refusal.code}: ${waited.refusal.message}); the outcome is uncertain. Do not retry automatically.`,
      )
    }
    let summary: ScreenSummary
    try {
      summary = parseScreenSummary(await waited.json().catch(() => undefined), id)
    } catch (error) {
      throw uncertainHandoffError(
        `The hand-off wait for ${handoffId} on screen ${id} returned a malformed answer (${reasonOf(error)}); the outcome is uncertain. Do not retry automatically.`,
      )
    }
    // The person still being at the screen is a completed wait and a hand-off that is not over is a failure to read.
    if (summary.handoff === null) {
      throw uncertainHandoffError(
        `The hand-off wait for ${handoffId} on screen ${id} ended without a hand-off state; the outcome is uncertain. Do not retry automatically.`,
      )
    }
    if (summary.handoff.id !== handoffId) {
      const seen = summary.handoff.id === "" ? "an unidentified hand-off" : `hand-off "${summary.handoff.id}"`
      throw uncertainHandoffError(
        `The hand-off wait for ${handoffId} on screen ${id} answered for ${seen}, not the filed request; the outcome is uncertain. Do not retry automatically.`,
      )
    }
    const outcome = outcomeOf(summary.handoff.status)
    if (outcome === undefined) {
      throw uncertainHandoffError(
        `The hand-off wait for ${handoffId} on screen ${id} ended in the state "${summary.handoff.status}"; the outcome is uncertain. Do not retry automatically.`,
      )
    }
    return { outcome, screenId: id, handoffId }
  }
}

/** A hand-off status in the coordinator's three words, or undefined while it is still open. */
function outcomeOf(status: string | undefined): ScreenHandoffOutcome | undefined {
  if (status === "completed") return "completed"
  if (status === "declined") return "declined"
  if (status === "cancelled") return "cancelled"
  return undefined
}
