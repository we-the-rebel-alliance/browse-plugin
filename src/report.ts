// Browse's diagnostic report: its shape, the one text `/browse-status` prints, and the status dialog's RPC
// definition. This module is inlined into the terminal-UI bundle too, so it imports no contract module: the report is
// built in the server half (report-build.ts) and this half only describes and prints it.
import type { Manifest } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { SERVER_NAME } from "./constants.js"
import type { ManagedStatus } from "./provider/managed.js"
import { formatRecording, type RecordingReadiness } from "./provider/recording.js"

const strings = { type: "array", items: { type: "string" } }
const count = { type: "integer", minimum: 0 }
const nullableString = { type: ["string", "null"] }
const nullableBoolean = { type: ["boolean", "null"] }

/** OpenCode's version as this plugin reports it: the `host` fields every plugin of this family shares. */
export interface HostCheck {
  /** OpenCode's version, or null when it reports none. */
  readonly version: string | null
  /** The supported range, `capabilities.plugin.host.opencode`. */
  readonly range: string
  /** True only for a release every check runs on. */
  readonly tested: boolean
}

/** The host fields from the manifest and the version the host reports. */
export function hostOf(manifest: Manifest, version: string): HostCheck {
  return {
    version: version === "" ? null : version,
    range: manifest.plugin.host.opencode,
    tested: manifest.plugin.host.tested.some((tested) => tested === version),
  }
}

export type State = "connected" | "connecting" | "failed" | "disabled" | "not_configured" | "conflict" | "host_untested"

export interface BinaryFacts {
  readonly path: string | null
  readonly version: string | null
  readonly source: "package" | "option" | "environment" | null
  readonly verified: boolean
  /** True only for the release this plugin pins and ships. */
  readonly tested: boolean
  readonly supported: boolean
}

interface RelayFacts {
  readonly running: boolean
  readonly version: string | null
  readonly stale: boolean
}

interface ExtensionFacts {
  readonly connected: boolean
  readonly version: string | null
  readonly pairingState: string | null
  readonly compatible: boolean | null
  readonly nextStep: string | null
}

/** What the report is built from. The TUI fills what it can see; fields it cannot see stay undefined. */
export interface ReportFacts {
  readonly server?: { readonly status: "connected" | "pending" | "disabled" | "failed" | "needs_auth"; readonly error?: string }
  readonly source?: import("./provider/server.js").ServerSource
  readonly host: HostCheck
  readonly level: AccessLevel
  readonly binary: BinaryFacts
  readonly binaryProblem?: string
  readonly probe?: { readonly version: string | null; readonly tested: boolean } | null
  readonly relay?: RelayFacts
  readonly extension?: ExtensionFacts
  readonly statusProblem?: string
  readonly legacy?: boolean
  readonly mode: "real" | "managed" | "device"
  readonly managed?: ManagedStatus
  readonly recording?: RecordingReadiness
  /** The browser target this mode can drive, and a report-only defaultTarget label if one is configured. */
  readonly targets?: { readonly available: readonly string[]; readonly default: string | null; readonly configured: string | null }
  /** The screen coordinator this host published, when it did. */
  readonly screens?: { readonly url: string; readonly screenId: string; readonly holder: string | null }
  /** Report-only option labels, never a target selection. */
  readonly options?: { readonly defaultTarget?: string }
  readonly tools?: readonly string[]
  readonly unguardedAgents: readonly string[]
  readonly problems?: readonly string[]
  readonly updates?: { readonly autoUpdate: string | null; readonly available: string | null }
}

export interface Report {
  readonly version: string
  readonly state: State
  readonly error?: string
  readonly source?: import("./provider/server.js").ServerSource
  readonly host: HostCheck
  readonly binary: BinaryFacts
  readonly relay: RelayFacts
  readonly extension: ExtensionFacts
  readonly mode: "real" | "managed" | "device"
  readonly managed?: ManagedStatus
  readonly recording?: RecordingReadiness
  /** The browser target this mode can drive, and the report-only defaultTarget label when configured. */
  readonly targets: { readonly available: readonly string[]; readonly default: string | null; readonly configured: string | null }
  /** The screen coordinator this host published, when it did. */
  readonly screens?: { readonly url: string; readonly screenId: string; readonly holder: string | null }
  readonly legacy: boolean
  readonly tools: number
  readonly unknownCount: number
  readonly unknownTools: readonly string[]
  readonly unguardedAgents: readonly string[]
  readonly access: { readonly run: number; readonly ask: number; readonly off: number }
  /** The access option in force, which the dialog's Access row names. */
  readonly accessMode: AccessLevel
  readonly problems: readonly string[]
  readonly updates: { readonly autoUpdate: string | null; readonly available: string | null }
  readonly nextStep: string
}


