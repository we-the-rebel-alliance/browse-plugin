// The browse provider: the pinned binary, the MCP server it serves, the managed browser and the live reads status and
// the doctor use. Everything here talks to browse, Chromium or the host's public APIs; the contract's doors are wired by
// `register` in ../index.ts.
import type { Plugin } from "@opencode/plugin"
import type { Manifest } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { errorText, isPluginCode, SERVER_NAME } from "../constants.js"
import type { Options, ParseResult } from "../options.js"
import { packageRoot } from "../package.js"
import { hostOf, type HostCheck, type Report } from "../report.js"
import { buildReport, readReport } from "../report-build.js"
import { probeVersion, readStatus, resolveBinary, verifyBinaryNow, type BinaryInfo, type BrowseStatus, type Probe } from "./binary.js"
import { installScreenGuard, type ScreenGuardContext } from "./computer.js"
import { deviceToolDefinitions } from "./device.js"
import { mergeExtensionOrigins, unpackedExtensionOrigin } from "./extension.js"
import { ManagedBrowser } from "./managed.js"
import { detectRecording, type RecordingReadiness } from "./recording.js"
import { ScreenClient, screenConfigOf } from "./screens.js"
import { createSensitiveTracker } from "./sensitive.js"
import { registerServer, serverCommand, serverEnvironment, type ServerSource } from "./server.js"

/** A small cache so a status read and a doctor run close together do not shell out twice. */
function cachedLive(bin: string | undefined, timeoutMs: number) {
  let value: { at: number; status?: BrowseStatus; reason?: string } | undefined
  return async (force = false) => {
    if (bin === undefined) return { reason: "there is no browse binary to ask" }
    if (!force && value !== undefined && Date.now() - value.at < 3_000) return value
    const next = await readStatus(bin, timeoutMs)
    value = { at: Date.now(), ...next }
    return next
  }
}

/**
 * Resolves the coordinator's screen id and reads who holds it, for a report's row. A coordinator that cannot answer
 * leaves the holder null: the report says where the screen is without claiming who has it, and never fails because a
 * host is between restarts.
 */
async function screenFact(client: ScreenClient): Promise<{ readonly url: string; readonly screenId: string; readonly holder: string | null }> {
  const signal = AbortSignal.timeout(2_000)
  let holder: string | null = null
  try {
    await client.resolveScreenId(signal)
    const summary = await client.read(undefined, signal)
    holder = summary.holder
  } catch {
    holder = null
  }
  return { url: client.url, screenId: client.screenId, holder }
}

/** What setup builds once: the provider calls, the live reads and the problems status reports. */
export interface BrowseProvider {
  readonly options: Options | undefined
  readonly host: HostCheck
  readonly binary: BinaryInfo | undefined
  readonly managed: ManagedBrowser | undefined
  /** Device mode (`browser: "device"`): remote Chrome lent over OpenCode's `/api/experimental/client-mcp`. */
  readonly deviceMode: boolean
  /** The screen coordinator this host published, when it did; a report names it and no request is made without it. */
  readonly screens: ScreenClient | undefined
  readonly recording: RecordingReadiness | undefined
  /** The diagnostic report, with the agents the caller read from its own call. */
  readonly report: (unguardedAgents: readonly string[], extraProblems?: readonly string[]) => Promise<Report>
  readonly live: (force?: boolean) => Promise<{ status?: BrowseStatus; reason?: string }>
  readonly problems: () => readonly string[]
  readonly dispose: () => Promise<void>
}

/**
 * Builds the provider. A bad option never throws the plugin away: it records the problem and leaves the MCP server,
 * the binary and the managed browser unset, so status and the doctor still answer (DR-4). A first-use binary download
 * runs only at access "all"; the other values refuse it and name /browse-install, which downloads at any access value.
 */
