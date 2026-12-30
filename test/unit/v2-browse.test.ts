// The v2 Browse release's deterministic contract and provider checks, all through safe in-memory doubles: the manifest
// and consent projection, raw MCP permission effects, approved and denied lease-bound calls, human hand-offs and
// private captures, the separate managed and personal modes, pinned manifest bytes, and truthful tools and skills.
import { describe, expect, test } from "vitest"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { effectFor, evaluate, rulesFor, type PermissionRule } from "@we-the-rebel-alliance/plugin-contract/access"
import { t0 } from "@we-the-rebel-alliance/plugin-contract/conformance"
import { checkManifest, consentHash, consentProjection, manifestHash, type Manifest } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { PINNED_VERSION } from "../../src/constants.js"
import { classifyBrowseMcpCall, guardToolCall, installScreenGuard } from "../../src/provider/computer.js"
import { ManagedBrowser, readExtensionConnected } from "../../src/provider/managed.js"
import { relaySettingsOf } from "../../src/provider/paths.js"
import { inspectRelay, parseRelayVersion, relayOwnership, stopRelaySafely } from "../../src/provider/relay.js"
import { ScreenClient, type ScreenHolder } from "../../src/provider/screens.js"
import { createSensitiveTracker } from "../../src/provider/sensitive.js"
import { serverEnvironment } from "../../src/provider/server.js"
import { parseOptions } from "../../src/options.js"
import { readSkills } from "../../src/skills.js"
import { manifest } from "../../src/manifest.js"
import { buildReport } from "../../src/report-build.js"
import { formatReport, hostOf } from "../../src/report.js"

const root = fileURLToPath(new URL("../..", import.meta.url))
const read = (path: string) => readFileSync(join(root, path), "utf8")
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
const captureError = async (promise: Promise<unknown>): Promise<{ readonly code?: unknown; readonly message: string }> => {
  try {
    await promise
  } catch (error) {
    return error as { readonly code?: unknown; readonly message: string }
  }
  throw new Error("expected promise to reject")
}

describe("the v2 manifest and its access rules", () => {
  test("is the validated v2 manifest with the exact host and package pins", () => {
    const pkg = JSON.parse(read("package.json")) as {
      readonly version: string
      readonly capabilities: unknown
      readonly dependencies?: unknown
      readonly peerDependencies?: unknown
      readonly devDependencies: Record<string, string>
    }
    const checked = checkManifest(pkg.capabilities)
    expect(checked.ok ? [] : checked.problems).toEqual([])
    expect(pkg.version).toBe("0.0.15")
    expect(manifest.version).toBe(2)
    expect(manifest.plugin.name).toBe("browse")
    expect(manifest.plugin.host).toEqual({ opencode: "2.6.7", tested: [] })
    expect(manifest.accounts).toBeUndefined()
    expect(manifest.sources).toEqual([])
    expect(manifest.actions).toEqual([])
    expect(manifest.events).toEqual({})
    expect(pkg.dependencies).toBeUndefined()
    expect(pkg.peerDependencies).toBeUndefined()
    expect(pkg.devDependencies["@opencode/client"]).toBe("2.6.7")
    expect(pkg.devDependencies["@opencode/plugin"]).toBe("2.6.7")
    expect(pkg.devDependencies["@opencode/sdk"]).toBe("2.6.7")
    const presentation = JSON.parse(read("presentation.v1.json")) as Record<string, unknown>
    expect(presentation.schemaVersion).toBe(1)
    expect("connection" in presentation).toBe(false)
  })

  test("keeps presentation and title changes outside consent, while a method effect changes consent", () => {
    const base = manifest as Manifest
    const titled = structuredClone(base) as unknown as { plugin: { title: string; summary: string; icons: unknown[] } }
    titled.plugin.title = "Alternative Browse"
    titled.plugin.summary = "Alternative summary."
    titled.plugin.icons = [{ src: "assets/other.svg", type: "image/svg+xml" }]
    expect(manifestHash(titled as unknown as Manifest)).not.toBe(manifestHash(base))
    expect(consentHash(titled as unknown as Manifest)).toBe(consentHash(base))
    expect(consentProjection(titled as unknown as Manifest).plugin).not.toHaveProperty("title")
    const changed = structuredClone(base) as unknown as { methods: Record<string, { effect?: string }> }
    changed.methods["mcp:navigate"] = { ...changed.methods["mcp:navigate"], effect: "ask" }
    expect(consentHash(changed as unknown as Manifest)).not.toBe(consentHash(base))
  })

  test("allows every non-denied method under access all, asks changes under ask-changes and denies them under read-only", () => {
    const mutating = ["navigate", "click", "fill", "upload", "eval", "handoff", "demonstrate", "screenshot_diff", "network"]
    for (const [name, item] of Object.entries(manifest.methods)) {
      expect({ name, effect: item.effect }).toEqual({ name, effect: undefined })
      expect({ name, read: item.class === "read" || name === "status" || name === "report" }).toBeDefined()
    }
    const all = rulesFor(manifest, "all")
    const askChanges = rulesFor(manifest, "ask-changes")
    const readOnly = rulesFor(manifest, "read-only")
    const effect = (rules: readonly PermissionRule[], action: string) => evaluate(rules, action, "*")
    const actions = Object.keys(manifest.methods).map((name) => (name.startsWith("mcp:") ? `browse_${name.slice(4)}` : `browse.${name}`))
    expect(effect(all, "browse.status")).toBe("allow")
    expect(effect(all, "browse.report")).toBe("allow")
    for (const action of actions) expect({ action, effect: effect(all, action) }).toEqual({ action, effect: "allow" })
    expect(effect(askChanges, "browse_snapshot")).toBe("allow")
    expect(effect(askChanges, "browse_navigate")).toBe("ask")
    expect(effect(askChanges, "browse_handoff")).toBe("ask")
    for (const tool of mutating) expect({ tool, effect: effect(askChanges, `browse_${tool}`) }).toEqual({ tool, effect: "ask" })
    expect(effect(readOnly, "browse_snapshot")).toBe("allow")
    for (const tool of mutating) expect({ tool, effect: effect(readOnly, `browse_${tool}`) }).toEqual({ tool, effect: "deny" })
    // Every declared callable has one exact rule; there is no wildcard expansion to review.
    expect(all).toHaveLength(Object.keys(manifest.methods).length)
    expect(new Set(all.map((rule) => rule.action)).size).toBe(all.length)
    for (const name of Object.keys(manifest.methods)) {
      const item = manifest.methods[name]!
      const action = name.startsWith("mcp:") ? `browse_${name.slice(4)}` : `browse.${name}`
      expect({ action, expected: effectFor(item, "ask-changes") }).toEqual({ action, expected: effect(askChanges, action) })
    }
    // A manifest effect: deny stays absolute at every level.
    const denied = structuredClone(manifest) as unknown as { methods: Record<string, { effect?: string }> }
    denied.methods["mcp:snapshot"] = { ...denied.methods["mcp:snapshot"], effect: "deny" }
    for (const level of ["all", "ask-changes", "read-only"] as const) expect(effect(rulesFor(denied as never, level), "browse_snapshot")).toBe("deny")
  })
})

// ---------------------------------------------------------------------------------------------------------------
// A safe in-memory `/v1/screens` coordinator double. No socket, timer, browser or real screen is involved.
// ---------------------------------------------------------------------------------------------------------------

interface InMemoryScreen {
  readonly id: string
  readonly kind: "cdp" | "x11"
  holder: ScreenHolder
  handoff: { id: string; reason: string; sensitive: boolean; status: string } | null
  /** Release a person's hold on the next control wait when true. */
  releaseOnWait: boolean
}

