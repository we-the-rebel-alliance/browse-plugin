// The report's builder: the facts setup resolved, the live host reads and the manifest's own access rules. This module
// is in the server half only; the terminal UI imports report.ts, which describes and prints what this builds.
import type { Plugin } from "@opencode/plugin"
import { effectFor, rulesFor, type PermissionRule } from "@we-the-rebel-alliance/plugin-contract/access"
import { hostInRange, type Manifest, type MethodItem } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { errorText, PINNED_VERSION, SERVER_NAME } from "./constants.js"
import type { BrowseStatus } from "./provider/binary.js"
import type { ManagedStatus } from "./provider/managed.js"
import { recordingNextStep } from "./provider/recording.js"
import type { BinaryFacts, Report, ReportFacts, HostCheck, AccessLevel, State } from "./report.js"
import { shortReason } from "./redact.js"
import type { ServerSource } from "./provider/server.js"
import { VERSION } from "./version.js"

const NOTHING_TO_DO = "Nothing to do."
const LISTED_UNKNOWN = 20
const SAFE_NAME = /^[a-z][a-z0-9_]{0,63}$/
const PLUGIN_NAME = "github:we-the-rebel-alliance/browse-plugin"

const STATE_OF = { connected: "connected", pending: "connecting", failed: "failed", disabled: "disabled", needs_auth: "failed" } as const

/** The manifest's pass-through tools, by upstream name. */
const toolNames = (manifest: Manifest): readonly string[] =>
  Object.keys(manifest.methods).filter((method) => method.startsWith("mcp:")).map((method) => method.slice("mcp:".length))

/** The target the configured browser mode drives. */
const IMPLIED_TARGET = { real: "real", managed: "managed", device: "device" } as const

/**
 * The browser target this install actually drives: the configured `browser` mode. `defaultTarget` is reported as
 * configured metadata only; it neither selects nor binds a target and is never shown as the active one.
 */
function targetsOf(mode: "real" | "managed" | "device", options: { readonly defaultTarget?: string } = {}): { readonly available: readonly string[]; readonly default: string | null; readonly configured: string | null } {
  return {
    available: [IMPLIED_TARGET[mode]],
    default: IMPLIED_TARGET[mode],
    configured: options.defaultTarget ?? null,
  }
}

/** Every tool this plugin accounts for in the `browse` namespace: the server's tools and its own methods. */
const classifiedNames = (manifest: Manifest): readonly string[] =>
  Object.keys(manifest.methods).map((method) => (method.startsWith("mcp:") ? method.slice("mcp:".length) : method))

/** The effect counts of the generated rules: what runs, what asks, what is off, for the pass-through tools. */
function accessCounts(manifest: Manifest, level: AccessLevel) {
  const counts = { run: 0, ask: 0, off: 0 }
  for (const method of toolNames(manifest)) {
    const item = manifest.methods[`mcp:${method}`] as MethodItem
    const effect = effectFor(item, level)
    if (effect === "allow") counts.run += 1
    else if (effect === "ask") counts.ask += 1
    else counts.off += 1
  }
  return counts
}

/** The block to paste into an agent that lacks the generated rules: the contract's own rules, never a copy. */
export function agentRules(manifest: Manifest, level: AccessLevel): string {
  const rules: readonly PermissionRule[] = rulesFor(manifest, level)
  return rules.map((rule, index) => `  ${JSON.stringify(rule)}${index < rules.length - 1 ? "," : ""}`).join("\n")
}

