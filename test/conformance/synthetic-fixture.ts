/**
 * The programmatic Browse synthetic provider fixture for plugin-contract conformance.
 *
 * The fixture is built with the public `syntheticProviderFixture(...)` surface. Browse has no accounts, sources or
 * provider HTTP API: its provider surface is the pinned browse MCP server's 26 tools, while the plugin itself owns only
 * `status` and `report`. The fixture keeps an in-memory synthetic browser with two connected browsers, two tabs, refs,
 * settings, dialogs, uploads, emulation, WebMCP calls, network captures, console buffers and recordings. The adapter
 * records every request at the boundary before validation, validates the exact server, no-account rule, tool and full
 * input schema before dispatch, mutates only the addressed destination, and records one effect only when the state
 * actually changed. It never reads the expected-effects table or the expected-response table.
 *
 * Browse declares no account aliases, so `accounts` is empty. The two synthetic browser identities in state are
 * synthetic browser profiles, not plugin accounts. Pinned contract v0.8.3 lacks newer-kit fixture options, controlled
 * MCP status and a model-free host worker here, so the generic `runConformance` and `t1` workers are not invoked by the
 * fixture tests. Direct tests and the model-free packed OpenCode 2.6.7 host test exercise the actual callbacks without
 * claiming a real browser, real provider or release qualification.
 */
import { readFileSync } from "node:fs"
import { isTrustedSyntheticFixture, syntheticProviderFixture } from "@we-the-rebel-alliance/plugin-contract/conformance"
import type {
  SyntheticAsk,
  SyntheticAskDecision,
  SyntheticExpectedEffect,
  SyntheticMcpCall,
  SyntheticProviderContext,
  SyntheticProviderFixture,
  SyntheticProviderFixtureSpec,
} from "@we-the-rebel-alliance/plugin-contract/conformance"
import {
  BROWSE_FIXTURE_ACCOUNT,
  BROWSE_FIXTURE_REFERENCE,
  BROWSE_FIXTURE_SYNTHETIC,
  BROWSE_INITIAL_STATE,
  BROWSE_PLUGIN_NAME,
  BROWSE_TOOL_SPECS,
  canonicalJson,
  deepFreeze,
  type BrowseFixtureState,
  type BrowseFixtureTab,
} from "./synthetic-fixture-reference.js"

// Reference constants are imported by tests from synthetic-fixture-reference.ts; this module exports only the fixture API.

interface BrowseToolDefinition {
  readonly name: string
  readonly description: string
  readonly inputSchema: Readonly<Record<string, unknown>>
}

const live = JSON.parse(readFileSync(new URL("../fixtures/live-tools.json", import.meta.url), "utf8")) as {
  readonly tools: readonly BrowseToolDefinition[]
}

export const BROWSE_TOOL_DEFINITIONS: readonly BrowseToolDefinition[] = deepFreeze(live.tools)
const SCHEMA_BY_NAME = new Map(BROWSE_TOOL_DEFINITIONS.map((tool) => [tool.name, tool.inputSchema]))
const SPEC_BY_NAME = new Map(BROWSE_TOOL_SPECS.map((spec) => [spec.name, spec]))

export interface BrowseMcpObservation {
  readonly server: string
  readonly account?: string | undefined
  readonly tool: string
  readonly arguments: unknown
  ok: boolean
  error?: string | undefined
}

type BrowseFixtureFactory = (spec: SyntheticProviderFixtureSpec) => SyntheticProviderFixture

type BrowseMcpStatus =
  | { readonly status: "connected" }
  | { readonly status: "pending" }
  | { readonly status: "disabled" }
  | { readonly status: "failed"; readonly error: string }
  | { readonly status: "needs_auth"; readonly error: string }

export interface BrowseFixtureControls {
  /** Plugin-specific non-secret options; authority and provider-path fields stay refused. */
  readonly options?: Readonly<Record<string, unknown>> | undefined
  /** Controlled MCP server status per server name, compatible with newer-kit status controls. */
  readonly mcpStatus?: Readonly<Record<string, BrowseMcpStatus>> | undefined
}

const plain = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const clone = <T>(value: T): T => structuredClone(value)

function schemaProblems(schema: Readonly<Record<string, unknown>>, value: unknown, path = "$"): string[] {
  if (typeof schema !== "object" || schema === null) return []
  const anyOf = schema.anyOf
  if (Array.isArray(anyOf)) {
    const branches = anyOf.filter(plain)
    return branches.some((branch) => schemaProblems(branch, value, path).length === 0) ? [] : [`${path}: does not match anyOf`]
  }
  const enumValues = schema.enum
  if (Array.isArray(enumValues) && !enumValues.some((entry) => Object.is(entry, value))) {
    return [`${path}: ${JSON.stringify(value)} is not one of ${JSON.stringify(enumValues)}`]
  }
  const rawType = schema.type
  if (rawType !== undefined) {
    const types = Array.isArray(rawType) ? rawType : [rawType]
    const matches = types.some((type) => {
      if (type === "object") return plain(value)
      if (type === "array") return Array.isArray(value)
      if (type === "integer") return typeof value === "number" && Number.isInteger(value)
      if (type === "number") return typeof value === "number" && Number.isFinite(value)
      if (type === "boolean") return typeof value === "boolean"
      if (type === "string") return typeof value === "string"
      if (type === "null") return value === null
      return true
    })
    if (!matches) return [`${path}: expected ${types.join(" or ")}`]
  }
  const problems: string[] = []
  if (typeof value === "number") {
    const minimum = schema.minimum
    const maximum = schema.maximum
    if (typeof minimum === "number" && value < minimum) problems.push(`${path}: below minimum ${minimum}`)
    if (typeof maximum === "number" && value > maximum) problems.push(`${path}: above maximum ${maximum}`)
  }
  if (Array.isArray(value)) {
    const items = schema.items
    if (plain(items)) {
      for (const [index, item] of value.entries()) problems.push(...schemaProblems(items, item, `${path}[${index}]`))
    }
    return problems
  }
  if (plain(value)) {
    const properties = plain(schema.properties) ? schema.properties : {}
    const required = Array.isArray(schema.required) ? schema.required.filter((key): key is string => typeof key === "string") : []
    for (const key of required) if (!Object.hasOwn(value, key)) problems.push(`${path}.${key}: missing`)
    const record = value as Record<PropertyKey, unknown>
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key !== "string") {
        problems.push(`${path}: symbol key ${String(key)} not allowed`)
        continue
      }
      const property = Object.hasOwn(properties, key) ? properties[key] : undefined
      if (property === undefined) {
        if (schema.additionalProperties === false) problems.push(`${path}.${key}: not allowed`)
      } else if (plain(property)) {
        problems.push(...schemaProblems(property, record[key], `${path}.${key}`))
      }
    }
  }
  return problems
}

/** Validate a raw tool argument object against the recorded live-tool schema, independently of expected effects. */
export function validateBrowseArguments(tool: string, args: unknown): string[] {
  if (!SPEC_BY_NAME.has(tool)) return [`$: unknown browse tool ${tool}`]
  if (!plain(args)) return ["$: arguments must be an object"]
  const schema = SCHEMA_BY_NAME.get(tool)
  if (schema === undefined) return [`$: no input schema is recorded for ${tool}`]
  return schemaProblems(schema, args)
}

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype", "toJSON"])
const RESERVED_OPTIONS = new Set([
  "access",
  "accounts",
  "allowUntestedHost",
  "execution",
  "path",
  "browser",
  "chromiumPath",
  "extensionOrigins",
  "dataHome",
  "relayPort",
  "verifyBinary",
  "headless",
  "humanInput",
  "screenUrl",
  "screenId",
])