/** The three access levels (contract §6), as the report names them. */
export type AccessLevel = "all" | "ask-changes" | "read-only"
const STATE_TEXT: Record<State, string> = {
  connected: "connected",
  connecting: "connecting",
  failed: "failed",
  disabled: "disabled",
  not_configured: "not configured",
  conflict: "conflict",
  host_untested: "host untested",
}

function sourceText(source: import("./provider/server.js").ServerSource) {
  if (source.type === "plugin") return `${source.command}, registered by this plugin`
  if (source.type === "adopted") return `${source.command}, your own mcp.servers.${SERVER_NAME}, used with the pinned binary`
  return `your mcp.servers.${SERVER_NAME} points at ${source.command}`
}

function binaryText({ binary }: Report) {
  const { path, version, source, verified, tested } = binary
  if (path === null) return "none"
  const flags = [verified ? "verified at startup" : "unverified", tested ? "pinned" : "untested"].join(", ")
  const origin = source === "option" ? "your path option" : source === "environment" ? "the test seam" : "the release"
  return `browse ${version ?? "unknown version"} (${flags}; ${origin}) · ${path}`
}

function extensionText({ extension }: Report) {
  if (extension.connected) return `paired and connected${extension.version ? ` · ${extension.version}` : ""}${extension.compatible === false ? " · protocol incompatible" : ""}`
  if (extension.pairingState === "unpaired") return "not paired"
  if (extension.pairingState) return `not connected (${extension.pairingState})`
  return "not connected"
}

function relayText({ relay }: Report) {
  if (!relay.running) return "stopped"
  return `running${relay.version ? ` · ${relay.version}` : ""}${relay.stale ? " · stale build" : ""} · auto-update off`
}

function managedText({ managed }: Report) {
  if (managed === undefined) return undefined
  const chromium = managed.chromium.path === null
    ? `none${managed.chromiumPin ? ` (pinned Chrome for Testing ${managed.chromiumPin.version}${managed.chromiumPin.supported ? "" : ", no build for this platform"})` : ""}`
    : `Chrome for Testing ${managed.chromium.version} (${managed.chromium.verified ? "verified" : "unverified, your own"}; ${managed.chromium.source}) · ${managed.chromium.path}`
  const running = managed.state === "running" && managed.pid !== null ? ` · pid ${managed.pid}${managed.headless ? " · headless" : " · headed"}` : ""
  return `${managed.state}${running} · extension ${managed.extension.version ?? "unknown"} · ${chromium}`
}

const ACCESS_TEXT = (status: Report) => `${status.access.run} run · ${status.access.ask} ask · ${status.access.off} off; option access is "${status.accessMode}"`

/** The active mode's target, plus any report-only defaultTarget label without pretending it selects one. */
function targetsText({ targets }: Report): string {
  const available = targets.available.length === 0 ? "none" : targets.available.join(", ")
  const active = targets.default === null ? `${available} (no active target)` : `${available} (mode target ${targets.default})`
  return targets.configured === null ? active : `${active}; defaultTarget "${targets.configured}" is report-only and selects nothing`
}

/** The host's screen coordinator, and who holds its screen, when this host published one. */
const screensText = ({ screens }: Report): string | undefined =>
  screens === undefined ? undefined : `${screens.url} (screen ${screens.screenId}${screens.holder === null ? "" : `, control ${screens.holder}`})`

function toolsText({ tools, unknownCount, unknownTools }: Report) {
  if (unknownCount === 0) return `${tools} available, 0 unknown`
  const more = unknownCount - unknownTools.length
  const names = unknownTools.length ? `: ${unknownTools.join(", ")}${more > 0 ? ` and ${more} more` : ""}` : ""
  return `${tools} available, ${unknownCount} unknown${names} (unclassified tools are refused by the plugin guard)`
}

export function formatReport(status: Report) {
  const managed = managedText(status)
  const device = status.mode === "device"
  const screens = screensText(status)
  const details = [status.error, status.source && sourceText(status.source), status.legacy ? "an older opencode-browser server is configured and denied" : undefined].filter(Boolean).join("; ")
  const lines = [
    "Browse status",
    `- Connection: ${STATE_TEXT[status.state]}${details ? ` (${details})` : ""}`,
    `- Mode: ${device ? "device (remote browser over /api/experimental/client-mcp)" : status.mode === "managed" ? "managed browser" : "real browser (the Web Store extension)"}`,
    `- Access: ${ACCESS_TEXT(status)}`,
    `- Targets: ${targetsText(status)}`,
    `- Browser: ${device ? "a lent Chrome over /api/experimental/client-mcp" : binaryText(status)}`,
  ]
  // In device mode the relay, the extension and recording all live on the person's computer, connected over
  // /api/experimental/client-mcp; this machine runs none of them, so the rows would only say so.
  if (!device) {
    if (managed) lines.push(`- Managed: ${managed}`)
    lines.push(`- Relay: ${relayText(status)}`, `- Extension: ${extensionText(status)}`, `- Recording: ${formatRecording(status.recording)}`)
  }
  if (screens !== undefined) lines.push(`- Screen: ${screens}`)
  lines.push(
    `- Tools: ${toolsText(status)}`,
    `- Agents without default rules: ${status.unguardedAgents.length ? status.unguardedAgents.join(", ") : "none"}`,
    `- OpenCode: ${status.host.version ?? "unknown version"} (${status.host.tested ? "tested" : "untested"}; supported release ${status.host.range})${status.problems.length ? `. ${status.problems.join(" ")}` : ""}`,
    `- Next step: ${status.nextStep}`,
  )
  return lines.join("\n")
}

