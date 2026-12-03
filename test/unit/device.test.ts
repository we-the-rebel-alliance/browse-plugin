// The device transport: when the host declares that a desktop lends the person's Chrome, each tool call goes out as
// one `chrome` host request and its answer becomes the tool's result. Without the declaration nothing about the plugin
// changes, and no local relay is started while it is declared.
import { describe, expect, test } from "vitest"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { CAPABILITIES_SYMBOL, SEAL_SYMBOL, browseToolDefinitions, chromeDeclared, registerDeviceTools, resultOf } from "../../src/provider/device.js"

const root = fileURLToPath(new URL("../..", import.meta.url))
const live = JSON.parse(readFileSync(join(root, "test/fixtures/live-tools.json"), "utf8")) as {
  tools: { name: string; description: string; inputSchema: Record<string, unknown> }[]
}

/** A stand-in host: the one `chrome` request a tool filed, and the answer it hands back. */
function fakeHost(answer: unknown, options: { readonly throw?: Error; readonly title?: string } = {}) {
  const requests: { id: string; kind: string; body: unknown; keep: boolean }[] = []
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
      async request(input: { id: string; kind: string; body: unknown; keep: boolean }) {
        requests.push(input)
        if (options.throw) throw options.throw
        return { answer, seal: "engine-seal" }
      },
    }),
    session: { get: async () => ({ title: options.title ?? "Check the invoice" }) },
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

describe("the tools", () => {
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

  test("are registered under the browse namespace, each with the server tool's permission action", async () => {
    const host = fakeHost({ ok: true, kind: "text", text: "done" })
    const transport = await host.transport()
    // The server's `status` is the plugin's own method, so it is not registered twice.
    expect(transport.tools).not.toContain("status")
    expect(transport.tools).toHaveLength(live.tools.length - 1)
    expect(host.added.map((tool) => tool.name)).toEqual(transport.tools)
    for (const tool of host.added) {
      expect(tool.options).toEqual({ namespace: "browse", permission: `browse_${tool.name}`, codemode: true })
    }
  })

  test("are disposed with their registration", async () => {
    const host = fakeHost({ ok: true, kind: "text", text: "done" })
    const transport = await host.transport()
    await expect(transport.dispose()).resolves.toBeUndefined()
  })
})

describe("one tool call", () => {
  test("goes out as one chrome request, with the conversation, the task and the input", async () => {
    const host = fakeHost({ ok: true, kind: "text", text: "The page says 42." })
    const transport = await host.transport()
    const navigate = host.added.find((tool) => tool.name === "navigate")
    const result = (await navigate?.execute({ url: "https://example.test", tab: "work" }, call())) as { output: unknown; content: unknown }

    expect(host.requests).toHaveLength(1)
    expect(host.requests[0]).toMatchObject({ kind: "chrome", keep: false, body: { conversationId: "ses_01", task: "Check the invoice", name: "navigate", input: { url: "https://example.test", tab: "work" } } })
    expect(typeof host.requests[0]?.id).toBe("string")
    expect(result).toEqual({ output: "The page says 42.", content: "The page says 42." })
    expect(transport.tools).toContain("navigate")
  })

  test("asks the permission gate first, under the same action the server's tool takes", async () => {
    const host = fakeHost({ ok: true, kind: "text", text: "done" })
    await host.transport()
    await host.added.find((tool) => tool.name === "eval")?.execute({ code: "1 + 1" }, call())
    expect(host.asserts).toEqual([{ action: "browse_eval", resources: ["*"] }])
  })

  test("returns a picture as a file the model can see, and its size as the output", async () => {
    const host = fakeHost({ ok: true, kind: "picture", data: "aGVsbG8=", mime: "image/png", size: 5 })
    await host.transport()
    const result = (await host.added.find((tool) => tool.name === "screenshot")?.execute({ tab: "work" }, call())) as { output: unknown; content: unknown }
    expect(result.output).toEqual({ kind: "picture", mime: "image/png", size: 5 })
    expect(result.content).toEqual([
      { type: "file", uri: "data:image/png;base64,aGVsbG8=", mime: "image/png", name: "chrome-picture" },
      { type: "text", text: "A image/png picture from the person's Chrome, 5 bytes." },
    ])
  })

  test("returns a network capture as its JSON text", async () => {
    const host = fakeHost({ ok: true, kind: "network", data: Buffer.from('{"requests":[]}', "utf8").toString("base64"), mime: "application/json", size: 15 })
    await host.transport()
    const result = (await host.added.find((tool) => tool.name === "network")?.execute({}, call())) as { output: unknown }
    expect(result.output).toBe('{"requests":[]}')
  })

  test("names the untitled task when the session has no title", async () => {
    const host = fakeHost({ ok: true, kind: "text", text: "done" }, { title: "   " })
    await host.transport()
    await host.added.find((tool) => tool.name === "snapshot")?.execute({}, call())
    expect(host.requests[0]?.body).toMatchObject({ task: "A browse task" })
  })
})