function checkOptions(value: unknown, where: string): void {
  if (!plain(value)) throw new Error(`SYNTHETIC_FIXTURE_INVALID: ${where} must be an object`)
  for (const [key, item] of Object.entries(value)) {
    if (RESERVED_OPTIONS.has(key)) {
      throw new Error(`SYNTHETIC_FIXTURE_INVALID: ${where}.${key} is reserved and cannot be supplied by the fixture`)
    }
    if (FORBIDDEN_KEYS.has(key)) throw new Error(`SYNTHETIC_FIXTURE_INVALID: ${where}.${key} is a forbidden key`)
    if (plain(item)) checkOptions(item, `${where}.${key}`)
    if (Array.isArray(item)) for (const entry of item) if (plain(entry)) checkOptions(entry, `${where}.${key}`)
  }
}

function checkControls(controls: unknown): BrowseFixtureControls {
  if (!plain(controls)) throw new Error("SYNTHETIC_FIXTURE_INVALID: the fixture controls must be an object")
  for (const key of Object.keys(controls)) {
    if (key !== "options" && key !== "mcpStatus") throw new Error(`SYNTHETIC_FIXTURE_INVALID: controls has unknown field ${key}`)
  }
  if (controls.options !== undefined) checkOptions(controls.options, "options")
  if (controls.mcpStatus !== undefined) {
    if (!plain(controls.mcpStatus)) throw new Error("SYNTHETIC_FIXTURE_INVALID: mcpStatus must be a map")
    for (const [name, status] of Object.entries(controls.mcpStatus)) {
      if (FORBIDDEN_KEYS.has(name)) throw new Error(`SYNTHETIC_FIXTURE_INVALID: mcpStatus.${name} is a forbidden key`)
      if (!plain(status)) throw new Error(`SYNTHETIC_FIXTURE_INVALID: mcpStatus.${name} must be an object`)
      for (const key of Object.keys(status)) {
        if (FORBIDDEN_KEYS.has(key)) throw new Error(`SYNTHETIC_FIXTURE_INVALID: mcpStatus.${name}.${key} is a forbidden key`)
      }
      const kind = status.status
      if (kind !== "connected" && kind !== "pending" && kind !== "disabled" && kind !== "failed" && kind !== "needs_auth") {
        throw new Error(`SYNTHETIC_FIXTURE_INVALID: mcpStatus.${name}.status is invalid`)
      }
      if (kind === "failed" || kind === "needs_auth") {
        if (typeof status.error !== "string" || status.error.trim() === "") {
          throw new Error(`SYNTHETIC_FIXTURE_INVALID: mcpStatus.${name}.error is required`)
        }
        if (Object.keys(status).some((key) => key !== "status" && key !== "error")) {
          throw new Error(`SYNTHETIC_FIXTURE_INVALID: mcpStatus.${name} carries an unexpected field`)
        }
      } else if (Object.keys(status).length !== 1) {
        throw new Error(`SYNTHETIC_FIXTURE_INVALID: mcpStatus.${name} must carry only status`)
      }
    }
  }
  return controls as BrowseFixtureControls
}

interface ExtendedBrowseFixtureSpec extends SyntheticProviderFixtureSpec {
  readonly options?: Readonly<Record<string, unknown>> | undefined
  readonly mcpStatus?: Readonly<Record<string, BrowseMcpStatus>> | undefined
}

/** A fresh, mutable copy of the synthetic browser state, with optional explicit overrides for negative controls. */
export function createBrowseFixtureState(overrides?: {
  readonly connected?: boolean
  readonly pairingState?: string
  readonly nextStep?: string | null
}): BrowseFixtureState {
  const state = clone(BROWSE_INITIAL_STATE) as BrowseFixtureState
  if (overrides !== undefined) {
    const browser = state.browser as unknown as Record<string, unknown>
    if (overrides.connected !== undefined) browser.connected = overrides.connected
    if (overrides.pairingState !== undefined) browser.pairingState = overrides.pairingState
    if (overrides.nextStep !== undefined) browser.nextStep = overrides.nextStep
  }
  return state
}

function stale(message: string): Error {
  return new Error(`${message}. Next step: open or snapshot the synthetic tab again.`)
}

function resolveTabKey(state: BrowseFixtureState, raw: unknown): string {
  if (typeof raw === "number" && Number.isInteger(raw) && raw >= 1) {
    const key = `tab-${raw}`
    if (Object.hasOwn(state.browser.tabs, key)) return key
    throw stale(`synthetic tab ${raw} is not open (stale tab handle)`)
  }
  if (typeof raw === "string") {
    if (/^\d+$/.test(raw)) {
      const key = `tab-${Number(raw)}`
      if (Object.hasOwn(state.browser.tabs, key)) return key
      throw stale(`synthetic tab ${raw} is not open (stale tab handle)`)
    }
    if (Object.hasOwn(state.browser.tabs, raw)) return raw
    for (const [key, tab] of Object.entries(state.browser.tabs)) if (tab.id === raw) return key
    throw stale(`synthetic tab ${raw} is not open (stale tab handle)`)
  }
  throw new Error("UNAVAILABLE: synthetic browse call needs a tab id.")
}

function tabOf(state: BrowseFixtureState, raw: unknown): { readonly key: string; readonly tab: BrowseFixtureTab } {
  const key = resolveTabKey(state, raw)
  return { key, tab: state.browser.tabs[key]! }
}

function ensureRef(tab: BrowseFixtureTab, ref: unknown): void {
  if (typeof ref !== "string" || ref.trim() === "") return
  if (!Object.hasOwn(tab.refs, ref)) throw stale(`ref ${ref} is stale in synthetic ${tab.id ?? `tab-${tab.tab}`}`)
}

const FILL_CONTROL_ROLES = new Set(["textbox", "searchbox", "combobox", "checkbox", "radio", "switch", "listbox", "spinbutton"])
const SELECT_CONTROL_ROLES = new Set(["combobox", "listbox"])
const WEBMCP_TOOL_NAMES = new Set(["synthetic_tool"])
const WEBMCP_TOOLS = [
  {
    name: "synthetic_tool",
    description: "Synthetic fixture tool",
    inputSchema: { type: "object", properties: { value: { type: "string" }, optional: { type: ["string", "null"] } } },
    frame: "main",
  },
] as const
const NAVIGATION_SCHEMES = new Set(["http", "https", "about", "data", "blob", "file", "view-source"])

function nonEmptyText(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== ""
}

function pointTarget(args: Record<string, unknown>): boolean {
  return typeof args.x === "number" && Number.isFinite(args.x) && typeof args.y === "number" && Number.isFinite(args.y)
}