interface RecordedCall {
  readonly method: string
  readonly path: string
  readonly body?: Record<string, unknown>
  readonly authorization: string | undefined
}

function memoryCoordinator(
  initial: Partial<InMemoryScreen>[] = [{ id: "cdp", kind: "cdp" }],
  options: {
    screenAuth?: string
    handoffOutcome?: string
    exclusiveAgent?: boolean
    releaseFailure?: boolean
    releaseConflict?: boolean
    unauthorized?: boolean
  } = {},
) {
  const screens: InMemoryScreen[] = initial.map((entry) => ({
    id: entry.id ?? "cdp",
    kind: entry.kind ?? "cdp",
    holder: entry.holder ?? "none",
    handoff: entry.handoff ?? null,
    releaseOnWait: entry.releaseOnWait ?? false,
  }))
  const calls: RecordedCall[] = []
  const wire = (screen: InMemoryScreen) => ({
    id: screen.id,
    kind: screen.kind,
    available: true,
    control: { holder: screen.holder },
    handoff: screen.handoff === null ? null : { ...screen.handoff },
  })
  const fetchImpl = Object.assign(
    async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const url = new URL(input instanceof Request ? input.url : String(input))
      const method = init?.method ?? "GET"
      const headers = new Headers(init?.headers)
      const body = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : undefined
      calls.push({ method, path: `${url.pathname}${url.search}`, ...(body === undefined ? {} : { body }), authorization: headers.get("authorization") ?? undefined })
      if (options.unauthorized === true) return json(401, { error: { code: "unauthorized", message: "bad bearer" }, authenticated: true })
      const segments = url.pathname.split("/").filter(Boolean)
      if (method === "GET" && url.pathname === "/v1/screens") return json(200, { screens: screens.map(wire) })
      const screen = screens.find((entry) => entry.id === segments[2])
      if (screen === undefined) return json(404, { error: { code: "not_found", message: "no screen" } })
      if (method === "GET" && segments.length === 3) return json(200, wire(screen))
      if (method === "POST" && segments[3] === "lease") {
        const request = body ?? {}
        if (request.action === "claim") {
          if (screen.holder === "person") return json(409, { error: { code: "control_held_by_person", message: "a person holds the screen" } })
          if (options.exclusiveAgent === true && screen.holder === "agent") {
            return json(409, { error: { code: "control_held_by_agent", message: "another agent call holds the lease" } })
          }
          if (screen.handoff?.sensitive === true && screen.handoff.status === "requested") {
            return json(409, { error: { code: "sensitive_handoff_active", message: "a sensitive handoff is active" } })
          }
          screen.holder = "agent"
        } else if (request.action === "release") {
          if (options.releaseFailure === true) return json(503, { error: { code: "unavailable", message: "lease release failed" } })
          if (options.releaseConflict === true && screen.holder === "person") {
            return json(409, { error: { code: "control_held_by_person", message: "a person pre-empted the agent" } })
          }
          if (screen.holder === "agent") screen.holder = "none"
        }
        return json(200, { action: request.action, holder: screen.holder })
      }
      if (method === "POST" && segments[3] === "handoff") {
        const request = body ?? {}
        screen.handoff = {
          id: "hof_memory_1",
          reason: String(request.reason ?? ""),
          sensitive: request.sensitive !== false,
          status: "requested",
        }
        return json(200, { handoff: { ...screen.handoff } })
      }
      if (method === "GET" && segments[3] === "wait") {
        if (url.searchParams.get("mode") === "handoff") {
          if (screen.handoff !== null) screen.handoff = { ...screen.handoff, status: options.handoffOutcome ?? "completed" }
          return json(200, wire(screen))
        }
        if (screen.holder === "person" && screen.releaseOnWait) screen.holder = "none"
        return json(200, wire(screen))
      }
      return json(404, { error: { code: "not_found", message: "no route" } })
    },
    { preconnect: fetch.preconnect },
  ) as typeof fetch
  return {
    screens,
    calls,
    fetchImpl,
    client: (provided?: string) => {
      const auth = provided ?? options.screenAuth
      return new ScreenClient({ url: "http://screen.invalid", screenId: "cdp", ...(auth === undefined ? {} : { token: auth }), fetchImpl })
    },
  }
}

