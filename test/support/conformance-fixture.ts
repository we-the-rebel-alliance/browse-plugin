// The trusted synthetic provider fixture for the conformance gate: Browse has no accounts or provider API, only its
// declared pass-through MCP tools. The mock backend lists every tool the pinned browse server lists, keeps the safe
// read tools read, and gives each mutating tool one exact state transition and recorded effect so T1 can prove the
// permission path without a browser, a relay or any network.
import { readFileSync } from "node:fs"
import { syntheticProviderFixture } from "@we-the-rebel-alliance/plugin-contract/conformance"
import type { SyntheticMcpCall, SyntheticProviderContext } from "@we-the-rebel-alliance/plugin-contract/conformance"
import { manifest } from "../../src/manifest.js"

const fixture = JSON.parse(readFileSync(new URL("../fixtures/live-tools.json", import.meta.url), "utf8")) as {
  readonly tools: readonly { readonly name: string; readonly inputSchema: Readonly<Record<string, unknown>> }[]
}

const MUTATING = new Map(
  Object.entries(manifest.methods)
    .filter(([method, item]) => method.startsWith("mcp:") && item.class !== "read")
    .map(([method]) => [method.slice("mcp:".length), method] as const),
)

/** Valid, synthetic arguments for each mock tool; none names a real page, file or credential. */
export const browseFixtureArguments: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {
  status: {},
  tabs: { action: "list" },
  handoff: { tab: 1, message: "Synthetic hand-off", timeoutSeconds: 1 },
  demonstrate: { tab: 1, message: "Synthetic flow", timeoutSeconds: 1 },
  settings: { set: { humanInput: "off" } },
  navigate: { url: "https://example.test", action: "goto" },
  snapshot: { tab: 1 },
  click: { tab: 1, ref: "e1" },
  fill: { tab: 1, ref: "e1", value: "synthetic" },
  type: { tab: 1, text: "synthetic" },
  press: { tab: 1, key: "Enter" },
  select: { tab: 1, ref: "e1", values: ["one"] },
  hover: { tab: 1, ref: "e1" },
  drag: { tab: 1, from: { ref: "e1" }, to: { ref: "e2" } },
  scroll: { tab: 1, deltaY: 10 },
  eval: { tab: 1, expression: "1" },
  wait_for: { tab: 1, ms: 1 },
  dialog: { tab: 1, action: "accept" },
  upload: { tab: 1, ref: "e1", files: ["/tmp/synthetic.txt"] },
  emulate: { tab: 1, offline: false },
  webmcp: { action: "list", tab: 1 },
  screenshot: { tab: 1 },
  screenshot_diff: { tab: 1, baseline: "synthetic.png" },
  network: { tab: 1, action: "start" },
  console: { tab: 1, action: "read" },
  recording: { tab: 1, action: "status" },
}

const state = {
  changed: Object.fromEntries([...MUTATING.keys()].map((tool) => [tool, 0])),
}

export const browseConformanceFixture = syntheticProviderFixture({
  plugin: manifest.plugin.name,
  state,
  inputs: { status: {}, report: {} },
  expectedEffects: Object.fromEntries(
    [...MUTATING.values()].map((method) => {
      const tool = method.slice("mcp:".length)
      return [
        method,
        {
          operation: `mcp.${tool}`,
          account: "default",
          target: tool,
          state: { path: ["changed", tool], before: 0, after: 1 },
        },
      ]
    }),
  ),
  mcp: {
    tools: fixture.tools.map((tool) => ({
      name: tool.name,
      arguments: browseFixtureArguments[tool.name] ?? {},
      ...(MUTATING.has(tool.name) ? { mutating: true } : {}),
    })),
    call(call: SyntheticMcpCall, context: SyntheticProviderContext) {
      if (!MUTATING.has(call.tool)) return { content: [{ type: "text", text: `called ${call.tool}` }] }
      const changed = context.state.changed as Record<string, number>
      changed[call.tool] = (changed[call.tool] ?? 0) + 1
      context.recordEffect({ operation: `mcp.${call.tool}`, target: call.tool })
      return { content: [{ type: "text", text: `called ${call.tool}` }] }
    },
  },
  answerAsk(ask) {
    return ask.probe === "refusal" ? "deny" : "approve"
  },
})
