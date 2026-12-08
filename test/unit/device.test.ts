// The device transport: when the host declares that a desktop lends the person's Chrome, only the safe remote tool
// allowlist registers, each call goes out as one `device.chrome` host request, disallowed high-risk tools fail closed with
// `DEVICE_TOOL_REFUSED`, and capture tools fail closed on pages holding password, OTP or payment fields.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import {
  answerWaitMs,
  assertDeviceToolAllowed,
  browseToolDefinitions,
  callDeviceTool,
  CAPABILITIES_SYMBOL,
  CHROME_REQUEST_KIND,
  chromeDeclared,
  CORE_RPC_ID,
  DEVICE_ALLOWED_TOOLS,
  deviceResultOf,
  isDeviceToolAllowed,
  registerDeviceTools,
  requestCore,
  resultOf,
  SEAL_SYMBOL,
} from "../../src/provider/device.js"

/**
 * The high-risk tools device mode refuses remotely: arbitrary script execution, laptop file reads, raw network capture,
 * settings changes, WebMCP, recording, PDF export, emulation and demonstration. The plugin enforces a strict allowlist,
 * so this list names the tools a reader expects to be absent, and an unknown tool fails closed the same way.
 */
const REFUSED = ["execute", "eval", "upload", "network", "settings", "webmcp", "recording", "pdf", "emulate", "demonstrate"]

const root = fileURLToPath(new URL("../..", import.meta.url))
const live = JSON.parse(readFileSync(join(root, "test/fixtures/live-tools.json"), "utf8")) as {
  tools: { name: string; description: string; inputSchema: Record<string, unknown> }[]
}

/** The host's answer when the device answered: its envelope around the device's own answer. */
const answered = (answer: Record<string, unknown>) => ({ state: "answered", deviceId: "dvc_laptop", answer })
/** The device's answer with one result, and the host's envelope around it. */
const result = (value: Record<string, unknown>) => answered({ ok: true, result: value })
const text = (words: string) => result({ kind: "text", text: words, size: Buffer.byteLength(words, "utf8") })
const PICTURE = result({ kind: "picture", data: "aGVsbG8=", mime: "image/png", size: 5 })

// A host that lends Chrome publishes the engine's seal: without one nothing is asked. A test that needs another seal,
// or none, sets its own.
const engineHolder = globalThis as Record<symbol, unknown>
beforeEach(() => {
  engineHolder[SEAL_SYMBOL] = { answerMatches: () => true }
})
afterEach(() => {
  Reflect.deleteProperty(engineHolder, SEAL_SYMBOL)
})

/** A stand-in host: the one `device.chrome` request a tool filed, and the answer it hands back. */
function fakeHost(answer: unknown, options: { readonly throw?: Error; readonly answerFn?: (req: { body: Record<string, unknown> }) => unknown } = {}) {
  const requests: { id: string; kind: string; body: Record<string, unknown>; keep: boolean }[] = []
  const asserts: { action: string; resources: readonly string[] }[] = []
  const added: {
    name: string
    description: string
    input: unknown
    options: { namespace: string; permission: string; codemode: boolean }
    execute(input: unknown, call: unknown): Promise<unknown>
  }[] = []
  const context = {
    rpc: () => ({
      async request(input: { id: string; kind: string; body: Record<string, unknown>; keep: boolean }) {
        requests.push(input)
        if (options.throw) throw options.throw
        return { answer: options.answerFn ? options.answerFn(input) : answer, seal: "engine-seal" }
      },
    }),
    permission: {
      async assert(input: { action: string; resources: readonly string[] }) {
        asserts.push({ action: input.action, resources: input.resources })
      },
    },
    tool: {
      transform: async (callback: (editor: unknown) => void) => {
        callback({
          namespace: () => undefined,
          add: (tool: (typeof added)[number]) => added.push(tool),
        })
        return { dispose: async () => undefined }
      },
    },
  }
  return { context, requests, asserts, added, transport: () => registerDeviceTools(context as never, { name: "browse", description: "Browse" }) }
}