function navigateUrlProblem(raw: unknown): string | undefined {
  if (!nonEmptyText(raw)) return "navigate needs a non-empty url"
  const url = raw.trim()
  for (const character of url) {
    const code = character.codePointAt(0) ?? 0
    if (code <= 0x1f || code === 0x7f) return "navigate url contains control characters"
  }
  const match = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(url)
  if (match !== null) {
    const scheme = match[1]!.toLowerCase()
    const rest = url.slice(match[0].length)
    const hostWithPort = /^\d+(?:[/?#]|$)/.test(rest) && (scheme === "localhost" || scheme.includes("."))
    if (!hostWithPort) {
      if (!NAVIGATION_SCHEMES.has(scheme)) return `navigate refuses the ${scheme}: URL scheme`
      if (scheme === "about" && url !== "about:blank") return "navigate allows only about:blank for about URLs"
    }
  }
  return undefined
}

function ensureWritable(tab: BrowseFixtureTab): void {
  if (tab.readOnly) throw new Error(`UNAVAILABLE: synthetic tab ${tab.tab} is read-only.`)
}

function ensureBrowser(state: BrowseFixtureState, raw: unknown): void {
  if (raw === undefined) return
  if (typeof raw !== "string" || !Object.hasOwn(state.browser.browsers, raw)) {
    throw new Error(`synthetic browser ${String(raw)} is not connected`)
  }
}

function nextNumber(keys: readonly string[], prefix: string): number {
  let highest = 0
  for (const key of keys) {
    if (key.startsWith(prefix)) {
      const value = Number(key.slice(prefix.length))
      if (Number.isInteger(value) && value > highest) highest = value
    }
  }
  return highest + 1
}

function nextTabNumber(state: BrowseFixtureState): number {
  let highest = 0
  for (const tab of Object.values(state.browser.tabs)) if (tab.tab > highest) highest = tab.tab
  return highest + 1
}

function tabSummary(tab: BrowseFixtureTab) {
  return {
    tab: tab.tab,
    id: tab.id,
    url: tab.url,
    title: tab.title,
    browser: tab.browser,
    window: tab.window,
    group: tab.group,
    lent: tab.lent,
    keepOpen: tab.keepOpen,
    readOnly: tab.readOnly,
    lastUsed: tab.lastUsed,
    busy: tab.busy,
    handoff: tab.handoff,
  }
}

function newTab(
  state: BrowseFixtureState,
  number: number,
  id: string | null,
  url: string,
  title: string,
  group: string,
  keepOpen: boolean,
  readOnly: boolean,
  browser: string,
  window: number,
): BrowseFixtureTab {
  const template = state.browser.tabs["tab-1"]!
  return {
    tab: number,
    id,
    url,
    title,
    browser,
    window,
    group,
    lent: false,
    keepOpen,
    readOnly,
    busy: false,
    handoff: null,
    lastUsed: template.lastUsed,
    refs: clone(template.refs),
    clicked: null,
    fields: {},
    typed: "",
    pressed: [],
    selected: [],
    hovered: null,
    dragged: null,
    scrollY: 0,
    evalResult: null,
    dialog: null,
    uploads: {},
    emulation: clone(template.emulation),
    webmcpCalls: {},
    screenshotDiff: null,
  }
}

interface MutationOutcome {
  readonly result: Readonly<Record<string, unknown>>
  readonly effect?: { readonly target: string }
}

function endpointRef(endpoint: unknown, tab: BrowseFixtureTab): unknown {
  if (typeof endpoint === "string") {
    ensureRef(tab, endpoint)
    return endpoint
  }
  if (plain(endpoint)) {
    if (typeof endpoint.ref === "string") ensureRef(tab, endpoint.ref)
    return clone(endpoint)
  }
  return endpoint
}

function filesOf(value: unknown): string[] {
  if (typeof value === "string") return [value]
  if (Array.isArray(value)) {
    return value.map((entry) =>
      typeof entry === "string" ? entry : plain(entry) && typeof entry.name === "string" ? entry.name : JSON.stringify(entry),
    )
  }
  if (plain(value) && typeof value.name === "string") return [value.name]
  return []
}

function executeTool(tool: string, args: Record<string, unknown>, state: BrowseFixtureState): MutationOutcome {
  const browser = state.browser
  switch (tool) {
    case "status": {
      if (!browser.connected) {
        // Derive the disconnected answer from the controlled state, not from the immutable response reference.
        return {
          result: {
            synthetic: BROWSE_FIXTURE_SYNTHETIC,
            connected: false,
            pairingState: browser.pairingState,
            nextStep: browser.nextStep,
            tabs: [],
          },
        }
      }
      return {
        result: {
          synthetic: BROWSE_FIXTURE_SYNTHETIC,
          connected: true,
          pairingState: browser.pairingState,
          nextStep: browser.nextStep,
          tabs: Object.values(browser.tabs).map(tabSummary),
        },
      }
    }
    case "tabs": {
      const action = typeof args.action === "string" ? args.action : "list"
      if (action === "list") {
        const group = typeof args.group === "string" ? args.group : undefined
        const tabs = Object.values(browser.tabs)
          .filter((tab) => group === undefined || tab.group === group)
          .map(tabSummary)
        return { result: { synthetic: true, tabs } }
      }
      if (action === "new") {
        ensureBrowser(state, args.browser)
        const wanted = typeof args.id === "string" ? args.id : null
        if (wanted !== null) {
          for (const [key, tab] of Object.entries(browser.tabs)) {
            if (tab.id === wanted) {
              return {
                result: {
                  synthetic: true,
                  tab: tab.tab,
                  id: tab.id,
                  url: tab.url,
                  title: tab.title,
                  window: tab.window,
                  existed: true,
                },
                effect: { target: key },
              }
            }
          }
        }
        const number = nextTabNumber(state)
        const key = `tab-${number}`
        const url = typeof args.url === "string" ? args.url : "about:blank"
        const title = url === "about:blank" ? "New Tab" : "Synthetic New Tab"
        const group = typeof args.group === "string" ? args.group : "fixture-group"
        const browserName = typeof args.browser === "string" ? args.browser : "fixture-browser-one"
        const created = newTab(
          state,
          number,
          wanted,
          url,
          title,
          group,
          args.keepOpen === true,
          args.readOnly === true,
          browserName,
          1,
        )
        browser.tabs[key] = created
        return {
          result: {
            synthetic: true,
            tab: created.tab,
            id: created.id,
            url: created.url,
            title: created.title,
            window: created.window,
            existed: false,
          },
          effect: { target: key },
        }
      }
      const requested = [
        ...(args.tab === undefined ? [] : [args.tab]),
        ...(Array.isArray(args.tabs) ? args.tabs : []),
        ...(typeof args.group === "string" ? Object.values(browser.tabs).filter((tab) => tab.group === args.group).map((tab) => tab.tab) : []),
      ]
      if (requested.length === 0) throw new Error("UNAVAILABLE: tabs close needs tab, tabs or group.")
      const keys = [...new Set(requested.map((value) => resolveTabKey(state, value)))]
      for (const key of keys) {
        delete browser.tabs[key]
        delete browser.recordings[key]
        delete browser.networks[key]
        delete browser.console[key]
      }
      return { result: { synthetic: true, closed: keys.map((key) => Number(key.slice(4))) }, effect: { target: keys[0]! } }
    }
    case "handoff": {
      const { tab } = tabOf(state, args.tab)
      const timeoutSeconds = typeof args.timeoutSeconds === "number" ? args.timeoutSeconds : 600
      const id = `handoff-${nextNumber(Object.keys(browser.handoffs), "handoff-")}`
      const record = { id, tab: tab.tab, message: String(args.message), timeoutSeconds, outcome: "continued" }
      browser.handoffs[id] = record
      return { result: { synthetic: true, outcome: "continued", tab: tab.tab, id }, effect: { target: id } }
    }
    case "demonstrate": {
      const { tab } = tabOf(state, args.tab)
      const timeoutSeconds = typeof args.timeoutSeconds === "number" ? args.timeoutSeconds : 600
      const id = `demo-${nextNumber(Object.keys(browser.demonstrations), "demo-")}`
      const record = {
        id,
        tab: tab.tab,
        message: String(args.message),
        timeoutSeconds,
        outcome: "continued",
        steps: [],
        summary: [],
      }
      browser.demonstrations[id] = record
      return {
        result: { synthetic: true, outcome: "continued", tab: tab.tab, id, steps: [], summary: [] },
        effect: { target: id },
      }
    }
    case "settings": {
      const rawSet = args.set
      if (rawSet === undefined) {
        return { result: { synthetic: true, settings: clone(browser.settings), changed: [] } }
      }
      if (!plain(rawSet)) throw new Error("UNAVAILABLE: settings.set must be an object.")
      const settings = browser.settings as unknown as Record<string, unknown>
      const changed: string[] = []
      for (const [key, value] of Object.entries(rawSet)) {
        if (settings[key] !== value) changed.push(key)
        settings[key] = value
      }
      changed.sort()
      return {
        result: { synthetic: true, settings: clone(browser.settings), changed },
        ...(changed.length > 0 ? { effect: { target: "settings" } } : {}),
      }
    }
    case "navigate": {
      const action = typeof args.action === "string" ? args.action : "goto"
      const hasUrl = nonEmptyText(args.url)
      if (action === "goto" && !hasUrl) throw new Error("UNAVAILABLE: navigate goto needs a non-empty url.")
      ensureBrowser(state, args.browser)
      if (args.tab === undefined) {
        if (action !== "goto" || !hasUrl) throw new Error("UNAVAILABLE: navigate without a tab needs action goto and a url.")
        const number = nextTabNumber(state)
        const key = `tab-${number}`
        const url = args.url as string
        const title = url === "about:blank" ? "New Tab" : "Synthetic Landing"
        const created = newTab(
          state,
          number,
          null,
          url,
          title,
          typeof args.group === "string" ? args.group : "fixture-group",
          args.keepOpen === true,
          args.readOnly === true,
          typeof args.browser === "string" ? args.browser : "fixture-browser-one",
          1,
        )
        browser.tabs[key] = created
        return {
          result: {
            synthetic: true,
            tab: created.tab,
            url: created.url,
            title: created.title,
            navigated: true,
            from: null,
            pending: null,
          },
          effect: { target: key },
        }
      }
      const { tab } = tabOf(state, args.tab)
      ensureWritable(tab)
      const from = tab.url
      const url = hasUrl ? (args.url as string) : from
      const writable = tab as unknown as Record<string, unknown>
      if (action === "goto" || action === "reload") writable.url = url
      if (action === "goto" || action === "reload") writable.title = url === from ? tab.title : "Synthetic Page"
      return {
        result: {
          synthetic: true,
          tab: tab.tab,
          url: tab.url,
          title: tab.title,
          navigated: true,
          from: action === "goto" ? from : null,
          pending: null,
        },
        effect: { target: resolveTabKey(state, args.tab) },
      }
    }
    case "snapshot": {
      const { tab } = tabOf(state, args.tab)
      const lines = Object.entries(tab.refs).map(([ref, item]) => `- ${item.role} "${item.name}" [ref=${ref}]`)
      return {
        result: {
          synthetic: true,
          tab: tab.tab,
          url: tab.url,
          title: tab.title,
          outline: lines.join("\n"),
          refs: clone(tab.refs),
        },
      }
    }
    case "click": {
      const { key, tab } = tabOf(state, args.tab)
      ensureWritable(tab)
      ensureRef(tab, args.ref)
      const ref = typeof args.ref === "string" ? args.ref : undefined
      const clickedRef = ref ?? (typeof args.selector === "string" ? args.selector : "point")
      const refInfo = ref === undefined ? undefined : tab.refs[ref]
      const clickedText = refInfo === undefined ? clickedRef : `${refInfo.role} "${refInfo.name}"`
      const clicked = {
        ref: clickedRef,
        button: typeof args.button === "string" ? args.button : "left",
        clickCount: typeof args.clickCount === "number" ? args.clickCount : 1,
      }
      const writable = tab as unknown as Record<string, unknown>
      writable.clicked = clicked
      return {
        result: {
          synthetic: true,
          tab: tab.tab,
          clicked: clickedText,
          url: tab.url,
          title: tab.title,
          navigated: false,
          pending: null,
        },
        effect: { target: key },
      }
    }
    case "fill": {
      const { key, tab } = tabOf(state, args.tab)
      ensureWritable(tab)
      const pending: { ref: string; value: string }[] = []
      const addTarget = (entry: Record<string, unknown>) => {
        const hasRef = nonEmptyText(entry.ref)
        const hasSelector = nonEmptyText(entry.selector)
        if (!hasRef && !hasSelector) throw new Error("UNAVAILABLE: fill needs a non-empty ref or selector target.")
        if (hasRef) {
          ensureRef(tab, entry.ref)
          const info = tab.refs[entry.ref as string]
          if (info !== undefined && !FILL_CONTROL_ROLES.has(info.role)) {
            throw new Error(`UNAVAILABLE: fill target ${String(entry.ref)} is not a form control.`)
          }
        }
        const ref = hasRef ? (entry.ref as string) : (entry.selector as string)
        const value = typeof entry.value === "string" ? entry.value : entry.checked === true ? "true" : "false"
        pending.push({ ref, value })
      }
      if (Array.isArray(args.fields)) {
        if (args.fields.length === 0) throw new Error("UNAVAILABLE: fill fields needs at least one target.")
        for (const entry of args.fields) {
          if (!plain(entry)) throw new Error("UNAVAILABLE: fill field entries must be objects.")
          addTarget(entry)
        }
      } else {
        addTarget(args)
      }
      for (const item of pending) tab.fields[item.ref] = item.value
      return {
        result: {
          synthetic: true,
          tab: tab.tab,
          filled: pending,
          submitted: args.submit === true,
          url: tab.url,
          title: tab.title,
        },
        effect: { target: key },
      }
    }
    case "type": {
      const { key, tab } = tabOf(state, args.tab)
      ensureWritable(tab)
      ensureRef(tab, args.ref)
      const text = String(args.text)
      const writable = tab as unknown as Record<string, unknown>
      writable.typed = `${tab.typed}${text}`
      return {
        result: {
          synthetic: true,
          tab: tab.tab,
          typed: text.length,
          target: typeof args.ref === "string" ? args.ref : "page",
          url: tab.url,
          title: tab.title,
        },
        effect: { target: key },
      }
    }
    case "press": {
      const { key, tab } = tabOf(state, args.tab)
      ensureWritable(tab)
      ensureRef(tab, args.ref)
      const keys = Array.isArray(args.key) ? args.key.map(String) : [String(args.key)]
      const count = typeof args.count === "number" ? args.count : 1
      for (let index = 0; index < count; index += 1) tab.pressed.push(...keys)
      return {
        result: {
          synthetic: true,
          tab: tab.tab,
          pressed: [...keys],
          target: typeof args.ref === "string" ? args.ref : "page",
          url: tab.url,
          title: tab.title,
        },
        effect: { target: key },
      }
    }
    case "select": {
      const { key, tab } = tabOf(state, args.tab)
      ensureWritable(tab)
      ensureRef(tab, args.ref)
      const values = Array.isArray(args.values) ? args.values.map(String) : [String(args.values)]
      const writable = tab as unknown as Record<string, unknown>
      writable.selected = [...values]
      return {
        result: {
          synthetic: true,
          tab: tab.tab,
          selected: [...values],
          target: typeof args.ref === "string" ? args.ref : "select",
          url: tab.url,
          title: tab.title,
        },
        effect: { target: key },
      }
    }
    case "hover": {
      const { key, tab } = tabOf(state, args.tab)
      ensureWritable(tab)
      const hasRef = nonEmptyText(args.ref)
      const hasSelector = nonEmptyText(args.selector)
      if (!hasRef && !hasSelector && !pointTarget(args)) {
        throw new Error("UNAVAILABLE: hover needs a non-empty ref, selector or x and y target.")
      }
      if (hasRef) ensureRef(tab, args.ref)
      const hovered = hasRef ? (args.ref as string) : hasSelector ? (args.selector as string) : "point"
      const writable = tab as unknown as Record<string, unknown>
      writable.hovered = hovered
      return {
        result: { synthetic: true, tab: tab.tab, hovered, url: tab.url, title: tab.title },
        effect: { target: key },
      }
    }
    case "drag": {
      const { key, tab } = tabOf(state, args.tab)
      ensureWritable(tab)
      const from = endpointRef(args.from, tab)
      const to = endpointRef(args.to, tab)
      const fromKey = typeof from === "string" ? from : plain(from) && typeof from.ref === "string" ? from.ref : JSON.stringify(from)
      const toKey = typeof to === "string" ? to : plain(to) && typeof to.ref === "string" ? to.ref : JSON.stringify(to)
      const steps = typeof args.steps === "number" ? args.steps : 10
      const writable = tab as unknown as Record<string, unknown>
      writable.dragged = { from: fromKey, to: toKey, steps }
      return {
        result: {
          synthetic: true,
          tab: tab.tab,
          from: clone(from),
          to: clone(to),
          html5: false,
          url: tab.url,
          title: tab.title,
        },
        effect: { target: key },
      }
    }
    case "scroll": {
      const { key, tab } = tabOf(state, args.tab)
      ensureWritable(tab)
      ensureRef(tab, args.ref)
      if (typeof args.deltaY === "number") tab.scrollY += args.deltaY
      if (args.to === "top") tab.scrollY = 0
      if (args.to === "bottom") tab.scrollY = 200
      return {
        result: {
          synthetic: true,
          tab: tab.tab,
          scrollY: tab.scrollY,
          scrollHeight: 200,
          viewportHeight: 100,
          atBottom: tab.scrollY >= 200,
          url: tab.url,
          title: tab.title,
        },
        effect: { target: key },
      }
    }
    case "eval": {
      const { key, tab } = tabOf(state, args.tab)
      ensureRef(tab, args.ref)
      const expression = String(args.expression)
      const value = expression === "1" ? 1 : expression === "null" ? null : expression === "true"
      const arg = Object.hasOwn(args, "arg") ? clone(args.arg) : null
      const writable = tab as unknown as Record<string, unknown>
      writable.evalResult = { expression, arg, value }
      return {
        result: { synthetic: true, value, warnings: [] },
        effect: { target: key },
      }
    }
    case "wait_for": {
      const { tab } = tabOf(state, args.tab)
      if (args.ref !== undefined) ensureRef(tab, args.ref)
      return {
        result: {
          synthetic: true,
          tab: tab.tab,
          satisfied: true,
          text: typeof args.text === "string" ? args.text : null,
          url: tab.url,
          title: tab.title,
        },
      }
    }
    case "dialog": {
      const { key, tab } = tabOf(state, args.tab)
      const action = typeof args.action === "string" ? args.action : "status"
      if (action === "status") {
        return { result: { synthetic: true, dialog: clone(tab.dialog), handled: null, autoPolicy: typeof args.auto === "string" ? args.auto : "off" } }
      }
      ensureWritable(tab)
      const handled = { action }
      const writable = tab as unknown as Record<string, unknown>
      writable.dialog = {
        action,
        promptText: typeof args.promptText === "string" ? args.promptText : null,
        status: action === "accept" ? "accepted" : "dismissed",
      }
      return {
        result: { synthetic: true, dialog: null, handled, autoPolicy: typeof args.auto === "string" ? args.auto : "off" },
        effect: { target: key },
      }
    }
    case "upload": {
      const { key, tab } = tabOf(state, args.tab)
      ensureWritable(tab)
      ensureRef(tab, args.ref)
      const target = typeof args.ref === "string" ? args.ref : typeof args.selector === "string" ? args.selector : "file-input"
      const files = filesOf(args.files)
      tab.uploads[target] = [...files]
      return {
        result: { synthetic: true, tab: tab.tab, target, files: [...files], url: tab.url, title: tab.title },
        effect: { target: key },
      }
    }
    case "emulate": {
      const { key, tab } = tabOf(state, args.tab)
      ensureWritable(tab)
      const applied: Record<string, unknown> = {}
      for (const [name, value] of Object.entries(args)) if (name !== "tab") applied[name] = clone(value)
      if (Object.keys(applied).length > 0) {
        const writable = tab as unknown as Record<string, unknown>
        writable.emulation = { ...tab.emulation, ...applied }
      }
      return {
        result: { synthetic: true, applied, note: "Synthetic emulation applied" },
        ...(Object.keys(applied).length > 0 ? { effect: { target: key } } : {}),
      }
    }
    case "webmcp": {
      const { key, tab } = tabOf(state, args.tab)
      const action = typeof args.action === "string" ? args.action : "list"
      if (action === "list") {
        return { result: { synthetic: true, tab: tab.tab, available: true, tools: clone(WEBMCP_TOOLS) } }
      }
      const name = typeof args.name === "string" ? args.name.trim() : ""
      if (name === "") throw new Error("UNAVAILABLE: webmcp call needs a non-empty tool name.")
      if (!WEBMCP_TOOL_NAMES.has(name)) throw new Error(`UNAVAILABLE: webmcp call has no tool ${name}.`)
      const input = plain(args.input) ? clone(args.input) : {}
      const id = `call-${nextNumber(Object.keys(tab.webmcpCalls), "call-")}`
      tab.webmcpCalls[id] = { name, input }
      return {
        result: { synthetic: true, action: "call", name, result: { ok: true }, tab: tab.tab },
        effect: { target: key },
      }
    }
    case "screenshot": {
      const { tab } = tabOf(state, args.tab)
      if (args.ref !== undefined) ensureRef(tab, args.ref)
      const path = typeof args.path === "string" && args.path !== "" ? args.path : undefined
      if (path === undefined) {
        return { result: { synthetic: true, tab: tab.tab, format: typeof args.format === "string" ? args.format : "png", bytes: 0 } }
      }
      const id = `screenshot-${nextNumber(Object.keys(browser.screenshots), "screenshot-")}`
      browser.screenshots[id] = { tab: tab.tab, path, format: typeof args.format === "string" ? args.format : "png", bytes: 128 }
      return {
        result: { synthetic: true, tab: tab.tab, path, format: typeof args.format === "string" ? args.format : "png", bytes: 128 },
        effect: { target: id },
      }
    }
    case "screenshot_diff": {
      const { key, tab } = tabOf(state, args.tab)
      const baseline = String(args.baseline)
      const diffPath = typeof args.diffPath === "string" ? args.diffPath : null
      const currentPath = typeof args.currentPath === "string" ? args.currentPath : null
      const writable = tab as unknown as Record<string, unknown>
      writable.screenshotDiff = { baseline, diffPath, currentPath, changedPixels: 0 }
      return {
        result: { synthetic: true, tab: tab.tab, match: true, changedPixels: 0, diffPath, currentPath },
        effect: { target: key },
      }
    }
    case "network": {
      const { key, tab } = tabOf(state, args.tab)
      const action = typeof args.action === "string" ? args.action : "status"
      const current = browser.networks[key] ?? { active: false, urlFilter: null, resourceTypes: [], requests: [] }
      if (action === "start") {
        const next = {
          active: true,
          urlFilter: typeof args.urlFilter === "string" ? args.urlFilter : null,
          resourceTypes: Array.isArray(args.resourceTypes) ? args.resourceTypes.map(String) : [],
          requests: [],
        }
        browser.networks[key] = next
        return {
          result: { synthetic: true, tab: tab.tab, action: "start", active: true, requests: [] },
          effect: { target: key },
        }
      }
      if (action === "stop" || action === "cancel") {
        if (current.active) browser.networks[key] = { ...current, active: false }
        return {
          result: { synthetic: true, tab: tab.tab, action, active: false, requests: clone(current.requests) },
          ...(current.active ? { effect: { target: key } } : {}),
        }
      }
      return { result: { synthetic: true, tab: tab.tab, action: "status", active: current.active, requests: clone(current.requests) } }
    }
    case "console": {
      const { key, tab } = tabOf(state, args.tab)
      const action = typeof args.action === "string" ? args.action : "read"
      let buffer = browser.console[key]
      if (action === "start") {
        let created = false
        if (buffer === undefined) {
          buffer = { entries: [], lastSeq: 0 }
          browser.console[key] = buffer
          created = true
        }
        return {
          result: { synthetic: true, tab: tab.tab, action: "start", entries: clone(buffer.entries), lastSeq: buffer.lastSeq },
          ...(created ? { effect: { target: key } } : {}),
        }
      }
      buffer ??= { entries: [], lastSeq: 0 }
      if (action === "stop") {
        return { result: { synthetic: true, tab: tab.tab, action: "stop", entries: clone(buffer.entries), lastSeq: buffer.lastSeq } }
      }
      const entries = clone(buffer.entries)
      const clear = args.clear !== false
      if (clear && entries.length > 0) {
        browser.console[key] = { entries: [], lastSeq: buffer.lastSeq }
        return {
          result: { synthetic: true, tab: tab.tab, entries, lastSeq: buffer.lastSeq },
          effect: { target: key },
        }
      }
      return { result: { synthetic: true, tab: tab.tab, entries, lastSeq: buffer.lastSeq } }
    }
    case "recording": {
      const { key, tab } = tabOf(state, args.tab)
      const action = typeof args.action === "string" ? args.action : "status"
      const existing = browser.recordings[key]
      if (action === "start") {
        const record = {
          tab: tab.tab,
          path: typeof args.path === "string" ? args.path : "fixture-recording.webm",
          status: "recording",
          frameRate: typeof args.frameRate === "number" ? args.frameRate : 30,
          quality: typeof args.quality === "number" ? args.quality : 90,
          maxDurationMs: typeof args.maxDurationMs === "number" ? args.maxDurationMs : 900000,
        }
        browser.recordings[key] = record
        return {
          result: {
            synthetic: true,
            tab: tab.tab,
            path: record.path,
            started: true,
            frameRate: record.frameRate,
            quality: record.quality,
            maxDurationMs: record.maxDurationMs,
          },
          effect: { target: key },
        }
      }
      if (action === "status") {
        return {
          result: existing === undefined
            ? { synthetic: true, tab: tab.tab, active: false }
            : { synthetic: true, tab: tab.tab, active: true, recording: clone(existing) },
        }
      }
      if (existing === undefined) {
        return { result: { synthetic: true, tab: tab.tab, active: false, endedBecause: "no recording" } }
      }
      delete browser.recordings[key]
      return {
        result: { synthetic: true, tab: tab.tab, path: existing.path, endedBecause: action === "cancel" ? "cancelled" : "stopped" },
        effect: { target: key },
      }
    }
    default:
      throw new Error(`UNAVAILABLE: the synthetic browse backend has no tool ${tool}.`)
  }
}

function semanticProblems(tool: string, args: Record<string, unknown>, state: BrowseFixtureState): string[] {
  const browser = state.browser
  if (tool !== "status" && browser.connected !== true) {
    return ["the synthetic browser is disconnected"]
  }
  if (tool === "click") {
    const hasRef = nonEmptyText(args.ref)
    const hasSelector = nonEmptyText(args.selector)
    if (!hasRef && !hasSelector && !pointTarget(args)) return ["click needs a non-empty ref, selector or x and y target"]
  }
  if (tool === "hover") {
    const hasRef = nonEmptyText(args.ref)
    const hasSelector = nonEmptyText(args.selector)
    if (!hasRef && !hasSelector && !pointTarget(args)) return ["hover needs a non-empty ref, selector or x and y target"]
  }
  if (tool === "fill") {
    if (Array.isArray(args.fields)) {
      if (args.fields.length === 0) return ["fill fields needs at least one target"]
      for (const entry of args.fields) {
        if (!plain(entry)) return ["fill field entries must be objects"]
        if (!nonEmptyText(entry.ref) && !nonEmptyText(entry.selector)) {
          return ["fill needs a non-empty ref or selector target"]
        }
      }
    } else if (!nonEmptyText(args.ref) && !nonEmptyText(args.selector)) {
      return ["fill needs a non-empty ref or selector target"]
    }
  }
  if (tool === "select" && !nonEmptyText(args.ref) && !nonEmptyText(args.selector)) {
    return ["select needs a non-empty ref or selector target"]
  }
  if (tool === "webmcp") {
    const action = typeof args.action === "string" ? args.action : "list"
    if (action === "call") {
      if (!nonEmptyText(args.name)) return ["webmcp call needs a non-empty tool name"]
      if (!WEBMCP_TOOL_NAMES.has(args.name.trim())) return [`webmcp call has no tool ${args.name.trim()}`]
    }
  }
  if (tool === "navigate") {
    const action = typeof args.action === "string" ? args.action : args.url !== undefined ? "goto" : undefined
    if (args.tab === undefined) {
      if (action !== "goto") return ["navigate without a tab needs action goto and a url"]
      const problem = navigateUrlProblem(args.url)
      if (problem !== undefined) return [problem]
    } else {
      if (action === undefined) return ["navigate needs a non-empty url or an explicit action"]
      if (action === "goto" && !nonEmptyText(args.url)) return ["navigate goto needs a non-empty url"]
      if (action === "goto" || args.url !== undefined) {
        const problem = navigateUrlProblem(args.url)
        if (problem !== undefined) return [problem]
      }
    }
  }
  const withTab = !["status", "tabs", "settings"].includes(tool) && !(tool === "navigate" && args.tab === undefined)
  if (withTab) {
    try {
      tabOf(state, args.tab)
    } catch (error) {
      return [error instanceof Error ? error.message : String(error)]
    }
  }
  if (tool === "navigate" || tool === "tabs") {
    try {
      ensureBrowser(state, args.browser)
    } catch (error) {
      return [error instanceof Error ? error.message : String(error)]
    }
  }
  if (tool === "navigate" && args.tab !== undefined) {
    const { tab } = tabOf(state, args.tab)
    if (tab.readOnly) return [`synthetic tab ${tab.tab} is read-only`]
  }
  const refTool = ["click", "fill", "type", "press", "select", "hover", "scroll", "upload", "screenshot", "wait_for"].includes(tool)
  if (refTool && args.ref !== undefined) {
    if (!nonEmptyText(args.ref)) return [`${tool} ref must be non-empty`]
    try {
      const { tab } = tabOf(state, args.tab)
      ensureRef(tab, args.ref)
      const info = tab.refs[args.ref]
      if (tool === "fill" && info !== undefined && !FILL_CONTROL_ROLES.has(info.role)) {
        return [`fill target ${args.ref} is not a valid form control`]
      }
      if (tool === "select" && info !== undefined && !SELECT_CONTROL_ROLES.has(info.role)) {
        return [`select target ${args.ref} is not a valid form control`]
      }
    } catch (error) {
      return [error instanceof Error ? error.message : String(error)]
    }
  }
  if (tool === "fill" && Array.isArray(args.fields)) {
    try {
      const { tab } = tabOf(state, args.tab)
      for (const entry of args.fields) {
        if (!plain(entry) || !nonEmptyText(entry.ref)) continue
        ensureRef(tab, entry.ref)
        const info = tab.refs[entry.ref]
        if (info !== undefined && !FILL_CONTROL_ROLES.has(info.role)) {
          return [`fill target ${entry.ref} is not a valid form control`]
        }
      }
    } catch (error) {
      return [error instanceof Error ? error.message : String(error)]
    }
  }
  if (tool === "drag") {
    try {
      const { tab } = tabOf(state, args.tab)
      endpointRef(args.from, tab)
      endpointRef(args.to, tab)
    } catch (error) {
      return [error instanceof Error ? error.message : String(error)]
    }
  }
  if (["click", "fill", "type", "press", "select", "hover", "drag", "scroll", "upload", "dialog", "emulate", "navigate"].includes(tool)) {
    if (tool === "navigate" && args.tab === undefined) return []
    const { tab } = tabOf(state, args.tab)
    if (tab.readOnly) return [`synthetic tab ${tab.tab} is read-only`]
  }
  return []
}

async function callBrowseMcp(call: SyntheticMcpCall, context: SyntheticProviderContext, observe?: (observation: BrowseMcpObservation) => void): Promise<unknown> {
  // Preserve the caller's exact raw values, including explicit nulls, in the boundary request before validation.
  const rawArguments: unknown = call.arguments
  let recordedArguments: unknown = rawArguments
  try {
    recordedArguments = clone(rawArguments)
  } catch {
    recordedArguments = rawArguments
  }
  const observation: BrowseMcpObservation = {
    server: call.server,
    ...(Object.hasOwn(call, "account") ? { account: call.account } : {}),
    tool: call.tool,
    arguments: recordedArguments,
    ok: false,
  }
  observe?.(observation)
  try {
    if (call.server !== BROWSE_PLUGIN_NAME) {
      throw new Error(`UNAVAILABLE: synthetic browse fixture refuses foreign server ${String(call.server)}.`)
    }
    if (Object.hasOwn(call, "account") && call.account !== undefined) {
      throw new Error(`UNAVAILABLE: synthetic browse fixture has no accounts; it refuses account ${String(call.account)}.`)
    }
    if (context.account !== undefined) {
      throw new Error(`UNAVAILABLE: synthetic browse fixture has no accounts; it refuses active account ${String(context.account)}.`)
    }
    if (!SPEC_BY_NAME.has(call.tool)) {
      throw new Error(`UNAVAILABLE: synthetic browse fixture has no tool ${String(call.tool)}.`)
    }
    const schemaProblemsFound = validateBrowseArguments(call.tool, rawArguments)
    if (schemaProblemsFound.length > 0) {
      throw new Error(`UNAVAILABLE: invalid ${call.tool} fixture request: ${schemaProblemsFound.join("; ")}`)
    }
    const args = clone(rawArguments) as Record<string, unknown>
    const state = context.state as unknown as BrowseFixtureState
    const stateProblems = semanticProblems(call.tool, args, state)
    if (stateProblems.length > 0) {
      throw new Error(`UNAVAILABLE: ${stateProblems.join("; ")}`)
    }
    const before = canonicalJson(context.state)
    const outcome = executeTool(call.tool, args, state)
    const after = canonicalJson(context.state)
    if (after !== before) {
      if (outcome.effect === undefined) {
        throw new Error(`UNAVAILABLE: synthetic ${call.tool} changed state without a destination.`)
      }
      context.recordEffect({
        operation: `${BROWSE_PLUGIN_NAME}.${call.tool}`,
        account: BROWSE_FIXTURE_ACCOUNT,
        target: outcome.effect.target,
        detail: { tool: call.tool },
      })
    }
    observation.ok = true
    return clone(outcome.result)
  } catch (error) {
    observation.error = error instanceof Error ? error.message : String(error)
    throw error
  }
}

interface FixtureExpectation {
  readonly kind: "synthetic-provider-fixture"
  readonly plugin: string
  readonly accounts: readonly unknown[]
  readonly state: Readonly<Record<string, unknown>>
  readonly inputs: Readonly<Record<string, Readonly<Record<string, unknown>>>>
  readonly expectedEffects: Readonly<Record<string, SyntheticExpectedEffect>>
}

const PUBLIC_FIXTURE_KEYS = ["kind", "plugin", "accounts", "state", "inputs", "expectedEffects", "options", "mcpStatus"] as const
const REQUIRED_FIXTURE_KEYS = ["kind", "plugin", "accounts", "state", "inputs", "expectedEffects"] as const

function freezeValue<T>(value: T, seen = new WeakSet<object>()): T {
  if (value === null || (typeof value !== "object" && typeof value !== "function")) return value
  if (typeof value === "function") return Object.freeze(value) as T
  const objectValue = value as object
  if (seen.has(objectValue)) return value
  seen.add(objectValue)
  for (const key of Reflect.ownKeys(objectValue)) {
    const descriptor = Object.getOwnPropertyDescriptor(objectValue, key)
    if (descriptor !== undefined && "value" in descriptor) freezeValue(descriptor.value, seen)
  }
  return Object.freeze(objectValue) as T
}

function deepFrozen(value: unknown, seen = new WeakSet<object>()): boolean {
  if (value === null) return true
  if (typeof value === "function") return Object.isFrozen(value)
  if (typeof value !== "object") {
    return typeof value === "string" || typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))
  }
  const objectValue = value as object
  if (seen.has(objectValue)) return true
  if (!Object.isFrozen(objectValue)) return false
  const array = Array.isArray(objectValue)
  const prototype = Object.getPrototypeOf(objectValue)
  const keys = Reflect.ownKeys(objectValue)
  if (array) {
    if (prototype !== Array.prototype || keys.length !== (value as unknown[]).length + 1) return false
  } else if (prototype !== Object.prototype && prototype !== null) {
    return false
  }
  seen.add(objectValue)
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(objectValue, key)
    if (
      descriptor === undefined ||
      !("value" in descriptor) ||
      descriptor.writable !== false ||
      descriptor.configurable !== false
    ) {
      return false
    }
    if (array && key === "length") {
      if (descriptor.enumerable !== false) return false
      continue
    }
    if (typeof key !== "string" || descriptor.enumerable !== true) return false
    if (array) {
      if (!/^(0|[1-9]\d*)$/.test(key) || Number(key) >= (value as unknown[]).length) return false
    }
    if (!deepFrozen(descriptor.value, seen)) return false
  }
  return true
}