describe("approved and denied lease-bound actions and reads", () => {
  const call = (sessionID = "ses_memory") => ({
    sessionID,
    agent: "build",
    messageID: "msg_memory",
    id: `call_${sessionID}`,
    signal: new AbortController().signal,
  })

  test("approved read tools take, hold and release the agent lease; a peer agent causes no contention", async () => {
    const memory = memoryCoordinator([
      { id: "default", kind: "x11", holder: "agent" },
      { id: "cdp", kind: "cdp", holder: "none" },
    ], { screenAuth: "synthetic-screen-token" })
    const tracker = createSensitiveTracker()
    let ran = 0
    const first = await guardToolCall({
      context: { screens: memory.client() },
      toolName: "snapshot",
      input: { tab: 1 },
      call: call("ses_read_lease"),
      tracker,
      run: async () => {
        ran += 1
        expect(memory.screens.find((screen) => screen.id === "cdp")?.holder).toBe("agent")
        return { output: "outline", content: "outline" }
      },
    })
    expect(first).toEqual({ output: "outline", content: "outline" })
    expect(ran).toBe(1)
    expect(memory.screens.find((screen) => screen.id === "cdp")?.holder).toBe("none")
    expect(memory.calls.filter((entry) => entry.path.endsWith("/wait"))).toEqual([])
    expect(memory.calls.some((entry) => entry.path.endsWith("/lease") && entry.body?.action === "claim" && entry.body?.holder === "agent" && entry.body?.sessionId === "ses_read_lease")).toBe(true)
    expect(memory.calls.some((entry) => entry.path.endsWith("/lease") && entry.body?.action === "release")).toBe(true)
    for (const entry of memory.calls) expect(entry.authorization).toBe("Bearer synthetic-screen-token")

    let readRan = 0
    const snapshot = await guardToolCall({
      context: { screens: memory.client() },
      toolName: "snapshot",
      input: { tab: 1 },
      call: call("ses_read"),
      tracker,
      run: async () => {
        readRan += 1
        return { output: { textbox: "Search" }, content: 'textbox "Search"' }
      },
    })
    expect(readRan).toBe(1)
    expect(snapshot).toEqual({ output: { textbox: "Search" }, content: 'textbox "Search"' })
    expect(memory.screens.find((screen) => screen.id === "cdp")?.holder).toBe("none")
  })

  test("a person holding the screen denies a read before any lease claim, and an unanswered wait fails closed", async () => {
    const memory = memoryCoordinator([{ id: "cdp", kind: "cdp", holder: "person", releaseOnWait: false }])
    const tracker = createSensitiveTracker()
    let ran = 0
    const error = await captureError(
      guardToolCall({
        context: { screens: memory.client() },
        toolName: "snapshot",
        input: { tab: 1 },
        call: call("ses_denied"),
        tracker,
        run: async () => {
          ran += 1
          return { output: "snap", content: "snap" }
        },
      }),
    )
    expect(error.code).toBe("CONTROL_HELD_BY_PERSON")
    expect(ran).toBe(0)
    expect(memory.calls.some((entry) => entry.path.endsWith("/lease"))).toBe(false)
    expect(memory.calls.some((entry) => entry.path.endsWith("/wait?mode=control&timeoutMs=10000"))).toBe(true)
    // The token is a bearer value, never echoed into an error message.
    expect(error.message).not.toContain("synthetic-screen-token")
  })

  test("after the person hands back, the read waits, then claims the lease and runs", async () => {
    const memory = memoryCoordinator([{ id: "cdp", kind: "cdp", holder: "person", releaseOnWait: true }])
    let ran = 0
    await guardToolCall({
      context: { screens: memory.client() },
      toolName: "snapshot",
      input: { tab: 2 },
      call: call("ses_handback"),
      tracker: createSensitiveTracker(),
      run: async () => {
        ran += 1
        return { output: "snap", content: "snap" }
      },
    })
    expect(ran).toBe(1)
    expect(memory.calls.some((entry) => entry.path.endsWith("/wait?mode=control&timeoutMs=10000"))).toBe(true)
    expect(memory.calls.some((entry) => entry.path.endsWith("/lease") && entry.body?.action === "claim")).toBe(true)
    expect(memory.screens.find((screen) => screen.id === "cdp")?.holder).toBe("none")
  })

  test("an active sensitive hand-off denies reads and captures fail closed with CAPTURE_REFUSED", async () => {
    const memory = memoryCoordinator([
      { id: "cdp", kind: "cdp", holder: "none", handoff: { id: "hof_private", reason: "Login", sensitive: true, status: "requested" } },
    ])
    let read = 0
    const writeError = await captureError(
      guardToolCall({
        context: { screens: memory.client() },
        toolName: "snapshot",
        input: { tab: 1 },
        call: call("ses_sensitive_read"),
        tracker: createSensitiveTracker(),
        run: async () => {
          read += 1
          return { output: "snap", content: "snap" }
        },
      }),
    )
    expect(writeError.code).toBe("SENSITIVE_HANDOFF_ACTIVE")
    expect(read).toBe(0)
    expect(memory.calls.some((entry) => entry.path.endsWith("/lease"))).toBe(false)

    let captured = 0
    const captureErrorResult = await captureError(
      guardToolCall({
        context: { screens: memory.client() },
        toolName: "screenshot",
        input: { tab: 1 },
        call: call("ses_sensitive_capture"),
        tracker: createSensitiveTracker(),
        run: async () => {
          captured += 1
          return { output: "png", content: "png" }
        },
      }),
    )
    expect(captureErrorResult.code).toBe("CAPTURE_REFUSED")
    expect(captured).toBe(0)
    expect(memory.calls.some((entry) => entry.path.endsWith("/lease"))).toBe(false)
  })

  test("an approved capture reads state without taking a lease; private fields and text refuse it", async () => {
    const memory = memoryCoordinator([{ id: "cdp", kind: "cdp", holder: "none" }])
    const tracker = createSensitiveTracker()
    let captured = 0
    const allowed = await guardToolCall({
      context: { screens: memory.client() },
      toolName: "screenshot",
      input: { tab: 1 },
      call: call("ses_capture"),
      tracker,
      run: async () => {
        captured += 1
        return { output: "png", content: "png" }
      },
    })
    expect(allowed).toEqual({ output: "png", content: "png" })
    expect(captured).toBe(1)
    expect(memory.calls.some((entry) => entry.path.endsWith("/lease"))).toBe(false)

    const pageError = await captureError(
      guardToolCall({
        context: { screens: memory.client() },
        toolName: "screenshot",
        input: { tab: 1 },
        call: call("ses_private_page"),
        tracker: createSensitiveTracker(),
        pageText: 'textbox "Card number" and textbox "Password"',
        run: async () => ({ output: "captured", content: "captured" }),
      }),
    )
    expect(pageError.code).toBe("CAPTURE_REFUSED")
    expect(pageError.message).toContain("password")
  })

  test("hand-off sends a sensitive request after its permission check, and a denied check files nothing", async () => {
    const memory = memoryCoordinator([{ id: "cdp", kind: "cdp", holder: "none" }], { handoffOutcome: "completed" })
    const tracker = createSensitiveTracker()
    let authorized = 0
    let serverRan = 0
    const result = await guardToolCall({
      context: { screens: memory.client() },
      toolName: "handoff",
      input: { tab: 1, reason: "Sign in and enter the one-time code" },
      call: call("ses_handoff"),
      tracker,
      delegateHandoff: {
        authorize: async () => {
          authorized += 1
        },
      },
      run: async () => {
        serverRan += 1
        return { output: "server", content: "server" }
      },
    })
    expect(authorized).toBe(1)
    expect(serverRan).toBe(0)
    expect(result).toEqual({
      output: { outcome: "completed", handoffId: "hof_memory_1", screenId: "cdp" },
      content: "The person completed the hand-off and returned control of the screen. Target screen: cdp.",
    })
    const handoffCall = memory.calls.find((entry) => entry.path.endsWith("/handoff"))
    expect(handoffCall?.body).toMatchObject({ action: "request", sessionId: "ses_handoff", sensitive: true })

    const deniedMemory = memoryCoordinator([{ id: "cdp", kind: "cdp", holder: "none" }])
    const denied = await captureError(
      guardToolCall({
        context: { screens: deniedMemory.client() },
        toolName: "handoff",
        input: { tab: 1, reason: "Sign in" },
        call: call("ses_handoff_denied"),
        tracker: createSensitiveTracker(),
        delegateHandoff: { authorize: async () => Promise.reject(new Error("PERMISSION_DENIED: the agent denied browse_handoff.")) },
        run: async () => ({ output: "server", content: "server" }),
      }),
    )
    expect(denied.message).toContain("PERMISSION_DENIED")
    expect(deniedMemory.calls.some((entry) => entry.path.endsWith("/handoff"))).toBe(false)
  })

  test("a sensitive hand-off is refused while recording; an unanswered hand-off keeps capture closed until a snapshot", async () => {
    const tracker = createSensitiveTracker()
    tracker.observeToolResult("recording", { tab: 7, action: "start" }, { output: "started", content: "started" })
    const recordingError = await captureError(
      guardToolCall({
        context: {},
        toolName: "handoff",
        input: { tab: 7, reason: "Enter 2FA code" },
        call: call("ses_recording_handoff"),
        tracker,
        run: async () => ({ output: "server", content: "server" }),
      }),
    )
    expect(recordingError.code).toBe("CAPTURE_REFUSED")
    expect(recordingError.message).toContain("recording")

    const failedTracker = createSensitiveTracker()
    const failed = memoryCoordinator([{ id: "cdp", kind: "cdp", holder: "none" }], { handoffOutcome: "cancelled" })
    // A coordinator error during the handoff wait leaves the step unknown; the tab stays closed to capture.
    const originalFetch = failed.fetchImpl
    const badFetch = Object.assign(
      async (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(input instanceof Request ? input.url : String(input))
        if (url.pathname.endsWith("/wait")) return json(503, { error: { code: "unavailable", message: "coordinator lost" } })
        return originalFetch(input, init)
      },
      { preconnect: fetch.preconnect },
    ) as typeof fetch
    const failedClient = new ScreenClient({ url: "http://screen.invalid", screenId: "cdp", fetchImpl: badFetch })
    const failedHandoff = await captureError(
      guardToolCall({
        context: { screens: failedClient },
        toolName: "handoff",
        input: { tab: 9, reason: "Pay" },
        call: call("ses_unknown_handoff"),
        tracker: failedTracker,
        delegateHandoff: { authorize: async () => undefined },
        run: async () => ({ output: "server", content: "server" }),
      }),
    )
    expect(failedHandoff.code).toBe("SCREEN_UNAVAILABLE")
    expect(failedHandoff.message).toContain("hof_memory_1")
    expect(failedHandoff.message).toContain("screen cdp")
    expect(failedHandoff.message).toContain("outcome is uncertain")
    expect(failedHandoff.message).toContain("Do not retry automatically")
    expect(failed.calls.filter((entry) => entry.path.endsWith("/handoff"))).toHaveLength(1)
    const closed = await captureError(
      guardToolCall({
        context: {},
        toolName: "screenshot",
        input: { tab: 9 },
        call: call("ses_closed"),
        tracker: failedTracker,
        run: async () => ({ output: "png", content: "png" }),
      }),
    )
    expect(closed.code).toBe("CAPTURE_REFUSED")
    expect(closed.message).toContain("ended without an answer")
    failedTracker.observeToolResult("snapshot", { tab: 9 }, { output: { textbox: "Search" }, content: 'textbox "Search"' })
    await expect(
      guardToolCall({
        context: {},
        toolName: "screenshot",
        input: { tab: 9 },
        call: call("ses_reopened"),
        tracker: failedTracker,
        run: async () => ({ output: "png", content: "png" }),
      }),
    ).resolves.toEqual({ output: "png", content: "png" })
  })
})

