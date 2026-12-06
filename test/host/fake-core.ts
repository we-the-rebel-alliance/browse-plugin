// A stand-in host inside the test's own process: it publishes the capabilities a host declares (`chrome` and/or
// `computer`) and answers the core plugin's RPC, exactly as a host lending a desktop's Chrome or exposing a Phase 2
// screen does. It holds no browser and no relay; it records what it was asked and answers with what the test set.
import { Plugin } from "@opencode/plugin"
import { CAPABILITIES_SYMBOL, CORE_RPC_ID, SEAL_SYMBOL } from "../../src/provider/device.js"

/** The seal the stand-in host puts on its answers; its published engine seal vouches for this one and no other. */
export const STAND_IN_SEAL = "stand-in-seal"

/** The host's answer to one Chrome call the device answered: its envelope around the device's own answer. */
export const answeredBy = (answer: Record<string, unknown>) => ({ state: "answered", deviceId: "dvc_laptop", answer })

/** The default answer: the device read the page. */
export function pageIsOpen(): Record<string, unknown> {
  return answeredBy({ ok: true, result: { kind: "text", text: "The page is open.", size: 17 } })
}

export interface CoreAnswer {
  readonly answer: Record<string, unknown>
  readonly seal: string
}

export interface FakeHost {
  /** Every request the plugin filed (`device.chrome` or `computer`), oldest first. */
  readonly requests: { id: string; kind: string; body: Record<string, unknown>; keep: boolean }[]
  /** The default answer for `device.chrome` requests; a test sets its own. */
  answer: CoreAnswer
  /** Optional dynamic handler taking precedence over `answer`. */
  handler?: (request: { id: string; kind: string; body: Record<string, unknown>; keep: boolean }) => Promise<CoreAnswer> | CoreAnswer
  /** What this host declares (`chrome` and/or `computer` in the capabilities). */
  declares: { chrome?: boolean; computer?: boolean }
  /** The id this host's core plugin registers its RPC under: the host's own, unless a test names another. */
  rpcId: string
  /** Whether this host publishes the engine's seal, as a host that seals its core plugin's answers does. */
  publishSeal: boolean
}

export const fakeHost: FakeHost = {
  requests: [],
  answer: { answer: pageIsOpen(), seal: STAND_IN_SEAL },
  declares: { chrome: true },
  rpcId: CORE_RPC_ID,
  publishSeal: true,
}

/** The plugin that plays the host's part: it declares the capabilities, then answers the core plugin's RPC. */
export const corePlugin = Plugin.define({
  id: "test.host-core",
  async setup(ctx) {
    Object.defineProperty(globalThis, CAPABILITIES_SYMBOL, { value: fakeHost.declares, enumerable: false, configurable: true })
    if (fakeHost.publishSeal) {
      const seal = { answerMatches: (_requestId: string, _answer: unknown, given: unknown) => given === STAND_IN_SEAL }
      Object.defineProperty(globalThis, SEAL_SYMBOL, { value: seal, enumerable: false, configurable: true })
    }
    const registration = await ctx.rpc.register(
      {
        id: fakeHost.rpcId,
        methods: {
          request: {
            input: { type: "object" },
            output: { type: "object" },
          },
        },
        events: {},
      } as never,
      {
        request: async (input: unknown) => {
          const request = input as { id: string; kind: string; body: Record<string, unknown>; keep: boolean }
          fakeHost.requests.push(request)
          if (fakeHost.handler !== undefined) return fakeHost.handler(request)
          return fakeHost.answer
        },
      } as never,
    )
    // The declaration goes with the host that made it, so a later host in this process starts from none.
    return async () => {
      Reflect.deleteProperty(globalThis, CAPABILITIES_SYMBOL)
      Reflect.deleteProperty(globalThis, SEAL_SYMBOL)
      await registration.dispose()
    }
  },
})