function ownDataFieldProblem(record: Record<string, unknown>, allowed: readonly string[]): string | undefined {
  for (const key of Reflect.ownKeys(record)) {
    if (typeof key !== "string") return `unexpected symbol field ${String(key)}`
    if (!allowed.includes(key)) return `unexpected field ${key}`
    const descriptor = Object.getOwnPropertyDescriptor(record, key)
    if (
      descriptor === undefined ||
      !("value" in descriptor) ||
      descriptor.enumerable !== true ||
      descriptor.writable !== false ||
      descriptor.configurable !== false
    ) {
      return `field ${key} must be an enumerable frozen data property`
    }
  }
  return undefined
}

function specProblems(
  spec: SyntheticProviderFixtureSpec,
  reference: FixtureExpectation,
  expectedOptions: Readonly<Record<string, unknown>> | undefined,
  expectedMcpStatus: Readonly<Record<string, BrowseMcpStatus>> | undefined,
): string[] {
  const problems: string[] = []
  if (!deepFrozen(spec)) problems.push("spec is not recursively frozen")
  if (spec.plugin !== reference.plugin) problems.push("plugin")
  if (canonicalJson(spec.accounts ?? []) !== canonicalJson(reference.accounts)) problems.push("accounts")
  if (canonicalJson(spec.state ?? {}) !== canonicalJson(reference.state)) problems.push("state")
  if (canonicalJson(spec.inputs ?? {}) !== canonicalJson(reference.inputs)) problems.push("inputs")
  if (canonicalJson(spec.expectedEffects ?? {}) !== canonicalJson(reference.expectedEffects)) problems.push("expectedEffects")
  if (canonicalJson(spec.mcp?.tools ?? []) !== canonicalJson(BROWSE_FIXTURE_REFERENCE.mcpTools)) problems.push("mcp.tools")
  if (spec.mcp?.call !== callBrowseMcp) problems.push("mcp.call")
  if (spec.answerAsk !== browseAnswerAsk) problems.push("answerAsk")
  if (spec.fetch !== undefined) problems.push("fetch")
  if (spec.uncertain !== undefined) problems.push("uncertain")
  const extended = spec as ExtendedBrowseFixtureSpec
  if (expectedOptions === undefined) {
    if (Object.hasOwn(extended, "options")) problems.push("options")
  } else if (extended.options === undefined || canonicalJson(extended.options) !== canonicalJson(expectedOptions)) {
    problems.push("options")
  }
  if (expectedMcpStatus === undefined) {
    if (Object.hasOwn(extended, "mcpStatus")) problems.push("mcpStatus")
  } else if (extended.mcpStatus === undefined || canonicalJson(extended.mcpStatus) !== canonicalJson(expectedMcpStatus)) {
    problems.push("mcpStatus")
  }
  return problems
}