describe("separate managed and personal modes and pinned bytes", () => {
  test("personal and managed modes select distinct targets and managed keeps its own pinned profile", () => {
    const facts = {
      host: hostOf(manifest, "2.6.7"),
      level: "all" as const,
      binary: { path: null, version: null, source: null, verified: false, tested: false, supported: false },
      binaryProblem: "BINARY_MISSING: no binary in this test.",
      problems: ["BINARY_MISSING: no binary in this test."],
      unguardedAgents: [],
    }
    const personal = buildReport(manifest, { ...facts, mode: "real" })
    const managed = buildReport(manifest, { ...facts, mode: "managed" })
    const labelled = buildReport(manifest, { ...facts, mode: "real", options: { defaultTarget: "managed" } })
    expect(personal.mode).toBe("real")
    expect(personal.targets).toEqual({ available: ["real"], default: "real", configured: null })
    expect(managed.mode).toBe("managed")
    expect(managed.targets).toEqual({ available: ["managed"], default: "managed", configured: null })
    // defaultTarget is report-only metadata: it never changes the active target and the report says so.
    expect(labelled.targets).toEqual({ available: ["real"], default: "real", configured: "managed" })
    expect(formatReport(labelled)).toContain('defaultTarget "managed" is report-only and selects nothing')
    expect(parseOptions({ browser: "real" })).toMatchObject({ ok: true, options: { browser: "real" } })
    expect(parseOptions({ browser: "managed", headless: true })).toMatchObject({ ok: true, options: { browser: "managed", headless: true } })
    expect(parseOptions({ browser: "device" })).toMatchObject({ ok: true, options: { browser: "device", access: "ask-changes" } })
    expect(parseOptions({ extensionOrigins: ["chrome-extension://not-an-extension"] }).ok).toBe(false)
  })

  test("managed profile and relay data stay under the plugin's own folder and never touch the person's browser", () => {
    const before = { data: process.env.XDG_DATA_HOME, cache: process.env.XDG_CACHE_HOME }
    process.env.XDG_DATA_HOME = join(root, ".tmp-test-data")
    process.env.XDG_CACHE_HOME = join(root, ".tmp-test-cache")
    try {
      const browser = new ManagedBrowser({ packageRoot: root, binary: "/nonexistent/browse", headless: true })
      const status = browser.status()
      expect(status.mode).toBe("managed")
      expect(status.state).toBe("stopped")
      expect(status.pid).toBeNull()
      expect(status.headless).toBe(true)
      expect(status.extension.version).toBe("0.1.3")
      expect(status.profile).toContain(join("browse-plugin", "managed", "profile"))
    } finally {
      if (before.data === undefined) delete process.env.XDG_DATA_HOME
      else process.env.XDG_DATA_HOME = before.data
      if (before.cache === undefined) delete process.env.XDG_CACHE_HOME
      else process.env.XDG_CACHE_HOME = before.cache
    }
  })

  test("the browse, extension and Chromium pins are complete and the native manifest pins the same executable bytes", () => {
    const browse = JSON.parse(read("manifest/browse.json")) as { version: string; targets: Record<string, { sha256: string; bytes: number }> }
    const native = JSON.parse(read("manifest/native.json")) as {
      tag: string
      modules: Record<string, Record<string, { executable: { name: string; sha256: string; bytes: number } }>>
    }
    const extension = JSON.parse(read("manifest/extension.json")) as { version: string; extensionId: string; files: { path: string; sha256: string; bytes: number }[] }
    const chromium = JSON.parse(read("manifest/chromium.json")) as { version: string; platforms: Record<string, { sha256: string; bytes: number }> }
    expect(browse.version).toBe("0.4.0")
    expect(Object.keys(browse.targets).sort()).toEqual(["darwin-arm64", "darwin-x64", "linux-arm64-gnu", "linux-x64-gnu"])
    expect(native.tag).toBe(`v${JSON.parse(read("package.json")).version}`)
    for (const key of Object.keys(browse.targets)) {
      const target = browse.targets[key]!
      const executable = native.modules.browse?.[key]?.executable
      expect(executable).toBeDefined()
      expect({ key, sha256: executable?.sha256, bytes: executable?.bytes }).toEqual({ key, sha256: target.sha256, bytes: target.bytes })
      expect(target.sha256).toMatch(/^[0-9a-f]{64}$/)
      expect(target.bytes).toBeGreaterThan(0)
    }
    expect(extension.version).toBe("0.1.3")
    expect(extension.extensionId).toBe("nlcijaokigjjfdofpodlpjfbkhhdkelm")
    expect(extension.files.length).toBeGreaterThan(10)
    expect(chromium.version).toMatch(/^\d+\.\d+\.\d+\.\d+$/)
    for (const key of ["darwin-arm64", "darwin-x64", "linux-arm64-gnu", "linux-x64-gnu"]) {
      expect(chromium.platforms[key]?.sha256).toMatch(/^[0-9a-f]{64}$/)
      expect(chromium.platforms[key]?.bytes).toBeGreaterThan(1_000_000)
    }
  })
})

