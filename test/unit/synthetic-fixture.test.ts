// The programmatic Browse synthetic fixture: independent classification, immutable reference, injected public factory,
// full ordered boundary requests, exact responses, complete state, effects and attempted mutations including refused
// extras, stale handles, read-only and disconnected controls, with no real browser, account or network.
import { readFileSync } from "node:fs"
import { describe, expect, test } from "vitest"
import { isTrustedSyntheticFixture, syntheticProviderFixture } from "@we-the-rebel-alliance/plugin-contract/conformance"
import type { SyntheticEffectInput, SyntheticMcpCall, SyntheticProviderContext, SyntheticProviderFixtureSpec } from "@we-the-rebel-alliance/plugin-contract/conformance"
import { manifest } from "../../src/manifest.js"
import { applyExpectedTransition, effectProblems, sameJson } from "../support/synthetic-effects.js"
import {
  BROWSE_DISCONNECTED_STATUS_RESPONSE,
  BROWSE_EXPECTED_EFFECTS,
  BROWSE_FIXTURE_INPUTS,
  BROWSE_FIXTURE_MCP_TOOLS,
  BROWSE_FIXTURE_REFERENCE,
  BROWSE_FIXTURE_RESPONSES,
  BROWSE_FIXTURE_TOOL_ARGUMENTS,
  BROWSE_INITIAL_STATE,
  BROWSE_PLUGIN_NAME,
  BROWSE_TOOL_SPECS,
  canonicalJson,
  deepFreeze,
  type BrowseFixtureState,
  type BrowseToolSpec,
} from "../conformance/synthetic-fixture-reference.js"
import {
  browseAnswerAsk,
  browseSyntheticFixture,
  callBrowseMcp,
  createBrowseFixtureState,
  createFixture,
  validateBrowseArguments,
  type BrowseFixtureControls,
  type BrowseMcpObservation,
} from "../conformance/synthetic-fixture.js"

const live = JSON.parse(readFileSync(new URL("../fixtures/live-tools.json", import.meta.url), "utf8")) as {
  readonly tools: readonly { readonly name: string; readonly inputSchema: Readonly<Record<string, unknown>> }[]
}

interface ObservedAttempt {
  readonly ok: boolean
  readonly state: BrowseFixtureState
  readonly effects: SyntheticEffectInput[]
  readonly boundary: BrowseMcpObservation[]
  readonly observations: BrowseMcpObservation[]
  readonly result?: unknown
  readonly error?: string | undefined
}