function resultProblems(
  result: unknown,
  reference: FixtureExpectation,
  expectedOptions: Readonly<Record<string, unknown>> | undefined,
  expectedMcpStatus: Readonly<Record<string, BrowseMcpStatus>> | undefined,
): string[] {
  if (!plain(result)) return ["result is not an object"]
  const record = result as Record<string, unknown>
  if (!Object.isFrozen(record)) return ["result is not frozen"]
  const fieldProblem = ownDataFieldProblem(record, PUBLIC_FIXTURE_KEYS)
  if (fieldProblem !== undefined) return [fieldProblem]
  for (const key of REQUIRED_FIXTURE_KEYS) if (!Object.hasOwn(record, key)) return [`missing field ${key}`]
  if (!deepFrozen(record)) return ["result public contents are not recursively frozen data properties"]
  if (record.kind !== reference.kind) return ["kind"]
  if (record.plugin !== reference.plugin) return ["plugin"]
  if (!Array.isArray(record.accounts) || canonicalJson(record.accounts) !== canonicalJson(reference.accounts)) return ["accounts"]
  if (!plain(record.state) || canonicalJson(record.state) !== canonicalJson(reference.state)) return ["state"]
  if (!plain(record.inputs) || canonicalJson(record.inputs) !== canonicalJson(reference.inputs)) return ["inputs"]
  if (!plain(record.expectedEffects) || canonicalJson(record.expectedEffects) !== canonicalJson(reference.expectedEffects)) {
    return ["expectedEffects"]
  }
  if (Object.hasOwn(record, "options")) {
    const expected = expectedOptions ?? {}
    if (!plain(record.options) || canonicalJson(record.options) !== canonicalJson(expected)) return ["options"]
  }
  if (Object.hasOwn(record, "mcpStatus")) {
    const expected = expectedMcpStatus ?? {}
    if (!plain(record.mcpStatus) || canonicalJson(record.mcpStatus) !== canonicalJson(expected)) return ["mcpStatus"]
  }
  return []
}