describe("truthful tools and skills", () => {
  test("the kit's static gate finds no false tool reference, stale generated doc or skill description fault", async () => {
    const findings = await t0(root)
    expect(findings).toEqual([])
  })

  test("skills stay within budget, name only declared tools and teach the v2 confirmation and privacy rules", () => {
    const skills = readSkills()
    expect(skills.map((skill) => skill.name).sort()).toEqual(["browse", "browse-capture"])
    const declared = new Set(Object.keys(manifest.methods).map((name) => (name.startsWith("mcp:") ? name.slice(4) : name)))
    for (const skill of skills) {
      expect(skill.description.length).toBeLessThanOrEqual(300)
      expect(skill.description).not.toMatch(/2\.6\.4|2\.5\.1/)
      for (const match of skill.content.matchAll(/\btools\.browse\.([a-z][a-z0-9_]*)/g)) {
        expect({ skill: skill.name, tool: match[1], declared: declared.has(match[1]!) }).toEqual({ skill: skill.name, tool: match[1], declared: true })
      }
      for (const match of skill.content.matchAll(/\bbrowse_([a-z][a-z0-9_]*)/g)) {
        expect({ skill: skill.name, tool: match[1], declared: declared.has(match[1]!) }).toEqual({ skill: skill.name, tool: match[1], declared: true })
      }
    }
    const main = skills.find((skill) => skill.name === "browse")!
    expect(main.content).toContain("account-free")
    expect(main.content).toContain("DIRECT_ROUTE_REFUSED")
    expect(main.content).toContain("private step")
    expect(main.content).toContain("persists between runs")
    expect(main.content).toContain("can gain sign-ins")
    const capture = skills.find((skill) => skill.name === "browse-capture")!
    expect(capture.description).toContain("refused")
    expect(capture.content).toContain("DIRECT_ROUTE_REFUSED")
    expect(capture.content).toContain("CAPTURE_REFUSED")
    expect(capture.content).not.toContain("run without asking by default")
  })

  test("the status answer names no accounts and no provider sign-in", async () => {
    const fixture = JSON.parse(read("fixtures/conformance.json")) as { events: { status: Record<string, unknown> } }
    expect(fixture.events.status.accounts).toEqual([])
    expect(fixture.events.status.host).toMatchObject({ version: "2.6.7", range: "2.6.7", tested: [] })
    expect(read("docs/accounts.md")).toContain("Browse signs in to nothing")
    expect(read("docs/getting-started/installation.md")).toContain("no provider sign-in")
    expect(read("README.md")).toContain("no provider sign-in")
  })
})

// ---------------------------------------------------------------------------------------------------------------
// Review follow-up: direct route handling, target/outcome disclosure, relay ownership, defaultTarget honesty and
// lease concurrency/pre-emption/release failures. Every double is in-memory; no socket, browser, relay or process.
// ---------------------------------------------------------------------------------------------------------------

interface GuardToolSpec {
  readonly name: string
  readonly className?: string
  readonly execute: (input: unknown, call: { readonly sessionID: string }) => Promise<unknown>
}

async function installGuardDouble(
  specs: readonly GuardToolSpec[],
  options: { readonly classes: Readonly<Record<string, string>>; readonly deviceMode?: boolean; readonly screens?: ScreenClient },
) {
  const callable = new Map<string, (input: unknown, call: unknown) => Promise<unknown>>()
  const calls = { permission: 0, asks: [] as Record<string, unknown>[] }
  const context = {
    ...(options.screens === undefined ? {} : { screens: options.screens }),
    permission: {
      assert: async (input: Record<string, unknown>) => {
        calls.permission += 1
        calls.asks.push(input)
      },
    },
    tool: {
      transform: async (callback: (editor: unknown) => void) => {
        callback({
          list: () => specs.map((spec) => ({ id: `browse.${spec.name}`, name: spec.name, options: { namespace: "browse" }, execute: spec.execute })),
          update: (id: string, apply: (tool: Record<string, unknown>) => void) => {
            const spec = specs.find((entry) => `browse.${entry.name}` === id)!
            const tool: Record<string, unknown> = {
              id,
              name: spec.name,
              options: { namespace: "browse", className: spec.className },
              execute: spec.execute,
            }
            apply(tool)
            callable.set(spec.name, tool.execute as (input: unknown, call: unknown) => Promise<unknown>)
          },
        })
        return { dispose: async () => undefined }
      },
    },
  }
  const guard = await installScreenGuard(context as never, "browse", createSensitiveTracker(), {
    classes: options.classes,
    ...(options.deviceMode === true ? { deviceMode: true } : {}),
  })
  return {
    guard,
    calls,
    run: (name: string, input: unknown, sessionID = "ses_guard") =>
      callable.get(name)!(input, { sessionID, agent: "build", messageID: "msg_guard", id: `call_${name}`, signal: new AbortController().signal }),
  }
}

describe("stock OpenCode route behaviour and auth dismissal", () => {
  const classes = Object.fromEntries(
    Object.entries(manifest.methods)
      .filter(([method]) => method.startsWith("mcp:"))
      .map(([method, item]) => [method.slice(4), item.class]),
  ) as Record<string, string>

  test("runs browser tools under the guard while per-call classification forces uploads, exports, deletions and admin", async () => {
    const memory = memoryCoordinator([{ id: "cdp", kind: "cdp", holder: "none" }])
    const ran: string[] = []
    const counted = (label: string) => async () => {
      ran.push(label)
      return { output: label, content: label }
    }
    const specs: GuardToolSpec[] = [
      { name: "navigate", execute: counted("nav") },
      { name: "click", execute: counted("click") },
      { name: "upload", execute: counted("upload") },
      { name: "screenshot", execute: counted("png") },
      { name: "tabs", execute: counted("tabs") },
      { name: "eval", execute: counted("eval") },
    ]
    const double = await installGuardDouble(specs, { classes, screens: memory.client() })
    try {
      await expect(double.run("navigate", { url: "https://example.test" }, "ses_nav")).resolves.toEqual({ output: "nav", content: "nav" })
      await expect(double.run("click", { tab: 1, ref: "e1" }, "ses_click")).resolves.toEqual({ output: "click", content: "click" })
      await expect(double.run("screenshot", { tab: 1, format: "png", path: "/tmp/a.png" }, "ses_screenshot")).resolves.toEqual({ output: "png", content: "png" })
      await expect(double.run("upload", { tab: 1, ref: "e2", files: ["/tmp/a.txt"] }, "ses_upload")).resolves.toMatchObject({ output: "upload" })
      await expect(double.run("tabs", { action: "close", tab: 1 }, "ses_tabs")).resolves.toMatchObject({ output: "tabs" })
      await expect(double.run("eval", { tab: 1, expression: "1" }, "ses_eval")).resolves.toMatchObject({ output: "eval" })
      expect(double.calls.permission, "the kit's register guard owns permission questions").toBe(0)
      expect(classifyBrowseMcpCall("screenshot", { tab: 1 })).toBe("read")
      expect(classifyBrowseMcpCall("upload", { tab: 1 })).toEqual({ class: "write", forced: true })
      expect(classifyBrowseMcpCall("tabs", { action: "close", tab: 1 })).toEqual({ class: "delete", forced: true })
      expect(classifyBrowseMcpCall("eval", { tab: 1 })).toEqual({ class: "admin", forced: true })
      expect(ran).toEqual(["nav", "click", "png", "upload", "tabs", "eval"])
    } finally {
      await double.guard.dispose()
    }
  })

  test("runs reads and human handoff, and refuses unclassified tools", async () => {
    const memory = memoryCoordinator([{ id: "cdp", kind: "cdp", holder: "none" }], { handoffOutcome: "completed" })
    let reads = 0
    const double = await installGuardDouble(
      [
        {
          name: "snapshot",
          execute: async () => {
            reads += 1
            return { output: "outline", content: "outline" }
          },
        },
        { name: "handoff", execute: async () => ({ output: "server", content: "server" }) },
        { name: "shiny_new_tool", execute: async () => ({ output: "new", content: "new" }) },
      ],
      { classes, screens: memory.client() },
    )
    try {
      await expect(double.run("snapshot", { tab: 1 })).resolves.toEqual({ output: "outline", content: "outline" })
      expect(reads).toBe(1)
      const unknown = await captureError(double.run("shiny_new_tool", {}))
      expect(unknown.code).toBe("DIRECT_ROUTE_REFUSED")
      expect(unknown.message).toContain("not classified")
      // Human handoff is allowed through the permission gate and coordinator; outcome and target are disclosed.
      const handoff = (await double.run("handoff", { tab: 1, reason: "Pay" })) as { output: { outcome: string; screenId: string }; content: string }
      expect(double.calls.permission).toBe(1)
      expect(handoff.output).toMatchObject({ outcome: "completed", screenId: "cdp" })
      expect(handoff.content).toContain("Target screen: cdp")
    } finally {
      await double.guard.dispose()
    }
  })

  test("device mode keeps DEVICE_TOOL_REFUSED for disallowed tools and lets allowed interactive writes ask or run by rule", async () => {
    const ran: string[] = []
    const counted = (label: string) => async () => {
      ran.push(label)
      return { output: label, content: label }
    }
    const double = await installGuardDouble(
      [
        { name: "navigate", execute: counted("nav") },
        { name: "eval", execute: counted("eval") },
        { name: "snapshot", execute: counted("snap") },
        { name: "screenshot", execute: counted("png") },
      ],
      { classes, deviceMode: true },
    )
    try {
      const disallowed = await captureError(double.run("eval", {}))
      expect(disallowed.code).toBe("DEVICE_TOOL_REFUSED")
      await expect(double.run("navigate", { url: "https://example.test" })).resolves.toEqual({ output: "nav", content: "nav" })
      await expect(double.run("snapshot", { tab: 1 })).resolves.toEqual({ output: "snap", content: "snap" })
      await expect(double.run("screenshot", { tab: 1 })).resolves.toEqual({ output: "png", content: "png" })
      expect(double.calls.asks).toHaveLength(0)
      expect(ran).toEqual(["nav", "snap", "png"])
    } finally {
      await double.guard.dispose()
    }
  })

  test("unverifiable coordinator auth is dismissed without running and without echoing its token", async () => {
    const memory = memoryCoordinator([{ id: "cdp", kind: "cdp", holder: "none" }], { unauthorized: true })
    const client = memory.client("synthetic-coordinator-secret")
    let ran = 0
    const error = await captureError(
      guardToolCall({
        context: { screens: client },
        toolName: "snapshot",
        input: { tab: 1 },
        call: { sessionID: "ses_auth", agent: "build", messageID: "msg_auth", id: "call_auth", signal: new AbortController().signal },
        tracker: createSensitiveTracker(),
        run: async () => {
          ran += 1
          return { output: "snap", content: "snap" }
        },
      }),
    )
    expect(error.code).toBe("SCREEN_UNAVAILABLE")
    expect(error.message).not.toContain("synthetic-coordinator-secret")
    expect(ran).toBe(0)
  })
})