export function buildReport(manifest: Manifest, facts: ReportFacts): Report {
  const conflict = facts.source?.type === "conflict"
  const binaryState: State | undefined = facts.binaryProblem
    ? /^BINARY_MISSING|^UNSUPPORTED_PLATFORM/.test(facts.binaryProblem)
      ? "not_configured"
      : "failed"
    : undefined
  const hostOutside = facts.host.version === null || !hostInRange(facts.host.version)
  const deviceFailed =
    facts.mode === "device" &&
    ((facts.problems ?? []).some((problem) => problem.startsWith("OPTIONS_INVALID") || problem.startsWith("DEVICE_TOOL_REFUSED")) ||
      facts.server?.status === "failed")
  const state: State = conflict
    ? "conflict"
    : hostOutside && facts.server === undefined
      ? "host_untested"
      : facts.mode === "device"
        ? deviceFailed
          ? "failed"
          : facts.server !== undefined
            ? STATE_OF[facts.server.status]
            : "not_configured"
        : binaryState ?? (facts.server ? STATE_OF[facts.server.status] : "not_configured")
  const listed = facts.tools ?? []
  const known = new Set(classifiedNames(manifest))
  const unknown = listed.filter((tool) => !known.has(tool))
  const probe = facts.probe
  const binary: BinaryFacts = {
    ...facts.binary,
    version: probe?.version ?? facts.binary.version,
    tested: probe?.tested ?? (facts.binary.source === "package" && facts.binary.version === PINNED_VERSION),
  }
  const serverProblems: string[] = []
  if (facts.server?.status === "failed") {
    const detail = shortReason(facts.server.error ?? "unknown error") ?? "unknown error"
    serverProblems.push(`SERVER_NOT_REGISTERED: the ${SERVER_NAME} MCP server failed (${detail}). Next step: Run /browse-doctor and fix the first failed check.`)
  } else if (facts.server?.status === "pending") {
    serverProblems.push("the server is still connecting")
  } else if (facts.server?.status === "disabled") {
    serverProblems.push(`the ${SERVER_NAME} MCP server is disabled`)
  } else if (facts.server?.status === "needs_auth") {
    serverProblems.push("Browse needs a sign-in.")
  }

  const status = {
    version: VERSION,
    state,
    ...(facts.server?.status === "failed" && facts.server.error ? { error: shortReason(facts.server.error) } : {}),
    ...(facts.source ? { source: facts.source } : {}),
    host: facts.host,
    binary,
    relay: facts.relay ?? { running: false, version: null, stale: false },
    extension: facts.extension ?? { connected: false, version: null, pairingState: null, compatible: null, nextStep: null },
    mode: facts.mode,
    ...(facts.managed ? { managed: facts.managed } : {}),
    ...(facts.recording ? { recording: facts.recording } : {}),
    targets: facts.targets ?? targetsOf(facts.mode, { ...(facts.options?.defaultTarget === undefined ? {} : { defaultTarget: facts.options.defaultTarget }) }),
    ...(facts.screens ? { screens: facts.screens } : {}),
    legacy: facts.legacy === true,
    tools: listed.length,
    unknownCount: unknown.length,
    unknownTools: unknown.filter((name) => SAFE_NAME.test(name)).slice(0, LISTED_UNKNOWN),
    unguardedAgents: [...facts.unguardedAgents],
    access: accessCounts(manifest, facts.level),
    accessMode: facts.level,
    problems: [...new Set([...(facts.binaryProblem ? [facts.binaryProblem] : []), ...serverProblems, ...(facts.problems ?? [])])],
    updates: facts.updates ?? { autoUpdate: null, available: null },
  }
  return { ...status, nextStep: nextStepOf(manifest, status, { statusProblem: facts.statusProblem }) }
}

function nextStepOf(manifest: Manifest, status: Omit<Report, "nextStep">, extra: { statusProblem?: string }): string {
  const fatal = status.problems.find((problem) => problem.startsWith("OPTIONS_INVALID"))
  if (fatal) return fatal.split(" Next step: ")[1] ?? "Fix the plugin options, then restart OpenCode."
  if (status.state === "conflict") {
    const source = status.source as Extract<ServerSource, { type: "conflict" }>
    return `Your OpenCode config defines mcp.servers.${SERVER_NAME} as ${source.command}, but this plugin registers the pinned binary. Every tool of that server is denied; remove the entry, then restart OpenCode, or set the plugin's "path" option to the binary you mean.`
  }
  if (status.legacy) {
    return `An older "opencode-browser" MCP server is still configured, and its tools are denied by this plugin. Remove that entry from opencode.json, then restart OpenCode.`
  }
  if (status.state === "host_untested") return `Use OpenCode ${manifest.plugin.host.opencode}; this release is untested and still starts.`
  if (status.state === "not_configured") {
    if (status.mode === "device") {
      return "Connect a desktop browser over OpenCode's /api/experimental/client-mcp, or set \"browser\" to \"real\" or \"managed\"."
    }
    const unregistered = status.problems.find((problem) => problem.startsWith("SERVER_NOT_REGISTERED: "))
    if (unregistered) return unregistered.slice("SERVER_NOT_REGISTERED: ".length)
    return status.problems.find((problem) => problem.startsWith("BINARY_MISSING") || problem.startsWith("UNSUPPORTED_PLATFORM"))?.split(" Next step: ")[1] ?? "Run /browse-install, then restart OpenCode."
  }
  if (status.state === "failed") {
    return status.error
      ? `the ${SERVER_NAME} MCP server failed (${status.error.length > 105 ? `${status.error.slice(0, 104)}…` : status.error}). Run /browse-doctor.`
      : (status.problems[0]?.split(" Next step: ")[1] ?? "Run /browse-doctor and fix the first failed check.")
  }
  if (status.state === "disabled") return `The ${SERVER_NAME} MCP server is disabled. Enable it in /mcps, or remove "disabled": true from mcp.servers.${SERVER_NAME} in opencode.json.`
  if (status.state === "connecting") return `Ask again in a few seconds; if this stays, check whether another plugin removes the ${SERVER_NAME} server.`
  if (status.mode === "device") {
    if (status.unguardedAgents.length) {
      return `Put the default rules shown by /browse-status first in each listed agent's own permissions, in opencode.json or the agent's Markdown file, followed by your top-level rules for Browse tools.`
    }
    return "Nothing to do."
  }
  if (status.binary.source === "option" && status.binary.version !== null && !status.binary.tested) {
    return `The binary at ${status.binary.path} is browse ${status.binary.version}, not the pinned ${PINNED_VERSION}. Remove the "path" option to use the pinned release.`
  }
  if (status.mode === "managed") {
    const managed = status.managed
    if (managed?.state === "not_installed") {
      return `Managed mode needs Chrome for Testing ${managed.chromiumPin?.version ?? ""}. Run /browse-install-browser to download and verify it (about ${Math.round((managed.chromiumPin?.bytes ?? 0) / 1_000_000)} MB), or set "chromiumPath".`
    }
    if (managed?.state === "failed") return `The managed browser failed: ${managed.lastError ?? "see the browser log"}. Run /browse-doctor.`
    if (managed?.state === "starting") return "The managed browser is starting. Run /browse-status again in a few seconds."
    if (managed?.state === "running" && managed.chromium.source === "option" && !managed.chromium.verified) {
      return `The managed browser at ${managed.chromium.path} is your own Chromium ${managed.chromium.version}; its digest is not pinned. Remove "chromiumPath" to use the pinned Chrome for Testing.`
    }
  }
  const relayProblem = status.problems.find((problem) => problem.startsWith("RELAY_FAILED"))
  if (relayProblem) return relayProblem.split(" Next step: ")[1] ?? "Run /browse-doctor."
  if (!status.relay.running) return `The browse relay is not running. Ask the agent to read a page with snapshot or hand off a person-only step, or run \`browse status\` in a terminal.`
  if (!status.extension.connected) {
    if (status.extension.nextStep) return status.extension.nextStep
    return status.mode === "managed"
      ? "The managed browser is running but not paired. Run /browse-doctor; if it persists, delete the managed profile or run /browse-status for the next step."
      : "Pair the browse extension: run `browse pair` in a terminal, then enter the code on the extension's options page."
  }
  if (status.unknownCount > 0) {
    return `Browse lists ${status.unknownCount} tool(s) this plugin does not classify, and the plugin's guard refuses unclassified tools. Update ${PLUGIN_NAME} to a release that classifies them.`
  }
  if (status.unguardedAgents.length) {
    return `Put the default rules shown by /browse-status first in each listed agent's own permissions, in opencode.json or the agent's Markdown file, followed by your top-level rules for Browse tools.`
  }
  const recording = recordingNextStep(status.recording)
  if (recording) return recording
  if (status.updates.available) return `browse ${status.updates.available} is available. Update this plugin to move to it; the pinned binary does not update itself.`
  if (extra.statusProblem) return `\`browse status\` did not answer: ${extra.statusProblem}. Run /browse-doctor.`
  return NOTHING_TO_DO
}

