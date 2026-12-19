// Regression coverage for Metal `/v1/screens` 0.1.0 wire compatibility: `details.code` takes precedence over
// outer `conflict` codes, default screen ID aligns to `"default"`, and snake_case hand-off fields parse cleanly.
import { afterEach, describe, expect, test, vi } from "vitest"
import { guardToolCall } from "../../src/provider/computer.js"
import { ScreenClient, openHandoffOf, parseScreenSummary, screenConfigOf } from "../../src/provider/screens.js"
import { createSensitiveTracker } from "../../src/provider/sensitive.js"

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  })

const mockFetch = (handler: (input: string | URL | Request, init?: RequestInit) => Promise<Response>): typeof fetch =>
  Object.assign(handler, { preconnect: fetch.preconnect }) as typeof fetch

const captureError = async (promise: Promise<unknown>): Promise<{ readonly code?: unknown; readonly message: string }> => {
  try {
    await promise
  } catch (error) {
    return error as { readonly code?: unknown; readonly message: string }
  }
  throw new Error("expected promise to reject")
}

describe("Metal /v1/screens error parsing and default screen id", () => {
  test("uses default as the default screen id across read, claim, release, wait, and handoff", async () => {
    const seen: { method: string; path: string }[] = []
    const fetchImpl = mockFetch(async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input))
      seen.push({ method: init?.method ?? "GET", path: `${url.pathname}${url.search}` })
      if (url.pathname === "/v1/screens/default") {
        return json(200, {
          id: "default",
          kind: "x11",
          available: true,
          control: { holder: "none" },
          handoff: null,
        })
      }
      if (url.pathname === "/v1/screens/default/lease") {
        return json(200, { id: "default", kind: "x11", available: true, control: { holder: "agent" }, handoff: null })
      }
      if (url.pathname === "/v1/screens/default/wait") {
        return json(200, {
          id: "default",
          kind: "x11",
          available: true,
          control: { holder: "none" },
          handoff: url.searchParams.get("mode") === "handoff" ? { id: "hof_1", sensitive: true, status: "completed" } : null,
        })
      }
      if (url.pathname === "/v1/screens/default/handoff") {
        return json(200, {
          id: "default",
          kind: "x11",
          available: true,
          control: { holder: "none" },
          handoff: { id: "hof_1", screen_id: "default", session_id: "ses_1", reason: "Sign in", sensitive: true, status: "active" },
        })
      }
      return json(404, { code: "not_found", message: `unexpected path ${url.pathname}` })
    })

    const client = new ScreenClient({ url: "http://127.0.0.1:8787", fetchImpl })
    expect(client.screenId).toBe("default")

    const summary = await client.read(undefined, new AbortController().signal)
    expect(summary.id).toBe("default")
    await client.claim(undefined, "ses_1", new AbortController().signal)
    await client.release(undefined, "ses_1", new AbortController().signal)
    await client.waitForControl(undefined, new AbortController().signal)
    await client.handoff({ sessionId: "ses_1", reason: "Sign in", sensitive: true, signal: new AbortController().signal })

    expect(seen).toEqual([
      { method: "GET", path: "/v1/screens" },
      { method: "GET", path: "/v1/screens/default" },
      { method: "POST", path: "/v1/screens/default/lease" },
      { method: "POST", path: "/v1/screens/default/lease" },
      { method: "GET", path: "/v1/screens/default/wait?mode=control&timeoutMs=10000" },
      { method: "POST", path: "/v1/screens/default/handoff" },
      { method: "GET", path: "/v1/screens/default/wait?mode=handoff&handoffId=hof_1&timeoutMs=610000" },
    ])
    expect(seen.some((entry) => entry.path.includes("desktop"))).toBe(false)
  })

  test("rejects Metal 0.1.0 flat 409 sensitive_handoff_active with SENSITIVE_HANDOFF_ACTIVE, not SCREEN_UNAVAILABLE", async () => {
    const client = new ScreenClient({
      url: "http://127.0.0.1:8787",
      screenId: "default",
      fetchImpl: mockFetch(async () =>
        json(409, {
          code: "conflict",
          message: "sensitive_handoff_active: cannot claim agent lease while a sensitive handoff is active",
          retryable: false,
          request_id: "rid_hof_409",
          details: {
            code: "sensitive_handoff_active",
            reason: "sensitive_handoff_active",
            screen_id: "default",
            handoff_id: "hof_1",
          },
        }),
      ),
    })

    const error = await captureError(client.claim(undefined, "ses_1", new AbortController().signal))
    expect(error.code).toBe("SENSITIVE_HANDOFF_ACTIVE")
    expect(error.code).not.toBe("SCREEN_UNAVAILABLE")
  })

  test("rejects Metal 0.1.0 flat 409 control_held_by_person with CONTROL_HELD_BY_PERSON, not SCREEN_UNAVAILABLE", async () => {
    const client = new ScreenClient({
      url: "http://127.0.0.1:8787",
      screenId: "default",
      fetchImpl: mockFetch(async () =>
        json(409, {
          code: "conflict",
          message: "control_held_by_person: control lease is currently held by a person",
          retryable: false,
          request_id: "rid_person_409",
          details: {
            code: "control_held_by_person",
            reason: "control_held_by_person",
            screen_id: "default",
            holder: "person",
          },
        }),
      ),
    })

    const error = await captureError(client.claim(undefined, "ses_1", new AbortController().signal))
    expect(error.code).toBe("CONTROL_HELD_BY_PERSON")
    expect(error.code).not.toBe("SCREEN_UNAVAILABLE")
  })

  test("rejects nested error.details.code and top-level body.details.code 409 conflicts fail-closed", async () => {
    const nestedErrorDetails = new ScreenClient({
      url: "http://127.0.0.1:8787",
      screenId: "default",
      fetchImpl: mockFetch(async () =>
        json(409, {
          error: {
            code: "conflict",
            message: "person holds control",
            details: { code: "control_held_by_person" },
          },
        }),
      ),
    })
    const nestedErr = await captureError(nestedErrorDetails.claim(undefined, "ses_1", new AbortController().signal))
    expect(nestedErr.code).toBe("CONTROL_HELD_BY_PERSON")
    expect(nestedErr.code).not.toBe("SCREEN_UNAVAILABLE")

    const topLevelDetailsWithNestedError = new ScreenClient({
      url: "http://127.0.0.1:8787",
      screenId: "default",
      fetchImpl: mockFetch(async () =>
        json(409, {
          error: {
            code: "conflict",
            message: "sensitive handoff active",
          },
          details: { code: "sensitive_handoff_active" },
        }),
      ),
    })
    const mixedErr = await captureError(topLevelDetailsWithNestedError.claim(undefined, "ses_1", new AbortController().signal))
    expect(mixedErr.code).toBe("SENSITIVE_HANDOFF_ACTIVE")
    expect(mixedErr.code).not.toBe("SCREEN_UNAVAILABLE")
  })

  test("falls back to error.code or body.code when details.code is absent or empty", async () => {
    const legacy = new ScreenClient({
      url: "http://127.0.0.1:8787",
      screenId: "default",
      fetchImpl: mockFetch(async () => json(409, { error: { code: "control_held_by_person", message: "person holds control" } })),
    })
    const legacyErr = await captureError(legacy.claim(undefined, "ses_1", new AbortController().signal))
    expect(legacyErr.code).toBe("CONTROL_HELD_BY_PERSON")

    const flatWithEmptyDetails = new ScreenClient({
      url: "http://127.0.0.1:8787",
      screenId: "default",
      fetchImpl: mockFetch(async () => json(409, { code: "sensitive_handoff_active", message: "active", details: { code: "" } })),
    })
    const flatErr = await captureError(flatWithEmptyDetails.claim(undefined, "ses_1", new AbortController().signal))
    expect(flatErr.code).toBe("SENSITIVE_HANDOFF_ACTIVE")
  })

  test("release() ignores Metal 0.1.0 flat 409 control_held_by_person gracefully", async () => {
    const client = new ScreenClient({
      url: "http://127.0.0.1:8787",
      screenId: "default",
      fetchImpl: mockFetch(async () =>
        json(409, {
          code: "conflict",
          message: "control lease is held by person",
          details: { code: "control_held_by_person" },
        }),
      ),
    })
    await expect(client.release(undefined, "ses_1", new AbortController().signal)).resolves.toBeUndefined()

    const otherConflict = new ScreenClient({
      url: "http://127.0.0.1:8787",
      screenId: "default",
      fetchImpl: mockFetch(async () =>
        json(409, {
          code: "conflict",
          message: "control lease is held by agent",
          details: { code: "control_held_by_agent" },
        }),
      ),
    })
    await expect(otherConflict.release(undefined, "ses_1", new AbortController().signal)).rejects.toMatchObject({ code: "SCREEN_UNAVAILABLE" })
  })

  test("guardToolCall propagates Metal 0.1.0 409 lease refusals without invoking the wrapped tool", async () => {
    for (const [detailCode, expectedCode] of [
      ["sensitive_handoff_active", "SENSITIVE_HANDOFF_ACTIVE"],
      ["control_held_by_person", "CONTROL_HELD_BY_PERSON"],
    ] as const) {
      let ran = false
      const client = new ScreenClient({
        url: "http://127.0.0.1:8787",
        fetchImpl: mockFetch(async (input, init) => {
          const url = new URL(input instanceof Request ? input.url : String(input))
          if ((init?.method ?? "GET") === "GET" && url.pathname === "/v1/screens/default") {
            return json(200, { id: "default", kind: "x11", available: true, control: { holder: "none" }, handoff: null })
          }
          if ((init?.method ?? "GET") === "POST" && url.pathname === "/v1/screens/default/lease") {
            return json(409, {
              code: "conflict",
              message: `${detailCode}: blocked`,
              details: { code: detailCode },
            })
          }
          return json(404, { code: "not_found", message: url.pathname })
        }),
      })
      const error = await captureError(
        guardToolCall({
          context: { screens: client },
          toolName: "click",
          input: { tab: 1, ref: "e1" },
          call: { sessionID: "ses_1", agent: "build", messageID: "msg_1", id: "call_1", signal: new AbortController().signal },
          tracker: createSensitiveTracker(),
          run: async () => {
            ran = true
            return { output: "clicked", content: "clicked" }
          },
        }),
      )
      expect(error.code).toBe(expectedCode)
      expect(ran).toBe(false)
    }
  })

  test("parseScreenSummary accepts snake_case handoff.session_id and defaults screen id to default", () => {
    const snake = parseScreenSummary({
      kind: "x11",
      available: true,
      privacy_paused: true,
      control: { holder: "none" },
      handoff: {
        id: "hof_snake",
        screen_id: "default",
        session_id: "ses_snake",
        reason: "Enter 2FA",
        sensitive: true,
        status: "active",
      },
    })
    expect(snake.id).toBe("default")
    expect(snake.handoff).toMatchObject({
      id: "hof_snake",
      sessionId: "ses_snake",
      reason: "Enter 2FA",
      sensitive: true,
      status: "active",
    })
    expect(openHandoffOf(snake)).toEqual({ id: "hof_snake", reason: "Enter 2FA", sensitive: true })

    const camel = parseScreenSummary({
      id: "default",
      kind: "cdp",
      control: { holder: "agent" },
      handoff: { id: "hof_camel", sessionId: "ses_camel", sensitive: false, status: "completed" },
    })
    expect(camel.handoff?.sessionId).toBe("ses_camel")
    expect(openHandoffOf(camel)).toBeNull()
  })

  test("screenConfigOf parses Metal default coordinator URL on port 8787", () => {
    expect(screenConfigOf({}, { METAL_SCREEN_URL: "http://127.0.0.1:8787/" })).toEqual({
      url: "http://127.0.0.1:8787",
      screenId: "default",
      explicitScreenId: false,
    })
  })
})

