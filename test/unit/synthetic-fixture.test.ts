// The programmatic Browse synthetic fixture: independent classification, immutable reference, injected public factory,
// full ordered boundary requests, exact responses, complete state, effects and attempted mutations including refused
// extras, stale handles, read-only and disconnected controls, with no real browser, account or network.
import { appendFileSync, cpSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { afterAll, describe, expect, test } from "vitest"
import { isTrustedSyntheticFixture, syntheticProviderFixture } from "@we-the-rebel-alliance/plugin-contract/conformance"
import type {
  SyntheticEffectInput,
  SyntheticMcpCall,
  SyntheticProviderContext,
  SyntheticProviderFixture,
  SyntheticProviderFixtureSpec,
} from "@we-the-rebel-alliance/plugin-contract/conformance"
import { manifest } from "../../src/manifest.js"
import { classifyBrowseMcpCall } from "../../src/provider/computer.js"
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

const scratch = mkdtempSync(join(tmpdir(), "browse-fixture-contract-"))
afterAll(() => rmSync(scratch, { recursive: true, force: true }))

interface ObservedFixture {
  readonly serialized: {
    readonly plugin: string
    readonly accounts: readonly unknown[]
    readonly state: Readonly<Record<string, unknown>>
    readonly inputs: Readonly<Record<string, Readonly<Record<string, unknown>>>>
    readonly expectedEffects: Readonly<Record<string, unknown>>
    readonly mcpTools: readonly unknown[]
    readonly hasFetch: boolean
    readonly hasAnswerAsk: boolean
    readonly hasMcp: boolean
    readonly hasMcpCall: boolean
    readonly uncertain?: unknown
  }
  readonly adapters: {
    readonly fetch?: unknown
    readonly answerAsk?: (ask: { readonly action: string; readonly resources: readonly string[]; readonly probe: string }) => string | Promise<string>
    readonly mcpCall?: (call: SyntheticMcpCall, context: SyntheticProviderContext) => unknown | Promise<unknown>
  }
}

interface SeparateContract {
  readonly syntheticProviderFixture: (spec: SyntheticProviderFixtureSpec) => SyntheticProviderFixture
  readonly isTrustedSyntheticFixture: (value: unknown) => boolean
  readonly observeRealFixture?: (fixture: unknown) => ObservedFixture
  readonly syntheticFixtureSpec?: (fixture: unknown) => SyntheticProviderFixtureSpec | undefined
}

/** Copy the exact public kit into an isolated directory; optionally add test-only observers to its own chunk. */
async function loadSeparateContract(name: string, instrument: boolean): Promise<SeparateContract> {
  const resolved = fileURLToPath(import.meta.resolve("@we-the-rebel-alliance/plugin-contract/conformance"))
  const sourcePackage = dirname(dirname(resolved))
  const directory = join(scratch, name)
  cpSync(sourcePackage, directory, { recursive: true })
  const chunks = join(directory, "dist", "chunks")
  const entries = readdirSync(chunks)
    .filter((file) => file.endsWith(".js"))
    .map((file) => join(chunks, file))
    .filter((file) => readFileSync(file, "utf8").includes("function serializeSyntheticFixture("))
  expect(entries).toHaveLength(1)
  if (entries.length !== 1) throw new Error("the pinned contract exposes one synthetic fixture chunk")
  if (instrument) {
    appendFileSync(entries[0]!, "\nexport { serializeSyntheticFixture as observeRealFixture, syntheticFixtureSpec as observeFixtureSpec };\n")
  }
  const mod = (await import(pathToFileURL(join(directory, "dist", "conformance.js")).href)) as SeparateContract
  expect(mod.syntheticProviderFixture).not.toBe(syntheticProviderFixture)
  if (!instrument) return mod
  const observer = (await import(pathToFileURL(entries[0]!).href)) as {
    readonly observeRealFixture: NonNullable<SeparateContract["observeRealFixture"]>
    readonly observeFixtureSpec: NonNullable<SeparateContract["syntheticFixtureSpec"]>
  }
  return { ...mod, observeRealFixture: observer.observeRealFixture, syntheticFixtureSpec: observer.observeFixtureSpec }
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

function deepFrozen(value: unknown, seen = new WeakSet<object>()): boolean {
  if (value === null || (typeof value !== "object" && typeof value !== "function")) return true
  const objectValue = value as object
  if (seen.has(objectValue)) return true
  seen.add(objectValue)
  if (!Object.isFrozen(objectValue)) return false
  if (typeof value === "function") return true
  return Reflect.ownKeys(objectValue).every((key) => {
    if (Array.isArray(objectValue) && key === "length") return true
    const descriptor = Object.getOwnPropertyDescriptor(objectValue, key)
    if (
      descriptor === undefined ||
      !("value" in descriptor) ||
      descriptor.enumerable !== true ||
      descriptor.writable !== false ||
      descriptor.configurable !== false
    ) {
      return false
    }
    return deepFrozen(descriptor.value, seen)
  })
}

function assertOwnDataFields(value: Record<string, unknown>, keys: readonly string[]): void {
  expect(Object.isFrozen(value)).toBe(true)
  expect(Reflect.ownKeys(value).sort()).toEqual([...keys].sort())
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    expect(descriptor, key).toMatchObject({ enumerable: true, writable: false, configurable: false })
    expect(descriptor !== undefined && "value" in descriptor, key).toBe(true)
  }
}

function clone<T>(value: T): T {
  return structuredClone(value)
}

function publicReference() {
  return {
    kind: "synthetic-provider-fixture" as const,
    plugin: BROWSE_PLUGIN_NAME,
    accounts: [] as readonly unknown[],
    state: clone(BROWSE_INITIAL_STATE),
    inputs: clone(BROWSE_FIXTURE_INPUTS),
    expectedEffects: clone(BROWSE_EXPECTED_EFFECTS),
  }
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
    const formRefs = BROWSE_INITIAL_STATE.browser.tabs["tab-1"]!.refs
    expect(formRefs.e1?.role).toBe("button")
    expect(formRefs.e2).toEqual({ role: "textbox", name: "Name" })
    expect(formRefs.e3).toEqual({ role: "combobox", name: "Choice" })
    expect(BROWSE_FIXTURE_TOOL_ARGUMENTS.fill?.ref).toBe("e2")
    expect(BROWSE_FIXTURE_TOOL_ARGUMENTS.select?.ref).toBe("e3")
    expect(BROWSE_FIXTURE_TOOL_ARGUMENTS.fill?.ref).not.toBe(BROWSE_FIXTURE_TOOL_ARGUMENTS.select?.ref)
    expect(Object.keys(manifest.methods).filter((method) => !method.startsWith("mcp:")).sort()).toEqual(["report", "status"])
    expect(manifest.methods.status?.description).not.toBe(manifest.methods["mcp:status"]?.description)
    expect(manifest.methods.status?.description).toContain("state")
    expect(manifest.methods["mcp:status"]?.description).toContain("relay state")

    expect(live.tools.map((tool) => tool.name).sort()).toEqual(BROWSE_TOOL_SPECS.map((spec) => spec.name).sort())
    const mutatingSpecs = BROWSE_TOOL_SPECS.filter((spec) => spec.mutates)
    expect(mutatingSpecs).toHaveLength(22)
    const expectedKeys = mutatingSpecs.map((spec) => `mcp:${spec.name}`).sort()
    expect(Object.keys(BROWSE_EXPECTED_EFFECTS).sort()).toEqual(expectedKeys)
    expect(BROWSE_TOOL_SPECS.filter((spec) => !spec.mutates).map((spec) => spec.name)).toEqual(["status", "snapshot", "wait_for", "console"])
    expect(BROWSE_EXPECTED_EFFECTS).not.toHaveProperty("status")
    expect(BROWSE_EXPECTED_EFFECTS).not.toHaveProperty("report")
    expect(BROWSE_EXPECTED_EFFECTS).not.toHaveProperty("mcp:status")
    for (const name of ["tabs", "screenshot", "recording"] as const) {
      const spec = BROWSE_TOOL_SPECS.find((entry) => entry.name === name)!
      expect(manifest.methods[`mcp:${name}`]?.class, name).toBe("read")
      expect(spec.class, name).toBe("read")
      expect(spec.mutates, name).toBe(true)
      const classified = classifyBrowseMcpCall(spec.name, spec.arguments)
      const dynamicClass = typeof classified === "string" ? classified : classified?.class
      expect(dynamicClass, `${name} runtime classification`).toBeDefined()
      expect(dynamicClass, `${name} runtime classification`).not.toBe("read")
    }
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
    expect(BROWSE_FIXTURE_MCP_TOOLS.filter((tool) => tool.mutating === true)).toHaveLength(22)
    for (const tool of BROWSE_FIXTURE_MCP_TOOLS) {
      const spec = BROWSE_TOOL_SPECS.find((entry) => entry.name === tool.name)!
      expect(tool.mutating === true, tool.name).toBe(spec.mutates)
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

    expect(BROWSE_FIXTURE_MCP_TOOLS.filter((tool) => tool.mutating === true)).toHaveLength(22)
    expect(isTrustedSyntheticFixture(browseSyntheticFixture)).toBe(true)
    expect(browseSyntheticFixture.plugin).toBe(BROWSE_PLUGIN_NAME)
    expect(browseSyntheticFixture.accounts).toEqual([])
    expect(browseSyntheticFixture.inputs).toEqual(BROWSE_FIXTURE_INPUTS)
    expect(browseSyntheticFixture.state).toEqual(BROWSE_INITIAL_STATE)
    expect(browseSyntheticFixture.expectedEffects).toEqual(BROWSE_EXPECTED_EFFECTS)
    expect(browseSyntheticFixture.state).not.toBe(BROWSE_INITIAL_STATE)
    expect(deepFrozen(browseSyntheticFixture)).toBe(true)
    expect(Object.hasOwn(browseSyntheticFixture, "uncertain")).toBe(false)
    expect(Object.hasOwn(browseSyntheticFixture, "options")).toBe(false)
    expect(Object.hasOwn(browseSyntheticFixture, "mcpStatus")).toBe(false)
    assertOwnDataFields(
      browseSyntheticFixture as unknown as Record<string, unknown>,
      ["kind", "plugin", "accounts", "state", "inputs", "expectedEffects"],
    )
  })

  test("captures a frozen independent pre-factory expectation and validates exact public descriptors and fields", () => {
    const referenceSnapshot = canonicalJson(BROWSE_FIXTURE_REFERENCE)
    const referenceBefore = clone(publicReference())
    const capturedCalls: SyntheticProviderFixtureSpec[] = []
    let capturedArgCount = 0
    const custom = createFixture(((...args: unknown[]) => {
      capturedArgCount = args.length
      const spec = args[0] as SyntheticProviderFixtureSpec
      capturedCalls.push(spec)
      expect(deepFrozen(spec)).toBe(true)
      expect(spec.answerAsk).toBe(browseAnswerAsk)
      expect(spec.mcp?.call).toBe(callBrowseMcp)
      expect(Object.isFrozen(spec.answerAsk)).toBe(true)
      expect(Object.isFrozen(spec.mcp?.call)).toBe(true)
      expect(spec.fetch).toBeUndefined()
      expect(spec.uncertain).toBeUndefined()
      expect(Object.hasOwn(spec, "options")).toBe(false)
      expect(Object.hasOwn(spec, "mcpStatus")).toBe(false)
      expect(spec.plugin).toBe(referenceBefore.plugin)
      expect(spec.accounts ?? []).toEqual(referenceBefore.accounts)
      expect(canonicalJson(spec.state ?? {})).toBe(canonicalJson(referenceBefore.state))
      expect(spec.inputs ?? {}).toEqual(referenceBefore.inputs)
      expect(spec.expectedEffects ?? {}).toEqual(referenceBefore.expectedEffects)
      expect(spec.mcp?.tools ?? []).toEqual(BROWSE_FIXTURE_MCP_TOOLS)
      return syntheticProviderFixture(spec)
    }) as never)
    expect(capturedArgCount).toBe(1)
    expect(capturedCalls).toHaveLength(1)
    const spec = capturedCalls[0]!
    assertOwnDataFields(spec as unknown as Record<string, unknown>, ["plugin", "accounts", "state", "inputs", "expectedEffects", "answerAsk", "mcp"])
    expect(Object.keys(spec).sort()).toEqual(["accounts", "answerAsk", "expectedEffects", "inputs", "mcp", "plugin", "state"])
    expect(deepFrozen(spec.mcp)).toBe(true)
    expect(isTrustedSyntheticFixture(custom)).toBe(true)
    expect(deepFrozen(custom)).toBe(true)
    expect(custom.state).not.toBe(browseSyntheticFixture.state)
    expect(canonicalJson(custom.accounts)).toBe(canonicalJson(referenceBefore.accounts))
    expect(canonicalJson(custom.state)).toBe(canonicalJson(referenceBefore.state))
    expect(canonicalJson(custom.inputs)).toBe(canonicalJson(referenceBefore.inputs))
    expect(canonicalJson(custom.expectedEffects)).toBe(canonicalJson(referenceBefore.expectedEffects))
    assertOwnDataFields(custom as unknown as Record<string, unknown>, ["kind", "plugin", "accounts", "state", "inputs", "expectedEffects"])
    expect(spec.answerAsk).toBe(browseAnswerAsk)
    expect(spec.mcp?.call).toBe(callBrowseMcp)
    expect(spec.mcp?.tools).toEqual(BROWSE_FIXTURE_MCP_TOOLS)

    expect(() =>
      createFixture(((received: SyntheticProviderFixtureSpec) => {
        ;(received.state as Record<string, unknown>).tampered = true
        return syntheticProviderFixture(received)
      }) as never),
    ).toThrow()
    expect(canonicalJson(spec.state ?? {})).toBe(canonicalJson(referenceBefore.state))
    expect(spec.answerAsk).toBe(browseAnswerAsk)
    expect(spec.mcp?.call).toBe(callBrowseMcp)
    expect(spec.mcp?.tools).toEqual(BROWSE_FIXTURE_MCP_TOOLS)

    const frozenFactory = (mutate: (record: Record<string, unknown>) => void) =>
      ((received: SyntheticProviderFixtureSpec) => {
        expect(deepFrozen(received)).toBe(true)
        const record = clone(publicReference()) as unknown as Record<string, unknown>
        mutate(record)
        return deepFreeze(record) as unknown as SyntheticProviderFixture
      }) as never
    const faults: readonly { readonly label: string; readonly make: () => unknown; readonly pattern: RegExp }[] = [
      { label: "extra field", make: () => createFixture(frozenFactory((record) => { record.extra = {} })), pattern: /unexpected field extra/ },
      { label: "uncertain", make: () => createFixture(frozenFactory((record) => { record.uncertain = { method: "mcp:click" } })), pattern: /unexpected field uncertain/ },
      {
        label: "hidden uncertain",
        make: () => createFixture(frozenFactory((record) => { Object.defineProperty(record, "uncertain", { value: { method: "mcp:click" }, enumerable: false }) })),
        pattern: /unexpected field uncertain/,
      },
      { label: "unexpected options", make: () => createFixture(frozenFactory((record) => { record.options = { access: "all" } })), pattern: /options/ },
      { label: "unexpected mcpStatus", make: () => createFixture(frozenFactory((record) => { record.mcpStatus = { browse: { status: "connected" } } })), pattern: /mcpStatus/ },
      { label: "plugin", make: () => createFixture(frozenFactory((record) => { record.plugin = "other" })), pattern: /plugin/ },
      { label: "kind", make: () => createFixture(frozenFactory((record) => { record.kind = "other" })), pattern: /kind/ },
      { label: "accounts", make: () => createFixture(frozenFactory((record) => { record.accounts = [{ alias: "work" }] })), pattern: /accounts/ },
      { label: "state", make: () => createFixture(frozenFactory((record) => { record.state = { unexpected: true } })), pattern: /state/ },
      { label: "inputs", make: () => createFixture(frozenFactory((record) => { record.inputs = { extra: {} } })), pattern: /inputs/ },
      { label: "expectedEffects", make: () => createFixture(frozenFactory((record) => { record.expectedEffects = {} })), pattern: /expectedEffects/ },
      { label: "missing field", make: () => createFixture(frozenFactory((record) => { delete record.expectedEffects })), pattern: /missing field expectedEffects/ },
      {
        label: "hidden field",
        make: () => createFixture(frozenFactory((record) => { Object.defineProperty(record, "hidden", { value: true, enumerable: false }) })),
        pattern: /unexpected field hidden/,
      },
      {
        label: "symbol field",
        make: () => createFixture(frozenFactory((record) => { Object.defineProperty(record, Symbol("extra"), { value: true, enumerable: true }) })),
        pattern: /symbol field/,
      },
      {
        label: "accessor field",
        make: () =>
          createFixture(
            frozenFactory((record) => {
              Object.defineProperty(record, "plugin", { get: () => BROWSE_PLUGIN_NAME, enumerable: true, configurable: true })
            }),
          ),
        pattern: /data property/,
      },
      {
        label: "unfrozen result",
        make: () => createFixture((() => clone(publicReference())) as never),
        pattern: /not frozen/,
      },
      {
        label: "shallow result",
        make: () =>
          createFixture((() => {
            const record = { ...publicReference(), state: clone(BROWSE_INITIAL_STATE) } as unknown as SyntheticProviderFixture
            return Object.freeze(record)
          }) as never),
        pattern: /recursively frozen/,
      },
      {
        label: "frozen sparse accounts",
        make: () => createFixture(frozenFactory((record) => { record.accounts = Object.freeze(new Array(1)) as unknown[] })),
        pattern: /recursively frozen/,
      },
      {
        label: "frozen decorated accounts",
        make: () => createFixture(frozenFactory((record) => { record.accounts = Object.freeze(Object.assign([] as unknown[], { unexpected: true })) })),
        pattern: /recursively frozen/,
      },
      {
        label: "frozen hidden decorated accounts",
        make: () =>
          createFixture(
            frozenFactory((record) => {
              const accounts = [] as unknown[]
              Object.defineProperty(accounts, "hidden", { value: true, enumerable: false })
              record.accounts = Object.freeze(accounts)
            }),
          ),
        pattern: /recursively frozen/,
      },
      {
        label: "frozen nested sparse input array",
        make: () =>
          createFixture(
            frozenFactory((record) => {
              record.inputs = Object.freeze({ extra: Object.freeze(new Array(1)) }) as unknown as Record<string, Readonly<Record<string, unknown>>>
            }),
          ),
        pattern: /recursively frozen/,
      },
      ...([
        ["null", null],
        ["false", false],
        ["zero", 0],
        ["empty", ""],
        ["undefined", undefined],
      ] as const).map(([label, value]) => ({
        label: `falsy state ${label}`,
        make: () => createFixture(frozenFactory((record) => { record.state = value })),
        pattern: label === "undefined" ? /SYNTHETIC_FIXTURE_INVALID:.*recursively frozen/ : /^SYNTHETIC_FIXTURE_INVALID:.*\(state\)$/,
      })),
      { label: "old plain spread", make: () => createFixture(((received: SyntheticProviderFixtureSpec) => ({ ...received })) as never), pattern: /immutable pre-factory reference/ },
    ]
    for (const fault of faults) expect(fault.make, fault.label).toThrow(fault.pattern)

    const controls = { options: { maxTabs: 2 }, mcpStatus: { browse: { status: "connected" as const } } }
    expect(() => createFixture(frozenFactory((record) => { record.options = { maxTabs: 3 } }), controls)).toThrow(/options/)
    expect(() => createFixture(frozenFactory((record) => { record.mcpStatus = { browse: { status: "disabled" } } }), controls)).toThrow(/mcpStatus/)
    const defaultOptions = createFixture(frozenFactory((record) => { record.options = {}; record.mcpStatus = {} })) as unknown as Record<string, unknown>
    expect(defaultOptions.options).toEqual({})
    expect(defaultOptions.mcpStatus).toEqual({})
    expect(deepFrozen(defaultOptions)).toBe(true)
    expect(isTrustedSyntheticFixture(defaultOptions)).toBe(false)
    const matching = createFixture(
      frozenFactory((record) => { record.options = { maxTabs: 2 }; record.mcpStatus = { browse: { status: "connected" } } }),
      controls,
    ) as unknown as Record<string, unknown>
    expect(matching.options).toEqual({ maxTabs: 2 })
    expect(matching.mcpStatus).toEqual({ browse: { status: "connected" } })
    expect(isTrustedSyntheticFixture(matching)).toBe(false)
    expect(canonicalJson(BROWSE_FIXTURE_REFERENCE)).toBe(referenceSnapshot)
    expect(spec.answerAsk).toBe(browseAnswerAsk)
    expect(spec.mcp?.call).toBe(callBrowseMcp)
    expect(spec.mcp?.tools).toEqual(BROWSE_FIXTURE_MCP_TOOLS)
  })

  test("keeps newer-kit options and controlled mcpStatus opt-in and refuses authority options", () => {
    let controlledSpec: SyntheticProviderFixtureSpec | undefined
    const controlsInput = {
      options: { maxTabs: 2, nested: { mode: "fixture" } },
      mcpStatus: { browse: { status: "needs_auth" as const, error: "Synthetic sign-in required." } },
    }
    const controls: BrowseFixtureControls = controlsInput
    const controlled = createFixture((spec) => {
      controlledSpec = spec
      expect(deepFrozen(spec)).toBe(true)
      expect((spec as unknown as { readonly options?: unknown }).options).toEqual({ maxTabs: 2, nested: { mode: "fixture" } })
      expect((spec as unknown as { readonly mcpStatus?: unknown }).mcpStatus).toEqual({
        browse: { status: "needs_auth", error: "Synthetic sign-in required." },
      })
      return syntheticProviderFixture(spec)
    }, controls)
    expect(isTrustedSyntheticFixture(controlled)).toBe(true)
    expect(deepFrozen(controlled)).toBe(true)
    expect(Object.hasOwn(controlled, "options")).toBe(false)
    expect(Object.hasOwn(controlled, "mcpStatus")).toBe(false)
    controlsInput.options.nested.mode = "changed later"
    controlsInput.mcpStatus.browse.error = "changed later"
    expect((controlledSpec as unknown as { readonly options?: unknown }).options).toEqual({ maxTabs: 2, nested: { mode: "fixture" } })
    expect((controlledSpec as unknown as { readonly mcpStatus?: unknown }).mcpStatus).toEqual({
      browse: { status: "needs_auth", error: "Synthetic sign-in required." },
    })
    expect(controlled.state).toEqual(BROWSE_INITIAL_STATE)
    expect(controlled.expectedEffects).toEqual(BROWSE_EXPECTED_EFFECTS)

    const invalidControls: readonly { readonly label: string; readonly make: () => unknown }[] = [
      { label: "null controls", make: () => createFixture(null as never) },
      { label: "array controls", make: () => createFixture([] as never) },
      { label: "unknown control key", make: () => createFixture({ permission: { allow: "*" } } as never) },
      { label: "null options", make: () => createFixture({ options: null as never }) },
      { label: "array options", make: () => createFixture({ options: [] as never }) },
      { label: "access option", make: () => createFixture({ options: { access: "all" } }) },
      { label: "path option", make: () => createFixture({ options: { path: "/tmp/browse" } }) },
      { label: "browser option", make: () => createFixture({ options: { browser: "device" } }) },
      { label: "nested reserved option", make: () => createFixture({ options: { nested: { accounts: {} } } }) },
      { label: "constructor option", make: () => createFixture({ options: { constructor: "x" } }) },
      { label: "null mcpStatus", make: () => createFixture({ mcpStatus: null as never }) },
      { label: "array mcpStatus", make: () => createFixture({ mcpStatus: [] as never }) },
      { label: "invalid mcp status", make: () => createFixture({ mcpStatus: { browse: { status: "broken" } } as never }) },
      { label: "failed mcp status without error", make: () => createFixture({ mcpStatus: { browse: { status: "failed" } } as never }) },
      {
        label: "failed mcp status with extra field",
        make: () => createFixture({ mcpStatus: { browse: { status: "failed", error: "synthetic", extra: true } } as never }),
      },
      { label: "connected mcp status with extra field", make: () => createFixture({ mcpStatus: { browse: { status: "connected", error: "No." } } as never }) },
    ]
    for (const item of invalidControls) expect(item.make, item.label).toThrow(/SYNTHETIC_FIXTURE_INVALID/)
  })

  test("exercises a genuinely separate public factory graph and verifies hidden adapters and tool declarations", async () => {
    const referenceBefore = clone(BROWSE_FIXTURE_REFERENCE)
    const clean = await loadSeparateContract("clean", false)
    const observed = await loadSeparateContract("observed", true)
    let cleanFactoryCalls = 0
    let cleanArgCount = 0
    const separateFixture = createFixture(((...args: unknown[]) => {
      cleanFactoryCalls += 1
      cleanArgCount = args.length
      const spec = args[0] as SyntheticProviderFixtureSpec
      expect(deepFrozen(spec)).toBe(true)
      return clean.syntheticProviderFixture(spec)
    }) as never)
    expect(cleanFactoryCalls).toBe(1)
    expect(cleanArgCount).toBe(1)
    expect(clean.isTrustedSyntheticFixture(separateFixture)).toBe(true)
    expect(isTrustedSyntheticFixture(separateFixture)).toBe(false)
    expect(deepFrozen(separateFixture)).toBe(true)
    expect(canonicalJson(separateFixture.accounts)).toBe(canonicalJson(referenceBefore.accounts))
    expect(canonicalJson(separateFixture.state)).toBe(canonicalJson(referenceBefore.state))
    expect(canonicalJson(separateFixture.inputs)).toBe(canonicalJson(referenceBefore.inputs))
    expect(canonicalJson(separateFixture.expectedEffects)).toBe(canonicalJson(referenceBefore.expectedEffects))

    const observedFixture = createFixture(observed.syntheticProviderFixture)
    expect(observed.isTrustedSyntheticFixture(observedFixture)).toBe(true)
    expect(isTrustedSyntheticFixture(observedFixture)).toBe(false)
    const hiddenSpec = observed.syntheticFixtureSpec?.(observedFixture)
    const observedSerialized = observed.observeRealFixture?.(observedFixture)
    expect(hiddenSpec).toBeDefined()
    expect(observedSerialized).toBeDefined()
    if (hiddenSpec === undefined || observedSerialized === undefined) throw new Error("the instrumented kit did not expose hidden fixture data")
    expect(hiddenSpec.answerAsk).toBe(browseAnswerAsk)
    expect(hiddenSpec.mcp?.call).toBe(callBrowseMcp)
    expect(hiddenSpec.mcp?.tools).toEqual(BROWSE_FIXTURE_MCP_TOOLS)
    expect(hiddenSpec.fetch).toBeUndefined()
    expect(hiddenSpec.uncertain).toBeUndefined()
    expect(observedSerialized.adapters.answerAsk).toBe(browseAnswerAsk)
    expect(observedSerialized.adapters.mcpCall).toBe(callBrowseMcp)
    expect(observedSerialized.adapters.fetch).toBeUndefined()
    expect(observedSerialized.serialized).toMatchObject({
      plugin: BROWSE_PLUGIN_NAME,
      accounts: [],
      state: referenceBefore.state,
      inputs: referenceBefore.inputs,
      expectedEffects: referenceBefore.expectedEffects,
      mcpTools: BROWSE_FIXTURE_MCP_TOOLS,
      hasFetch: false,
      hasAnswerAsk: true,
      hasMcp: true,
      hasMcpCall: true,
    })
    expect(Object.hasOwn(observedSerialized.serialized, "uncertain")).toBe(false)
    expect(observedSerialized.serialized.mcpTools.filter((tool) => (tool as { mutating?: boolean }).mutating === true)).toHaveLength(22)

    const callbackState = createBrowseFixtureState()
    const callbackBefore = clone(callbackState)
    const callbackEffects: SyntheticEffectInput[] = []
    const callbackContext: SyntheticProviderContext = {
      state: callbackState as unknown as Record<string, unknown>,
      credentials: {},
      recordEffect(input) {
        callbackEffects.push(clone(input))
      },
    }
    const mcpCall = observedSerialized.adapters.mcpCall
    if (typeof mcpCall !== "function") throw new Error("the originating kit exposed no mcp callback")
    const callbackResult = await mcpCall(
      { server: BROWSE_PLUGIN_NAME, tool: "click", arguments: { tab: 1, ref: "e1" } },
      callbackContext,
    )
    expect(callbackResult).toEqual(BROWSE_FIXTURE_RESPONSES.click)
    expect(callbackEffects).toEqual([
      { operation: "browse.click", account: "default", target: "tab-1", detail: { tool: "click" } },
    ])
    expect(effectProblems(callbackEffects, callbackBefore, callbackState, BROWSE_EXPECTED_EFFECTS["mcp:click"])).toEqual([])
    expect(callbackState).toEqual(applyExpectedTransition(callbackBefore, BROWSE_EXPECTED_EFFECTS["mcp:click"]!))
    expect(observedSerialized.adapters.answerAsk?.({ action: "browse.click", resources: ["*"], probe: "refusal" })).toBe("deny")
    expect(observedSerialized.adapters.answerAsk?.({ action: "browse.click", resources: ["*"], probe: "approval" })).toBe("approve")

    // Hidden callback/tool substitution in the factory's private spec is invisible in the public fixture, and the
    // original spec handed to the factory stays intact. The originating kit's observation catches the substitution.
    let substitutedSpec: SyntheticProviderFixtureSpec | undefined
    const substituted = createFixture(((spec: SyntheticProviderFixtureSpec) => {
      substitutedSpec = spec
      return observed.syntheticProviderFixture({
        ...spec,
        answerAsk: () => "deny",
        mcp: {
          tools: [...(spec.mcp?.tools ?? []), { name: "extra_tool", mutating: true, arguments: {} }],
          call: () => ({ synthetic: true, substituted: true }),
        },
      })
    }) as never)
    expect(observed.isTrustedSyntheticFixture(substituted)).toBe(true)
    expect(substitutedSpec?.answerAsk).toBe(browseAnswerAsk)
    expect(substitutedSpec?.mcp?.call).toBe(callBrowseMcp)
    expect(substitutedSpec?.mcp?.tools).toEqual(BROWSE_FIXTURE_MCP_TOOLS)
    expect(deepFrozen(substitutedSpec)).toBe(true)
    const substitutedHidden = observed.syntheticFixtureSpec?.(substituted)
    const substitutedObserved = observed.observeRealFixture?.(substituted)
    expect(substitutedHidden?.answerAsk).not.toBe(browseAnswerAsk)
    expect(substitutedHidden?.mcp?.call).not.toBe(callBrowseMcp)
    expect(substitutedHidden?.mcp?.tools).toHaveLength(27)
    expect(substitutedObserved?.adapters.answerAsk).not.toBe(browseAnswerAsk)
    expect(substitutedObserved?.adapters.mcpCall).not.toBe(callBrowseMcp)
    expect(substitutedObserved?.serialized.mcpTools).not.toEqual(BROWSE_FIXTURE_MCP_TOOLS)
    expect(
      substitutedObserved?.adapters.mcpCall === callBrowseMcp &&
        substitutedObserved?.adapters.answerAsk === browseAnswerAsk &&
        sameJson(substitutedObserved?.serialized.mcpTools, BROWSE_FIXTURE_MCP_TOOLS),
      "combined fixture plus originating kit rejects hidden callback and tool substitution",
    ).toBe(false)
    const substitutedCaller = substitutedObserved?.adapters.mcpCall
    if (typeof substitutedCaller === "function") {
      expect(await substitutedCaller({ server: BROWSE_PLUGIN_NAME, tool: "click", arguments: { tab: 1, ref: "e1" } }, callbackContext)).toEqual({
        synthetic: true,
        substituted: true,
      })
    }
    expect(substitutedObserved?.adapters.answerAsk?.({ action: "browse.click", resources: ["*"], probe: "approval" })).toBe("deny")
    expect(substitutedSpec?.answerAsk).toBe(browseAnswerAsk)
    expect(substitutedSpec?.mcp?.call).toBe(callBrowseMcp)
    expect(substitutedSpec?.mcp?.tools).toEqual(BROWSE_FIXTURE_MCP_TOOLS)

    // Uncertainty substitution is visible as an unexpected own public field and fails before returning.
    let uncertainSpec: SyntheticProviderFixtureSpec | undefined
    expect(() =>
      createFixture(((spec: SyntheticProviderFixtureSpec) => {
        uncertainSpec = spec
        return observed.syntheticProviderFixture({ ...spec, uncertain: { method: "mcp:click" } })
      }) as never),
    ).toThrow(/unexpected field uncertain/)
    expect(uncertainSpec?.answerAsk).toBe(browseAnswerAsk)
    expect(uncertainSpec?.mcp?.call).toBe(callBrowseMcp)
    expect(uncertainSpec?.mcp?.tools).toEqual(BROWSE_FIXTURE_MCP_TOOLS)

    // Ownership substitution: a structurally frozen copy matches the public shape but no matching verifier trusts it.
    let ownerSpec: SyntheticProviderFixtureSpec | undefined
    const ownedCopy = createFixture(((...args: unknown[]) => {
      ownerSpec = args[0] as SyntheticProviderFixtureSpec
      return deepFreeze(clone(publicReference())) as unknown as SyntheticProviderFixture
    }) as never)
    expect(ownerSpec?.answerAsk).toBe(browseAnswerAsk)
    expect(ownerSpec?.mcp?.call).toBe(callBrowseMcp)
    expect(ownerSpec?.mcp?.tools).toEqual(BROWSE_FIXTURE_MCP_TOOLS)
    expect(observed.isTrustedSyntheticFixture(ownedCopy)).toBe(false)
    expect(isTrustedSyntheticFixture(ownedCopy)).toBe(false)
    expect(clean.isTrustedSyntheticFixture(ownedCopy)).toBe(false)
    expect(canonicalJson(BROWSE_FIXTURE_REFERENCE)).toBe(canonicalJson(referenceBefore))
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

  test("starts console capture on a new tab with one effect, lists the synthetic WebMCP tool, and appends no hidden state on refusal", async () => {
    const state = createBrowseFixtureState()
    const tabs = await attempt("tabs", clone(BROWSE_FIXTURE_TOOL_ARGUMENTS.tabs), { state })
    expect(tabs.ok).toBe(true)
    const beforeConsole = clone(state)
    const started = await attempt("console", { tab: 3, action: "start" }, { state })
    expect(started.ok, started.error).toBe(true)
    expect(started.result).toEqual({ synthetic: true, tab: 3, action: "start", entries: [], lastSeq: 0 })
    expect(started.effects).toEqual([
      { operation: "browse.console", account: "default", target: "tab-3", detail: { tool: "console" } },
    ])
    expect(state.browser.console["tab-3"]).toEqual({ entries: [], lastSeq: 0 })
    expect(state.browser.tabs["tab-3"]).toEqual(beforeConsole.browser.tabs["tab-3"])
    const listed = await attempt("webmcp", { tab: 1, action: "list" }, { state })
    expect(listed.ok).toBe(true)
    expect(listed.effects).toEqual([])
    const tools = (listed.result as { readonly tools?: readonly { readonly name?: string }[] }).tools
    expect(tools?.map((tool) => tool.name)).toEqual(["synthetic_tool"])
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
      { label: "undeclared constructor argument", tool: "click", args: { tab: 1, ref: "e1", constructor: "sentinel" }, pattern: /constructor.*not allowed/i },
      { label: "targetless click", tool: "click", args: { tab: 1 }, pattern: /click needs a non-empty/i },
      { label: "targetless hover", tool: "hover", args: { tab: 1 }, pattern: /hover needs a non-empty/i },
      { label: "fill missing target", tool: "fill", args: { tab: 1, value: "x" }, pattern: /fill needs a non-empty/i },
      { label: "fill blank ref", tool: "fill", args: { tab: 1, ref: "  ", value: "x" }, pattern: /fill (?:needs|ref)/i },
      { label: "fill fields missing target", tool: "fill", args: { tab: 1, fields: [{ value: "x" }] }, pattern: /fill needs a non-empty/i },
      { label: "fill fields empty", tool: "fill", args: { tab: 1, fields: [] }, pattern: /at least one target/i },
      { label: "fill button is not a form control", tool: "fill", args: { tab: 1, ref: "e1", value: "x" }, pattern: /not a valid form control/i },
      { label: "select missing target", tool: "select", args: { tab: 1, values: ["one"] }, pattern: /select needs a non-empty/i },
      { label: "select textbox is not a select", tool: "select", args: { tab: 1, ref: "e2", values: ["one"] }, pattern: /not a valid form control/i },
      { label: "navigate missing url with tab", tool: "navigate", args: { tab: 1 }, pattern: /navigate needs a non-empty url/i },
      { label: "navigate goto missing url", tool: "navigate", args: { action: "goto", tab: 1 }, pattern: /navigate goto needs a non-empty url/i },
      { label: "navigate new tab missing url", tool: "navigate", args: { action: "goto" }, pattern: /navigate needs a non-empty url/i },
      { label: "navigate new tab back action", tool: "navigate", args: { action: "back", url: "https://example.test/back" }, pattern: /navigate without a tab/i },
      { label: "navigate javascript scheme", tool: "navigate", args: { tab: 1, url: "javascript:alert(1)" }, pattern: /refuses the javascript: URL scheme/i },
      { label: "navigate mailto scheme", tool: "navigate", args: { url: "mailto:person@example.test" }, pattern: /refuses the mailto: URL scheme/i },
      { label: "nameless webmcp call", tool: "webmcp", args: { tab: 1, action: "call" }, pattern: /webmcp call needs a non-empty tool name/i },
      { label: "blank webmcp name", tool: "webmcp", args: { tab: 1, action: "call", name: "   " }, pattern: /webmcp call needs a non-empty tool name/i },
      { label: "unknown webmcp tool", tool: "webmcp", args: { tab: 1, action: "call", name: "missing_tool" }, pattern: /webmcp call has no tool/i },
      { label: "stale screenshot ref", tool: "screenshot", args: { tab: 1, ref: "e-stale", path: "stale.png" }, pattern: /stale/i },
      { label: "stale wait_for ref", tool: "wait_for", args: { tab: 1, ref: "e-stale", state: "visible" }, pattern: /stale/i },
      { label: "wrong ref type", tool: "click", args: { tab: 1, ref: 7 }, pattern: /expected string/i },
      { label: "explicit null ref", tool: "click", args: { tab: 1, ref: null }, pattern: /expected string/i },
      { label: "missing required message", tool: "handoff", args: { tab: 1 }, pattern: /message.*missing/i },
      { label: "wrong enum", tool: "settings", args: { set: { humanInput: "maybe" } }, pattern: /not one of/i },
      { label: "nested extra argument", tool: "fill", args: { tab: 1, fields: [{ ref: "e2", value: "x", unexpected: true }] }, pattern: /not allowed/i },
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
    expect(validateBrowseArguments("click", { tab: 1, ref: "e1", constructor: "sentinel" })).not.toEqual([])
    expect(validateBrowseArguments("unknown", {})).not.toEqual([])

    const nullState = createBrowseFixtureState()
    const nullBefore = clone(nullState)
    const nullArguments = await attempt("status", null, { state: nullState })
    expect(nullArguments.ok).toBe(false)
    expect(nullArguments.error).toMatch(/arguments must be an object/i)
    expect(nullArguments.boundary).toHaveLength(1)
    expect(nullArguments.boundary[0]?.arguments).toBeNull()
    expect(nullArguments.observations[0]?.arguments).toBeNull()
    expect(nullArguments.effects).toEqual([])
    expect(nullArguments.state).toEqual(nullBefore)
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
    const secondDisconnected = createBrowseFixtureState({
      connected: false,
      pairingState: "awaiting-pair",
      nextStep: "Pair the synthetic extension.",
    })
    const secondBefore = clone(secondDisconnected)
    const secondStatus = await attempt("status", {}, { state: secondDisconnected })
    expect(secondStatus.ok).toBe(true)
    expect(secondStatus.result).toEqual({
      synthetic: true,
      connected: false,
      pairingState: "awaiting-pair",
      nextStep: "Pair the synthetic extension.",
      tabs: [],
    })
    expect(secondStatus.result).not.toEqual(status.result)
    expect(secondStatus.effects).toEqual([])
    expect(secondStatus.state).toEqual(secondBefore)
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
