// The device transport: when the host declares that a desktop lends the person's Chrome, every browser tool call goes
// out as one `chrome` host request instead of to a local relay. The tools keep the pinned browse server's own names,
// descriptions and input schemas, so an agent and the skills see one surface whichever transport answers.
//
// The capability is the host's declaration, never a guess from a symbol or an app (plugin-contract v0). The desktop
// holds the person's per-task allowance and witnesses the answer, so a call carries no grant; the plugin's own access
// rules still decide what may run, exactly as they do for the server's tools.
import { randomUUID } from "node:crypto"
import { errorText } from "../constants.js"
import { cut, oneLine, reasonOf } from "../redact.js"
import definitions from "./device-tools.json" with { type: "json" }

/** The symbol the host publishes its capabilities under; `chrome: true` means a desktop lends the person's Chrome. */
export const CAPABILITIES_SYMBOL = Symbol.for("metal.capabilities")

/** The host's plugin RPC: the core plugin parks a request and the host answers it. */
export const CORE_RPC_ID = "jelly.core"

/** The engine's seal, which the host publishes for its own tools; it checks the core plugin's answer and no other. */
export const SEAL_SYMBOL = Symbol.for("metal.engine-seal")

/** What the seal answers: whether a core plugin's answer carries the seal it set for that request. */
interface EngineSeal {
  answerMatches(requestId: string, answer: unknown, seal: unknown): boolean
}

/** How long to wait for the host's answer, a minute past its own ten-minute deadline for a Chrome call. */
const ANSWER_MS = 11 * 60_000

/** The tool name the plugin's own `status` method takes, which the plugin registers itself. */
const PLUGIN_STATUS = "status"

/** The task a call names when the session has no title yet; the contract wants one line of 1 to 300 characters. */
const UNTITLED_TASK = "A browse task"

/** One browser tool as the pinned server lists it: the name, the description and the input schema it takes. */
export interface BrowseToolDefinition {
  readonly name: string
  readonly description: string
  readonly inputSchema: Readonly<Record<string, unknown>>
}

/**
 * browse 0.1.5's plain surface, recorded from the pinned binary's own `tools/list` (`test/fixtures/live-tools.json`).
 * A unit test holds this copy and the fixture together, so the device transport cannot drift from the server's tools.
 */
export const browseToolDefinitions = definitions as readonly BrowseToolDefinition[]

/** The body the host answers (its `DeviceChromeToolRequestSchema`): one call, its conversation and its task. */
export interface ChromeBody {
  readonly conversationId: string
  readonly task: string
  readonly name: string
  readonly input: Readonly<Record<string, unknown>>
}

interface CoreRequest {
  readonly id: string
  readonly kind: "chrome"
  readonly body: ChromeBody
  readonly keep: boolean
}

/** The host's core plugin RPC definition; only `request` is a tool's to call. */
const CORE_RPC = {
  id: CORE_RPC_ID,
  methods: {
    request: {
      input: {
        type: "object",
        required: ["id", "kind", "body", "keep"],
        properties: {
          id: { type: "string", minLength: 1, maxLength: 128 },
          kind: { type: "string", minLength: 1, maxLength: 128 },
          body: { type: "object" },
          keep: { type: "boolean" },
        },
      },
      output: {
        type: "object",
        required: ["answer", "seal"],
        properties: { answer: { type: "object" }, seal: { type: "string" } },
      },
    },
  },
  events: {},
} as const

interface HostRpc {
  request(input: CoreRequest, options: { readonly signal: AbortSignal }): Promise<unknown>
}

/** The part of the OpenCode plugin context the device transport uses. */
export interface DeviceContext {
  readonly rpc: (definition: unknown) => HostRpc
  readonly session: {
    get(input: { readonly sessionID: string }): Promise<{ readonly title?: string | undefined }>
  }
  readonly permission: {
    assert(input: {
      readonly sessionID: string
      readonly agent?: string
      readonly action: string
      readonly resources: readonly string[]
      readonly source?: { readonly type: "tool"; readonly messageID: string; readonly id: string }
    }): Promise<void>
  }
  readonly tool: {
    transform(callback: (editor: unknown) => void): Promise<{ dispose(): Promise<void> }>
  }
}

/** What setup keeps of the device transport: the tools it added and their disposal. */
export interface DeviceTransport {
  readonly tools: readonly string[]
  dispose(): Promise<void>
}

/** One tool as OpenCode takes it, narrowed to what this module writes. */
interface ToolRegistration {
  readonly name: string
  readonly description: string
  readonly input: Readonly<Record<string, unknown>>
  readonly options: { readonly namespace: string; readonly permission: string; readonly codemode: boolean }
  execute(input: unknown, context: ToolCall): Promise<{ readonly output: unknown; readonly content: unknown }>
}

interface ToolEditor {
  namespace(namespace: { readonly name: string; readonly description: string }): void
  add(tool: ToolRegistration): void
}

interface ToolCall {
  readonly sessionID: string
  readonly agent: string
  readonly messageID: string
  readonly id: string
  readonly signal: AbortSignal
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value)

/**
 * True only when the host declared that a desktop lends the person's Chrome. Absent, false, malformed or a throwing
 * accessor all mean no: the plugin then behaves exactly as it did before the capability existed.
 */
export function chromeDeclared(holder: object = globalThis): boolean {
  try {
    const declared = (holder as Record<symbol, unknown>)[CAPABILITIES_SYMBOL]
    return isRecord(declared) && declared.chrome === true
  } catch {
    return false
  }
}

/**
 * The engine's seal, when the host published one. Absent on a host that does not seal its core plugin's answers, such as
 * stock OpenCode; then there is nothing to check against and the envelope's shape is all a tool can read.
 */