const call = (overrides: Record<string, unknown> = {}) => ({
  sessionID: "ses_01",
  agent: "build",
  messageID: "msg_01",
  id: "call_01",
  signal: new AbortController().signal,
  ...overrides,
})

describe("the host's declaration", () => {
  test("is read from the capability accessor the host publishes", () => {
    expect(chromeDeclared({ [CAPABILITIES_SYMBOL]: { chrome: true } })).toBe(true)
    expect(chromeDeclared({ [CAPABILITIES_SYMBOL]: { chrome: false } })).toBe(false)
    expect(chromeDeclared({})).toBe(false)
    expect(chromeDeclared({ [CAPABILITIES_SYMBOL]: "chrome" })).toBe(false)
  })

  test("is false when the accessor throws, never an error the plugin carries", () => {
    const holder = {
      get [CAPABILITIES_SYMBOL](): never {
        throw new Error("the host is going away")
      },
    }
    expect(chromeDeclared(holder)).toBe(false)
  })

  test("is false on this machine's plain Node, where nothing declares it", () => {
    expect(chromeDeclared()).toBe(false)
  })
})

describe("the tools and safe remote allowlist", () => {
  test("carry the server's own names, descriptions and input schemas", () => {
    expect(browseToolDefinitions.map((tool) => tool.name)).toEqual(live.tools.map((tool) => tool.name))
    for (const tool of browseToolDefinitions) {
      const recorded = live.tools.find((candidate) => candidate.name === tool.name)
      expect({ name: tool.name, description: tool.description, input: tool.inputSchema }).toEqual({
        name: recorded?.name,
        description: recorded?.description,
        input: recorded?.inputSchema,
      })
    }
  })

  test("only register the 13 allowlisted safe remote tools under the browse namespace", async () => {
    const host = fakeHost(text("done"))
    const transport = await host.transport()
    expect(transport.tools).not.toContain("status")
    expect([...transport.tools].sort()).toEqual([...DEVICE_ALLOWED_TOOLS].sort())
    expect(host.added.map((tool) => tool.name)).toEqual(transport.tools)
    for (const tool of host.added) {
      expect(tool.options).toEqual({ namespace: "browse", permission: `browse_${tool.name}`, codemode: true })
    }
    for (const refused of REFUSED) {
      expect(transport.tools).not.toContain(refused)
      expect(isDeviceToolAllowed(refused)).toBe(false)
    }
  })

  test("refuses every disallowed remote tool (fail closed) before contacting the host", async () => {
    const host = fakeHost(text("should never run"))
    for (const forbidden of [...REFUSED, "drag", "dialog", "console", "screenshot_diff", "unknown_future_tool"]) {
      expect(() => assertDeviceToolAllowed(forbidden)).toThrow(/^DEVICE_TOOL_REFUSED: .*not permitted in device mode.* Next step: /)
      await expect(
        callDeviceTool(host.context as never, { tool: forbidden, input: {} }, new AbortController().signal),
      ).rejects.toThrow(/^DEVICE_TOOL_REFUSED: /)
    }
    expect(host.requests).toEqual([])
  })

  test("are disposed with their registration", async () => {
    const host = fakeHost(text("done"))
    const transport = await host.transport()
    await expect(transport.dispose()).resolves.toBeUndefined()
  })
})