export async function createProvider(ctx: Plugin.Context, manifest: Manifest, parsed: ParseResult): Promise<BrowseProvider> {
  const host = hostOf(manifest, ctx.app.version)
  const options = parsed.ok ? parsed.options : undefined
  const deviceMode = options?.browser === "device"
  // The host's screen coordinator, when its configuration names one. Standalone OpenCode names none, so the guard
  // wraps nothing and the hand-off stays the server's own tool.
  const screenConfig = screenConfigOf({ ...(options?.screenUrl === undefined ? {} : { screenUrl: options.screenUrl }), ...(options?.screenId === undefined ? {} : { screenId: options.screenId }) })
  const screens = screenConfig === undefined ? undefined : new ScreenClient(screenConfig)
  const level = options?.access ?? (deviceMode ? "ask-changes" : "all")
  const problems = new Map<string, string>()
  if (!parsed.ok) problems.set("options", parsed.problem)
  const report = (area: string) => (problem: string | undefined) => void (problem ? problems.set(area, problem) : problems.delete(area))

  let binary: BinaryInfo | undefined
  let binaryProblem: string | undefined
  let source: ServerSource | undefined
  let managed: ManagedBrowser | undefined
  let probe: Probe | null = null
  let recording: RecordingReadiness | undefined

  // Re-checks the resolved binary at each use: a released binary must still hash to its pin.
  const verifyBinary = (): BinaryInfo => {
    if (binary === undefined) throw new Error("the browse binary is not resolved")
    binary = verifyBinaryNow(binary, options?.verifyBinary !== false)
    return binary
  }

  // Device mode (`browser: "device"`): a remote desktop browser lends Chrome over OpenCode 2.6.4's
  // `/api/experimental/client-mcp` (`name: "browse"`). No local relay, binary or managed browser is started, and
  // `access` defaults safely to `ask-changes`.
  const sensitiveTracker = createSensitiveTracker()
  if (deviceMode) {
    let screenGuard: { dispose(): Promise<void> } | undefined
    if (options !== undefined && screens !== undefined) {
      screenGuard = await installScreenGuard({ ...(ctx as unknown as Omit<ScreenGuardContext, "screens">), screens }, manifest.plugin.name, sensitiveTracker, { deviceMode: true })
    }
    const allowedDevice = new Set(["status", "report", ...deviceToolDefinitions().map((tool) => tool.name)])
    const reportOf = async (unguardedAgents: readonly string[], extraProblems: readonly string[] = []): Promise<Report> => {
      const [servers, tools] = await Promise.all([ctx.mcp.list(), ctx.tool.list()])
      const server = servers.data.find((entry) => entry.name === SERVER_NAME)
      const listed = tools.filter((tool) => tool.options?.namespace === manifest.plugin.name).map((tool) => tool.name)
      const disallowed = listed.filter((name) => !allowedDevice.has(name))
      const disallowedProblems = disallowed.map((name) =>
        errorText(
          "DEVICE_TOOL_REFUSED",
          `Tool "${name}" is not permitted in device mode on a remote browser.`,
          "Disconnect or update the remote client-mcp server so it exposes only the 13-tool safe remote allowlist.",
        ),
      )
      const screensFact = screens === undefined ? {} : { screens: await screenFact(screens) }
      return buildReport(manifest, {
        host,
        level,
        mode: "device",
        ...(server ? { server: server.status } : {}),
        binary: { path: null, version: null, source: null, verified: false, tested: false, supported: false },
        tools: listed,
        ...(options?.defaultTarget === undefined ? {} : { options: { defaultTarget: options.defaultTarget } }),
        ...screensFact,
        problems: [...problems.values(), ...disallowedProblems, ...extraProblems],
        unguardedAgents,
      })
    }
    return {
      options,
      host,
      binary: undefined,
      managed: undefined,
      deviceMode: true,
      screens,
      recording: undefined,
      report: reportOf,
      live: async () => ({}),
      problems: () => [...problems.values()],
      dispose: async () => {
        await screenGuard?.dispose()
      },
    }
  }

  if (options !== undefined) {
    const firstUse = (): void => {
      if (options.access !== "all") {
        throw new Error(errorText("BINARY_MISSING", "The browse binary is not installed, and access does not allow a first-use download.", "Run /browse-install, then restart OpenCode."))
      }
    }
    try {
      binary = await resolveBinary({ ...(options.path ? { optionPath: options.path } : {}), verify: options.verifyBinary, mayDownload: firstUse })
    } catch (error) {
      const caught = (error as { code?: unknown }).code
      const code = isPluginCode(caught) ? caught : "BINARY_MISSING"
      const message = (error as Error).message.replace(/^[A-Z_]+: /, "").split(" Next step: ")[0] ?? "the browse binary could not be resolved."
      const next = (error as { nextStep?: string }).nextStep ?? "Reinstall the plugin."
      binaryProblem = errorText(code, message, next)
      problems.set("binary", binaryProblem)
    }

    // Managed mode passes `OPENCODE_BROWSER_EXTENSION_ORIGINS` with the bundled extension's derived origin so the
    // browse 0.4.0 relay trusts our branded unpacked extension.
    const managedOrigins = options.browser === "managed" ? mergeExtensionOrigins(options.extensionOrigins, unpackedExtensionOrigin(packageRoot)) : options.extensionOrigins
    const serverOptions = managedOrigins === undefined ? options : { ...options, extensionOrigins: managedOrigins }

    await registerServer(
      ctx.mcp,
      binary === undefined ? undefined : { command: serverCommand(binary), environment: serverEnvironment(serverOptions) },
      (next, problem) => {
        source = next
        report("server")(problem)
      },
    )

    // Managed mode: a separate Chromium and profile, started in the background and stopped on dispose.
    if (binary !== undefined && options.browser === "managed") {
      managed = new ManagedBrowser({
        packageRoot,
        binary: binary.path,
        headless: options.headless,
        ...(options.chromiumPath ? { chromiumPath: options.chromiumPath } : {}),
        ...(managedOrigins ? { extensionOrigins: managedOrigins } : {}),
        verify: () => verifyBinary(),
      })
      void managed.start()
    }

    if (binary !== undefined) void probeVersion(binary.path).then((result) => (probe = result))
  }

  // Screen coordination: when this host configured a `/v1/screens` coordinator, wrap local browser tools so they await
  // screen control when a person holds it, route `handoff` to the coordinator, and fail closed on capture tools during
  // sensitive steps. A standalone host configures none, so nothing is wrapped and the server's own tools run unmodified.
  let screenGuard: { dispose(): Promise<void> } | undefined
  if (options !== undefined && screens !== undefined) {
    screenGuard = await installScreenGuard({ ...(ctx as unknown as Omit<ScreenGuardContext, "screens">), screens }, manifest.plugin.name, sensitiveTracker)
  }

  // Recording readiness: ffmpeg for agent-opened tabs, and the toolbar-click backend that needs nothing.
  void detectRecording().then((result) => (recording = result))
  const live = cachedLive(binary?.path, 10_000)

  const reportOf = async (unguardedAgents: readonly string[], extraProblems: readonly string[] = []): Promise<Report> => {
    const all = [...problems.values(), ...extraProblems]
    const localMode: "real" | "managed" = options?.browser === "managed" ? "managed" : "real"
    const optionsFact = options?.defaultTarget === undefined ? {} : { options: { defaultTarget: options.defaultTarget } }
    const screensFact = screens === undefined ? {} : { screens: await screenFact(screens) }
    if (binary === undefined) {
      return buildReport(manifest, {
        host,
        level,
        mode: localMode,
        ...(binaryProblem ? { binaryProblem } : {}),
        ...(source ? { source } : {}),
        problems: all,
        ...(recording ? { recording } : {}),
        ...optionsFact,
        ...screensFact,
        unguardedAgents,
        binary: { path: null, version: null, source: null, verified: false, tested: false, supported: false },
      })
    }
    return readReport(manifest, ctx, {
      host,
      level,
      mode: localMode,
      binary,
      ...(source ? { source } : {}),
      probe,
      problems: all,
      ...(recording ? { recording } : {}),
      ...optionsFact,
      ...screensFact,
      unguardedAgents,
      live: () => live(),
      managed: () => managed?.status(),
    })
  }

  return {
    options,
    host,
    binary,
    managed,
    deviceMode: false,
    screens,
    recording,
    report: reportOf,
    live: (force = false) => live(force),
    problems: () => [...problems.values()],
    async dispose() {
      await screenGuard?.dispose()
      await managed?.stop()
    },
  }
}