/** The host APIs the live report reads. All are public: `ctx.mcp`, `ctx.agent` and `ctx.tool`. */
interface ReportContext {
  readonly mcp: Pick<Plugin.Context["mcp"], "list">
  readonly tool: Pick<Plugin.Context["tool"], "list">
}

/**
 * Reads the live facts through public host APIs, plus the engine's cached `browse status --json` and the managed
 * browser's state. Never drives the browser: the report is observational and starts nothing.
 */
export async function readReport(
  manifest: Manifest,
  ctx: ReportContext,
  facts: Omit<ReportFacts, "host" | "level" | "unguardedAgents" | "mode" | "binary" | "managed"> & {
    readonly host: HostCheck
    readonly level: AccessLevel
    readonly mode: "real" | "managed"
    readonly binary: BinaryFacts
    readonly unguardedAgents: readonly string[]
    readonly live: () => Promise<{ status?: BrowseStatus; reason?: string }>
    readonly managed?: () => ManagedStatus | undefined
  },
) {
  const [servers, tools] = await Promise.all([ctx.mcp.list(), ctx.tool.list()])
  const server = servers.data.find((entry) => entry.name === SERVER_NAME)
  // OpenCode lists a registered server a moment after the start: until then it is still connecting.
  const waiting =
    facts.binary.path !== null &&
    facts.source?.type !== "conflict" &&
    !(facts.problems ?? []).some((problem) => problem.startsWith("SERVER_NOT_REGISTERED"))
  const legacy = servers.data.some((entry) => entry.name === "opencode-browser")
  const { live, managed, ...rest } = facts
  const liveResult = await live()
  const status = liveResult.status
  return buildReport(manifest, {
    ...rest,
    ...(server ? { server: server.status } : waiting ? { server: { status: "pending" as const } } : {}),
    legacy: rest.legacy === true || legacy,
    ...(managed?.() ? { managed: managed() } : {}),
    ...(status
      ? {
          relay: status.relay,
          extension: {
            connected: status.extension.connected,
            version: status.extension.version,
            pairingState: status.extension.pairingState,
            compatible: status.extension.protocolCompatible,
            nextStep: status.extension.nextStep,
          },
          updates: { autoUpdate: status.autoUpdate, available: status.updateAvailable },
        }
      : {}),
    ...(status?.relayError
      ? { statusProblem: shortReason(status.relayError), problems: [...(rest.problems ?? []), errorText("RELAY_FAILED", `The browse relay reported an error (${shortReason(status.relayError)}).`, "Run /browse-doctor.")] }
      : liveResult.reason
        ? { statusProblem: shortReason(liveResult.reason) }
        : {}),
    tools: tools.filter((tool) => tool.options?.namespace === SERVER_NAME).map((tool) => tool.name),
  })
}