describe("one tool call", () => {
  test("goes out as one device.chrome request, with the tool and its input and nothing else", async () => {
    const host = fakeHost(text("The page says 42."))
    const transport = await host.transport()
    const navigate = host.added.find((tool) => tool.name === "navigate")
    const result = (await navigate?.execute({ url: "https://example.test", tab: "work" }, call())) as { output: unknown; content: unknown }

    expect(host.requests).toHaveLength(1)
    // The whole request, key for key: the conversation, its title and the agent are not on it.
    expect(host.requests[0]).toEqual({ id: expect.any(String), kind: "device.chrome", keep: false, body: { tool: "navigate", input: { url: "https://example.test", tab: "work" } } })
    expect(CHROME_REQUEST_KIND).toBe("device.chrome")
    expect(result).toEqual({ output: "The page says 42.", content: "The page says 42." })
    expect(transport.tools).toContain("navigate")
  })

  test("asks the permission gate first, under the same action the server's tool takes", async () => {
    const host = fakeHost(text("done"))
    await host.transport()
    await host.added.find((tool) => tool.name === "click")?.execute({ tab: 1, ref: "e1" }, call())
    expect(host.asserts).toEqual([{ action: "browse_click", resources: ["*"] }])
  })

  test("returns a picture as a file the model can see, and its size as the output", async () => {
    const host = fakeHost(PICTURE)
    await host.transport()
    const result = (await host.added.find((tool) => tool.name === "screenshot")?.execute({ tab: "work" }, call())) as { output: unknown; content: unknown }
    expect(result.output).toEqual({ kind: "picture", mime: "image/png", size: 5 })
    expect(result.content).toEqual([
      { type: "file", uri: "data:image/png;base64,aGVsbG8=", mime: "image/png", name: "chrome-picture" },
      { type: "text", text: "A image/png picture from the person's Chrome, 5 bytes." },
    ])
  })

  test("reads each result kind the device may answer with", () => {
    expect(resultOf(result({ kind: "text", text: "The page says 42.", size: 17, next: null }))).toEqual({ output: "The page says 42.", content: "The page says 42." })
    expect(resultOf(PICTURE).output).toEqual({ kind: "picture", mime: "image/png", size: 5 })
    const network = resultOf(result({ kind: "network", data: Buffer.from('{"requests":[]}', "utf8").toString("base64"), mime: "application/json", size: 15 }))
    expect(network.output).toBe('{"requests":[]}')
    expect(resultOf(result({ kind: "done", bytes: null }))).toEqual({ output: { ok: true }, content: "Done." })
    // The envelope's device id is not needed to read it.
    expect(resultOf({ state: "answered", answer: { ok: true, result: { kind: "done", bytes: 12 } } })).toEqual({ output: { ok: true }, content: "Done." })
    expect(deviceResultOf({ ok: true, result: { kind: "text", text: "inner", size: 5 } })).toEqual({ output: "inner", content: "inner" })
  })

  test("refuses a screenshot that would save a file on the person's computer, before the host is asked", async () => {
    const host = fakeHost(text('{"path":"/Users/joe/shot.png"}'))
    await host.transport()
    const screenshot = host.added.find((tool) => tool.name === "screenshot")
    await expect(screenshot?.execute({ tab: 1, path: "/Users/joe/project/src/index.ts" }, call())).rejects.toThrow(
      /^DEVICE_TOOL_REFUSED: Tool "screenshot" does not take "path" in device mode on a remote browser: .* Next step: Call screenshot without "path"/,
    )
    await expect(screenshot?.execute({ tab: 1, path: "" }, call())).rejects.toThrow(/^DEVICE_TOOL_REFUSED: /)
    await expect(
      callDeviceTool(host.context as never, { tool: "screenshot", input: { tab: 1, path: "shot.png" } }, new AbortController().signal),
    ).rejects.toThrow(/^DEVICE_TOOL_REFUSED: /)
    expect(host.requests).toEqual([])
    // Without the argument the picture comes back, and an absent one in any spelling is no argument.
    await expect(screenshot?.execute({ tab: 1, path: undefined }, call())).resolves.toBeDefined()
    await expect(screenshot?.execute({ tab: 1, path: null }, call())).resolves.toBeDefined()
    expect(host.requests).toHaveLength(2)
  })

  test("a hand-off pauses capture by default, and one that ends in an error keeps its tab closed until a snapshot", async () => {
    let settle!: (value: unknown) => void
    let fail!: (error: Error) => void
    let started!: () => void
    const waiting = new Promise<void>((resolve) => {
      started = resolve
    })
    const host = fakeHost(undefined, {
      answerFn: (req) => {
        if (req.body.tool === "handoff") {
          started()
          return new Promise((resolve, reject) => {
            settle = resolve
            fail = reject
          })
        }
        if (req.body.tool === "snapshot") return text('heading "Inbox"')
        return PICTURE
      },
    })
    await host.transport()
    const tool = (name: string) => host.added.find((entry) => entry.name === name)
    // No word in the message says "sensitive", and no `sensitive` argument is given.
    const pending = tool("handoff")?.execute({ tab: "work", message: "Finish the step in the page, then click Continue." }, call())
    await waiting
    await expect(tool("screenshot")?.execute({ tab: "other" }, call())).rejects.toThrow(/^CAPTURE_REFUSED: .*sensitive hand-off is active/)
    void settle
    fail(new Error("unreachable"))
    await expect(pending).rejects.toThrow()
    await expect(tool("screenshot")?.execute({ tab: "work" }, call())).rejects.toThrow(/^CAPTURE_REFUSED: .*ended without an answer/)
    await expect(tool("screenshot")?.execute({ tab: "other" }, call())).resolves.toBeDefined()
    await tool("snapshot")?.execute({ tab: "work" }, call())
    await expect(tool("screenshot")?.execute({ tab: "work" }, call())).resolves.toBeDefined()
  })

  test("refuses screenshot on a tab whose snapshot observed password, OTP or payment fields", async () => {
    const host = fakeHost(undefined, {
      answerFn: (req) => {
        if (req.body.tool === "snapshot") return text('textbox "Password" [ref=e2]\ntextbox "CVV" [ref=e3]')
        return PICTURE
      },
    })
    await host.transport()
    await host.added.find((tool) => tool.name === "snapshot")?.execute({ tab: "checkout" }, call())
    await expect(host.added.find((tool) => tool.name === "screenshot")?.execute({ tab: "checkout" }, call())).rejects.toThrow(
      /^CAPTURE_REFUSED: Capture tool "screenshot" is refused on a page holding password and payment fields\./,
    )
    // Only the snapshot crossed to the host; screenshot failed closed locally.
    expect(host.requests).toHaveLength(1)
  })

  test("carries nothing of the conversation, whatever the caller passes beside the tool and its input", async () => {
    const host = fakeHost(text("done"))
    const extra = { tool: "snapshot", input: { tab: 1 }, conversationId: "ses_01", task: "Check the invoice", name: "snapshot", deviceId: "dvc_other", timeoutMs: 1 }
    await callDeviceTool(host.context as never, extra, new AbortController().signal)
    expect(host.requests[0]?.body).toEqual({ tool: "snapshot", input: { tab: 1 } })
  })
})