function sealOf(holder: object = globalThis): EngineSeal | undefined {
  try {
    const seal = (holder as Record<symbol, unknown>)[SEAL_SYMBOL]
    return typeof seal === "object" && seal !== null && typeof (seal as EngineSeal).answerMatches === "function" ? (seal as EngineSeal) : undefined
  } catch {
    return undefined
  }
}

/** The conversation's title, which the desktop's ask and strip show; one line, at most 300 characters. */
async function taskOf(context: DeviceContext, sessionID: string): Promise<string> {
  try {
    const session = await context.session.get({ sessionID })
    const title = typeof session.title === "string" ? oneLine(session.title) : ""
    return title === "" ? UNTITLED_TASK : cut(title, 300)
  } catch {
    return UNTITLED_TASK
  }
}

const unavailable = (message: string, next: string) => new Error(errorText("DEVICE_UNAVAILABLE", message, next))

const MALFORMED = () =>
  unavailable("The host answered the Chrome call in a shape this plugin does not know.", "Update the plugin; if it is current, ask the person to reconnect their desktop app.")

/**
 * File the one request and read the host's answer. The core plugin seals its answer with the engine's key; a plugin
 * without that key checks the envelope's shape instead, and the host and the desktop are the gate that matters.
 */
async function askHost(context: DeviceContext, body: ChromeBody, signal: AbortSignal): Promise<Record<string, unknown>> {
  const request: CoreRequest = { id: randomUUID(), kind: "chrome", body, keep: false }
  let sealed: unknown
  try {
    sealed = await context.rpc(CORE_RPC).request(request, { signal: AbortSignal.any([signal, AbortSignal.timeout(ANSWER_MS)]) })
  } catch (cause) {
    if (signal.aborted) throw unavailable("The Chrome call was stopped before the desktop answered.", "Nothing was read or changed. Retry the call if the task still needs it.")
    throw unavailable(`The host did not answer the Chrome call (${reasonOf(cause)}).`, "Check that the desktop app is open and lends its Chrome, then retry.")
  }
  const answer = isRecord(sealed) ? sealed.answer : undefined
  const seal = isRecord(sealed) ? sealed.seal : undefined
  if (!isRecord(answer) || typeof seal !== "string" || seal === "") {
    throw unavailable("The host answered the Chrome call without the core plugin's sealed answer.", "Restart OpenCode, then retry. If it persists, check that the host's browser plugin answers in the core plugin's place.")
  }
  // The host publishes the engine's seal for its own tools; when it is here, an answer another plugin forged fails it.
  const engine = sealOf()
  if (engine !== undefined && !engine.answerMatches(request.id, answer, seal)) {
    throw unavailable("Another plugin answered the Chrome call in place of the host's core plugin, so the answer was refused.", "Restart OpenCode, then retry. The person's Chrome was not used.")
  }
  return answer
}

/**
 * The tool result for one host answer: the answer's words, its picture, or its network capture. A refusal is the
 * host's own message as the tool's error, because the desktop's words are the ones the person saw.
 */
export function resultOf(answer: Readonly<Record<string, unknown>>): { readonly output: unknown; readonly content: unknown } {
  if (answer.ok !== true) {
    const message = typeof answer.message === "string" && answer.message.trim() !== "" ? answer.message : "The host refused the Chrome call, and gave no reason."
    throw new Error(message)
  }
  if (answer.kind === "text" && typeof answer.text === "string") return { output: answer.text, content: answer.text }
  if (answer.kind === "picture" && typeof answer.data === "string" && typeof answer.mime === "string" && answer.mime !== "" && typeof answer.size === "number") {
    return {
      output: { kind: "picture", mime: answer.mime, size: answer.size },
      content: [
        { type: "file", uri: `data:${answer.mime};base64,${answer.data}`, mime: answer.mime, name: "chrome-picture" },
        { type: "text", text: `A ${answer.mime} picture from the person's Chrome, ${answer.size} bytes.` },
      ],
    }
  }
  if (answer.kind === "network" && typeof answer.data === "string") {
    const text = Buffer.from(answer.data, "base64").toString("utf8")
    return { output: text, content: text }
  }
  throw MALFORMED()
}

/**
 * Register the browse server's plain tools as the plugin's own, each one sending its call to the host. The server's
 * `status` is left out: the plugin's own `status` method already takes `browse_status`, and the server is not running.
 */
export async function registerDeviceTools(context: DeviceContext, namespace: { readonly name: string; readonly description: string }): Promise<DeviceTransport> {
  const tools = browseToolDefinitions.filter((tool) => tool.name !== PLUGIN_STATUS)
  const registration = await context.tool.transform((raw) => {
    const editor = raw as ToolEditor
    editor.namespace({ name: namespace.name, description: namespace.description })
    for (const tool of tools) {
      editor.add({
        name: tool.name,
        description: tool.description,
        input: tool.inputSchema,
        options: { namespace: namespace.name, permission: `browse_${tool.name}`, codemode: true },
        async execute(rawInput, call) {
          // The same permission action the server's tool takes, so the access rules the contract generated still decide.
          await context.permission.assert({
            sessionID: call.sessionID,
            agent: call.agent,
            action: `browse_${tool.name}`,
            resources: ["*"],
            source: { type: "tool", messageID: call.messageID, id: call.id },
          })
          const input = isRecord(rawInput) ? rawInput : {}
          return resultOf(await askHost(context, { conversationId: call.sessionID, task: await taskOf(context, call.sessionID), name: tool.name, input }, call.signal))
        },
      })
    }
  })
  return { tools: tools.map((tool) => tool.name), dispose: () => registration.dispose() }
}