async function attempt(
  tool: string,
  args: unknown,
  options: {
    readonly state?: BrowseFixtureState
    readonly server?: string
    readonly account?: string | undefined
    readonly contextAccount?: string | undefined
  } = {},
): Promise<ObservedAttempt> {
  const state = options.state ?? createBrowseFixtureState()
  const effects: SyntheticEffectInput[] = []
  const boundary: BrowseMcpObservation[] = []
  const observations: BrowseMcpObservation[] = []
  const context: SyntheticProviderContext = {
    state: state as unknown as Record<string, unknown>,
    ...(options.contextAccount === undefined ? {} : { account: options.contextAccount }),
    credentials: {},
    recordEffect(input) {
      effects.push(structuredClone(input))
    },
  }
  const call: SyntheticMcpCall = {
    server: options.server ?? BROWSE_PLUGIN_NAME,
    ...(Object.hasOwn(options, "account") ? { account: options.account } : {}),
    tool,
    arguments: args as Record<string, unknown>,
  }
  try {
    const result = await callBrowseMcp(call, context, (observation) => {
      boundary.push(structuredClone(observation))
      observations.push(observation)
    })
    return { ok: true, state, effects, boundary, observations, result }
  } catch (error) {
    return {
      ok: false,
      state,
      effects,
      boundary,
      observations,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

function assertDeepFrozen(value: unknown): void {
  if (typeof value !== "object" || value === null) return
  expect(Object.isFrozen(value)).toBe(true)
  for (const item of Object.values(value as Record<string, unknown>)) assertDeepFrozen(item)
}

function clone<T>(value: T): T {
  return structuredClone(value)
}

describe("the programmatic Browse synthetic provider fixture", () => {
  test("classifies all 26 MCP tools independently, keeps status and mcp:status exact, and covers every mutation", () => {
    expect(BROWSE_TOOL_SPECS).toHaveLength(26)
    expect(new Set(BROWSE_TOOL_SPECS.map((spec) => spec.name)).size).toBe(26)
    const declaredMcp = Object.keys(manifest.methods)
      .filter((method) => method.startsWith("mcp:"))
      .map((method) => method.slice("mcp:".length))
    expect([...declaredMcp].sort()).toEqual(BROWSE_TOOL_SPECS.map((spec) => spec.name).sort())
    for (const spec of BROWSE_TOOL_SPECS) {
      const row = manifest.methods[`mcp:${spec.name}`]
      expect(row, spec.name).toBeDefined()
      expect(row?.class, spec.name).toBe(spec.class)
      expect(BROWSE_FIXTURE_TOOL_ARGUMENTS[spec.name], spec.name).toEqual(spec.arguments)
      expect(validateBrowseArguments(spec.name, spec.arguments), spec.name).toEqual([])
    }
    expect(Object.keys(manifest.methods).filter((method) => !method.startsWith("mcp:")).sort()).toEqual(["report", "status"])
    expect(manifest.methods.status?.description).not.toBe(manifest.methods["mcp:status"]?.description)
    expect(manifest.methods.status?.description).toContain("state")
    expect(manifest.methods["mcp:status"]?.description).toContain("relay state")

    expect(live.tools.map((tool) => tool.name).sort()).toEqual(BROWSE_TOOL_SPECS.map((spec) => spec.name).sort())
    const expectedKeys = BROWSE_TOOL_SPECS.filter((spec) => spec.mutates).map((spec) => `mcp:${spec.name}`).sort()
    expect(Object.keys(BROWSE_EXPECTED_EFFECTS).sort()).toEqual(expectedKeys)
    expect(BROWSE_TOOL_SPECS.filter((spec) => !spec.mutates).map((spec) => spec.name)).toEqual(["status", "snapshot", "wait_for", "console"])
    expect(BROWSE_EXPECTED_EFFECTS).not.toHaveProperty("status")
    expect(BROWSE_EXPECTED_EFFECTS).not.toHaveProperty("report")
    expect(BROWSE_EXPECTED_EFFECTS).not.toHaveProperty("mcp:status")
    for (const spec of BROWSE_TOOL_SPECS) {
      const expected = BROWSE_EXPECTED_EFFECTS[`mcp:${spec.name}`]
      if (spec.mutates) {
        expect(expected, spec.name).toBeDefined()
        expect(expected?.operation).toBe(`browse.${spec.name}`)
        expect(expected?.account).toBe("default")
        expect(expected?.target).not.toBe("")
        expect(canonicalJson(applyExpectedTransition(BROWSE_INITIAL_STATE, expected!))).not.toBe(canonicalJson(BROWSE_INITIAL_STATE))
      } else {
        expect(expected, spec.name).toBeUndefined()
      }
      expect(BROWSE_FIXTURE_RESPONSES[spec.name], spec.name).toBeDefined()
    }
    expect(BROWSE_FIXTURE_MCP_TOOLS).toHaveLength(26)
    for (const tool of BROWSE_FIXTURE_MCP_TOOLS) {
      const spec = BROWSE_TOOL_SPECS.find((entry) => entry.name === tool.name)!
      expect(tool.mutating === true, tool.name).toBe(spec.class !== "read")
      expect(tool.arguments, tool.name).toEqual(spec.arguments)
    }
  })

  test("keeps the immutable reference deeply frozen and the fixture trusted with the exact reference fields", () => {
    assertDeepFrozen(BROWSE_FIXTURE_REFERENCE)
    assertDeepFrozen(BROWSE_FIXTURE_TOOL_ARGUMENTS)
    assertDeepFrozen(BROWSE_FIXTURE_RESPONSES)
    assertDeepFrozen(BROWSE_FIXTURE_MCP_TOOLS)
    expect(() => {
      ;(BROWSE_FIXTURE_TOOL_ARGUMENTS.click as Record<string, unknown>).ref = "e9"
    }).toThrow()
    expect(() => {
      ;(BROWSE_EXPECTED_EFFECTS["mcp:click"] as unknown as { target: string }).target = "wrong"
    }).toThrow()

    expect(isTrustedSyntheticFixture(browseSyntheticFixture)).toBe(true)
    expect(browseSyntheticFixture.plugin).toBe(BROWSE_PLUGIN_NAME)
    expect(browseSyntheticFixture.accounts).toEqual([])
    expect(browseSyntheticFixture.inputs).toEqual(BROWSE_FIXTURE_INPUTS)
    expect(browseSyntheticFixture.state).toEqual(BROWSE_INITIAL_STATE)
    expect(browseSyntheticFixture.expectedEffects).toEqual(BROWSE_EXPECTED_EFFECTS)
    expect(browseSyntheticFixture.state).not.toBe(BROWSE_INITIAL_STATE)
  })

  test("captures and validates the reference before a supplied factory, and catches wrong factory answers", () => {
    let captured: SyntheticProviderFixtureSpec | undefined
    let calls = 0
    const custom = createFixture((spec) => {
      calls += 1
      expect(captured, "supplied factory runs only after the reference check").toBeUndefined()
      captured = spec
      expect(spec.plugin).toBe(BROWSE_PLUGIN_NAME)
      expect(spec.accounts ?? []).toEqual([])
      expect(canonicalJson(spec.state ?? {})).toBe(canonicalJson(BROWSE_INITIAL_STATE))
      expect(spec.inputs ?? {}).toEqual(BROWSE_FIXTURE_INPUTS)
      expect(spec.expectedEffects ?? {}).toEqual(BROWSE_EXPECTED_EFFECTS)
      expect(spec.mcp?.tools ?? []).toEqual(BROWSE_FIXTURE_MCP_TOOLS)
      expect(spec.mcp?.call).toBe(callBrowseMcp)
      expect(spec.answerAsk).toBe(browseAnswerAsk)
      expect("options" in spec).toBe(false)
      expect("mcpStatus" in spec).toBe(false)
      expect(spec.fetch).toBeUndefined()
      expect(spec.uncertain).toBeUndefined()
      return syntheticProviderFixture(spec)
    })
    expect(calls).toBe(1)
    expect(isTrustedSyntheticFixture(custom)).toBe(true)
    expect(custom.state).not.toBe(browseSyntheticFixture.state)
    expect(custom.inputs).toEqual(browseSyntheticFixture.inputs)
    expect(custom.expectedEffects).toEqual(browseSyntheticFixture.expectedEffects)

    const copySpec = (spec: SyntheticProviderFixtureSpec): SyntheticProviderFixtureSpec => ({
      ...spec,
      accounts: spec.accounts === undefined ? undefined : clone(spec.accounts),
      state: clone(spec.state ?? {}),
      inputs: clone(spec.inputs ?? {}),
      expectedEffects: clone(spec.expectedEffects ?? {}),
      answerAsk: spec.answerAsk,
      ...(spec.mcp === undefined
        ? {}
        : { mcp: { ...spec.mcp, tools: clone(spec.mcp.tools), call: spec.mcp.call } }),
    })
    const original = copySpec(captured!)
    expect(() =>
      createFixture((spec) => {
        ;(spec.state as Record<string, unknown>).tampered = true
        return syntheticProviderFixture(spec)
      }),
    ).toThrow(/immutable reference/)
    expect(() =>
      createFixture((spec) => syntheticProviderFixture({ ...spec, plugin: "other" })),
    ).toThrow(/immutable reference/)
    expect(() =>
      createFixture((spec) => ({ ...spec }) as never),
    ).toThrow(/immutable reference/)
    expect(captured).toEqual(original)
  })

  test("keeps newer-kit options and controlled mcpStatus opt-in and refuses authority options", () => {
    let controlledSpec: Record<string, unknown> | undefined
    const controls: BrowseFixtureControls = {
      options: { maxTabs: 2, nested: { mode: "fixture" } },
      mcpStatus: { browse: { status: "needs_auth", error: "Synthetic sign-in required." } },
    }
    const controlled = createFixture(
      (spec) => {
        controlledSpec = spec as unknown as Record<string, unknown>
        return syntheticProviderFixture(spec)
      },
      controls,
    )
    expect(isTrustedSyntheticFixture(controlled)).toBe(true)
    expect(controlledSpec?.options).toEqual({ maxTabs: 2, nested: { mode: "fixture" } })
    expect(controlledSpec?.mcpStatus).toEqual({ browse: { status: "needs_auth", error: "Synthetic sign-in required." } })
    expect(controlled.state).toEqual(BROWSE_INITIAL_STATE)
    expect(controlled.expectedEffects).toEqual(BROWSE_EXPECTED_EFFECTS)
    expect(() => createFixture({ options: { access: "all" } })).toThrow(/reserved/i)
    expect(() => createFixture({ options: { path: "/tmp/browse" } })).toThrow(/reserved/i)
    expect(() => createFixture({ options: { browser: "device" } })).toThrow(/reserved/i)
    expect(() => createFixture({ options: { nested: { accounts: {} } } })).toThrow(/reserved/i)
    expect(() => createFixture({ mcpStatus: { browse: { status: "failed" } as never } })).toThrow(/error is required/i)
    expect(() => createFixture({ mcpStatus: { browse: { status: "connected", error: "No." } as never } })).toThrow(/only status/i)
  })

  test("exercises a separately loaded public fixture module with the same immutable reference", async () => {
    const separateSpecifier = "../conformance/synthetic-fixture.ts?separate-instance=1"
    const second = (await import(/* @vite-ignore */ separateSpecifier)) as typeof import("../conformance/synthetic-fixture.js")
    expect(second.callBrowseMcp).not.toBe(callBrowseMcp)
    expect(second.browseAnswerAsk).not.toBe(browseAnswerAsk)
    expect(isTrustedSyntheticFixture(second.browseSyntheticFixture)).toBe(true)
    expect(second.browseSyntheticFixture.plugin).toBe(BROWSE_PLUGIN_NAME)
    expect(second.browseSyntheticFixture.state).toEqual(BROWSE_INITIAL_STATE)
    expect(second.browseSyntheticFixture.inputs).toEqual(BROWSE_FIXTURE_INPUTS)
    expect(second.browseSyntheticFixture.expectedEffects).toEqual(BROWSE_EXPECTED_EFFECTS)

    let secondSpec: SyntheticProviderFixtureSpec | undefined
    const secondCustom = second.createFixture((spec) => {
      secondSpec = spec
      expect(spec.mcp?.call).toBe(second.callBrowseMcp)
      expect(spec.mcp?.call).not.toBe(callBrowseMcp)
      expect(spec.answerAsk).toBe(second.browseAnswerAsk)
      expect(canonicalJson(spec.state ?? {})).toBe(canonicalJson(BROWSE_INITIAL_STATE))
      return syntheticProviderFixture(spec)
    })
    expect(secondSpec).toBeDefined()
    expect(isTrustedSyntheticFixture(secondCustom)).toBe(true)
    expect(secondCustom.expectedEffects).toEqual(BROWSE_EXPECTED_EFFECTS)
  })

  test("drives every tool on a fresh state with exact response, complete state, sibling isolation and boundary trace", async () => {
    for (const spec of BROWSE_TOOL_SPECS) {
      const state = createBrowseFixtureState()
      const before = clone(state)
      const args = clone(spec.arguments) as Record<string, unknown>
      const originalArgs = clone(args)
      const effects: SyntheticEffectInput[] = []
      const boundary: BrowseMcpObservation[] = []
      const observations: BrowseMcpObservation[] = []
      const context: SyntheticProviderContext = {
        state: state as unknown as Record<string, unknown>,
        credentials: {},
        recordEffect(input) {
          effects.push(structuredClone(input))
        },
      }
      const result = await callBrowseMcp(
        { server: BROWSE_PLUGIN_NAME, tool: spec.name, arguments: args },
        context,
        (observation) => {
          boundary.push(structuredClone(observation))
          observations.push(observation)
        },
      )
      expect(args, `${spec.name} preserves caller arguments`).toEqual(originalArgs)
      expect(boundary, `${spec.name} boundary trace`).toHaveLength(1)
      expect(boundary[0], `${spec.name} boundary request before validation`).toEqual({
        server: BROWSE_PLUGIN_NAME,
        tool: spec.name,
        arguments: originalArgs,
        ok: false,
      })
      expect(observations[0]?.ok, `${spec.name} final attempt ok`).toBe(true)
      expect(result, `${spec.name} exact response`).toEqual(BROWSE_FIXTURE_RESPONSES[spec.name])
      const expected = BROWSE_EXPECTED_EFFECTS[`mcp:${spec.name}`]
      if (spec.mutates) {
        expect(effects, `${spec.name} one effect`).toEqual([
          {
            operation: expected?.operation,
            account: expected?.account,
            target: expected?.target,
            detail: { tool: spec.name },
          },
        ])
        expect(effectProblems(effects, before, state, expected), `${spec.name} complete state and effect`).toEqual([])
        expect(state, `${spec.name} independently applied transition`).toEqual(applyExpectedTransition(before, expected))
        expect(state.browser.tabs["tab-2"], `${spec.name} sibling tab unchanged`).toEqual(before.browser.tabs["tab-2"])
        expect(state.browser.browsers, `${spec.name} sibling browser unchanged`).toEqual(before.browser.browsers)
      } else {
        expect(expected, `${spec.name} has no expected effect`).toBeUndefined()
        expect(effects, `${spec.name} read records no effect`).toEqual([])
        expect(state, `${spec.name} read leaves complete state unchanged`).toEqual(before)
      }
    }
  })

  test("preserves explicit nulls and additional valid arguments that leave state unchanged", async () => {
    const evalAttempt = await attempt("eval", { tab: 1, expression: "1", arg: null })
    expect(evalAttempt.ok).toBe(true)
    expect(evalAttempt.boundary[0]?.arguments).toEqual({ tab: 1, expression: "1", arg: null })
    expect(Object.hasOwn(evalAttempt.boundary[0]?.arguments as object, "arg")).toBe(true)
    expect((evalAttempt.state.browser.tabs["tab-1"]?.evalResult as { arg: unknown })?.arg).toBeNull()
    expect(evalAttempt.result).toEqual(BROWSE_FIXTURE_RESPONSES.eval)

    const webmcpAttempt = await attempt("webmcp", {
      action: "call",
      name: "synthetic_tool",
      input: { value: "synthetic", optional: null },
      tab: 1,
    })
    expect(webmcpAttempt.ok).toBe(true)
    expect(webmcpAttempt.boundary[0]?.arguments).toEqual({
      action: "call",
      name: "synthetic_tool",
      input: { value: "synthetic", optional: null },
      tab: 1,
    })
    expect((webmcpAttempt.state.browser.tabs["tab-1"]?.webmcpCalls["call-1"]?.input as { optional: unknown } | undefined)?.optional).toBeNull()

    const base = await attempt("click", { tab: 1, ref: "e1" })
    const extra = await attempt("click", { tab: 1, ref: "e1", force: false, timeout: 250 })
    expect(base.ok).toBe(true)
    expect(extra.ok).toBe(true)
    expect(extra.result).toEqual(BROWSE_FIXTURE_RESPONSES.click)
    expect(extra.boundary[0]?.arguments).toEqual({ tab: 1, ref: "e1", force: false, timeout: 250 })
    expect(extra.state).toEqual(base.state)
    expect(extra.effects).toEqual(base.effects)
    expect(Object.keys((extra.state.browser.tabs["tab-1"]?.clicked ?? {}) as Record<string, unknown>).sort()).toEqual(["button", "clickCount", "ref"])
  })

  test("rejects unknown, foreign, malformed and stale calls, recording every attempt and applying nothing", async () => {
    const cases: readonly {
      readonly label: string
      readonly tool: string
      readonly args: Record<string, unknown>
      readonly options?: {
        readonly state?: BrowseFixtureState
        readonly server?: string
        readonly account?: string | undefined
        readonly contextAccount?: string | undefined
      }
      readonly pattern: RegExp
    }[] = [
      { label: "unknown tool", tool: "missing_tool", args: {}, pattern: /has no tool/i },
      { label: "foreign server", tool: "click", args: { tab: 1, ref: "e1" }, options: { server: "browse-other" }, pattern: /foreign server/i },
      { label: "unknown alias", tool: "click", args: { tab: 1, ref: "e1" }, options: { account: "work" }, pattern: /no accounts/i },
      { label: "active alias", tool: "click", args: { tab: 1, ref: "e1" }, options: { contextAccount: "personal" }, pattern: /no accounts/i },
      { label: "unknown extra argument", tool: "click", args: { tab: 1, ref: "e1", __extra: "sentinel" }, pattern: /not allowed/i },
      { label: "wrong ref type", tool: "click", args: { tab: 1, ref: 7 }, pattern: /expected string/i },
      { label: "explicit null ref", tool: "click", args: { tab: 1, ref: null }, pattern: /expected string/i },
      { label: "missing required message", tool: "handoff", args: { tab: 1 }, pattern: /message.*missing/i },
      { label: "wrong enum", tool: "settings", args: { set: { humanInput: "maybe" } }, pattern: /not one of/i },
      { label: "nested extra argument", tool: "fill", args: { tab: 1, fields: [{ ref: "e1", value: "x", unexpected: true }] }, pattern: /not allowed/i },
      { label: "stale tab handle", tool: "click", args: { tab: 99, ref: "e1" }, pattern: /stale tab handle/i },
      { label: "stale ref handle", tool: "click", args: { tab: 1, ref: "e-stale" }, pattern: /stale/i },
      { label: "read-only sibling tab", tool: "click", args: { tab: 2, ref: "e9" }, pattern: /read-only/i },
    ]
    for (const entry of cases) {
      const state = entry.options?.state ?? createBrowseFixtureState()
      const before = clone(state)
      const originalArgs = clone(entry.args)
      const result = await attempt(entry.tool, entry.args, { ...entry.options, state })
      expect(result.ok, entry.label).toBe(false)
      expect(result.error, entry.label).toMatch(entry.pattern)
      expect(result.boundary, `${entry.label} recorded at boundary before validation`).toHaveLength(1)
      expect(result.boundary[0]?.server).toBe(entry.options?.server ?? BROWSE_PLUGIN_NAME)
      expect(result.boundary[0]?.tool).toBe(entry.tool)
      expect(result.boundary[0]?.arguments).toEqual(originalArgs)
      if (Object.hasOwn(entry.options ?? {}, "account")) expect(result.boundary[0]?.account).toBe(entry.options?.account)
      expect(result.observations[0]?.ok, entry.label).toBe(false)
      expect(result.observations[0]?.error, entry.label).toMatch(entry.pattern)
      expect(result.effects, `${entry.label} no effect`).toEqual([])
      expect(result.state, `${entry.label} complete state unchanged`).toEqual(before)
      expect(entry.args, `${entry.label} caller arguments unchanged`).toEqual(originalArgs)
    }
    expect(validateBrowseArguments("click", { tab: 1, ref: "e1", extra: true })).not.toEqual([])
    expect(validateBrowseArguments("unknown", {})).not.toEqual([])
  })

  test("preserves ordered refused-success-refused attempts, and changes nothing after an applied write", async () => {
    const state = createBrowseFixtureState()
    const before = clone(state)
    const effects: SyntheticEffectInput[] = []
    const boundary: BrowseMcpObservation[] = []
    const observations: BrowseMcpObservation[] = []
    const context: SyntheticProviderContext = {
      state: state as unknown as Record<string, unknown>,
      credentials: {},
      recordEffect(input) {
        effects.push(structuredClone(input))
      },
    }
    const observe = (observation: BrowseMcpObservation) => {
      boundary.push(structuredClone(observation))
      observations.push(observation)
    }
    const refusedBefore = await callBrowseMcp(
      { server: BROWSE_PLUGIN_NAME, tool: "click", arguments: { tab: 1, ref: "e1", extra: true } },
      context,
      observe,
    ).catch((error: unknown) => error)
    expect(refusedBefore).toBeInstanceOf(Error)
    expect(state).toEqual(before)
    expect(effects).toEqual([])

    const applied = await callBrowseMcp({ server: BROWSE_PLUGIN_NAME, tool: "click", arguments: { tab: 1, ref: "e1" } }, context, observe)
    expect(applied).toEqual(BROWSE_FIXTURE_RESPONSES.click)
    expect(effects).toHaveLength(1)
    const afterWrite = clone(state)

    const refusedAfter = await callBrowseMcp(
      { server: BROWSE_PLUGIN_NAME, tool: "click", arguments: { tab: 1, ref: "e-stale" } },
      context,
      observe,
    ).catch((error: unknown) => error)
    expect(refusedAfter).toBeInstanceOf(Error)
    expect(state, "refused attempt after write leaves complete state unchanged").toEqual(afterWrite)
    expect(effects, "refused attempt after write records no second effect").toHaveLength(1)

    expect(boundary.map((entry) => entry.arguments)).toEqual([
      { tab: 1, ref: "e1", extra: true },
      { tab: 1, ref: "e1" },
      { tab: 1, ref: "e-stale" },
    ])
    expect(boundary.map((entry) => entry.ok)).toEqual([false, false, false])
    expect(
      observations.map((entry) => ({
        server: entry.server,
        tool: entry.tool,
        arguments: entry.arguments,
        ok: entry.ok,
        ...(entry.error === undefined ? {} : { error: entry.error }),
      })),
    ).toEqual([
      {
        server: "browse",
        tool: "click",
        arguments: { tab: 1, ref: "e1", extra: true },
        ok: false,
        error: "UNAVAILABLE: invalid click fixture request: $.extra: not allowed",
      },
      { server: "browse", tool: "click", arguments: { tab: 1, ref: "e1" }, ok: true },
      {
        server: "browse",
        tool: "click",
        arguments: { tab: 1, ref: "e-stale" },
        ok: false,
        error: "UNAVAILABLE: ref e-stale is stale in synthetic fixture-tab-one. Next step: open or snapshot the synthetic tab again.",
      },
    ])
  })

  test("derives effects independently of the expected table and catches wrong results or state", async () => {
    const state = createBrowseFixtureState()
    const before = clone(state)
    const forgedBase = clone(BROWSE_EXPECTED_EFFECTS["mcp:click"]!)
    const forged = { ...forgedBase, target: "wrong-target", operation: "browse.wrong" }
    const result = await attempt("click", { tab: 1, ref: "e1" }, { state })
    expect(result.ok).toBe(true)
    expect(result.result).toEqual(BROWSE_FIXTURE_RESPONSES.click)
    expect(result.effects).toEqual([
      { operation: "browse.click", account: "default", target: "tab-1", detail: { tool: "click" } },
    ])
    const problems = effectProblems(result.effects, before, state, forged)
    expect(problems.join(" ")).toMatch(/operation/)
    expect(problems.join(" ")).toMatch(/target/)
    const expected = BROWSE_EXPECTED_EFFECTS["mcp:click"]!
    expect(effectProblems(result.effects, before, state, expected)).toEqual([])
    const effect = result.effects[0]!
    expect(effectProblems([effect, effect], before, state, expected).join(" ")).toContain("not exactly one")
    expect(effectProblems([], before, state, expected).join(" ")).toContain("not exactly one")
    expect(effectProblems([{ ...effect, account: "work" }], before, state, expected).join(" ")).toContain("account")
    const wrongState = clone(state)
    ;(wrongState.browser.tabs["tab-2"] as unknown as { typed: string }).typed = "tampered"
    expect(effectProblems(result.effects, before, wrongState, expected).join(" ")).toContain("outside")
    const wrongTarget = clone(state)
    ;(wrongTarget.browser.tabs["tab-1"] as unknown as { clicked: unknown }).clicked = null
    expect(effectProblems(result.effects, before, wrongTarget, expected).join(" ")).not.toEqual([])
    expect(effectProblems(result.effects, before, state, undefined).join(" ")).toContain("no expected effect")
    // Negative response control: a tampered result differs from the independent reference.
    expect(sameJson({ ...(result.result as Record<string, unknown>), clicked: "wrong" }, BROWSE_FIXTURE_RESPONSES.click)).toBe(false)
  })

  test("handles disconnected status and controls, and answers deterministic permission asks", async () => {
    const disconnected = createBrowseFixtureState({ connected: false, pairingState: "not-seen", nextStep: "No synthetic browser is connected." })
    const before = clone(disconnected)
    const status = await attempt("status", {}, { state: disconnected })
    expect(status.ok).toBe(true)
    expect(status.result).toEqual(BROWSE_DISCONNECTED_STATUS_RESPONSE)
    expect(status.effects).toEqual([])
    expect(status.state).toEqual(before)
    const refused = await attempt("click", { tab: 1, ref: "e1" }, { state: disconnected })
    expect(refused.ok).toBe(false)
    expect(refused.error).toMatch(/disconnected/i)
    expect(refused.boundary).toHaveLength(1)
    expect(refused.effects).toEqual([])
    expect(refused.state).toEqual(before)

    expect(browseAnswerAsk({ action: "browse.click", resources: ["*"], probe: "refusal" })).toBe("deny")
    for (const probe of ["normal", "approval", "repeat", "uncertain"] as const) {
      expect(browseAnswerAsk({ action: "browse.click", resources: ["*"], probe })).toBe("approve")
    }
    // Deep-freeze helper also protects plain references handed to callers.
    const frozen = deepFreeze({ nested: { list: [1, 2] } })
    expect(() => {
      ;(frozen.nested.list as number[]).push(3)
    }).toThrow()
    const spec: BrowseToolSpec | undefined = BROWSE_TOOL_SPECS.find((entry) => entry.name === "click")
    expect(spec?.mutates).toBe(true)
  })
})