describe("target/outcome disclosure, uncertainty and lease failures", () => {
  const call = (sessionID = "ses_lease") => ({
    sessionID,
    agent: "build",
    messageID: "msg_lease",
    id: `call_${sessionID}`,
    signal: new AbortController().signal,
  })

  test("handoff discloses declined outcomes and target screen", async () => {
    const memory = memoryCoordinator([{ id: "cdp", kind: "cdp", holder: "none" }], { handoffOutcome: "declined" })
    const result = (await guardToolCall({
      context: { screens: memory.client() },
      toolName: "handoff",
      input: { tab: 1, reason: "Sign in" },
      call: call("ses_declined"),
      tracker: createSensitiveTracker(),
      delegateHandoff: { authorize: async () => undefined },
      run: async () => ({ output: "server", content: "server" }),
    })) as unknown as { output: { outcome: string; handoffId: string; screenId: string }; content: string }
    expect(result.output).toEqual({ outcome: "declined", handoffId: "hof_memory_1", screenId: "cdp" })
    expect(result.content).toContain("declined")
    expect(result.content).toContain("Target screen: cdp")
  })

  test("a malformed wait or a wait naming another hand-off preserves uncertainty and keeps capture closed", async () => {
    const screenBody = (handoff: Record<string, unknown>) => ({
      id: "cdp",
      kind: "cdp",
      available: true,
      control: { holder: "none" },
      handoff,
    })
    const scenarios: { readonly name: string; readonly wait: () => Response; readonly seen: string }[] = [
      {
        name: "malformed summary",
        wait: () => json(200, { id: "cdp", kind: "cdp", available: true, control: { holder: "robot" }, handoff: { id: "hof_expected", sensitive: true, status: "completed" } }),
        seen: "malformed answer",
      },
      {
        name: "mismatched id",
        wait: () => json(200, screenBody({ id: "hof_other", reason: "Sign in", sensitive: true, status: "completed" })),
        seen: "hof_other",
      },
    ]
    for (const scenario of scenarios) {
      const fetchImpl = Object.assign(
        async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
          const url = new URL(input instanceof Request ? input.url : String(input))
          if (url.pathname === "/v1/screens") return json(200, { screens: [screenBody({ id: "", sensitive: false, status: "requested" })] })
          if (url.pathname === "/v1/screens/cdp" && (init?.method ?? "GET") === "GET") return json(200, screenBody({ id: "", sensitive: false, status: "requested" }))
          if (url.pathname === "/v1/screens/cdp/handoff") return json(200, { handoff: { id: "hof_expected", reason: "Sign in", sensitive: true, status: "requested" } })
          if (url.pathname === "/v1/screens/cdp/wait") return scenario.wait()
          return json(404, { error: { code: "not_found", message: "not found" } })
        },
        { preconnect: fetch.preconnect },
      ) as typeof fetch
      const tracker = createSensitiveTracker()
      const client = new ScreenClient({ url: "http://screen.invalid", screenId: "cdp", fetchImpl })
      const error = await captureError(
        guardToolCall({
          context: { screens: client },
          toolName: "handoff",
          input: { tab: 4, reason: "Sign in" },
          call: call(`ses_${scenario.name}`),
          tracker,
          delegateHandoff: { authorize: async () => undefined },
          run: async () => ({ output: "server", content: "server" }),
        }),
      )
      expect({ scenario: scenario.name, code: error.code }).toEqual({ scenario: scenario.name, code: "SCREEN_UNAVAILABLE" })
      expect(error.message).toContain("hof_expected")
      expect(error.message).toContain("screen cdp")
      expect(error.message).toContain(scenario.seen)
      expect(error.message).toContain("outcome is uncertain")
      expect(error.message).toContain("Do not retry automatically")
      const closed = await captureError(
        guardToolCall({
          context: {},
          toolName: "screenshot",
          input: { tab: 4 },
          call: call(`ses_${scenario.name}_capture`),
          tracker,
          run: async () => ({ output: "png", content: "png" }),
        }),
      )
      expect(closed.code).toBe("CAPTURE_REFUSED")
      expect(closed.message).toContain("ended without an answer")
    }
  })

  test("a hand-off fails closed on a person-held or sensitive screen before any permission ask or filing", async () => {
    const scenarios = [
      [{ id: "default", kind: "x11" as const, holder: "person" as const }, { id: "cdp", kind: "cdp" as const, holder: "none" as const }],
      [{ id: "cdp", kind: "cdp" as const, holder: "none" as const, handoff: { id: "hof_peer", reason: "Login", sensitive: true, status: "requested" } }],
    ]
    for (const screens of scenarios) {
      const memory = memoryCoordinator(screens)
      let authorized = 0
      const error = await captureError(
        guardToolCall({
          context: { screens: memory.client() },
          toolName: "handoff",
          input: { tab: 1, reason: "Sign in" },
          call: call("ses_handoff_blocked"),
          tracker: createSensitiveTracker(),
          delegateHandoff: {
            authorize: async () => {
              authorized += 1
            },
          },
          run: async () => ({ output: "server", content: "server" }),
        }),
      )
      expect(error.code).toBe("CAPTURE_REFUSED")
      expect(error.message).toMatch(/person holds control|sensitive hand-off is active/)
      expect(authorized).toBe(0)
      expect(memory.calls.some((entry) => entry.path.endsWith("/handoff"))).toBe(false)
    }

    const offline = new ScreenClient({
      url: "http://screen.invalid",
      screenId: "cdp",
      fetchImpl: Object.assign(
        async () => {
          throw new Error("coordinator offline")
        },
        { preconnect: fetch.preconnect },
      ) as typeof fetch,
    })
    let offlineAuthorized = 0
    const offlineError = await captureError(
      guardToolCall({
        context: { screens: offline },
        toolName: "handoff",
        input: { tab: 1, reason: "Sign in" },
        call: call("ses_handoff_offline"),
        tracker: createSensitiveTracker(),
        delegateHandoff: {
          authorize: async () => {
            offlineAuthorized += 1
          },
        },
        run: async () => ({ output: "server", content: "server" }),
      }),
    )
    expect(offlineError.code).toBe("CAPTURE_REFUSED")
    expect(offlineError.message).toContain("screen state could not be verified")
    expect(offlineAuthorized).toBe(0)
  })

  test("a coordinator refusal that filed nothing does not mark the tab as an unsettled hand-off", async () => {
    const summary = { id: "cdp", kind: "cdp", available: true, control: { holder: "none" }, handoff: null }
    const fetchImpl = Object.assign(
      async (input: string | URL | Request): Promise<Response> => {
        const url = new URL(input instanceof Request ? input.url : String(input))
        if (url.pathname === "/v1/screens") return json(200, { screens: [summary] })
        if (url.pathname === "/v1/screens/cdp") return json(200, summary)
        if (url.pathname === "/v1/screens/cdp/handoff") return json(409, { error: { code: "unavailable", message: "screen busy" } })
        return json(404, { error: { code: "not_found", message: "not found" } })
      },
      { preconnect: fetch.preconnect },
    ) as typeof fetch
    const tracker = createSensitiveTracker()
    const client = new ScreenClient({ url: "http://screen.invalid", screenId: "cdp", fetchImpl })
    const error = await captureError(
      guardToolCall({
        context: { screens: client },
        toolName: "handoff",
        input: { tab: 5, reason: "Sign in" },
        call: call("ses_handoff_refused"),
        tracker,
        delegateHandoff: { authorize: async () => undefined },
        run: async () => ({ output: "server", content: "server" }),
      }),
    )
    expect(error.code).toBe("SCREEN_UNAVAILABLE")
    expect(error.message).toContain("nothing was filed")
    await expect(
      guardToolCall({
        context: {},
        toolName: "screenshot",
        input: { tab: 5 },
        call: call("ses_reopened_after_refusal"),
        tracker,
        run: async () => ({ output: "png", content: "png" }),
      }),
    ).resolves.toEqual({ output: "png", content: "png" })
  })

  test("mid-call pre-emption by a person is not a release error, and the next read blocks", async () => {
    const memory = memoryCoordinator([{ id: "cdp", kind: "cdp", holder: "none" }], { releaseConflict: true })
    let runs = 0
    const first = await guardToolCall({
      context: { screens: memory.client() },
      toolName: "snapshot",
      input: { tab: 1 },
      call: call("ses_preempt"),
      tracker: createSensitiveTracker(),
      run: async () => {
        runs += 1
        memory.screens[0]!.holder = "person"
        return { output: "snap", content: "snap" }
      },
    })
    expect(first).toEqual({ output: "snap", content: "snap" })
    expect(runs).toBe(1)
    expect(memory.screens[0]!.holder).toBe("person")
    const blocked = await captureError(
      guardToolCall({
        context: { screens: memory.client() },
        toolName: "snapshot",
        input: { tab: 1 },
        call: call("ses_preempt_next"),
        tracker: createSensitiveTracker(),
        run: async () => {
          runs += 1
          return { output: "snap", content: "snap" }
        },
      }),
    )
    expect(blocked.code).toBe("CONTROL_HELD_BY_PERSON")
    expect(runs).toBe(1)
    expect(memory.calls.filter((entry) => entry.path.endsWith("/lease") && entry.body?.action === "claim")).toHaveLength(1)
  })

  test("concurrent reads cannot share one lease; the second fails closed, then runs after release", async () => {
    const memory = memoryCoordinator([{ id: "cdp", kind: "cdp", holder: "none" }], { exclusiveAgent: true })
    let releaseFirst!: () => void
    const gate = new Promise<void>((resolve) => (releaseFirst = resolve))
    let startedFirst!: () => void
    const firstStarted = new Promise<void>((resolve) => (startedFirst = resolve))
    let runs = 0
    const first = guardToolCall({
      context: { screens: memory.client() },
      toolName: "snapshot",
      input: { tab: 1 },
      call: call("ses_first"),
      tracker: createSensitiveTracker(),
      run: async () => {
        runs += 1
        startedFirst()
        await gate
        return { output: "first", content: "first" }
      },
    })
    await firstStarted
    const second = await captureError(
      guardToolCall({
        context: { screens: memory.client() },
        toolName: "snapshot",
        input: { tab: 1 },
        call: call("ses_second"),
        tracker: createSensitiveTracker(),
        run: async () => {
          runs += 1
          return { output: "second", content: "second" }
        },
      }),
    )
    expect(second.code).toBe("SCREEN_UNAVAILABLE")
    expect(runs).toBe(1)
    releaseFirst()
    await expect(first).resolves.toEqual({ output: "first", content: "first" })
    expect(memory.screens[0]!.holder).toBe("none")
    const third = await guardToolCall({
      context: { screens: memory.client() },
      toolName: "snapshot",
      input: { tab: 1 },
      call: call("ses_third"),
      tracker: createSensitiveTracker(),
      run: async () => {
        runs += 1
        return { output: "third", content: "third" }
      },
    })
    expect(third).toEqual({ output: "third", content: "third" })
    expect(runs).toBe(2)
  })

  test("a lease release failure after the tool ran is disclosed as uncertain and never retried", async () => {
    const memory = memoryCoordinator([{ id: "cdp", kind: "cdp", holder: "none" }], { releaseFailure: true })
    let runs = 0
    const error = await captureError(
      guardToolCall({
        context: { screens: memory.client() },
        toolName: "snapshot",
        input: { tab: 1 },
        call: call("ses_release_fail"),
        tracker: createSensitiveTracker(),
        run: async () => {
          runs += 1
          return { output: "snap", content: "snap" }
        },
      }),
    )
    expect(error.code).toBe("SCREEN_UNAVAILABLE")
    expect(error.message).toContain("The tool ran")
    expect(error.message).toContain("cleanup outcome is uncertain")
    expect(error.message).toContain("Do not retry the tool automatically")
    expect(runs).toBe(1)
    expect(memory.calls.filter((entry) => entry.path.endsWith("/lease") && entry.body?.action === "claim")).toHaveLength(1)
    expect(memory.calls.filter((entry) => entry.path.endsWith("/lease") && entry.body?.action === "release")).toHaveLength(1)
  })
})