describe("distinct browser screenId resolution and GET /v1/screens discovery", () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  test("screenConfigOf honours precedence options.screenId > METAL_BROWSER_SCREEN_ID > METAL_SCREEN_ID > default", () => {
    expect(
      screenConfigOf(
        { screenId: "opt-cdp" },
        { METAL_SCREEN_URL: "http://127.0.0.1:8787", METAL_BROWSER_SCREEN_ID: "env-cdp", METAL_SCREEN_ID: "env-x11" },
      ),
    ).toEqual({
      url: "http://127.0.0.1:8787",
      screenId: "opt-cdp",
      explicitScreenId: true,
    })

    expect(
      screenConfigOf(
        {},
        { METAL_SCREEN_URL: "http://127.0.0.1:8787", METAL_BROWSER_SCREEN_ID: " env-cdp ", METAL_SCREEN_ID: "env-x11" },
      ),
    ).toEqual({
      url: "http://127.0.0.1:8787",
      screenId: "env-cdp",
      explicitScreenId: true,
    })

    expect(
      screenConfigOf(
        { screenId: "  " },
        { METAL_SCREEN_URL: "http://127.0.0.1:8787", METAL_BROWSER_SCREEN_ID: "", METAL_SCREEN_ID: " env-x11 " },
      ),
    ).toEqual({
      url: "http://127.0.0.1:8787",
      screenId: "env-x11",
      explicitScreenId: false,
    })

    expect(screenConfigOf({}, { METAL_SCREEN_URL: "http://127.0.0.1:8787" })).toEqual({
      url: "http://127.0.0.1:8787",
      screenId: "default",
      explicitScreenId: false,
    })
  })

  test("list parses { screens } and bare array, returns undefined on 404/405/501, and throws SCREEN_UNAVAILABLE on error or bad payload", async () => {
    const wrapped = new ScreenClient({
      url: "http://127.0.0.1:8787",
      fetchImpl: mockFetch(async () =>
        json(200, {
          screens: [
            { id: "default", kind: "x11", available: true, control: { holder: "none" }, handoff: null },
            { id: "cdp", kind: "cdp", available: true, control: { holder: "agent" }, handoff: null },
          ],
        }),
      ),
    })
    const listedWrapped = await wrapped.list(new AbortController().signal)
    expect(listedWrapped?.map((s) => `${s.id}:${s.kind}`)).toEqual(["default:x11", "cdp:cdp"])

    const bare = new ScreenClient({
      url: "http://127.0.0.1:8787",
      fetchImpl: mockFetch(async () => json(200, [{ id: "browser", kind: "cdp", control: { holder: "none" }, handoff: null }])),
    })
    const listedBare = await bare.list(new AbortController().signal)
    expect(listedBare?.map((s) => `${s.id}:${s.kind}`)).toEqual(["browser:cdp"])

    for (const status of [404, 405, 501]) {
      const missing = new ScreenClient({
        url: "http://127.0.0.1:8787",
        fetchImpl: mockFetch(async () => json(status, { code: "not_found", message: "unsupported" })),
      })
      await expect(missing.list(new AbortController().signal)).resolves.toBeUndefined()
    }

    const serverError = new ScreenClient({
      url: "http://127.0.0.1:8787",
      fetchImpl: mockFetch(async () => json(500, { code: "internal", message: "boom" })),
    })
    await expect(serverError.list(new AbortController().signal)).rejects.toMatchObject({ code: "SCREEN_UNAVAILABLE" })

    const nonJson = new ScreenClient({
      url: "http://127.0.0.1:8787",
      fetchImpl: mockFetch(async () => new Response("<html>bad gateway</html>", { status: 200, headers: { "content-type": "text/html" } })),
    })
    await expect(nonJson.list(new AbortController().signal)).rejects.toMatchObject({ code: "SCREEN_UNAVAILABLE" })

    const transportError = new ScreenClient({
      url: "http://127.0.0.1:8787",
      fetchImpl: mockFetch(async () => {
        throw new Error("ECONNREFUSED")
      }),
    })
    await expect(transportError.list(new AbortController().signal)).rejects.toMatchObject({ code: "SCREEN_UNAVAILABLE" })
  })

  test("auto-discovery prefers cdp > browser > first available kind=cdp, caches for 15 s, and skips when explicit", async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-12-17T12:00:00Z"))

    const screenSets = [
      [
        { id: "default", kind: "x11", available: true, control: { holder: "agent" }, handoff: null },
        { id: "browser", kind: "cdp", available: true, control: { holder: "none" }, handoff: null },
        { id: "cdp", kind: "cdp", available: true, control: { holder: "none" }, handoff: null },
      ],
      [
        { id: "default", kind: "x11", available: true, control: { holder: "none" }, handoff: null },
        { id: "cdp", kind: "cdp", available: false, control: { holder: "none" }, handoff: null },
        { id: "browser", kind: "cdp", available: true, control: { holder: "none" }, handoff: null },
      ],
      [
        { id: "default", kind: "x11", available: true, control: { holder: "none" }, handoff: null },
        { id: "chrome-2", kind: "cdp", available: true, control: { holder: "none" }, handoff: null },
      ],
      [{ id: "default", kind: "x11", available: true, control: { holder: "none" }, handoff: null }],
    ]
    let calls = 0
    const config = screenConfigOf({}, { METAL_SCREEN_URL: "http://127.0.0.1:8787", METAL_SCREEN_ID: "x11-fallback" })!
    const client = new ScreenClient({
      ...config,
      fetchImpl: mockFetch(async () => json(200, { screens: screenSets[Math.min(calls++, screenSets.length - 1)] })),
    })

    // First call picks id === "cdp" over "browser" and "default".
    expect(client.screenId).toBe("x11-fallback")
    await expect(client.resolveScreenId(new AbortController().signal)).resolves.toBe("cdp")
    expect(client.screenId).toBe("cdp")
    expect(calls).toBe(1)

    // Within 15 s TTL, cached id is returned with zero new GET /v1/screens calls.
    vi.advanceTimersByTime(10_000)
    await expect(client.resolveScreenId(new AbortController().signal)).resolves.toBe("cdp")
    expect(calls).toBe(1)

    // After 15 s TTL expires, re-discovers "browser" because "cdp" is unavailable.
    vi.advanceTimersByTime(6_000)
    await expect(client.resolveScreenId(new AbortController().signal)).resolves.toBe("browser")
    expect(client.screenId).toBe("browser")
    expect(calls).toBe(2)

    // After another 15 s, falls back to first available kind === "cdp" ("chrome-2").
    vi.advanceTimersByTime(16_000)
    await expect(client.resolveScreenId(new AbortController().signal)).resolves.toBe("chrome-2")
    expect(client.screenId).toBe("chrome-2")
    expect(calls).toBe(3)

    // When no kind === "cdp" exists, falls back cleanly to METAL_SCREEN_ID ("x11-fallback").
    vi.advanceTimersByTime(16_000)
    await expect(client.resolveScreenId(new AbortController().signal)).resolves.toBe("x11-fallback")
    expect(client.screenId).toBe("x11-fallback")
    expect(calls).toBe(4)

    // Explicit screenId (via METAL_BROWSER_SCREEN_ID) never calls GET /v1/screens.
    let explicitCalls = 0
    const explicitCfg = screenConfigOf({}, { METAL_SCREEN_URL: "http://127.0.0.1:8787", METAL_BROWSER_SCREEN_ID: "pinned-cdp" })!
    const explicitClient = new ScreenClient({
      ...explicitCfg,
      fetchImpl: mockFetch(async () => {
        explicitCalls += 1
        return json(200, { screens: [] })
      }),
    })
    await expect(explicitClient.resolveScreenId(new AbortController().signal)).resolves.toBe("pinned-cdp")
    expect(explicitClient.screenId).toBe("pinned-cdp")
    expect(explicitCalls).toBe(0)
  })

  test("screenConfigOf falls back to globalThis[Symbol.for('opencode.plugin.screen')] when options.screenUrl and METAL_SCREEN_URL are unset", async () => {
    const seenAuth: string[] = []
    const scope = {
      [Symbol.for("opencode.plugin.screen")]: {
        baseUrl: "http://127.0.0.1:18787/",
        fetch: async (input: string | URL | Request, init?: RequestInit) => {
          const headers = new Headers(init?.headers)
          headers.set("authorization", "Bearer sealed-loopback")
          seenAuth.push(`${new URL(String(input)).pathname}:${headers.get("authorization")}`)
          if (new URL(String(input)).pathname === "/v1/screens") {
            return json(200, { screens: [{ id: "default", kind: "cdp", available: true, control: { holder: "none" }, handoff: null }] })
          }
          return json(200, { id: "default", kind: "cdp", available: true, control: { holder: "none" }, handoff: null })
        },
      },
    }
    const cfg = screenConfigOf({}, {}, scope)
    expect(cfg?.url).toBe("http://127.0.0.1:18787")
    expect(cfg?.fetchImpl).toBeTypeOf("function")
    const client = new ScreenClient(cfg!)
    const summary = await client.read(undefined, new AbortController().signal)
    expect(summary.id).toBe("default")
    expect(seenAuth).toEqual(["/v1/screens:Bearer sealed-loopback", "/v1/screens/default:Bearer sealed-loopback"])

    // Explicit METAL_SCREEN_URL wins over Symbol.for("opencode.plugin.screen").
    const override = screenConfigOf({}, { METAL_SCREEN_URL: "http://127.0.0.1:9999" }, scope)
    expect(override?.url).toBe("http://127.0.0.1:9999")
    expect(override?.fetchImpl).toBeUndefined()
  })
})
