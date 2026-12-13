// Screen control coordination and sensitive-field guardrails: the `/v1/screens` coordinator that a hosted install
// publishes (state, lease, hand-off and its wait), graceful no-op when standalone, and fail-closed capture refusal
// during sensitive hand-offs or on pages with password, OTP or payment fields. The coordinator cases run against a
// local HTTP server speaking the locked contract.
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http"
import {
  guardToolCall,
  installScreenGuard,
  readScreenState,
  requestScreenHandoff,
  screenDeclared,
  waitForScreenControl,
} from "../../src/provider/computer.js"
import { ScreenClient, parseScreenSummary, screenConfigOf } from "../../src/provider/screens.js"
import { assertCaptureAllowed, CAPTURE_TOOLS, createSensitiveTracker, detectSensitiveFields, isCaptureCall, isSensitiveHandoff, isSensitiveReason, tabKeyOf } from "../../src/provider/sensitive.js"

// ---------------------------------------------------------------------------------------------------------------
// A local server speaking the `/v1/screens` contract: state, lease, hand-off and wait.
// ---------------------------------------------------------------------------------------------------------------

interface LoggedRequest {
  readonly method: string
  readonly path: string
  readonly query: Record<string, string>
  readonly authorization: string | undefined
  readonly body: unknown
}

/** One screen the mock coordinator serves, so a test moves the holder and the hand-off by hand. */
interface MockScreen {
  holder: "none" | "agent" | "person"
  handoff: { id: string; reason: string; sensitive: boolean; status: string } | null
  /** The sequence of statuses a `/wait?mode=handoff` steps through, one per waiting request. */
  handoffPath: string[]
  size: { width: number; height: number }
}

interface MockCoordinator {
  readonly url: string
  readonly requests: LoggedRequest[]
  readonly screen: MockScreen
  readonly token: string
  close: () => Promise<void>
}

// A fake bearer: the tests prove it never reaches a message, a reason or a report.
const HEADER = "not-a-real-coordinator-header"