/** The report's shape, reused by the handler's output and the status dialog's RPC call. */
export const REPORT_SCHEMA: Record<string, unknown> = {
  type: "object",
  required: ["version", "state", "mode", "legacy", "host", "binary", "relay", "extension", "targets", "tools", "unknownCount", "unknownTools", "unguardedAgents", "access", "problems", "updates", "nextStep"],
  properties: {
    version: { type: "string" },
    state: { enum: ["connected", "connecting", "failed", "disabled", "not_configured", "conflict", "host_untested"] },
    mode: { enum: ["real", "managed", "device"] },
    legacy: { type: "boolean" },
    error: { type: "string" },
    targets: {
      type: "object",
      required: ["available", "default", "configured"],
      properties: { available: strings, default: nullableString, configured: nullableString },
    },
    screens: {
      type: "object",
      required: ["url", "screenId", "holder"],
      properties: { url: { type: "string" }, screenId: { type: "string" }, holder: nullableString },
    },
    source: {
      type: "object",
      required: ["type"],
      properties: { type: { enum: ["plugin", "adopted", "conflict"] }, command: { type: "string" }, expected: { type: "string" } },
    },
    host: {
      type: "object",
      required: ["version", "range", "tested"],
      properties: { version: nullableString, range: { type: "string" }, tested: { type: "boolean" } },
    },
    binary: {
      type: "object",
      required: ["path", "version", "source", "verified", "tested", "supported"],
      properties: {
        path: nullableString,
        version: nullableString,
        source: { enum: ["package", "option", "environment", null] },
        verified: { type: "boolean" },
        tested: { type: "boolean" },
        supported: { type: "boolean" },
      },
    },
    relay: {
      type: "object",
      required: ["running", "version", "stale"],
      properties: { running: { type: "boolean" }, version: nullableString, stale: { type: "boolean" } },
    },
    extension: {
      type: "object",
      required: ["connected", "version", "pairingState", "compatible", "nextStep"],
      properties: { connected: { type: "boolean" }, version: nullableString, pairingState: nullableString, compatible: nullableBoolean, nextStep: nullableString },
    },
    recording: {
      type: "object",
      required: ["ffmpeg", "toolbar"],
      properties: {
        ffmpeg: {
          type: "object",
          required: ["found", "path", "version"],
          properties: { found: { type: "boolean" }, path: nullableString, version: nullableString },
        },
        toolbar: { type: "object", required: ["ready"], properties: { ready: { type: "boolean" } } },
      },
    },
    managed: {
      type: "object",
      required: ["state", "chromium", "extension", "profile", "pid", "headless", "lastError"],
      properties: {
        state: { enum: ["stopped", "starting", "running", "not_installed", "failed"] },
        chromium: {
          type: "object",
          required: ["path", "version", "source", "verified"],
          properties: { path: nullableString, version: nullableString, source: { enum: ["installed", "option", null] }, verified: { type: "boolean" } },
        },
        chromiumPin: {
          type: "object",
          required: ["version", "supported"],
          properties: { version: { type: "string" }, supported: { type: "boolean" }, bytes: { type: "integer", minimum: 0 } },
        },
        extension: {
          type: "object",
          required: ["version", "directory"],
          properties: { version: nullableString, directory: nullableString },
        },
        profile: { type: "string" },
        pid: { type: ["integer", "null"] },
        headless: { type: "boolean" },
        lastError: nullableString,
      },
    },
    tools: count,
    unknownCount: count,
    unknownTools: strings,
    unguardedAgents: strings,
    access: {
      type: "object",
      required: ["run", "ask", "off"],
      properties: { run: count, ask: count, off: count },
    },
    problems: strings,
    updates: {
      type: "object",
      required: ["autoUpdate", "available"],
      properties: { autoUpdate: nullableString, available: nullableString },
    },
    nextStep: { type: "string" },
  },
}

/** The status dialog's RPC definition: the contract's one RPC id, and the `report` method the dialog reads. */
export const ReportRpc = {
  id: "browse",
  methods: {
    report: {
      input: { type: "object", properties: {}, additionalProperties: false },
      output: REPORT_SCHEMA,
    },
  },
  events: {},
} as const
