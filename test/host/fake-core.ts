// A stand-in host inside the test's own process: it publishes the capabilities a host declares and answers the
// `chrome` kind of the core plugin's RPC, exactly as a host that lends a desktop's Chrome does. It holds no browser and
// no relay; it records what it was asked and answers with what the test set.
import { Plugin } from "@opencode/plugin"
import { CAPABILITIES_SYMBOL, CORE_RPC_ID } from "../../src/provider/device.js"

export interface ChromeAnswer {
  readonly answer: Record<string, unknown>
  readonly seal: string
}

export interface FakeHost {
  /** Every `chrome` request the plugin filed, oldest first. */
  readonly requests: { id: string; kind: string; body: Record<string, unknown> }[]
  /** The answer the next `chrome` request gets; a test sets its own. */
  answer: ChromeAnswer
  /** What this host declares (`chrome` in the capabilities). */
  readonly declares: { chrome: boolean }
}

export const fakeHost: FakeHost = {
  requests: [],
  answer: { answer: { ok: true, kind: "text", text: "The page is open." }, seal: "stand-in-seal" },
  declares: { chrome: true },
}

/** The plugin that plays the host's part: it declares the capabilities, then answers the core plugin's RPC. */
export const corePlugin = Plugin.define({
  id: "test.host-core",
  async setup(ctx) {
    Object.defineProperty(globalThis, CAPABILITIES_SYMBOL, { value: fakeHost.declares, enumerable: false, configurable: true })
    const registration = await ctx.rpc.register(
      {
        id: CORE_RPC_ID,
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
          const request = input as { id: string; kind: string; body: Record<string, unknown> }
          fakeHost.requests.push(request)
          return fakeHost.answer
        },
      } as never,
    )
    // The declaration goes with the host that made it, so a later host in this process starts from none.
    return async () => {
      Reflect.deleteProperty(globalThis, CAPABILITIES_SYMBOL)
      await registration.dispose()
    }
  },
})