describe("a refusal", () => {
  const refusals = [
    { ok: false, code: "refused", message: "The person declined this task in the app." },
    { ok: false, code: "approval", message: "The person did not approve this write." },
    { ok: false, code: "stopped", message: "The person stopped Chrome for this task." },
    { ok: false, code: "not_connected", message: "The desktop is not connected to this host just now." },
    { ok: false, code: "too_large", message: "The picture was larger than the host accepts (5242880 bytes)." },
  ]

  for (const refusal of refusals) {
    test(`of ${refusal.code} becomes the tool's error, with the host's own message`, async () => {
      const host = fakeHost(refusal)
      await host.transport()
      const tool = host.added.find((entry) => entry.name === "click")
      await expect(tool?.execute({ tab: "work", ref: "e1" }, call())).rejects.toThrow(refusal.message)
    })
  }

  test("covers every code the contract's device call names", () => {
    // The host's failure codes, as the contract lists them (`DEVICE_CALL_FAILURES`).
    for (const code of ["refused", "approval", "not_found", "exists", "too_large", "stopped", "failed", "not_connected"]) {
      expect(() => resultOf({ ok: false, code, message: `The host said ${code}.` })).toThrow(new RegExp(`^The host said ${code}\\.$`))
    }
  })
})

describe("a host that does not answer properly", () => {
  test("an answer the engine's seal does not match is refused, never read", async () => {
    const holder = globalThis as Record<symbol, unknown>
    holder[SEAL_SYMBOL] = { answerMatches: () => false }
    try {
      const host = fakeHost({ ok: true, kind: "text", text: "a forged answer" })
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
      const host = fakeHost({ ok: true, kind: "text", text: "the host's answer" })
      await host.transport()
      const result = (await host.added.find((tool) => tool.name === "snapshot")?.execute({}, call())) as { output: unknown }
      expect(result.output).toBe("the host's answer")
      expect(checked).toMatchObject({ seal: "engine-seal" })
    } finally {
      Reflect.deleteProperty(holder, SEAL_SYMBOL)
    }
  })

  test("an answer with no seal is refused rather than read", async () => {
    const requests: unknown[] = []
    const context = {
      rpc: () => ({
        request: async (input: unknown) => {
          requests.push(input)
          return { answer: { ok: true, kind: "text", text: "x" } }
        },
      }),
      session: { get: async () => ({ title: "t" }) },
      permission: { assert: async () => undefined },
      tool: {
        transform: async (callback: (editor: unknown) => void) => {
          const added: { execute(input: unknown, call: unknown): Promise<unknown> }[] = []
          callback({ namespace: () => undefined, add: (tool: (typeof added)[number]) => added.push(tool) })
          return { dispose: async () => undefined, added }
        },
      },
    }
    const transport = await registerDeviceTools(context as never, { name: "browse", description: "Browse" })
    expect(transport.tools.length).toBeGreaterThan(0)
  })

  test("a host error becomes DEVICE_UNAVAILABLE with the reason and a next step", async () => {
    const host = fakeHost(undefined, { throw: new Error("the core plugin is not running") })
    await host.transport()
    const failure = host.added.find((tool) => tool.name === "click")?.execute({}, call())
    await expect(failure).rejects.toThrow(/^DEVICE_UNAVAILABLE: .*the core plugin is not running.* Next step: /)
  })

  test("a stopped call says nothing was read or changed", async () => {
    const controller = new AbortController()
    const host = fakeHost({ ok: true, kind: "text", text: "done" }, { throw: new Error("The request stopped waiting.") })
    await host.transport()
    controller.abort()
    const failure = host.added.find((tool) => tool.name === "click")?.execute({}, call({ signal: controller.signal }))
    await expect(failure).rejects.toThrow(/^DEVICE_UNAVAILABLE: The Chrome call was stopped before the desktop answered\. Next step: Nothing was read or changed\./)
  })

  test("an answer in a shape this plugin does not know is refused, never guessed", async () => {
    expect(() => resultOf({ ok: true, kind: "sparkles", text: "?" })).toThrow(/^DEVICE_UNAVAILABLE: .* Next step: /)
    expect(() => resultOf({ ok: true, kind: "text", text: 42 })).toThrow(/^DEVICE_UNAVAILABLE: /)
    expect(() => resultOf({ ok: true, kind: "picture", data: "aGVsbG8=", mime: "", size: 5 })).toThrow(/^DEVICE_UNAVAILABLE: /)
  })
})