describe("how long a call waits for the host's answer", () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  test("a hand-off waits five seconds past the host's ten minutes, and every other tool five past its sixty seconds", () => {
    expect(answerWaitMs("handoff")).toBe(605_000)
    for (const tool of DEVICE_ALLOWED_TOOLS.filter((name) => name !== "handoff")) expect({ tool, ms: answerWaitMs(tool) }).toEqual({ tool, ms: 65_000 })
    // Only the tool's own name is the hand-off: no other spelling is given the longer wait.
    for (const tool of ["Handoff", "handoff ", "hand-off", "demonstrate", ""]) expect({ tool, ms: answerWaitMs(tool) }).toEqual({ tool, ms: 65_000 })
  })

  test("each call is filed with its own tool's deadline", async () => {
    const deadline = vi.spyOn(AbortSignal, "timeout")
    const host = fakeHost(text("done"))
    await host.transport()
    await host.added.find((tool) => tool.name === "handoff")?.execute({ tab: 1, message: "Pick a seat", sensitive: false }, call())
    await host.added.find((tool) => tool.name === "click")?.execute({ tab: 1, ref: "e1" }, call())
    await callDeviceTool(host.context as never, { tool: "handoff", input: { tab: 1, message: "Sign in" } }, new AbortController().signal)
    await callDeviceTool(host.context as never, { tool: "snapshot", input: { tab: 1 } }, new AbortController().signal)
    expect(deadline.mock.calls.map(([ms]) => ms)).toEqual([605_000, 65_000, 605_000, 65_000])
    expect(host.requests.map((request) => request.body.tool)).toEqual(["handoff", "click", "handoff", "snapshot"])
    // The longer wait is the plugin's own: the body still names the tool and its input and no wait.
    expect(host.requests[0]?.body).toEqual({ tool: "handoff", input: { tab: 1, message: "Pick a seat", sensitive: false } })
  })

  test("a hand-off the host has not answered is still waited for after 65 seconds, and let go at 605", async () => {
    vi.useFakeTimers()
    // The deadline as a timer the test's clock moves, in place of the runtime's own.
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms: number) => {
      const controller = new AbortController()
      setTimeout(() => controller.abort(new DOMException("The operation timed out.", "TimeoutError")), ms)
      return controller.signal
    })
    const pending = (tool: string) => {
      const added: { name: string; execute(input: unknown, call: unknown): Promise<unknown> }[] = []
      const context = {
        // A host that never answers: the request ends only when its signal does.
        rpc: () => ({
          request: (_input: unknown, options: { signal: AbortSignal }) =>
            new Promise((_resolve, reject) => {
              options.signal.addEventListener("abort", () => reject(options.signal.reason), { once: true })
            }),
        }),
        permission: { assert: async () => undefined },
        tool: {
          transform: async (callback: (editor: unknown) => void) => {
            callback({ namespace: () => undefined, add: (entry: (typeof added)[number]) => added.push(entry) })
            return { dispose: async () => undefined }
          },
        },
      }
      let settled: string | undefined
      const started = registerDeviceTools(context as never, { name: "browse", description: "Browse" }).then(() =>
        added
          .find((entry) => entry.name === tool)
          ?.execute({ tab: 1, message: "Pick a seat", sensitive: false, ref: "e1" }, call())
          .then(
            () => {
              settled = "answered"
            },
            (error: Error) => {
              settled = error.message
            },
          ),
      )
      return { started, state: () => settled }
    }
    const handoff = pending("handoff")
    const click = pending("click")
    await vi.advanceTimersByTimeAsync(64_999)
    expect({ handoff: handoff.state(), click: click.state() }).toEqual({ handoff: undefined, click: undefined })
    await vi.advanceTimersByTimeAsync(1)
    expect(click.state()).toMatch(/^DEVICE_UNAVAILABLE: The host did not answer the Chrome call \(The operation timed out\)\./)
    // The hand-off is still waiting for the person, well past the other tools' sixty seconds.
    expect(handoff.state()).toBeUndefined()
    await vi.advanceTimersByTimeAsync(539_999)
    expect(handoff.state()).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    expect(handoff.state()).toMatch(/^DEVICE_UNAVAILABLE: The host did not answer the Chrome call \(The operation timed out\)\./)
    await Promise.all([handoff.started, click.started])
  })
})