interface SpecSnapshot {
  readonly plugin: string
  readonly accounts: string
  readonly state: string
  readonly inputs: string
  readonly expectedEffects: string
  readonly tools: string
  readonly answerAsk: unknown
  readonly call: unknown
  readonly options: string
  readonly mcpStatus: string
}

function specSnapshot(spec: SyntheticProviderFixtureSpec): SpecSnapshot {
  const extended = spec as ExtendedBrowseFixtureSpec
  return {
    plugin: spec.plugin,
    accounts: canonicalJson(spec.accounts ?? []),
    state: canonicalJson(spec.state ?? {}),
    inputs: canonicalJson(spec.inputs ?? {}),
    expectedEffects: canonicalJson(spec.expectedEffects ?? {}),
    tools: canonicalJson(spec.mcp?.tools ?? []),
    answerAsk: spec.answerAsk,
    call: spec.mcp?.call,
    options: Object.hasOwn(extended, "options") ? canonicalJson(extended.options) : "absent",
    mcpStatus: Object.hasOwn(extended, "mcpStatus") ? canonicalJson(extended.mcpStatus) : "absent",
  }
}

function snapshotProblems(before: SpecSnapshot, after: SpecSnapshot): string[] {
  const problems: string[] = []
  for (const key of Object.keys(before) as readonly (keyof SpecSnapshot)[]) {
    if (before[key] !== after[key]) problems.push(key)
  }
  return problems
}

