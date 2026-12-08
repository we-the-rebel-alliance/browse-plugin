// Phase 2 computer control and sensitive-field guardrails: screen control coordination (`state`, `await-control`,
// `handoff`) through the host's core plugin when `computer` is declared, graceful no-op when standalone, and
// fail-closed capture refusal during sensitive hand-offs or on pages with password, OTP or payment fields.
import { describe, expect, test } from "vitest"
import {
  awaitComputerControl,
  computerDeclared,
  guardToolCall,
  installComputerGuard,
  parseComputerState,
  readComputerState,
  requestComputerHandoff,
} from "../../src/provider/computer.js"
import { assertCaptureAllowed, CAPTURE_TOOLS, createSensitiveTracker, detectSensitiveFields, isCaptureCall, isSensitiveHandoff, isSensitiveReason, tabKeyOf } from "../../src/provider/sensitive.js"
import { CAPABILITIES_SYMBOL, CORE_RPC_ID, SEAL_SYMBOL } from "../../src/provider/device.js"

function fakeComputerHost(handler: (request: { id: string; kind: string; body: Record<string, unknown>; keep: boolean }) => Promise<unknown> | unknown) {
  const requests: { id: string; kind: string; body: Record<string, unknown>; keep: boolean }[] = []
  const context = {
    rpc: () => ({
      async request(input: { id: string; kind: string; body: Record<string, unknown>; keep: boolean }) {
        requests.push(input)
        return handler(input)
      },
    }),
  }
  return { context, requests }
}

/** A host that declares `computer` and publishes an engine seal that vouches for every answer. */
const computerHost = () => ({ [CAPABILITIES_SYMBOL]: { computer: true }, [SEAL_SYMBOL]: { answerMatches: () => true } })

/** The host's own answers, in the shape its core plugin states them. */
const COMPLETED = { handoffId: "hf_1", outcome: "completed", screen: "desktop" }
const RELEASED = { screen: "desktop", holder: "none" }

const call = (overrides: Record<string, unknown> = {}) => ({
  sessionID: "ses_computer_01",
  agent: "build",
  messageID: "msg_01",
  id: "call_01",
  signal: new AbortController().signal,
  ...overrides,
})

describe("computer capability declaration", () => {
  test("is true only when metal.capabilities.computer is true", () => {
    expect(computerDeclared({ [CAPABILITIES_SYMBOL]: { computer: true } })).toBe(true)
    expect(computerDeclared({ [CAPABILITIES_SYMBOL]: { computer: false } })).toBe(false)
    expect(computerDeclared({ [CAPABILITIES_SYMBOL]: { chrome: true } })).toBe(false)
    expect(computerDeclared({})).toBe(false)
    expect(computerDeclared({ [CAPABILITIES_SYMBOL]: "computer" })).toBe(false)
  })

  test("returns false when the accessor throws", () => {
    const holder = {
      get [CAPABILITIES_SYMBOL](): never {
        throw new Error("unavailable")
      },
    }
    expect(computerDeclared(holder)).toBe(false)
  })
})