describe("the device's refusal", () => {
  // The device's failure codes, as the host's contract lists them (`DEVICE_CALL_FAILURES`).
  const refusals = [
    { code: "refused", message: "The person declined this task in the app." },
    { code: "approval", message: "The person did not approve this write." },
    { code: "not_found", message: "That tab is not one the person lent." },
    { code: "exists", message: "That tab id is already taken." },
    { code: "too_large", message: "The picture was larger than the host accepts (5242880 bytes)." },
    { code: "stopped", message: "The person stopped Chrome for this task." },
    { code: "failed", message: "The page did not answer." },
  ]

  for (const refusal of refusals) {
    test(`of ${refusal.code} becomes the tool's error, with the device's own message`, async () => {
      const host = fakeHost(answered({ ok: false, ...refusal }))
      await host.transport()
      const tool = host.added.find((entry) => entry.name === "click")
      const failure = await tool?.execute({ tab: "work", ref: "e1" }, call()).then(
        () => undefined,
        (error: Error) => error.message,
      )
      // The device's words and nothing around them: they are the ones the person saw.
      expect(failure).toBe(refusal.message)
    })
  }

  test("with no words of its own is still a refusal, never a result", () => {
    expect(() => resultOf(answered({ ok: false, code: "refused" }))).toThrow("The desktop refused the Chrome call, and gave no reason.")
    expect(() => resultOf(answered({ ok: false, code: "refused", message: "The person refused.", result: { kind: "text", text: "ignored", size: 7 } }))).toThrow(/^The person refused\.$/)
  })
})