async function coordinator(initial: Partial<MockScreen> = {}): Promise<MockCoordinator> {
  const requests: LoggedRequest[] = []
  const screen: MockScreen = { holder: "none", handoff: null, handoffPath: [], size: { width: 1280, height: 800 }, ...initial }
  const server: Server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1")
    const chunks: Buffer[] = []
    request.on("data", (chunk: Buffer) => chunks.push(chunk))
    request.on("end", () => {
      const body = chunks.length === 0 ? undefined : safeJson(Buffer.concat(chunks).toString("utf8"))
      requests.push({ method: request.method ?? "", path: url.pathname, query: Object.fromEntries(url.searchParams), authorization: request.headers.authorization, body })
      answer(request.method ?? "", url, body, screen, response)
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()))
  const { port } = server.address() as { port: number }
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    screen,
    token: HEADER,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

const summaryOf = (screen: MockScreen) => ({
  id: "desktop",
  kind: "x11",
  display: ":100",
  size: screen.size,
  available: true,
  control: { holder: screen.holder, since: "2026-12-13T16:00:00Z" },
  handoff: screen.handoff === null ? null : { ...screen.handoff, at: "2026-12-13T16:01:00Z" },
})

const send = (response: ServerResponse, status: number, body: unknown) => {
  const text = JSON.stringify(body)
  response.writeHead(status, { "content-type": "application/json", "content-length": String(Buffer.byteLength(text)) })
  response.end(text)
}

function answer(method: string, url: URL, body: unknown, screen: MockScreen, response: ServerResponse) {
  const route = url.pathname
  if (method === "GET" && route === "/v1/screens/desktop") return send(response, 200, summaryOf(screen))
  if (method === "POST" && route === "/v1/screens/desktop/lease") {
    const request = (body ?? {}) as Record<string, unknown>
    if (request.action === "claim" && request.holder === "agent") {
      // A person always pre-empts an agent, and a sensitive hand-off blocks an agent claim: the locked 409s.
      if (screen.holder === "person") return send(response, 409, { error: { code: "control_held_by_person", message: "a person holds the screen" } })
      if (screen.handoff?.sensitive === true && screen.handoff.status === "requested") return send(response, 409, { error: { code: "sensitive_handoff_active", message: "a sensitive hand-off is active" } })
      screen.holder = "agent"
    }
    if (request.action === "release") screen.holder = screen.holder === "agent" ? "none" : screen.holder
    return send(response, 200, { action: request.action, holder: screen.holder })
  }
  if (method === "POST" && route === "/v1/screens/desktop/handoff") {
    const request = (body ?? {}) as Record<string, unknown>
    if (request.action === "request") {
      const declined = screen.handoffPath.length === 0 && screen.handoff !== null && screen.handoff.status === "declined"
      screen.handoff = { id: "hf_1", reason: String(request.reason ?? ""), sensitive: request.sensitive !== false, status: declined ? "declined" : "requested" }
      return send(response, 200, { handoff: summaryOf(screen).handoff })
    }
    return send(response, 400, { error: { code: "invalid_request", message: "unknown action" } })
  }
  if (method === "GET" && route === "/v1/screens/desktop/wait") {
    if (url.searchParams.get("mode") === "handoff") {
      const next = screen.handoffPath.shift()
      if (next !== undefined && screen.handoff !== null) screen.handoff = { ...screen.handoff, status: next }
      return send(response, 200, summaryOf(screen))
    }
    return send(response, 200, summaryOf(screen))
  }
  return send(response, 404, { error: { code: "not_found", message: `${method} ${route}` } })
}

// ---------------------------------------------------------------------------------------------------------------

let server: MockCoordinator
beforeAll(async () => {
  server = await coordinator()
})
afterAll(async () => {
  await server.close()
})

/** A task this file registers on a bare call, with the coordinator's own screen. */
let session = 0
const nextSession = () => `ses_screens_${++session}`

const client = () => new ScreenClient({ url: server.url, token: server.token })
const context = () => ({ screens: client() })
const call = (overrides: Record<string, unknown> = {}) => ({
  sessionID: nextSession(),
  agent: "build",
  messageID: "msg_01",
  id: `call_${session}`,
  signal: new AbortController().signal,
  ...overrides,
})

/** The request the server saw for one route, last first. */
const seen = (method: string, path: string) => server.requests.filter((entry) => entry.method === method && entry.path === path)

describe("standalone graceful no-op", () => {
  test("with no coordinator configured, every screen call no-ops and makes no request", async () => {
    expect(screenDeclared({})).toBe(false)
    await expect(readScreenState({})).resolves.toBeUndefined()
    await expect(waitForScreenControl({})).resolves.toBeUndefined()
    await expect(waitForScreenControl({})).resolves.toBeUndefined()
    await expect(requestScreenHandoff({}, { sessionId: "ses_1", reason: "Sign in", sensitive: false })).resolves.toBeUndefined()
    await expect(requestScreenHandoff({}, { sessionId: "ses_1", reason: "Sign in", sensitive: true })).resolves.toBeUndefined()

    const before = server.requests.length
    const tracker = createSensitiveTracker()
    const result = await guardToolCall({
      context: {},
      toolName: "click",
      input: { tab: 1, ref: "e1" },
      call: call(),
      tracker,
      run: async () => ({ output: "clicked", content: "clicked" }),
    })
    expect(result).toEqual({ output: "clicked", content: "clicked" })
    expect(server.requests.length).toBe(before)
  })

  test("screenConfigOf reads the option, then METAL_SCREEN_URL, and refuses a non-http URL", () => {
    expect(screenConfigOf({ screenUrl: "http://127.0.0.1:8788/" }, {})).toEqual({ url: "http://127.0.0.1:8788" })
    expect(screenConfigOf({}, { METAL_SCREEN_URL: "https://metal.example/" })).toEqual({ url: "https://metal.example" })
    expect(screenConfigOf({ screenUrl: "http://a.example" }, { METAL_SCREEN_URL: "https://b.example" })).toEqual({ url: "http://a.example" })
    expect(screenConfigOf({ screenId: "desk-1" }, { METAL_SCREEN_URL: "http://a.example" })).toEqual({ url: "http://a.example", screenId: "desk-1" })
    expect(screenConfigOf({}, { METAL_SCREEN_URL: "file:///etc/passwd" })).toBeUndefined()
    expect(screenConfigOf({}, { METAL_SCREEN_URL: "not a url" })).toBeUndefined()
    expect(screenConfigOf({}, {})).toBeUndefined()
    // The token travels in the config and never in a URL.
    expect(screenConfigOf({}, { METAL_SCREEN_URL: "http://a.example", METAL_SCREEN_TOKEN: "t" })).toEqual({ url: "http://a.example", token: "t" })
  })
})

describe("the coordinator's screen state", () => {
  test("reads the holder, the size and an open hand-off, and sends the bearer token", async () => {
    server.screen.holder = "person"
    server.screen.handoff = { id: "hf_1", reason: "Sign in", sensitive: true, status: "requested" }
    const state = await readScreenState(context(), { signal: new AbortController().signal })
    expect(state).toMatchObject({ holder: "person", size: { width: 1280, height: 800 }, handoff: { id: "hf_1", reason: "Sign in", sensitive: true } })
    expect(state?.holder).toBe("person")
    expect(state?.handoff?.sensitive).toBe(true)
    const read = seen("GET", "/v1/screens/desktop").at(-1)!
    expect(read.authorization).toBe(`Bearer ${HEADER}`)
    server.screen.holder = "none"
    server.screen.handoff = null
  })

  test("a settled hand-off is not active, and an ordinary screen is driven by the agent", async () => {
    for (const status of ["completed", "declined", "cancelled"]) {
      server.screen.handoff = { id: "hf_1", reason: "Sign in", sensitive: true, status }
      expect((await readScreenState({ screens: client() }, { signal: new AbortController().signal }))?.handoff).toBeNull()
    }
    server.screen.handoff = null
    expect((await readScreenState({ screens: client() }, { signal: new AbortController().signal }))?.handoff).toBeNull()
  })

  test("an open hand-off, of any status before it settles, parks a tool", async () => {
    for (const status of ["requested", "awaiting_person"]) {
      server.screen.handoff = { id: "hf_1", reason: "Enter the code", sensitive: true, status }
      const state = await readScreenState({ screens: client() }, { signal: new AbortController().signal })
      expect(state?.handoff).toMatchObject({ id: "hf_1", sensitive: true })
    }
    server.screen.handoff = null
  })

  test("a summary without a known holder is refused, never read as a free screen", () => {
    expect(() => parseScreenSummary({ id: "desktop", control: { holder: "robot" } })).toThrow(/^SCREEN_UNAVAILABLE: /)
    expect(() => parseScreenSummary({ id: "desktop" })).toThrow(/^SCREEN_UNAVAILABLE: /)
    expect(() => parseScreenSummary("nope")).toThrow(/^SCREEN_UNAVAILABLE: /)
  })

  test("the token never reaches a message, a reason or a report", async () => {
    const leaking = new ScreenClient({ url: server.url, token: HEADER })
    await leaking.read(undefined, new AbortController().signal)
    const refused = new ScreenClient({ url: `${server.url}/nope`, token: HEADER })
    const error = await refused.read(undefined, AbortSignal.timeout(2_000)).then(
      () => undefined,
      (cause: unknown) => cause as Error,
    )
    expect(error?.message).not.toContain(HEADER)
    expect(error?.message).not.toContain("Bearer")
    expect(JSON.stringify(server.requests.at(-1)?.authorization)).toContain(HEADER)
  })

  test("a coordinator that cannot be reached is SCREEN_UNAVAILABLE, and a capture fails closed", async () => {
    const offline = new ScreenClient({ url: "http://127.0.0.1:1" })
    await expect(readScreenState({ screens: offline }, { signal: AbortSignal.timeout(2_000) })).rejects.toMatchObject({ code: "SCREEN_UNAVAILABLE" })
    const tracker = createSensitiveTracker()
    await expect(
      guardToolCall({
        context: { screens: offline },
        toolName: "screenshot",
        input: { tab: 1 },
        call: call({ signal: AbortSignal.timeout(3_000) }),
        tracker,
        run: async () => ({ output: "png", content: "png" }),
      }),
    ).rejects.toMatchObject({ code: "CAPTURE_REFUSED" })
  })
})

describe("the control lease", () => {
  test("an agent claims a free screen, and a person's claim pre-empts it with control_held_by_person", async () => {
    server.screen.holder = "none"
    await expect(client().claim(undefined, nextSession(), new AbortController().signal)).resolves.toBeUndefined()
    expect(seen("POST", "/v1/screens/desktop/lease").at(-1)?.body).toMatchObject({ action: "claim", holder: "agent" })
    expect(server.screen.holder).toBe("agent")

    // The coordinator lets a person pre-empt the agent at any time.
    server.screen.holder = "person"
    await expect(client().claim(undefined, nextSession(), new AbortController().signal)).rejects.toMatchObject({ code: "CONTROL_HELD_BY_PERSON" })
  })

  test("a sensitive hand-off blocks an agent claim with sensitive_handoff_active", async () => {
    server.screen.holder = "none"
    server.screen.handoff = { id: "hf_2", reason: "Enter the code", sensitive: true, status: "requested" }
    await expect(client().claim(undefined, nextSession(), new AbortController().signal)).rejects.toMatchObject({ code: "SENSITIVE_HANDOFF_ACTIVE" })
    server.screen.handoff = null
  })

  test("a release frees an agent's lease, and a person's holding it is not an error", async () => {
    server.screen.holder = "agent"
    await expect(client().release(undefined, nextSession(), new AbortController().signal)).resolves.toBeUndefined()
    expect(server.screen.holder).toBe("none")
    server.screen.holder = "person"
    await expect(client().release(undefined, nextSession(), new AbortController().signal)).resolves.toBeUndefined()
    server.screen.holder = "none"
  })

  test("a wait for control ends when the person hands back, and refuses while they still hold it", async () => {
    server.screen.holder = "none"
    await expect(waitForScreenControl(context(), { signal: new AbortController().signal })).resolves.toBeUndefined()
    expect(seen("GET", "/v1/screens/desktop/wait").at(-1)?.query.mode).toBe("control")
    server.screen.holder = "person"
    await expect(waitForScreenControl(context(), { signal: new AbortController().signal })).rejects.toMatchObject({ code: "CONTROL_HELD_BY_PERSON" })
    server.screen.holder = "none"
  })
})

describe("the agent's control lease around a tool", () => {
  test("a click claims the agent's lease and releases it at once, so a person can take over between calls", async () => {
    server.screen.holder = "none"
    server.screen.handoff = null
    const before = { claims: seen("POST", "/v1/screens/desktop/lease").length }
    const result = await guardToolCall({
      context: context(),
      toolName: "click",
      input: { tab: 1, ref: "e1" },
      call: call(),
      tracker: createSensitiveTracker(),
      run: async () => ({ output: "clicked", content: "clicked" }),
    })
    expect(result).toEqual({ output: "clicked", content: "clicked" })
    const leases = seen("POST", "/v1/screens/desktop/lease").slice(before.claims).map((entry) => (entry.body as { action: string }).action)
    expect(leases).toEqual(["claim", "release"])
    expect(server.screen.holder).toBe("none")
  })

  test("a click on a screen a person holds never claims over them", async () => {
    // The wait ends while the person still holds the screen, and the tool stops with the coordinator's own code.
    server.screen.holder = "person"
    const before = seen("POST", "/v1/screens/desktop/lease").length
    await expect(
      guardToolCall({
        context: context(),
        toolName: "click",
        input: { tab: 1, ref: "e1" },
        call: call(),
        tracker: createSensitiveTracker(),
        run: async () => ({ output: "clicked", content: "clicked" }),
      }),
    ).rejects.toMatchObject({ code: "CONTROL_HELD_BY_PERSON" })
    expect(seen("POST", "/v1/screens/desktop/lease").length).toBe(before)
    server.screen.holder = "none"
  })

  test("a capture takes no lease: its own rules decide, and a state read is enough", async () => {
    server.screen.holder = "none"
    server.screen.handoff = null
    const before = seen("POST", "/v1/screens/desktop/lease").length
    await guardToolCall({ context: context(), toolName: "screenshot", input: { tab: 1 }, call: call(), tracker: createSensitiveTracker(), run: async () => ({ output: "png", content: "png" }) })
    expect(seen("POST", "/v1/screens/desktop/lease").length).toBe(before)
  })
})

describe("the sensitive hand-off", () => {
  test("requests a hand-off, waits for it, and settles in the coordinator's own outcome", async () => {
    server.screen.handoff = null
    server.screen.handoffPath = ["completed"]
    const result = await requestScreenHandoff(context(), { sessionId: nextSession(), reason: "Sign in to GitHub", sensitive: true, signal: new AbortController().signal })
    expect(result).toEqual({ outcome: "completed", handoffId: "hf_1" })
    const request = seen("POST", "/v1/screens/desktop/handoff").at(-1)!
    expect(request.body).toMatchObject({ action: "request", reason: "Sign in to GitHub", sensitive: true })
    const wait = seen("GET", "/v1/screens/desktop/wait").at(-1)!
    expect(wait.query).toMatchObject({ mode: "handoff", handoffId: "hf_1" })
    server.screen.handoff = null
  })

  test("a declined or cancelled hand-off is the person's own answer, not a failure", async () => {
    for (const outcome of ["declined", "cancelled"] as const) {
      server.screen.handoff = null
      server.screen.handoffPath = [outcome]
      const result = await requestScreenHandoff(context(), { sessionId: nextSession(), reason: "Pay", sensitive: true, signal: new AbortController().signal })
      expect(result?.outcome).toBe(outcome)
    }
    server.screen.handoff = null
  })

  test("a hand-off is routed through the coordinator instead of the server's own tool when one is configured", async () => {
    server.screen.handoff = null
    server.screen.handoffPath = ["completed"]
    const tracker = createSensitiveTracker()
    let ran = false
    let authorized = 0
    const result = (await guardToolCall({
      context: context(),
      toolName: "handoff",
      input: { tab: 1, message: "Sign in, then continue." },
      call: call(),
      tracker,
      delegateHandoff: {
        authorize: async () => {
          authorized += 1
        },
      },
      run: async () => {
        ran = true
        return { output: "server", content: "server" }
      },
    })) as unknown as { output: { outcome: string }; content: string }
    expect(authorized).toBe(1)
    expect(ran).toBe(false)
    expect(result.output.outcome).toBe("completed")
    expect(result.content).toBe("The person completed the hand-off and returned control of the screen.")
    server.screen.handoff = null
  })

  test("a hand-off the person's rules refuse files nothing with the coordinator", async () => {
    const before = seen("POST", "/v1/screens/desktop/handoff").length
    const tracker = createSensitiveTracker()
    await expect(
      guardToolCall({
        context: context(),
        toolName: "handoff",
        input: { tab: 1, message: "Sign in" },
        call: call(),
        tracker,
        delegateHandoff: {
          authorize: async () => {
            throw new Error("PERMISSION_DENIED: no")
          },
        },
        run: async () => ({ output: "never", content: "never" }),
      }),
    ).rejects.toThrow(/PERMISSION_DENIED/)
    expect(seen("POST", "/v1/screens/desktop/handoff").length).toBe(before)
  })
})

describe("fail-closed capture guardrails", () => {
  test("a screenshot is refused while a person holds the screen, and runs after they hand back", async () => {
    server.screen.holder = "person"
    const tracker = createSensitiveTracker()
    let runs = 0
    await expect(
      guardToolCall({
        context: context(),
        toolName: "screenshot",
        input: { tab: 1 },
        call: call(),
        tracker,
        run: async () => {
          runs += 1
          return { output: "png", content: "png" }
        },
      }),
    ).rejects.toMatchObject({ code: "CAPTURE_REFUSED" })
    expect(runs).toBe(0)
    server.screen.holder = "none"
    await expect(
      guardToolCall({
        context: context(),
        toolName: "screenshot",
        input: { tab: 1 },
        call: call(),
        tracker,
        run: async () => {
          runs += 1
          return { output: "png", content: "png" }
        },
      }),
    ).resolves.toEqual({ output: "png", content: "png" })
    expect(runs).toBe(1)
  })

  test("a screenshot is refused while a sensitive hand-off is active, and runs once it settles", async () => {
    server.screen.handoff = { id: "hf_3", reason: "Enter the code", sensitive: true, status: "requested" }
    const tracker = createSensitiveTracker()
    await expect(
      guardToolCall({ context: context(), toolName: "screenshot", input: { tab: 1 }, call: call(), tracker, run: async () => ({ output: "png", content: "png" }) }),
    ).rejects.toMatchObject({ code: "CAPTURE_REFUSED" })
    server.screen.handoff = { id: "hf_3", reason: "Enter the code", sensitive: true, status: "completed" }
    await expect(
      guardToolCall({ context: context(), toolName: "screenshot", input: { tab: 1 }, call: call(), tracker, run: async () => ({ output: "png", content: "png" }) }),
    ).resolves.toBeDefined()
    server.screen.handoff = null
  })

  test("a capture fails closed when the screen state cannot be read", async () => {
    const offline = new ScreenClient({ url: "http://127.0.0.1:1" })
    const tracker = createSensitiveTracker()
    await expect(
      guardToolCall({ context: { screens: offline }, toolName: "screenshot", input: { tab: 1 }, call: call({ signal: AbortSignal.timeout(3_000) }), tracker, run: async () => ({ output: "png", content: "png" }) }),
    ).rejects.toMatchObject({ code: "CAPTURE_REFUSED" })
  })

  test("refuses capture tools when a prior snapshot on the tab held password, OTP or payment fields, and allows after navigation", async () => {
    const tracker = createSensitiveTracker()
    const guarded = (toolName: string, input: Record<string, unknown>) =>
      guardToolCall({ context: {}, toolName, input, call: call(), tracker, run: async () => ({ output: "", content: "" }) })
    await guarded("snapshot", { tab: 1 })
    tracker.observeToolResult("snapshot", { tab: 1 }, { content: 'textbox "Current password" [ref=e4]' })
    for (const tool of ["screenshot", "screenshot_diff"]) {
      await expect(guarded(tool, { tab: 1 })).rejects.toMatchObject({ code: "CAPTURE_REFUSED" })
    }
    await expect(guarded("recording", { tab: 1, action: "start" })).rejects.toMatchObject({ code: "CAPTURE_REFUSED" })
    // A recording can always be stopped, and a different tab is a different key.
    await expect(guarded("recording", { tab: 1, action: "stop" })).resolves.toBeDefined()
    await expect(guarded("screenshot", { tab: 2 })).resolves.toBeDefined()
    tracker.observeToolResult("navigate", { tab: 1 }, { content: 'heading "Docs"' })
    await expect(guarded("screenshot", { tab: 1 })).resolves.toBeDefined()
  })
})

describe("installScreenGuard", () => {
  test("wraps local MCP browse tools when a coordinator is configured, and skips status, report and other namespaces", async () => {
    const wrapped: string[] = []
    const context = {
      screens: client(),
      permission: { assert: async () => undefined },
      tool: {
        transform: async (callback: (editor: unknown) => void) => {
          callback({
            list: () => [
              { id: "browse.snapshot", name: "snapshot", options: { namespace: "browse" }, execute: async () => ({ output: "snap", content: "snap" }) },
              { id: "browse.status", name: "status", options: { namespace: "browse" }, execute: async () => ({ output: "status", content: "status" }) },
              { id: "other.click", name: "click", options: { namespace: "computer" }, execute: async () => ({ output: "x", content: "x" }) },
            ],
            update: (id: string, apply: (tool: Record<string, unknown>) => void) => {
              if (id === "browse.snapshot") wrapped.push(id)
              void apply
            },
          })
          return { dispose: async () => undefined }
        },
      },
    }
    const registration = await installScreenGuard(context as never, "browse", createSensitiveTracker())
    expect(wrapped).toEqual(["browse.snapshot"])
    await registration.dispose()
  })

  test("a standalone host wraps nothing at all", async () => {
    let transformed = false
    const registration = await installScreenGuard(
      {
        tool: {
          transform: async () => {
            transformed = true
            return { dispose: async () => undefined }
          },
        },
        permission: { assert: async () => undefined },
      } as never,
      "browse",
      createSensitiveTracker(),
    )
    expect(transformed).toBe(false)
    await registration.dispose()
  })
})

describe("what counts as a sensitive hand-off", () => {
  test("every hand-off pauses capture unless the caller passes the boolean false", () => {
    expect(isSensitiveHandoff({ message: "Click continue" })).toBe(true)
    expect(isSensitiveHandoff({ message: "Click continue", sensitive: false })).toBe(false)
    expect(isSensitiveHandoff({ message: "Click continue", sensitive: true })).toBe(true)
  })

  test("a reason or a message that reads like a secret overrides an explicit false, whichever field holds it", () => {
    expect(isSensitiveHandoff({ message: "Sign in to GitHub", sensitive: false })).toBe(true)
    expect(isSensitiveHandoff({ reason: "Enter the 2FA code", sensitive: false })).toBe(true)
    expect(isSensitiveHandoff({ reason: "Complete the payment", sensitive: false })).toBe(true)
  })
})

describe("a tab's key", () => {
  test("is one for a tab's number however it is written, and for a chosen id in any case", () => {
    expect(tabKeyOf({ tab: 3 })).toBe("3")
    expect(tabKeyOf({ tab: "3" })).toBe("3")
    expect(tabKeyOf({ tab: "003" })).toBe("3")
    expect(tabKeyOf({ tab: "Work-Mail" })).toBe("work-mail")
    expect(tabKeyOf({})).toBe("default")
  })
})

describe("a recording and a sensitive step", () => {
  test("only starting one is a capture: stop, cancel and status are never refused", () => {
    expect(isCaptureCall("recording", { action: "start" })).toBe(true)
    expect(isCaptureCall("recording", { action: "stop" })).toBe(false)
    expect(isCaptureCall("recording", { action: "cancel" })).toBe(false)
    expect(isCaptureCall("recording", { action: "status" })).toBe(false)
    expect(isCaptureCall("snapshot", {})).toBe(false)
    expect([...CAPTURE_TOOLS].sort()).toEqual(["pdf", "recording", "screenshot", "screenshot_diff"])
  })
})

describe("sensitive field and reason detection", () => {
  test("detects password, OTP and payment fields from snapshots and DOM text", () => {
    expect(detectSensitiveFields('<input type="password" name="pw">')).toEqual(["password"])
    expect(detectSensitiveFields('textbox "Current password" [ref=e4]')).toEqual(["password"])
    expect(detectSensitiveFields('<input autocomplete="one-time-code" inputmode="numeric">')).toEqual(["otp"])
    expect(detectSensitiveFields('textbox "6-digit verification code" [ref=e2]')).toEqual(["otp"])
    expect(detectSensitiveFields('<input autocomplete="cc-number">')).toEqual(["payment"])
    expect(detectSensitiveFields('textbox "Card number" [ref=e5]\ntextbox "CVV" [ref=e6]')).toEqual(["payment"])
    expect(detectSensitiveFields('iframe src="https://js.stripe.com/v3/elements-inner-card.html"')).toEqual(["payment"])
    expect(detectSensitiveFields('textbox "Password" + autocomplete="one-time-code" + textbox "CVV"')).toEqual(["password", "otp", "payment"])
  })

  test("does not flag ordinary non-sensitive forms", () => {
    expect(detectSensitiveFields('heading "Docs"\ntextbox "Search articles" [ref=e1]\nbutton "Submit" [ref=e2]')).toEqual([])
    expect(detectSensitiveFields("")).toEqual([])
  })

  test("identifies sensitive hand-off reasons", () => {
    expect(isSensitiveReason("Sign in to your account")).toBe(true)
    expect(isSensitiveReason("Enter your 2FA code")).toBe(true)
    expect(isSensitiveReason("Complete payment checkout")).toBe(true)
    expect(isSensitiveReason("Solve the visual puzzle and click continue")).toBe(false)
  })

  test("assertCaptureAllowed ignores non-capture tools and refuses on a state while a hand-off is active", () => {
    expect(() => assertCaptureAllowed({ toolName: "snapshot", state: { handoff: { sensitive: true }, sensitiveFields: [] } })).not.toThrow()
    expect(() => assertCaptureAllowed({ toolName: "screenshot", state: { handoff: { sensitive: true }, sensitiveFields: [] } })).toThrow(/^CAPTURE_REFUSED: /)
    expect(() => assertCaptureAllowed({ toolName: "screenshot", stateUnavailable: true })).toThrow(/^CAPTURE_REFUSED: /)
  })
})