/**
 * Build the exact fixture with any matching public `syntheticProviderFixture` factory. The independent complete
 * pre-factory expectation and the supplied spec (including callbacks and opt-in controls) are cloned and deeply frozen
 * before the factory runs; the factory receives the spec as its sole argument once. The returned public fixture is
 * checked for exact own enumerable frozen data descriptors, exact public fields, recursive freezing, absent uncertainty
 * and allowed `options`/`mcpStatus` values. Trust lives in the caller's matching kit verifier, never in a marker copied
 * here; hidden adapters and tool declarations are verified through an instrumented copy of the originating kit.
 */
export function createFixture(factory?: BrowseFixtureFactory, controls?: BrowseFixtureControls): SyntheticProviderFixture
export function createFixture(controls: BrowseFixtureControls): SyntheticProviderFixture
export function createFixture(
  factoryOrControls: BrowseFixtureFactory | BrowseFixtureControls = syntheticProviderFixture,
  maybeControls: BrowseFixtureControls = {},
): SyntheticProviderFixture {
  const factory = typeof factoryOrControls === "function" ? factoryOrControls : syntheticProviderFixture
  const controls = checkControls(typeof factoryOrControls === "function" ? maybeControls : factoryOrControls)
  const reference = freezeValue<FixtureExpectation>({
    kind: "synthetic-provider-fixture",
    plugin: BROWSE_FIXTURE_REFERENCE.plugin,
    accounts: clone(BROWSE_FIXTURE_REFERENCE.accounts) as readonly unknown[],
    state: clone(BROWSE_FIXTURE_REFERENCE.state) as unknown as Record<string, unknown>,
    inputs: clone(BROWSE_FIXTURE_REFERENCE.inputs),
    expectedEffects: clone(BROWSE_FIXTURE_REFERENCE.expectedEffects),
  })
  const referenceJson = canonicalJson(reference)
  const expectedOptions = controls.options === undefined ? undefined : freezeValue(clone(controls.options))
  const expectedMcpStatus = controls.mcpStatus === undefined ? undefined : freezeValue(clone(controls.mcpStatus))
  const spec: ExtendedBrowseFixtureSpec = freezeValue({
    plugin: reference.plugin,
    accounts: clone(reference.accounts) as SyntheticProviderFixtureSpec["accounts"],
    state: clone(reference.state),
    inputs: clone(reference.inputs),
    expectedEffects: clone(reference.expectedEffects) as SyntheticProviderFixtureSpec["expectedEffects"],
    answerAsk: browseAnswerAsk,
    mcp: {
      tools: clone(BROWSE_FIXTURE_REFERENCE.mcpTools),
      call: callBrowseMcp,
    },
    ...(expectedOptions === undefined ? {} : { options: clone(expectedOptions) }),
    ...(expectedMcpStatus === undefined ? {} : { mcpStatus: clone(expectedMcpStatus) }),
  })
  const beforeProblems = specProblems(spec, reference, expectedOptions, expectedMcpStatus)
  if (beforeProblems.length > 0) {
    throw new Error(`SYNTHETIC_FIXTURE_INVALID: the fixture spec differs from its immutable pre-factory reference (${beforeProblems.join(", ")})`)
  }
  const beforeSpec = specSnapshot(spec)
  const result = factory(spec as SyntheticProviderFixtureSpec)
  if (factory === syntheticProviderFixture && !isTrustedSyntheticFixture(result)) {
    throw new Error("SYNTHETIC_FIXTURE_UNTRUSTED: the pinned public factory returned an untrusted fixture")
  }
  const afterProblems = resultProblems(result, reference, expectedOptions, expectedMcpStatus)
  if (afterProblems.length > 0) {
    throw new Error(`SYNTHETIC_FIXTURE_INVALID: the supplied factory result differs from its immutable pre-factory reference (${afterProblems.join(", ")})`)
  }
  if (canonicalJson(reference) !== referenceJson) {
    throw new Error("SYNTHETIC_FIXTURE_INVALID: the immutable pre-factory reference changed during creation")
  }
  const afterSpec = specSnapshot(spec)
  const changed = snapshotProblems(beforeSpec, afterSpec)
  if (changed.length > 0) {
    throw new Error(`SYNTHETIC_FIXTURE_INVALID: the supplied spec was changed during factory creation (${changed.join(", ")})`)
  }
  return result
}

/** Deterministic fake person answer for conformance permission asks. */
export function browseAnswerAsk(ask: SyntheticAsk): SyntheticAskDecision {
  return ask.probe === "refusal" ? "deny" : "approve"
}

/** The trusted programmatic fixture, consumable by the public conformance surface. */
export const browseSyntheticFixture: SyntheticProviderFixture = createFixture()

export { callBrowseMcp }