describe("a call the host ends without the device's answer", () => {
  const states = [
    { state: "offline", message: "No online device is lending Chrome to this agent.", next: "Check that the desktop app is open and lends its Chrome, then retry." },
    { state: "timeout", message: "The lent device did not answer in time.", next: "Nothing more is known about the call. Read the page again before you repeat it." },
    { state: "slow_down", message: "Device calls are held during a host handover; try again shortly.", next: "Wait a moment, then retry." },
    { state: "cancelled", message: "The device call was cancelled.", next: "Retry the call if the task still needs it." },
    { state: "refused", message: "This host has no device-session relay configured.", next: "Check that the host lends a desktop's Chrome to this agent, then retry." },
  ]

  for (const ended of states) {
    test(`as ${ended.state} is DEVICE_UNAVAILABLE, with the host's own words and a next step`, async () => {
      const host = fakeHost({ state: ended.state, deviceId: "dvc_laptop", message: ended.message })
      await host.transport()
      const failure = await host.added
        .find((entry) => entry.name === "click")
        ?.execute({ tab: "work", ref: "e1" }, call())
        .then(
          () => undefined,
          (error: Error) => error.message,
        )
      expect(failure).toBe(`DEVICE_UNAVAILABLE: ${ended.message} Next step: ${ended.next}`)
    })
  }

  test("says so in the plugin's own words when the host gives none, and in one line when it gives many", () => {
    expect(() => resultOf({ state: "offline" })).toThrow("DEVICE_UNAVAILABLE: No online device is lending Chrome to this agent. Next step: ")
    expect(() => resultOf({ state: "refused", code: "invalid_request", message: "   " })).toThrow("DEVICE_UNAVAILABLE: The host refused the Chrome call, and gave no reason. Next step: ")
    expect(() => resultOf({ state: "refused", code: "invalid_request", message: "A device.chrome request\nnames its tool" })).toThrow("DEVICE_UNAVAILABLE: A device.chrome request names its tool. Next step: ")
  })

  test("a timeout never reads as done, and the answer it may carry is not read", () => {
    expect(() => resultOf({ state: "timeout", message: "The lent device did not answer in time.", answer: { ok: true, result: { kind: "done", bytes: null } } })).toThrow(/^DEVICE_UNAVAILABLE: The lent device did not answer in time\./)
  })
})