describe("separate relays, persistent profile docs and pinned defaults", () => {
  test("real and managed modes resolve separate relay defaults, with explicit option selection", () => {
    const personal = relaySettingsOf({}, "real", {})
    const managed = relaySettingsOf({}, "managed", {})
    expect(personal).toMatchObject({ mode: "real", port: 19988, explicitPort: false, explicitHome: false })
    expect(managed).toMatchObject({ mode: "managed", port: 19991, explicitPort: false, explicitHome: false })
    expect(managed.home).not.toBe(personal.home)
    expect(managed.home).toContain(join("browse-plugin", "managed", "relay"))
    expect(managed.tokenPath).toBe(join(managed.home, "relay-token"))
    expect(personal.home.endsWith(join(".local", "share", "browse"))).toBe(true)

    const explicit = relaySettingsOf({ relayPort: 24444, dataHome: "/var/tmp/synthetic-relay" }, "managed", {})
    expect(explicit).toMatchObject({
      mode: "managed",
      port: 24444,
      home: "/var/tmp/synthetic-relay",
      tokenPath: "/var/tmp/synthetic-relay/relay-token",
      explicitPort: true,
      explicitHome: true,
    })
    const options = parseOptions({ browser: "managed", relayPort: 24444, dataHome: "/var/tmp/synthetic-relay" })
    expect(options.ok).toBe(true)
    if (options.ok) {
      const env = serverEnvironment(options.options, explicit)
      expect(env).toMatchObject({ OPENCODE_BROWSER_PORT: "24444", OPENCODE_BROWSER_HOME: "/var/tmp/synthetic-relay" })
    }
  })

  test("managed mode refuses an existing relay on its selected port instead of reusing it", async () => {
    const saved = { data: process.env.XDG_DATA_HOME, cache: process.env.XDG_CACHE_HOME }
    process.env.XDG_DATA_HOME = "/tmp/opencode/browse-82-relay-data"
    process.env.XDG_CACHE_HOME = "/tmp/opencode/browse-82-relay-cache"
    const requests: string[] = []
    const fetchImpl = Object.assign(
      async (input: string | URL | Request): Promise<Response> => {
        const url = new URL(input instanceof Request ? input.url : String(input))
        requests.push(url.pathname)
        if (url.pathname === "/version") {
          return json(200, { version: PINNED_VERSION, managed: true, instanceId: "other", pid: 42 })
        }
        return json(404, { error: { code: "not_found", message: "not found" } })
      },
      { preconnect: fetch.preconnect },
    ) as typeof fetch
    try {
      const browser = new ManagedBrowser({
        packageRoot: root,
        binary: "/pinned/browse",
        headless: true,
        relay: relaySettingsOf({ relayPort: 24445, dataHome: "/tmp/opencode/browse-82-relay-home" }, "managed", {}),
        relayDeps: { fetchImpl },
      })
      await browser.start()
      expect(browser.status().state).toBe("failed")
      expect(browser.status().lastError).toContain("RELAY_NOT_OURS")
      expect(browser.status().lastError).toContain("will not reuse")
      expect(requests).toEqual(["/version"])
    } finally {
      if (saved.data === undefined) delete process.env.XDG_DATA_HOME
      else process.env.XDG_DATA_HOME = saved.data
      if (saved.cache === undefined) delete process.env.XDG_CACHE_HOME
      else process.env.XDG_CACHE_HOME = saved.cache
    }
  })

  test("relay ownership requires verifiable version, instance, pid, binary and command; unverifiable relay gets no token", async () => {
    const relay = relaySettingsOf({ relayPort: 24446, dataHome: "/tmp/opencode/browse-82-relay-owned" }, "managed", {})
    const version = { version: PINNED_VERSION, managed: true, instanceId: "inst-1", pid: 42, buildId: "build-1" }
    expect(relayOwnership(undefined, undefined, PINNED_VERSION, "/pinned/browse")).toMatchObject({ ours: false })
    expect(relayOwnership(version, "/pinned/browse serve", PINNED_VERSION, "/pinned/browse")).toEqual({ ours: true })
    expect(relayOwnership({ ...version, managed: false }, "/pinned/browse serve", PINNED_VERSION, "/pinned/browse")).toMatchObject({ ours: false })
    expect(relayOwnership({ ...version, version: undefined }, "/pinned/browse serve", PINNED_VERSION, "/pinned/browse")).toMatchObject({ ours: false })
    expect(relayOwnership({ ...version, instanceId: undefined }, "/pinned/browse serve", PINNED_VERSION, "/pinned/browse")).toMatchObject({ ours: false })
    expect(relayOwnership({ ...version, pid: undefined }, "/pinned/browse serve", PINNED_VERSION, "/pinned/browse")).toMatchObject({ ours: false })
    expect(relayOwnership(version, undefined, PINNED_VERSION, "/pinned/browse")).toMatchObject({ ours: false })
    expect(relayOwnership(version, "/usr/bin/other serve", PINNED_VERSION, "/pinned/browse")).toMatchObject({ ours: false })
    expect(relayOwnership(version, "/pinned/browse serve", PINNED_VERSION, undefined)).toMatchObject({ ours: false })
    expect(parseRelayVersion({ version: PINNED_VERSION, managed: "yes", pid: "42" })).toEqual({ version: PINNED_VERSION })

    const requests: { path: string; authorization?: string }[] = []
    const fakeFetch = Object.assign(
      async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
        const url = new URL(input instanceof Request ? input.url : String(input))
        const authorization = new Headers(init?.headers).get("authorization") ?? undefined
        requests.push({ path: url.pathname, ...(authorization === undefined ? {} : { authorization }) })
        if (url.pathname === "/version") return json(200, version)
        if (url.pathname === "/extension/status") return json(200, { connected: true })
        return json(404, { error: { code: "not_found", message: "not found" } })
      },
      { preconnect: fetch.preconnect },
    ) as typeof fetch
    const deps = { fetchImpl: fakeFetch, commandOf: async () => "/usr/bin/other serve", readToken: () => { throw new Error("token must not be read") } }
    await expect(readExtensionConnected(relay, PINNED_VERSION, "/pinned/browse", deps)).resolves.toBe(false)
    expect(requests).toEqual([{ path: "/version" }])
    expect((await inspectRelay(relay, PINNED_VERSION, "/pinned/browse", { ...deps, commandOf: async () => "/pinned/browse serve" })).ownership).toEqual({ ours: true })

    const refused = await stopRelaySafely({ expectedVersion: PINNED_VERSION, binaryPath: "/pinned/browse", relay, deps: { ...deps, fetchImpl: Object.assign(async (input: string | URL | Request) => {
      const url = new URL(input instanceof Request ? input.url : String(input))
      if (url.pathname === "/version") return json(200, version)
      return json(500, {})
    }, { preconnect: fetch.preconnect }) as typeof fetch } })
    expect(refused).toMatchObject({ state: "refused" })

    const before = requests.length
    const verified = readExtensionConnected(relay, PINNED_VERSION, "/pinned/browse", {
      fetchImpl: fakeFetch,
      commandOf: async () => "/pinned/browse serve",
      readToken: () => "relay-secret-token",
    })
    await expect(verified).resolves.toBe(true)
    expect(requests.slice(before)).toEqual([
      { path: "/version" },
      { path: "/extension/status", authorization: "Bearer relay-secret-token" },
    ])
  })

  test("docs state the managed profile starts signed out, persists and can gain sign-ins", () => {
    const pages = ["README.md", "docs/index.md", "docs/reference/contract.md", "docs/reference/security.md", "docs/guides/managed-browser.md", "docs/guides/troubleshooting.md", "skills/browse/SKILL.md"]
    for (const page of pages) {
      const text = read(page)
      expect({ page, absolute: /signed out of every site|isolated, signed-out/i.test(text) }).toEqual({ page, absolute: false })
    }
    for (const page of ["README.md", "docs/guides/managed-browser.md", "skills/browse/SKILL.md"]) {
      const text = read(page)
      expect(text).toContain("persists between runs")
      expect(text).toMatch(/gain sign-ins/)
    }
  })
})