describe("standalone graceful no-op", () => {
  test("all computer bridge calls no-op cleanly when computer is not declared", async () => {
    const host = fakeComputerHost(() => {
      throw new Error("must not be called standalone")
    })
    const holder = {}
    await expect(readComputerState(host.context, { holder })).resolves.toBeUndefined()
    await expect(awaitComputerControl(host.context, { holder })).resolves.toBeUndefined()
    await expect(requestComputerHandoff(host.context, { sessionId: "ses_1", reason: "Sign in", sensitive: true, holder })).resolves.toBeUndefined()
    expect(host.requests).toEqual([])

    const tracker = createSensitiveTracker()
    const result = await guardToolCall({
      context: host.context,
      toolName: "click",
      input: { tab: 1, ref: "e1" },
      call: call(),
      tracker,
      holder,
      run: async () => ({ output: "clicked", content: "clicked" }),
    })
    expect(result).toEqual({ output: "clicked", content: "clicked" })
    expect(host.requests).toEqual([])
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
})

describe("computer bridge state, await-control and handoff", () => {
  const holder = computerHost()

  test("parses canonical screen state and verifies the engine seal", async () => {
    const sealedHolder = {
      [CAPABILITIES_SYMBOL]: { computer: true },
      [SEAL_SYMBOL]: { answerMatches: (_id: string, _answer: unknown, seal: unknown) => seal === "valid-seal" },
    }
    const okHost = fakeComputerHost(() => ({
      answer: {
        ok: true,
        control: { holder: "person" },
        size: { width: 1920, height: 1200 },
        handoff: { id: "hf_1", reason: "Sign in", sensitive: true },
        page: { hasPasswordField: true },
      },
      seal: "valid-seal",
    }))
    const state = await readComputerState(okHost.context, { holder: sealedHolder })
    expect(state).toEqual({
      holder: "person",
      size: { width: 1920, height: 1200 },
      handoff: { id: "hf_1", reason: "Sign in", sensitive: true },
      sensitiveFields: ["password"],
    })
    expect(okHost.requests[0]).toMatchObject({ kind: "computer", keep: false, body: { op: "state" } })

    const forgedHost = fakeComputerHost(() => ({
      answer: { ok: true, control: { holder: "none" }, handoff: null },
      seal: "forged-seal",
    }))
    await expect(readComputerState(forgedHost.context, { holder: sealedHolder })).rejects.toThrow(/^COMPUTER_UNAVAILABLE: Another plugin answered/)
  })

  test("waits on await-control when a person holds the screen, then runs the tool", async () => {
    const events: string[] = []
    const host = fakeComputerHost((req) => {
      events.push(`rpc:${String(req.body.op)}`)
      if (req.body.op === "state") {
        return { answer: { ok: true, control: { holder: "person" }, handoff: null }, seal: "s" }
      }
      if (req.body.op === "await-control") {
        return { answer: RELEASED, seal: "s" }
      }
      throw new Error(`unexpected op ${String(req.body.op)}`)
    })
    const tracker = createSensitiveTracker()
    const result = await guardToolCall({
      context: host.context,
      toolName: "click",
      input: { tab: 1, ref: "e3" },
      call: call(),
      tracker,
      holder,
      run: async () => {
        events.push("tool:click")
        return { output: "ok", content: "ok" }
      },
    })
    expect(result).toEqual({ output: "ok", content: "ok" })
    expect(events).toEqual(["rpc:state", "rpc:await-control", "tool:click"])
  })

  test("routes handoff through the computer bridge and blocks concurrent screenshots while sensitive", async () => {
    let releaseHandoff!: () => void
    const handoffStarted = new Promise<void>((resolve) => {
      releaseHandoff = resolve
    })
    let settleHandoff!: (value: unknown) => void
    const handoffPromise = new Promise((resolve) => {
      settleHandoff = resolve
    })

    const host = fakeComputerHost((req) => {
      if (req.body.op === "handoff") {
        releaseHandoff()
        return handoffPromise
      }
      return { answer: { ok: true, control: { holder: "none" }, handoff: null }, seal: "s" }
    })

    const tracker = createSensitiveTracker()
    let authorized = 0
    const pending = guardToolCall({
      context: host.context,
      toolName: "handoff",
      input: { reason: "Enter your password to sign in", sensitive: true },
      call: call(),
      tracker,
      holder,
      delegateHandoff: {
        authorize: async () => {
          // The rules are asked before anything is filed with the host.
          expect(host.requests).toEqual([])
          authorized += 1
        },
      },
      run: async () => ({ output: "local", content: "local" }),
    })

    await handoffStarted
    expect(authorized).toBe(1)
    expect(tracker.isActiveSensitiveHandoff()).toBe(true)

    // While the sensitive hand-off is active, every capture tool fails closed immediately.
    for (const captureTool of CAPTURE_TOOLS) {
      await expect(
        guardToolCall({
          context: host.context,
          toolName: captureTool,
          input: { tab: 1 },
          call: call(),
          tracker,
          holder,
          run: async () => ({ output: "leaked", content: "leaked" }),
        }),
      ).rejects.toThrow(/^CAPTURE_REFUSED: .*sensitive hand-off is active.* Next step: /)
    }

    settleHandoff({ answer: COMPLETED, seal: "s" })
    const handoffResult = await pending
    expect(tracker.isActiveSensitiveHandoff()).toBe(false)
    expect(handoffResult).toEqual({
      output: { outcome: "completed", handoffId: "hf_1" },
      content: "The person completed the hand-off and returned control of the screen.",
    })
    expect(host.requests[0]?.body).toEqual({
      op: "handoff",
      sessionId: "ses_computer_01",
      reason: "Enter your password to sign in",
      sensitive: true,
    })
  })
})

describe("fail-closed capture guardrails", () => {
  const holder = computerHost()

  test("refuses screenshot when host state reports an active sensitive hand-off", async () => {
    const host = fakeComputerHost(() => ({
      answer: { ok: true, control: { holder: "person" }, handoff: { id: "h_1", sensitive: true } },
      seal: "s",
    }))
    let ran = false
    await expect(
      guardToolCall({
        context: host.context,
        toolName: "screenshot",
        input: { tab: 1 },
        call: call(),
        tracker: createSensitiveTracker(),
        holder,
        run: async () => {
          ran = true
          return { output: "shot", content: "shot" }
        },
      }),
    ).rejects.toThrow(/^CAPTURE_REFUSED: Capture tool "screenshot" is refused while a sensitive hand-off is active\. Next step: /)
    expect(ran).toBe(false)
  })

  test("fails closed on screenshot when computer state cannot be read", async () => {
    const host = fakeComputerHost(() => {
      throw new Error("socket closed")
    })
    let ran = false
    await expect(
      guardToolCall({
        context: host.context,
        toolName: "screenshot",
        input: { tab: 1 },
        call: call(),
        tracker: createSensitiveTracker(),
        holder,
        run: async () => {
          ran = true
          return { output: "shot", content: "shot" }
        },
      }),
    ).rejects.toThrow(/^CAPTURE_REFUSED: .*screen state could not be verified \(failing closed\)\. Next step: /)
    expect(ran).toBe(false)
  })

  test("refuses capture tools when a prior snapshot on the tab held password, OTP or payment fields, and allows after navigation", async () => {
    const host = fakeComputerHost(() => ({
      answer: { ok: true, control: { holder: "none" }, handoff: null },
      seal: "s",
    }))
    const tracker = createSensitiveTracker()

    // Snapshot observes a login + 2FA page on tab 7.
    await guardToolCall({
      context: host.context,
      toolName: "snapshot",
      input: { tab: 7 },
      call: call(),
      tracker,
      holder: {},
      run: async () => ({ output: 'textbox "Email"\ntextbox "Password"\ntextbox "OTP code"', content: 'textbox "Email"\ntextbox "Password"\ntextbox "OTP code"' }),
    })

    await expect(
      guardToolCall({
        context: host.context,
        toolName: "screenshot",
        input: { tab: 7 },
        call: call(),
        tracker,
        holder: {},
        run: async () => ({ output: "shot", content: "shot" }),
      }),
    ).rejects.toThrow(/^CAPTURE_REFUSED: Capture tool "screenshot" is refused on a page holding password and one-time-code fields\. Next step: /)

    // A different tab without sensitive fields is not blocked.
    await expect(
      guardToolCall({
        context: host.context,
        toolName: "screenshot",
        input: { tab: 8 },
        call: call(),
        tracker,
        holder: {},
        run: async () => ({ output: "ok-tab-8", content: "ok-tab-8" }),
      }),
    ).resolves.toEqual({ output: "ok-tab-8", content: "ok-tab-8" })

    // Navigating tab 7 away clears the sensitive-field block.
    await guardToolCall({
      context: host.context,
      toolName: "navigate",
      input: { tab: 7, url: "https://example.test/dashboard" },
      call: call(),
      tracker,
      holder: {},
      run: async () => ({ output: "Dashboard loaded", content: "Dashboard loaded" }),
    })
    await expect(
      guardToolCall({
        context: host.context,
        toolName: "screenshot",
        input: { tab: 7 },
        call: call(),
        tracker,
        holder: {},
        run: async () => ({ output: "ok-tab-7", content: "ok-tab-7" }),
      }),
    ).resolves.toEqual({ output: "ok-tab-7", content: "ok-tab-7" })
  })

  test("refuses capture after regaining control if the post-control state became sensitive", async () => {
    let stateCalls = 0
    const host = fakeComputerHost((req) => {
      if (req.body.op === "state") {
        stateCalls += 1
        if (stateCalls === 1) {
          return { answer: { ok: true, control: { holder: "person" }, handoff: null }, seal: "s" }
        }
        return { answer: { ok: true, control: { holder: "none" }, handoff: null, page: { hasPaymentField: true } }, seal: "s" }
      }
      if (req.body.op === "await-control") {
        return { answer: RELEASED, seal: "s" }
      }
      throw new Error("unexpected")
    })
    await expect(
      guardToolCall({
        context: host.context,
        toolName: "screenshot",
        input: { tab: 1 },
        call: call(),
        tracker: createSensitiveTracker(),
        holder,
        run: async () => ({ output: "leaked", content: "leaked" }),
      }),
    ).rejects.toThrow(/^CAPTURE_REFUSED: .*payment fields/)
  })

  test("assertCaptureAllowed ignores non-capture tools and parses invalid state defensively", () => {
    expect(() => assertCaptureAllowed({ toolName: "click", stateUnavailable: true })).not.toThrow()
    expect(() => parseComputerState({ ok: true, control: { holder: "unknown" } })).toThrow(/^COMPUTER_UNAVAILABLE: /)
  })
})

describe("installComputerGuard", () => {
  test("wraps local MCP browse tools when computer is declared and skips status, report and other namespaces", async () => {
    const holder = computerHost()
    const host = fakeComputerHost((req) => {
      if (req.body.op === "state") {
        return { answer: { ok: true, control: { holder: "none" }, handoff: { sensitive: true } }, seal: "s" }
      }
      return { answer: { ok: true }, seal: "s" }
    })

    const tools: { id: string; name: string; options: { namespace: string }; execute: (input: unknown, ctx: unknown) => Promise<unknown> }[] = [
      { id: "browse_status", name: "status", options: { namespace: "browse" }, execute: async () => "status-ok" },
      { id: "browse_report", name: "report", options: { namespace: "browse" }, execute: async () => "report-ok" },
      { id: "browse_screenshot", name: "screenshot", options: { namespace: "browse" }, execute: async () => "shot-ok" },
      { id: "other_screenshot", name: "screenshot", options: { namespace: "other" }, execute: async () => "other-ok" },
    ]
    const guardCtx = {
      ...host.context,
      permission: { assert: async () => undefined },
      tool: {
        transform: async (cb: (editor: unknown) => void) => {
          cb({
            list: () => tools,
            update: (id: string, fn: (tool: (typeof tools)[number]) => void) => {
              const target = tools.find((entry) => entry.id === id)
              if (target) fn(target)
            },
          })
          return { dispose: async () => undefined }
        },
      },
    }

    const registration = await installComputerGuard(guardCtx, "browse", createSensitiveTracker(), { holder })
    try {
      await expect(tools[0]!.execute({}, call() as never)).resolves.toBe("status-ok")
      await expect(tools[1]!.execute({}, call() as never)).resolves.toBe("report-ok")
      await expect(tools[2]!.execute({}, call() as never)).rejects.toThrow(/^CAPTURE_REFUSED: /)
      await expect(tools[3]!.execute({}, call() as never)).resolves.toBe("other-ok")
    } finally {
      await registration.dispose()
    }
  })
})

describe("a hand-off the host answers is still held to the rules", () => {
  const holder = computerHost()

  test("a hand-off the rules refuse files nothing with the host and marks nothing", async () => {
    const host = fakeComputerHost(() => ({ answer: COMPLETED, seal: "s" }))
    const tracker = createSensitiveTracker()
    let ran = false
    await expect(
      guardToolCall({
        context: host.context,
        toolName: "handoff",
        input: { tab: 3, message: "Enter your password" },
        call: call(),
        tracker,
        holder,
        delegateHandoff: {
          authorize: async () => {
            throw new Error("Permission denied: browse_handoff")
          },
        },
        run: async () => {
          ran = true
          return { output: "local", content: "local" }
        },
      }),
    ).rejects.toThrow("Permission denied: browse_handoff")
    expect(host.requests).toEqual([])
    expect(ran).toBe(false)
    expect(tracker.isActiveSensitiveHandoff()).toBe(false)
    expect(tracker.hasUnsettledHandoff("3")).toBe(false)
  })

  test("without a way to assert the permission, the hand-off runs the server's own tool, which asserts it", async () => {
    const host = fakeComputerHost(() => ({ answer: COMPLETED, seal: "s" }))
    const result = await guardToolCall({
      context: host.context,
      toolName: "handoff",
      input: { tab: 3, message: "Solve the puzzle" },
      call: call(),
      tracker: createSensitiveTracker(),
      holder,
      run: async () => ({ output: "local", content: "local" }),
    })
    expect(result).toEqual({ output: "local", content: "local" })
    expect(host.requests).toEqual([])
  })

  test("the wrapper asserts the tool's own action for a delegated hand-off, and a refusal stops it", async () => {
    const host = fakeComputerHost((req) => (req.body.op === "handoff" ? { answer: COMPLETED, seal: "s" } : { answer: { ok: true, control: { holder: "none" }, handoff: null }, seal: "s" }))
    const asserts: object[] = []
    let deny = false
    let serverRan = 0
    const tools: { id: string; name: string; options: { namespace: string }; execute: (input: unknown, ctx: unknown) => Promise<unknown> }[] = [
      {
        id: "browse_handoff",
        name: "handoff",
        options: { namespace: "browse" },
        execute: async () => {
          serverRan += 1
        },
      },
    ]
    const guardCtx = {
      ...host.context,
      permission: {
        assert: async (input: object) => {
          asserts.push(input)
          if (deny) throw new Error("Permission denied: browse_handoff")
        },
      },
      tool: {
        transform: async (cb: (editor: unknown) => void) => {
          cb({
            list: () => tools,
            update: (id: string, fn: (tool: (typeof tools)[number]) => void) => {
              const target = tools.find((entry) => entry.id === id)
              if (target) fn(target)
            },
          })
          return { dispose: async () => undefined }
        },
      },
    }
    await installComputerGuard(guardCtx, "browse", createSensitiveTracker(), { holder })

    await expect(tools[0]!.execute({ tab: 1, message: "Sign in" }, call())).resolves.toMatchObject({ output: { outcome: "completed", handoffId: "hf_1" } })
    expect(asserts).toEqual([{ sessionID: "ses_computer_01", agent: "build", action: "browse_handoff", resources: ["*"], source: { type: "tool", messageID: "msg_01", id: "call_01" } }])
    expect(host.requests.map((request) => request.body.op)).toEqual(["handoff"])

    deny = true
    host.requests.length = 0
    await expect(tools[0]!.execute({ tab: 1, message: "Sign in" }, call())).rejects.toThrow("Permission denied: browse_handoff")
    expect(host.requests).toEqual([])
    // The server's own tool is never the path here, so its assertion can not have stood in for the wrapper's.
    expect(serverRan).toBe(0)
  })
})

describe("a tab's key", () => {
  test("is one for a tab's number however it is written, and for a chosen id in any case", () => {
    for (const tab of [7, "7", " 7 ", "007", 7.0]) expect({ tab, key: tabKeyOf({ tab }) }).toEqual({ tab, key: "7" })
    expect(tabKeyOf({ tab: "0" })).toBe("0")
    for (const tab of ["work-mail", " Work-Mail ", "WORK-MAIL"]) expect({ tab, key: tabKeyOf({ tab }) }).toEqual({ tab, key: "work-mail" })
    for (const input of [undefined, null, "7", {}, { tab: "" }, { tab: "  " }, { tab: null }, { tab: Number.NaN }, { tab: { id: 7 } }]) expect(tabKeyOf(input)).toBe("default")
  })

  test("a field seen under one spelling of a tab blocks capture under another", async () => {
    const tracker = createSensitiveTracker()
    const host = fakeComputerHost(() => {
      throw new Error("must not be called standalone")
    })
    const guard = (toolName: string, tab: unknown, text: string) =>
      guardToolCall({ context: host.context, toolName, input: { tab }, call: call(), tracker, holder: {}, run: async () => ({ output: text, content: text }) })
    await guard("snapshot", "7", 'textbox "Password" [ref=e2]')
    for (const tab of [7, "07", " 7"]) await expect(guard("screenshot", tab, "shot")).rejects.toThrow(/^CAPTURE_REFUSED: /)
    await guard("snapshot", "Work-Mail", 'textbox "Card number" [ref=e2]')
    await expect(guard("screenshot", "work-mail", "shot")).rejects.toThrow(/^CAPTURE_REFUSED: /)
  })
})

describe("what counts as a sensitive hand-off", () => {
  test("every hand-off pauses capture unless the caller passes the boolean false", () => {
    expect(isSensitiveHandoff({ message: "Solve the visual puzzle and click continue" })).toBe(true)
    expect(isSensitiveHandoff({})).toBe(true)
    expect(isSensitiveHandoff(undefined)).toBe(true)
    expect(isSensitiveHandoff({ message: "Pick a seat", sensitive: false })).toBe(false)
    // Only the boolean is a no: a string, a number and null are not.
    for (const sensitive of ["false", "FALSE", 0, null, " false "]) {
      expect({ sensitive, paused: isSensitiveHandoff({ message: "Pick a seat", sensitive }) }).toEqual({ sensitive, paused: true })
    }
  })

  test("a reason or a message that reads like a secret overrides an explicit false, whichever field holds it", () => {
    expect(isSensitiveHandoff({ reason: "Pick a seat", message: "Then enter your password", sensitive: false })).toBe(true)
    expect(isSensitiveHandoff({ reason: "Enter the 2FA code", message: "Pick a seat", sensitive: false })).toBe(true)
  })

  test("the host is told the hand-off is sensitive by default", async () => {
    const holder = computerHost()
    const host = fakeComputerHost(() => ({ answer: COMPLETED, seal: "s" }))
    await guardToolCall({
      context: host.context,
      toolName: "handoff",
      input: { tab: 1, message: "Solve the visual puzzle" },
      call: call(),
      tracker: createSensitiveTracker(),
      holder,
      delegateHandoff: { authorize: async () => undefined },
      run: async () => ({ output: "local", content: "local" }),
    })
    expect(host.requests[0]?.body).toMatchObject({ op: "handoff", reason: "Solve the visual puzzle", sensitive: true })
  })
})

describe("a recording and a sensitive step", () => {
  const holder = {}
  const host = fakeComputerHost(() => {
    throw new Error("must not be called standalone")
  })
  const guard = (tracker: ReturnType<typeof createSensitiveTracker>, toolName: string, input: Record<string, unknown>, run: () => Promise<unknown> = async () => ({ output: "ok", content: "ok" })) =>
    guardToolCall({ context: host.context, toolName, input, call: call(), tracker, holder, run })

  test("only starting one is a capture: stop, cancel and status are never refused", () => {
    expect(isCaptureCall("recording", { action: "start" })).toBe(true)
    expect(isCaptureCall("recording", {})).toBe(true)
    expect(isCaptureCall("recording")).toBe(true)
    // Any other spelling counts as a capture, so nothing slips through on case or spacing.
    expect(isCaptureCall("recording", { action: "Stop" })).toBe(true)
    expect(isCaptureCall("recording", { action: " cancel" })).toBe(true)
    for (const action of ["stop", "cancel", "status"]) expect(isCaptureCall("recording", { action })).toBe(false)
    for (const tool of ["screenshot", "screenshot_diff", "pdf"]) expect(isCaptureCall(tool, { action: "stop" })).toBe(true)
    expect(isCaptureCall("click", {})).toBe(false)
    expect([...CAPTURE_TOOLS].sort()).toEqual(["pdf", "recording", "screenshot", "screenshot_diff"])
  })

  test("a recording can always be stopped or cancelled on a page with a password field, and never started there", async () => {
    const tracker = createSensitiveTracker()
    await guard(tracker, "snapshot", { tab: 4 }, async () => ({ output: 'textbox "Password" [ref=e2]', content: 'textbox "Password" [ref=e2]' }))
    await expect(guard(tracker, "recording", { tab: 4, action: "start", path: "a.mkv" })).rejects.toThrow(/^CAPTURE_REFUSED: /)
    for (const action of ["stop", "cancel", "status"]) {
      await expect(guard(tracker, "recording", { tab: 4, action })).resolves.toEqual({ output: "ok", content: "ok" })
    }
  })

  test("a sensitive hand-off is refused while a recording runs, and goes ahead once it is stopped", async () => {
    const tracker = createSensitiveTracker()
    await guard(tracker, "recording", { tab: 7, action: "start", path: "demo.mkv" })
    expect(tracker.activeRecordings()).toEqual(["7"])
    let handedOff = 0
    const handoff = () =>
      guard(tracker, "handoff", { tab: 9, message: "Sign in" }, async () => {
        handedOff += 1
        return { output: handedOff, content: "continued" }
      })
    await expect(handoff()).rejects.toThrow(/^CAPTURE_REFUSED: The hand-off is refused while tab 7 is being recorded: .* Next step: Stop or cancel the recording/)
    expect(handedOff).toBe(0)
    expect(tracker.isActiveSensitiveHandoff()).toBe(false)
    // A hand-off the caller says is not sensitive does not wait for the recording.
    await expect(guard(tracker, "handoff", { tab: 9, message: "Pick a seat", sensitive: false })).resolves.toBeDefined()

    await guard(tracker, "recording", { tab: 7, action: "stop" })
    expect(tracker.activeRecordings()).toEqual([])
    await expect(handoff()).resolves.toMatchObject({ content: "continued" })
    expect(handedOff).toBe(1)
  })

  test("a recording that ended by itself stops counting once the server says so", async () => {
    const tracker = createSensitiveTracker()
    await guard(tracker, "recording", { tab: 7, action: "start" })
    // A status that still reports a running recording keeps it.
    await guard(tracker, "recording", { tab: 7, action: "status" }, async () => ({ output: {}, content: [{ type: "text", text: '{"recording":true,"durationMs":1200}' }] }))
    expect(tracker.activeRecordings()).toEqual(["7"])
    await guard(tracker, "recording", { tab: 7, action: "status" }, async () => ({ output: {}, content: [{ type: "text", text: '{"recording":false}' }] }))
    expect(tracker.activeRecordings()).toEqual([])

    await guard(tracker, "recording", { tab: 8, action: "start" })
    await expect(
      guard(tracker, "recording", { tab: 8, action: "stop" }, async () => {
        throw new Error("no recording is running in this tab")
      }),
    ).rejects.toThrow("no recording is running")
    expect(tracker.activeRecordings()).toEqual([])

    // Any other failure to stop leaves it counted: the recording may still be running.
    await guard(tracker, "recording", { tab: 9, action: "start" })
    await expect(
      guard(tracker, "recording", { tab: 9, action: "stop" }, async () => {
        throw new Error("the relay did not answer")
      }),
    ).rejects.toThrow("the relay did not answer")
    expect(tracker.activeRecordings()).toEqual(["9"])
  })
})

describe("a sensitive hand-off that ends without an answer", () => {
  const holder = computerHost()

  test("keeps its tab closed to capture until the page is read again", async () => {
    let failHandoff = true
    const host = fakeComputerHost((req) => {
      if (req.body.op === "handoff") {
        if (failHandoff) throw new Error("socket closed")
        return { answer: COMPLETED, seal: "s" }
      }
      return { answer: { ok: true, control: { holder: "none" }, handoff: null }, seal: "s" }
    })
    const tracker = createSensitiveTracker()
    const handoff = () =>
      guardToolCall({
        context: host.context,
        toolName: "handoff",
        input: { tab: 5, message: "Enter the code" },
        call: call(),
        tracker,
        holder,
        delegateHandoff: { authorize: async () => undefined },
        run: async () => ({ output: "local", content: "local" }),
      })
    const shot = (tab: number) =>
      guardToolCall({ context: host.context, toolName: "screenshot", input: { tab }, call: call(), tracker, holder, run: async () => ({ output: "shot", content: "shot" }) })

    await expect(handoff()).rejects.toThrow(/^COMPUTER_UNAVAILABLE: /)
    // The in-flight mark is gone, and the host reports no hand-off, yet the tab is not open to capture.
    expect(tracker.isActiveSensitiveHandoff()).toBe(false)
    await expect(shot(5)).rejects.toThrow(/^CAPTURE_REFUSED: .*ended without an answer.* Next step: Take a snapshot/)
    await expect(shot(6)).resolves.toEqual({ output: "shot", content: "shot" })

    await guardToolCall({ context: host.context, toolName: "snapshot", input: { tab: 5 }, call: call(), tracker, holder, run: async () => ({ output: 'heading "Inbox"', content: 'heading "Inbox"' }) })
    await expect(shot(5)).resolves.toEqual({ output: "shot", content: "shot" })

    // A later hand-off on the tab that is answered settles it too.
    await expect(handoff()).rejects.toThrow(/^COMPUTER_UNAVAILABLE: /)
    failHandoff = false
    await expect(handoff()).resolves.toBeDefined()
    await expect(shot(5)).resolves.toEqual({ output: "shot", content: "shot" })
  })
})

describe("the host's answers are read strictly", () => {
  const holder = computerHost()

  test("sensitive fields are read from a list, a name, a map or a flag, in any case, and an unknown kind still blocks", () => {
    const fields = (extra: Record<string, unknown>) => parseComputerState({ control: { holder: "none" }, ...extra }).sensitiveFields
    expect(fields({ sensitiveFields: ["password"] })).toEqual(["password"])
    expect(fields({ sensitiveFields: [" Password ", "ONE_TIME_CODE", "Credit Card"] })).toEqual(["password", "otp", "payment"])
    expect(fields({ sensitiveFieldKinds: ["OTP"] })).toEqual(["otp"])
    expect(fields({ page: { sensitiveFields: ["payment"] } })).toEqual(["payment"])
    expect(fields({ page: { sensitiveFieldKinds: "password" } })).toEqual(["password"])
    expect(fields({ sensitiveFields: { password: true, otp: false } })).toEqual(["password"])
    expect(fields({ sensitiveFields: ["national-id"] })).toEqual(["other"])
    expect(fields({ sensitiveFields: true })).toEqual(["other"])
    expect(fields({ sensitiveFields: 2 })).toEqual(["other"])
    expect(fields({ sensitiveFields: [42] })).toEqual(["other"])
    expect(fields({ sensitiveFields: ["password", "national-id"] })).toEqual(["password"])
    expect(fields({ page: { hasPasswordField: "true", hasOtpField: 1 } })).toEqual(["password", "otp"])
    for (const none of [{}, { sensitiveFields: [] }, { sensitiveFields: false }, { sensitiveFields: null }, { page: { hasPasswordField: false, hasPaymentField: "false" } }]) {
      expect(fields(none)).toEqual([])
    }
    expect(() => assertCaptureAllowed({ toolName: "screenshot", state: parseComputerState({ control: { holder: "none" }, sensitiveFields: ["national-id"] }) })).toThrow(
      /^CAPTURE_REFUSED: Capture tool "screenshot" is refused on a page holding sensitive fields\./,
    )
  })

  test("a hand-off is sensitive unless the host says with the boolean false that it is not", () => {
    const handoff = (value: unknown) => parseComputerState({ control: { holder: "person" }, handoff: value }).handoff
    expect(handoff({ id: "h_1", sensitive: false })).toEqual({ id: "h_1", sensitive: false })
    expect(handoff({ id: "h_1", sensitive: true })).toEqual({ id: "h_1", sensitive: true })
    for (const sensitive of [undefined, "true", "false", 1, null]) {
      expect({ sensitive, read: handoff({ id: "h_1", sensitive })?.sensitive }).toEqual({ sensitive, read: true })
    }
    // A hand-off named in a shape this plugin does not know is still one.
    expect(handoff(true)).toEqual({ sensitive: true })
    expect(handoff("h_1")).toEqual({ sensitive: true })
    for (const none of [null, undefined, false]) expect(handoff(none)).toBeNull()
    expect(parseComputerState({ control: { holder: "none" }, sensitive: true }).handoff).toEqual({ sensitive: true })
  })

  test("a wait that ends while the person still holds the screen does not run the tool", async () => {
    for (const answer of [{ ok: true, holder: "person" }, { ok: true, control: { holder: "person" } }, { state: "refused", message: "This host answers no computer request." }, { ok: false, message: "No screen." }]) {
      const host = fakeComputerHost((req) => (req.body.op === "state" ? { answer: { ok: true, control: { holder: "person" }, handoff: null }, seal: "s" } : { answer, seal: "s" }))
      let ran = false
      await expect(
        guardToolCall({
          context: host.context,
          toolName: "type",
          input: { tab: 1, text: "hello" },
          call: call(),
          tracker: createSensitiveTracker(),
          holder,
          run: async () => {
            ran = true
            return { output: "typed", content: "typed" }
          },
        }),
      ).rejects.toThrow(/^COMPUTER_UNAVAILABLE: /)
      expect({ answer, ran }).toEqual({ answer, ran: false })
    }
    // The wait ends only on the host's own two words for a screen the person has left.
    const waited = (answer: Record<string, unknown>) => awaitComputerControl(fakeComputerHost(() => ({ answer, seal: "s" })).context, { holder })
    await expect(waited(RELEASED)).resolves.toBeUndefined()
    await expect(waited({ screen: "desktop", holder: "agent" })).resolves.toBeUndefined()
    for (const answer of [{}, { ok: true }, { screen: "desktop" }, { holder: "None" }, { holder: "owner" }, { holder: null }, { control: { holder: "none" } }]) {
      await expect(waited(answer)).rejects.toThrow(/^COMPUTER_UNAVAILABLE: The host ended the wait for screen control without a known control holder\./)
    }
  })

  test("a hand-off ends in one of the host's three outcomes, and any other answer is refused", async () => {
    const asked: Record<string, unknown>[] = []
    const ask = (answer: Record<string, unknown>) =>
      requestComputerHandoff(
        fakeComputerHost((req) => {
          asked.push(req.body)
          return { answer, seal: "s" }
        }).context,
        { sessionId: "ses_1", reason: "Sign in", sensitive: true, holder },
      )
    for (const outcome of ["completed", "declined", "cancelled"] as const) {
      await expect(ask({ handoffId: "hf_9", outcome, screen: "desktop" })).resolves.toEqual({ outcome, handoffId: "hf_9" })
    }
    await expect(ask({ outcome: "declined" })).resolves.toEqual({ outcome: "declined" })
    // The session goes out under the host's own name for it, and under no other.
    expect(asked[0]).toEqual({ op: "handoff", sessionId: "ses_1", reason: "Sign in", sensitive: true })

    // No outcome, another word for one, or the right word in another spelling is never read as completed.
    for (const answer of [{}, { ok: true }, { status: "completed" }, { outcome: "handed_back" }, { outcome: "Completed" }, { outcome: " completed" }, { outcome: 1 }, { outcome: null }, { handoffId: "hf_9" }]) {
      await expect(ask(answer)).rejects.toThrow(/^COMPUTER_UNAVAILABLE: The host answered the screen hand-off request without a known outcome\./)
    }
    // The host's refusal, in either shape, is the host's and not the person's.
    await expect(ask({ state: "refused", message: "This host has no computer screen registry configured." })).rejects.toThrow(/^COMPUTER_UNAVAILABLE: This host has no computer screen registry configured\./)
    await expect(ask({ ok: false })).rejects.toThrow(/^COMPUTER_UNAVAILABLE: The host refused the screen hand-off request\./)
  })

  test("the holder is read from control.holder alone, and an answer that names no known one is refused", () => {
    for (const known of ["none", "agent", "person"] as const) expect(parseComputerState({ screen: "desktop", control: { holder: known }, handoff: null }).holder).toBe(known)
    for (const answer of [{}, { holder: "none" }, { control: {} }, { control: { holder: "None" } }, { control: { holder: " none" } }, { control: { holder: "owner" } }, { control: { holder: null } }, { control: "none" }, { screen: "desktop", handoff: null }]) {
      expect(() => parseComputerState(answer)).toThrow(/^COMPUTER_UNAVAILABLE: The host answered the computer state request with an unknown control holder\./)
    }
  })

  test("a computer request is filed under host.core and under no other id", async () => {
    const tried: string[] = []
    const context = {
      rpc: (definition: unknown) => ({
        async request() {
          const id = (definition as { id: string }).id
          tried.push(id)
          // A core plugin under another id answers here; the engine says no plugin holds host.core.
          if (id === CORE_RPC_ID) throw { type: "rpc.unavailable", message: `RPC is unavailable: ${id}` }
          return { answer: { screen: "desktop", control: { holder: "none" }, handoff: null }, seal: "s" }
        },
      }),
    }
    await expect(readComputerState(context, { holder })).rejects.toThrow(/^COMPUTER_UNAVAILABLE: The host did not answer the computer control request \(no plugin in this engine answers the host's core RPC\)\./)
    expect(tried).toEqual(["host.core"])
  })

  test("the wait names the screen and nothing else", async () => {
    const host = fakeComputerHost(() => ({ answer: RELEASED, seal: "s" }))
    await awaitComputerControl(host.context, { holder })
    await awaitComputerControl(host.context, { holder, screen: "desktop" })
    expect(host.requests.map((request) => request.body)).toEqual([{ op: "await-control" }, { op: "await-control", screen: "desktop" }])
  })

  test("with no engine seal published nothing is asked and nothing is believed", async () => {
    const unsealed = { [CAPABILITIES_SYMBOL]: { computer: true } }
    const host = fakeComputerHost(() => ({ answer: { screen: "desktop", control: { holder: "none" }, handoff: null }, seal: "s" }))
    const refusal = /^COMPUTER_UNAVAILABLE: The host published no engine seal, so its computer control answers cannot be verified\. Next step: /
    await expect(readComputerState(host.context, { holder: unsealed })).rejects.toThrow(refusal)
    await expect(awaitComputerControl(host.context, { holder: unsealed })).rejects.toThrow(refusal)
    await expect(requestComputerHandoff(host.context, { sessionId: "ses_1", reason: "Sign in", sensitive: true, holder: unsealed })).rejects.toThrow(refusal)
    // A seal in a shape that cannot check an answer is no seal.
    for (const seal of [null, "seal", {}, { answerMatches: true }]) {
      await expect(readComputerState(host.context, { holder: { ...unsealed, [SEAL_SYMBOL]: seal } })).rejects.toThrow(refusal)
    }

    let ran = 0
    const guarded = (toolName: string) =>
      guardToolCall({
        context: host.context,
        toolName,
        input: { tab: 1 },
        call: call(),
        tracker: createSensitiveTracker(),
        holder: unsealed,
        run: async () => {
          ran += 1
          return { output: "ran", content: "ran" }
        },
      })
    await expect(guarded("click")).rejects.toThrow(refusal)
    await expect(guarded("screenshot")).rejects.toThrow(/^CAPTURE_REFUSED: .*screen state could not be verified/)
    expect(ran).toBe(0)
    // Not one request left the plugin.
    expect(host.requests).toEqual([])
  })

  test("a seal whose check throws does not vouch", async () => {
    const throwing = {
      [CAPABILITIES_SYMBOL]: { computer: true },
      [SEAL_SYMBOL]: {
        answerMatches: () => {
          throw new Error("the key is gone")
        },
      },
    }
    const host = fakeComputerHost(() => ({ answer: { screen: "desktop", control: { holder: "none" }, handoff: null }, seal: "s" }))
    await expect(readComputerState(host.context, { holder: throwing })).rejects.toThrow(/^COMPUTER_UNAVAILABLE: Another plugin answered/)
  })

  test("only the seal's own true vouches for an answer", async () => {
    for (const verdict of [Promise.resolve(true), "yes", 1, {}, undefined]) {
      const sealedHolder = { [CAPABILITIES_SYMBOL]: { computer: true }, [SEAL_SYMBOL]: { answerMatches: () => verdict } }
      const host = fakeComputerHost(() => ({ answer: { ok: true, control: { holder: "none" }, handoff: null }, seal: "some-seal" }))
      await expect(readComputerState(host.context, { holder: sealedHolder })).rejects.toThrow(/^COMPUTER_UNAVAILABLE: Another plugin answered/)
    }
  })
})