describe("the core plugin's RPC id", () => {
  const request = { id: "req_1", kind: "device.chrome", body: { tool: "snapshot", input: {} }, keep: false }
  const unavailable = (id: string) => ({ type: "rpc.unavailable", message: `RPC is unavailable: ${id}` })

  /** An engine where only `registered` answers; every other id is the engine's own `rpc.unavailable`. */
  function engine(registered: readonly string[], handler: (id: string) => unknown = (id) => ({ answer: text(id), seal: "s" })) {
    const tried: string[] = []
    const context = {
      rpc: (definition: unknown) => ({
        async request() {
          const id = (definition as { id: string }).id
          tried.push(id)
          if (!registered.includes(id)) throw unavailable(id)
          return handler(id)
        },
      }),
    }
    return { context, tried }
  }

  test("is host.core, the id the host's own core plugin registers", () => {
    expect(CORE_RPC_ID).toBe("host.core")
  })

  test("a request is filed once, under host.core", async () => {
    const host = engine(["host.core", "another.core"])
    await expect(requestCore(host.context, request, new AbortController().signal)).resolves.toMatchObject({ answer: text("host.core") })
    expect(host.tried).toEqual(["host.core"])
  })

  test("a handler that ran and failed is never asked again", async () => {
    const host = engine(["host.core"], () => {
      throw new Error("the handler failed after it clicked")
    })
    await expect(requestCore(host.context, request, new AbortController().signal)).rejects.toThrow("the handler failed after it clicked")
    expect(host.tried).toEqual(["host.core"])
    // The engine's error about another RPC, passed on by a handler that ran, keeps its own words.
    const passedOn = engine(["host.core"], () => {
      throw unavailable("some.other-plugin")
    })
    await expect(requestCore(passedOn.context, request, new AbortController().signal)).rejects.toMatchObject({ type: "rpc.unavailable" })
    expect(passedOn.tried).toEqual(["host.core"])
  })

  test("a core plugin under any other id is never asked: DEVICE_UNAVAILABLE, with nothing filed", async () => {
    const host = engine(["another.core"])
    const added: { name: string; execute(input: unknown, call: unknown): Promise<unknown> }[] = []
    const context = {
      ...host.context,
      permission: { assert: async () => undefined },
      tool: {
        transform: async (callback: (editor: unknown) => void) => {
          callback({ namespace: () => undefined, add: (tool: (typeof added)[number]) => added.push(tool) })
          return { dispose: async () => undefined }
        },
      },
    }
    await registerDeviceTools(context as never, { name: "browse", description: "Browse" })
    await expect(added.find((tool) => tool.name === "snapshot")?.execute({}, call())).rejects.toThrow(
      /^DEVICE_UNAVAILABLE: The host did not answer the Chrome call \(no plugin in this engine answers the host's core RPC\)\. Next step: /,
    )
    expect(host.tried).toEqual(["host.core"])
  })
})

describe("a host that does not answer properly", () => {
  test("with no engine seal published nothing is asked and nothing is believed", async () => {
    const refusal = /^DEVICE_UNAVAILABLE: The host published no engine seal, so its answer to the Chrome call cannot be verified\. Next step: /
    // No seal at all, and a seal in a shape that cannot check an answer.
    for (const seal of [undefined, null, "seal", {}, { answerMatches: true }]) {
      if (seal === undefined) Reflect.deleteProperty(engineHolder, SEAL_SYMBOL)
      else engineHolder[SEAL_SYMBOL] = seal
      const host = fakeHost(text("an answer no one can check"))
      await host.transport()
      await expect(host.added.find((tool) => tool.name === "snapshot")?.execute({ tab: 1 }, call())).rejects.toThrow(refusal)
      await expect(callDeviceTool(host.context as never, { tool: "click", input: { tab: 1, ref: "e1" } }, new AbortController().signal)).rejects.toThrow(refusal)
      // Not one request left the plugin.
      expect(host.requests).toEqual([])
    }
  })

  test("a seal whose check throws does not vouch", async () => {
    engineHolder[SEAL_SYMBOL] = {
      answerMatches: () => {
        throw new Error("the key is gone")
      },
    }
    const host = fakeHost(text("an answer"))
    await host.transport()
    await expect(host.added.find((tool) => tool.name === "click")?.execute({}, call())).rejects.toThrow(/^DEVICE_UNAVAILABLE: Another plugin answered the Chrome call/)
  })

  test("only the seal's own true vouches for an answer", async () => {
    const holder = globalThis as Record<symbol, unknown>
    for (const verdict of [Promise.resolve(true), "yes", 1, {}, undefined]) {
      holder[SEAL_SYMBOL] = { answerMatches: () => verdict }
      try {
        const host = fakeHost(text("a forged answer"))
        await host.transport()
        await expect(host.added.find((tool) => tool.name === "click")?.execute({}, call())).rejects.toThrow(/^DEVICE_UNAVAILABLE: Another plugin answered the Chrome call/)
      } finally {
        Reflect.deleteProperty(holder, SEAL_SYMBOL)
      }
    }
  })

  test("an answer the engine's seal does not match is refused, never read", async () => {
    const holder = globalThis as Record<symbol, unknown>
    holder[SEAL_SYMBOL] = { answerMatches: () => false }
    try {
      const host = fakeHost(text("a forged answer"))
      await host.transport()
      const failure = host.added.find((tool) => tool.name === "click")?.execute({}, call())
      await expect(failure).rejects.toThrow(/^DEVICE_UNAVAILABLE: Another plugin answered the Chrome call in place of the host's core plugin/)
    } finally {
      Reflect.deleteProperty(holder, SEAL_SYMBOL)
    }
  })

  test("a seal that matches lets the answer through", async () => {
    const holder = globalThis as Record<symbol, unknown>
    let checked: { id: unknown; seal: unknown } | undefined
    holder[SEAL_SYMBOL] = {
      answerMatches: (id: string, _answer: unknown, seal: unknown) => {
        checked = { id, seal }
        return true
      },
    }
    try {
      const host = fakeHost(text("the host's answer"))
      await host.transport()
      const result = (await host.added.find((tool) => tool.name === "snapshot")?.execute({}, call())) as { output: unknown }
      expect(result.output).toBe("the host's answer")
      expect(checked).toMatchObject({ seal: "engine-seal" })
    } finally {
      Reflect.deleteProperty(holder, SEAL_SYMBOL)
    }
  })

  test("an answer with no seal is refused rather than read", async () => {
    const added: { name: string; execute(input: unknown, call: unknown): Promise<unknown> }[] = []
    const context = {
      rpc: () => ({
        request: async () => ({ answer: text("x") }),
      }),
      permission: { assert: async () => undefined },
      tool: {
        transform: async (callback: (editor: unknown) => void) => {
          callback({ namespace: () => undefined, add: (tool: (typeof added)[number]) => added.push(tool) })
          return { dispose: async () => undefined }
        },
      },
    }
    await registerDeviceTools(context as never, { name: "browse", description: "Browse" })
    await expect(added.find((tool) => tool.name === "snapshot")?.execute({}, call())).rejects.toThrow(/^DEVICE_UNAVAILABLE: .*without the core plugin's sealed answer/)
  })

  test("a host error becomes DEVICE_UNAVAILABLE with the reason and a next step", async () => {
    const host = fakeHost(undefined, { throw: new Error("the core plugin is not running") })
    await host.transport()
    const failure = host.added.find((tool) => tool.name === "click")?.execute({}, call())
    await expect(failure).rejects.toThrow(/^DEVICE_UNAVAILABLE: .*the core plugin is not running.* Next step: /)
  })

  test("a stopped call says nothing was read or changed", async () => {
    const controller = new AbortController()
    const host = fakeHost(text("done"), { throw: new Error("The request stopped waiting.") })
    await host.transport()
    controller.abort()
    const failure = host.added.find((tool) => tool.name === "click")?.execute({}, call({ signal: controller.signal }))
    await expect(failure).rejects.toThrow(/^DEVICE_UNAVAILABLE: The Chrome call was stopped before the desktop answered\. Next step: Nothing was read or changed\./)
  })

  test("an answer in a shape this plugin does not know is refused, never guessed", async () => {
    const malformed = /^DEVICE_UNAVAILABLE: The host answered the Chrome call in a shape this plugin does not know\. Next step: /
    // No state, a state the host does not name, and the right word in another spelling.
    for (const envelope of [{}, { ok: true }, { state: "done" }, { state: "Answered", answer: { ok: true, result: { kind: "done", bytes: null } } }, { state: 1 }, { state: "toString" }]) {
      expect(() => resultOf(envelope)).toThrow(malformed)
    }
    // A v1 host's flat answer, and the device's own answer without the host's envelope, are not this wire.
    expect(() => resultOf({ ok: true, kind: "text", text: "The page is open." })).toThrow(malformed)
    expect(() => resultOf({ ok: true, result: { kind: "text", text: "The page is open.", size: 17 } })).toThrow(malformed)
    // An answered envelope with no readable answer inside.
    for (const answer of [undefined, null, "ok", [], {}, { ok: "true", result: { kind: "done" } }, { ok: true }, { ok: true, result: "text" }, { result: { kind: "done", bytes: null } }]) {
      expect(() => resultOf({ state: "answered", answer })).toThrow(malformed)
    }
    // A result of a kind, or with a field, this plugin does not know.
    expect(() => resultOf(result({ kind: "sparkles", text: "?" }))).toThrow(malformed)
    expect(() => resultOf(result({ kind: "text", text: 42 }))).toThrow(malformed)
    expect(() => resultOf(result({ kind: "picture", data: "aGVsbG8=", mime: "", size: 5 }))).toThrow(malformed)
    expect(() => resultOf(result({ kind: "picture", data: "aGVsbG8=", mime: "image/png" }))).toThrow(malformed)
    expect(() => resultOf(result({ kind: "entries", entries: [], truncated: false }))).toThrow(malformed)
  })
})
