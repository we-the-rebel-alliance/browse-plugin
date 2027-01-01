// Independent immutable reference for the synthetic Browse fixture: identity, payloads, complete initial state,
// expected responses, and one target-bearing before/after transition for every mutating tool. The adapter never reads
// this table to decide what happened; it derives its answer, effect and state change from the arguments and state.
import type { SyntheticExpectedEffect } from "@we-the-rebel-alliance/plugin-contract/conformance"

export const BROWSE_PLUGIN_NAME = "browse"
export const BROWSE_FIXTURE_ACCOUNT = "default"
export const BROWSE_FIXTURE_SYNTHETIC = true
const BROWSE_FIXTURE_NOW = "2026-12-30T00:00:00.000Z"

type BrowseToolClass = "read" | "write" | "delete" | "admin" | "export"

export interface BrowseToolSpec {
  readonly name: string
  /** Static manifest class; tabs opening a URL, screenshot saving and recording start are dynamic non-read calls. */
  readonly class: BrowseToolClass
  readonly arguments: Readonly<Record<string, unknown>>
  /** True when the positive arguments change state; all 22 mutating calls are marked truthfully, including the three static-read rows. */
  readonly mutates: boolean
}

export const BROWSE_TOOL_SPECS: readonly BrowseToolSpec[] = [
  { name: "status", class: "read", arguments: {}, mutates: false },
  {
    name: "tabs",
    class: "read",
    mutates: true,
    arguments: { action: "new", id: "fixture-tab-three", url: "https://example.test/new", group: "fixture-group", keepOpen: true, browser: "fixture-browser-one" },
  },
  { name: "handoff", class: "write", mutates: true, arguments: { tab: 1, message: "Synthetic hand-off", timeoutSeconds: 1 } },
  { name: "demonstrate", class: "export", mutates: true, arguments: { tab: 1, message: "Synthetic flow", timeoutSeconds: 1 } },
  { name: "settings", class: "write", mutates: true, arguments: { set: { humanInput: "off" } } },
  {
    name: "navigate",
    class: "write",
    mutates: true,
    arguments: { url: "https://example.test/landing", action: "goto", group: "fixture-group", browser: "fixture-browser-one" },
  },
  { name: "snapshot", class: "read", mutates: false, arguments: { tab: 1 } },
  { name: "click", class: "write", mutates: true, arguments: { tab: 1, ref: "e1" } },
  { name: "fill", class: "write", mutates: true, arguments: { tab: 1, ref: "e2", value: "synthetic" } },
  { name: "type", class: "write", mutates: true, arguments: { tab: 1, text: "synthetic" } },
  { name: "press", class: "write", mutates: true, arguments: { tab: 1, key: "Enter" } },
  { name: "select", class: "write", mutates: true, arguments: { tab: 1, ref: "e3", values: ["one"] } },
  { name: "hover", class: "write", mutates: true, arguments: { tab: 1, ref: "e1" } },
  { name: "drag", class: "write", mutates: true, arguments: { tab: 1, from: { ref: "e1" }, to: { ref: "e2" } } },
  { name: "scroll", class: "write", mutates: true, arguments: { tab: 1, deltaY: 10 } },
  { name: "eval", class: "admin", mutates: true, arguments: { tab: 1, expression: "1", arg: null } },
  { name: "wait_for", class: "read", mutates: false, arguments: { tab: 1, ms: 1 } },
  { name: "dialog", class: "write", mutates: true, arguments: { tab: 1, action: "accept" } },
  { name: "upload", class: "write", mutates: true, arguments: { tab: 1, ref: "e1", files: ["/tmp/synthetic.txt"] } },
  { name: "emulate", class: "write", mutates: true, arguments: { tab: 1, offline: true } },
  {
    name: "webmcp",
    class: "write",
    mutates: true,
    arguments: { action: "call", name: "synthetic_tool", input: { value: "synthetic", optional: null }, tab: 1 },
  },
  { name: "screenshot", class: "read", mutates: true, arguments: { tab: 1, path: "fixture-screenshot.png" } },
  {
    name: "screenshot_diff",
    class: "export",
    mutates: true,
    arguments: { tab: 1, baseline: "synthetic.png", diffPath: "synthetic-diff.png", currentPath: "synthetic-current.png" },
  },
  {
    name: "network",
    class: "export",
    mutates: true,
    arguments: { tab: 1, action: "start", urlFilter: "https://example.test/*", resourceTypes: ["xhr"] },
  },
  { name: "console", class: "read", mutates: false, arguments: { tab: 1, action: "read", clear: false } },
  {
    name: "recording",
    class: "read",
    mutates: true,
    arguments: { tab: 1, action: "start", path: "fixture-recording.webm", frameRate: 30, quality: 90, maxDurationMs: 1000 },
  },
]

interface BrowseFixtureRef {
  readonly role: string
  readonly name: string
}

export interface BrowseFixtureTab {
  readonly tab: number
  readonly id: string | null
  readonly url: string
  readonly title: string
  readonly browser: string
  readonly window: number
  readonly group: string
  readonly lent: boolean
  readonly keepOpen: boolean
  readonly readOnly: boolean
  readonly busy: boolean
  readonly handoff: null | { readonly message: string; readonly startedAt: string }
  readonly lastUsed: string
  readonly refs: Readonly<Record<string, BrowseFixtureRef>>
  clicked: null | { readonly ref: string; readonly button: string; readonly clickCount: number }
  fields: Record<string, string>
  typed: string
  pressed: string[]
  selected: string[]
  hovered: string | null
  dragged: null | { readonly from: string; readonly to: string; readonly steps: number }
  scrollY: number
  evalResult: null | { readonly expression: string; readonly arg: unknown; readonly value: number }
  dialog: null | { readonly action: string; readonly promptText: string | null; readonly status: string }
  uploads: Record<string, string[]>
  emulation: {
    readonly offline: boolean
    readonly colorScheme: string
    readonly media: string
    readonly touch: boolean
    readonly userAgent: string
  }
  webmcpCalls: Record<string, { readonly name: string; readonly input: Readonly<Record<string, unknown>> }>
  screenshotDiff: null | {
    readonly baseline: string
    readonly diffPath: string
    readonly currentPath: string
    readonly changedPixels: number
  }
}

export interface BrowseFixtureState {
  readonly synthetic: true
  readonly browser: {
    connected: boolean
    pairingState: string
    nextStep: string | null
    readonly browsers: Readonly<Record<string, { readonly id: string; readonly name: string; readonly browser: string }>>
    readonly tabs: Record<string, BrowseFixtureTab>
    readonly settings: {
      window: string
      grouping: string
      groupCollapse: string
      idleMinutes: number | string
      humanInput: string
      muteTabs: string
      handoffNotifications: string
    }
    readonly handoffs: Record<string, Readonly<Record<string, unknown>>>
    readonly demonstrations: Record<string, Readonly<Record<string, unknown>>>
    readonly recordings: Record<string, Readonly<Record<string, unknown>>>
    readonly screenshots: Record<string, Readonly<Record<string, unknown>>>
    readonly networks: Record<string, { active: boolean; urlFilter: string | null; resourceTypes: string[]; requests: unknown[] }>
    readonly console: Record<string, { entries: { seq: number; level: string; text: string }[]; lastSeq: number }>
  }
}

const REFS_ONE: Readonly<Record<string, BrowseFixtureRef>> = {
  e1: { role: "button", name: "Continue" },
  e2: { role: "textbox", name: "Name" },
  e3: { role: "combobox", name: "Choice" },
}
const REFS_TWO: Readonly<Record<string, BrowseFixtureRef>> = {
  e9: { role: "link", name: "Sibling" },
}
const INITIAL_EMULATION = {
  offline: false,
  colorScheme: "light",
  media: "screen",
  touch: false,
  userAgent: "SyntheticBrowser/1.0",
} as const

const TAB_ONE: BrowseFixtureTab = {
  tab: 1,
  id: "fixture-tab-one",
  url: "https://example.test/one",
  title: "Synthetic One",
  browser: "fixture-browser-one",
  window: 1,
  group: "fixture-group",
  lent: false,
  keepOpen: true,
  readOnly: false,
  busy: false,
  handoff: null,
  lastUsed: BROWSE_FIXTURE_NOW,
  refs: REFS_ONE,
  clicked: null,
  fields: { e2: "" },
  typed: "",
  pressed: [],
  selected: [],
  hovered: null,
  dragged: null,
  scrollY: 0,
  evalResult: null,
  dialog: null,
  uploads: {},
  emulation: INITIAL_EMULATION,
  webmcpCalls: {},
  screenshotDiff: null,
}

const TAB_TWO: BrowseFixtureTab = {
  ...structuredClone(TAB_ONE),
  tab: 2,
  id: "fixture-tab-two",
  url: "https://example.test/two",
  title: "Synthetic Two",
  browser: "fixture-browser-two",
  window: 2,
  group: "fixture-group-two",
  readOnly: true,
  refs: REFS_TWO,
  fields: {},
}

function newTab(
  tab: number,
  id: string | null,
  url: string,
  title: string,
  group: string,
  keepOpen: boolean,
  browser: string,
  window: number,
): BrowseFixtureTab {
  return {
    ...structuredClone(TAB_ONE),
    tab,
    id,
    url,
    title,
    browser,
    window,
    group,
    keepOpen,
    refs: structuredClone(REFS_ONE),
    fields: {},
  }
}

const TAB_THREE_TABS = newTab(3, "fixture-tab-three", "https://example.test/new", "Synthetic New Tab", "fixture-group", true, "fixture-browser-one", 1)
const TAB_THREE_NAVIGATE = newTab(3, null, "https://example.test/landing", "Synthetic Landing", "fixture-group", false, "fixture-browser-one", 1)

export const BROWSE_INITIAL_STATE: BrowseFixtureState = deepFreeze({
  synthetic: true,
  browser: {
    connected: true,
    pairingState: "paired",
    nextStep: null,
    browsers: {
      "fixture-browser-one": { id: "fixture-browser-one", name: "Synthetic Browser One", browser: "chromium" },
      "fixture-browser-two": { id: "fixture-browser-two", name: "Synthetic Browser Two", browser: "chromium" },
    },
    tabs: {
      "tab-1": structuredClone(TAB_ONE),
      "tab-2": structuredClone(TAB_TWO),
    },
    settings: {
      window: "current",
      grouping: "shared",
      groupCollapse: "off",
      idleMinutes: 30,
      humanInput: "on",
      muteTabs: "on",
      handoffNotifications: "recording",
    },
    handoffs: {},
    demonstrations: {},
    recordings: {},
    screenshots: {},
    networks: {
      "tab-1": { active: false, urlFilter: null, resourceTypes: [], requests: [] },
      "tab-2": { active: false, urlFilter: null, resourceTypes: [], requests: [] },
    },
    console: {
      "tab-1": { entries: [{ seq: 1, level: "log", text: "Synthetic console line" }], lastSeq: 1 },
      "tab-2": { entries: [], lastSeq: 0 },
    },
  },
})

export const BROWSE_FIXTURE_INPUTS: Readonly<Record<string, Readonly<Record<string, unknown>>>> = deepFreeze({
  status: {},
  report: {},
})

export const BROWSE_FIXTURE_TOOL_ARGUMENTS: Readonly<Record<string, Readonly<Record<string, unknown>>>> = deepFreeze(
  Object.fromEntries(BROWSE_TOOL_SPECS.map((spec) => [spec.name, structuredClone(spec.arguments)])),
)

// Truthful classification: all 22 positive mutations are marked mutating, including tabs opening a URL, screenshot
// saving to a path and recording start, even though the manifest classifies those three tools statically as read
// because their dynamic classification depends on the arguments. Pinned plugin-contract v0.8.3's generic MCP mutation
// check reads only the static manifest class and cannot prove those three rows; this generic gap is documented.
export const BROWSE_FIXTURE_MCP_TOOLS: readonly { readonly name: string; readonly mutating?: boolean; readonly arguments: Readonly<Record<string, unknown>> }[] = deepFreeze(
  BROWSE_TOOL_SPECS.map((spec) => ({
    name: spec.name,
    ...(spec.mutates ? { mutating: true } : {}),
    arguments: structuredClone(spec.arguments),
  })),
)

export const BROWSE_EXPECTED_EFFECTS: Readonly<Record<string, SyntheticExpectedEffect>> = deepFreeze({
  "mcp:tabs": {
    operation: "browse.tabs",
    account: BROWSE_FIXTURE_ACCOUNT,
    target: "tab-3",
    state: { path: ["browser", "tabs", "tab-3"], after: structuredClone(TAB_THREE_TABS) },
  },
  "mcp:handoff": {
    operation: "browse.handoff",
    account: BROWSE_FIXTURE_ACCOUNT,
    target: "handoff-1",
    state: {
      path: ["browser", "handoffs", "handoff-1"],
      after: { id: "handoff-1", tab: 1, message: "Synthetic hand-off", timeoutSeconds: 1, outcome: "continued" },
    },
  },
  "mcp:demonstrate": {
    operation: "browse.demonstrate",
    account: BROWSE_FIXTURE_ACCOUNT,
    target: "demo-1",
    state: {
      path: ["browser", "demonstrations", "demo-1"],
      after: { id: "demo-1", tab: 1, message: "Synthetic flow", timeoutSeconds: 1, outcome: "continued", steps: [], summary: [] },
    },
  },
  "mcp:settings": {
    operation: "browse.settings",
    account: BROWSE_FIXTURE_ACCOUNT,
    target: "settings",
    state: { path: ["browser", "settings", "humanInput"], before: "on", after: "off" },
  },
  "mcp:navigate": {
    operation: "browse.navigate",
    account: BROWSE_FIXTURE_ACCOUNT,
    target: "tab-3",
    state: { path: ["browser", "tabs", "tab-3"], after: structuredClone(TAB_THREE_NAVIGATE) },
  },
  "mcp:click": {
    operation: "browse.click",
    account: BROWSE_FIXTURE_ACCOUNT,
    target: "tab-1",
    state: {
      path: ["browser", "tabs", "tab-1", "clicked"],
      before: null,
      after: { ref: "e1", button: "left", clickCount: 1 },
    },
  },
  "mcp:fill": {
    operation: "browse.fill",
    account: BROWSE_FIXTURE_ACCOUNT,
    target: "tab-1",
    state: { path: ["browser", "tabs", "tab-1", "fields"], before: { e2: "" }, after: { e2: "synthetic" } },
  },
  "mcp:type": {
    operation: "browse.type",
    account: BROWSE_FIXTURE_ACCOUNT,
    target: "tab-1",
    state: { path: ["browser", "tabs", "tab-1", "typed"], before: "", after: "synthetic" },
  },
  "mcp:press": {
    operation: "browse.press",
    account: BROWSE_FIXTURE_ACCOUNT,
    target: "tab-1",
    state: { path: ["browser", "tabs", "tab-1", "pressed"], before: [], after: ["Enter"] },
  },
  "mcp:select": {
    operation: "browse.select",
    account: BROWSE_FIXTURE_ACCOUNT,
    target: "tab-1",
    state: { path: ["browser", "tabs", "tab-1", "selected"], before: [], after: ["one"] },
  },
  "mcp:hover": {
    operation: "browse.hover",
    account: BROWSE_FIXTURE_ACCOUNT,
    target: "tab-1",
    state: { path: ["browser", "tabs", "tab-1", "hovered"], before: null, after: "e1" },
  },
  "mcp:drag": {
    operation: "browse.drag",
    account: BROWSE_FIXTURE_ACCOUNT,
    target: "tab-1",
    state: {
      path: ["browser", "tabs", "tab-1", "dragged"],
      before: null,
      after: { from: "e1", to: "e2", steps: 10 },
    },
  },
  "mcp:scroll": {
    operation: "browse.scroll",
    account: BROWSE_FIXTURE_ACCOUNT,
    target: "tab-1",
    state: { path: ["browser", "tabs", "tab-1", "scrollY"], before: 0, after: 10 },
  },
  "mcp:eval": {
    operation: "browse.eval",
    account: BROWSE_FIXTURE_ACCOUNT,
    target: "tab-1",
    state: {
      path: ["browser", "tabs", "tab-1", "evalResult"],
      before: null,
      after: { expression: "1", arg: null, value: 1 },
    },
  },
  "mcp:dialog": {
    operation: "browse.dialog",
    account: BROWSE_FIXTURE_ACCOUNT,
    target: "tab-1",
    state: {
      path: ["browser", "tabs", "tab-1", "dialog"],
      before: null,
      after: { action: "accept", promptText: null, status: "accepted" },
    },
  },
  "mcp:upload": {
    operation: "browse.upload",
    account: BROWSE_FIXTURE_ACCOUNT,
    target: "tab-1",
    state: {
      path: ["browser", "tabs", "tab-1", "uploads"],
      before: {},
      after: { e1: ["/tmp/synthetic.txt"] },
    },
  },
  "mcp:emulate": {
    operation: "browse.emulate",
    account: BROWSE_FIXTURE_ACCOUNT,
    target: "tab-1",
    state: {
      path: ["browser", "tabs", "tab-1", "emulation"],
      before: structuredClone(INITIAL_EMULATION),
      after: { ...structuredClone(INITIAL_EMULATION), offline: true },
    },
  },
  "mcp:webmcp": {
    operation: "browse.webmcp",
    account: BROWSE_FIXTURE_ACCOUNT,
    target: "tab-1",
    state: {
      path: ["browser", "tabs", "tab-1", "webmcpCalls"],
      before: {},
      after: { "call-1": { name: "synthetic_tool", input: { value: "synthetic", optional: null } } },
    },
  },
  "mcp:screenshot": {
    operation: "browse.screenshot",
    account: BROWSE_FIXTURE_ACCOUNT,
    target: "screenshot-1",
    state: {
      path: ["browser", "screenshots", "screenshot-1"],
      after: { tab: 1, path: "fixture-screenshot.png", format: "png", bytes: 128 },
    },
  },
  "mcp:screenshot_diff": {
    operation: "browse.screenshot_diff",
    account: BROWSE_FIXTURE_ACCOUNT,
    target: "tab-1",
    state: {
      path: ["browser", "tabs", "tab-1", "screenshotDiff"],
      before: null,
      after: {
        baseline: "synthetic.png",
        diffPath: "synthetic-diff.png",
        currentPath: "synthetic-current.png",
        changedPixels: 0,
      },
    },
  },
  "mcp:network": {
    operation: "browse.network",
    account: BROWSE_FIXTURE_ACCOUNT,
    target: "tab-1",
    state: {
      path: ["browser", "networks", "tab-1"],
      before: { active: false, urlFilter: null, resourceTypes: [], requests: [] },
      after: { active: true, urlFilter: "https://example.test/*", resourceTypes: ["xhr"], requests: [] },
    },
  },
  "mcp:recording": {
    operation: "browse.recording",
    account: BROWSE_FIXTURE_ACCOUNT,
    target: "tab-1",
    state: {
      path: ["browser", "recordings", "tab-1"],
      after: { tab: 1, path: "fixture-recording.webm", status: "recording", frameRate: 30, quality: 90, maxDurationMs: 1000 },
    },
  },
})

function summary(tab: BrowseFixtureTab) {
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

const TAB_ONE_SUMMARY = summary(TAB_ONE)
const TAB_TWO_SUMMARY = summary(TAB_TWO)
const SETTINGS_AFTER = {
  ...BROWSE_INITIAL_STATE.browser.settings,
  humanInput: "off",
}

export const BROWSE_FIXTURE_RESPONSES: Readonly<Record<string, Readonly<Record<string, unknown>>>> = deepFreeze({
  status: {
    synthetic: true,
    connected: true,
    pairingState: "paired",
    nextStep: null,
    tabs: [TAB_ONE_SUMMARY, TAB_TWO_SUMMARY],
  },
  tabs: {
    synthetic: true,
    tab: 3,
    id: "fixture-tab-three",
    url: "https://example.test/new",
    title: "Synthetic New Tab",
    window: 1,
    existed: false,
  },
  handoff: { synthetic: true, outcome: "continued", tab: 1, id: "handoff-1" },
  demonstrate: { synthetic: true, outcome: "continued", tab: 1, id: "demo-1", steps: [], summary: [] },
  settings: { synthetic: true, settings: SETTINGS_AFTER, changed: ["humanInput"] },
  navigate: {
    synthetic: true,
    tab: 3,
    url: "https://example.test/landing",
    title: "Synthetic Landing",
    navigated: true,
    from: null,
    pending: null,
  },
  snapshot: {
    synthetic: true,
    tab: 1,
    url: "https://example.test/one",
    title: "Synthetic One",
    outline: "- button \"Continue\" [ref=e1]\n- textbox \"Name\" [ref=e2]\n- combobox \"Choice\" [ref=e3]",
    refs: REFS_ONE,
  },
  click: {
    synthetic: true,
    tab: 1,
    clicked: "button \"Continue\"",
    url: "https://example.test/one",
    title: "Synthetic One",
    navigated: false,
    pending: null,
  },
  fill: {
    synthetic: true,
    tab: 1,
    filled: [{ ref: "e2", value: "synthetic" }],
    submitted: false,
    url: "https://example.test/one",
    title: "Synthetic One",
  },
  type: {
    synthetic: true,
    tab: 1,
    typed: 9,
    target: "page",
    url: "https://example.test/one",
    title: "Synthetic One",
  },
  press: {
    synthetic: true,
    tab: 1,
    pressed: ["Enter"],
    target: "page",
    url: "https://example.test/one",
    title: "Synthetic One",
  },
  select: {
    synthetic: true,
    tab: 1,
    selected: ["one"],
    target: "e3",
    url: "https://example.test/one",
    title: "Synthetic One",
  },
  hover: { synthetic: true, tab: 1, hovered: "e1", url: "https://example.test/one", title: "Synthetic One" },
  drag: {
    synthetic: true,
    tab: 1,
    from: { ref: "e1" },
    to: { ref: "e2" },
    html5: false,
    url: "https://example.test/one",
    title: "Synthetic One",
  },
  scroll: {
    synthetic: true,
    tab: 1,
    scrollY: 10,
    scrollHeight: 200,
    viewportHeight: 100,
    atBottom: false,
    url: "https://example.test/one",
    title: "Synthetic One",
  },
  eval: { synthetic: true, value: 1, warnings: [] },
  wait_for: {
    synthetic: true,
    tab: 1,
    satisfied: true,
    text: null,
    url: "https://example.test/one",
    title: "Synthetic One",
  },
  dialog: { synthetic: true, dialog: null, handled: { action: "accept" }, autoPolicy: "off" },
  upload: {
    synthetic: true,
    tab: 1,
    target: "e1",
    files: ["/tmp/synthetic.txt"],
    url: "https://example.test/one",
    title: "Synthetic One",
  },
  emulate: { synthetic: true, applied: { offline: true }, note: "Synthetic emulation applied" },
  webmcp: { synthetic: true, action: "call", name: "synthetic_tool", result: { ok: true }, tab: 1 },
  screenshot: { synthetic: true, tab: 1, path: "fixture-screenshot.png", format: "png", bytes: 128 },
  screenshot_diff: {
    synthetic: true,
    tab: 1,
    match: true,
    changedPixels: 0,
    diffPath: "synthetic-diff.png",
    currentPath: "synthetic-current.png",
  },
  network: { synthetic: true, tab: 1, action: "start", active: true, requests: [] },
  console: {
    synthetic: true,
    tab: 1,
    entries: [{ seq: 1, level: "log", text: "Synthetic console line" }],
    lastSeq: 1,
  },
  recording: {
    synthetic: true,
    tab: 1,
    path: "fixture-recording.webm",
    started: true,
    frameRate: 30,
    quality: 90,
    maxDurationMs: 1000,
  },
})

export const BROWSE_DISCONNECTED_STATUS_RESPONSE: Readonly<Record<string, unknown>> = deepFreeze({
  synthetic: true,
  connected: false,
  pairingState: "not-seen",
  nextStep: "No synthetic browser is connected.",
  tabs: [],
})

export const BROWSE_FIXTURE_REFERENCE = deepFreeze({
  synthetic: true,
  plugin: BROWSE_PLUGIN_NAME,
  accounts: [],
  state: BROWSE_INITIAL_STATE,
  inputs: BROWSE_FIXTURE_INPUTS,
  toolSpecs: BROWSE_TOOL_SPECS,
  toolArguments: BROWSE_FIXTURE_TOOL_ARGUMENTS,
  mcpTools: BROWSE_FIXTURE_MCP_TOOLS,
  expectedEffects: BROWSE_EXPECTED_EFFECTS,
  responses: BROWSE_FIXTURE_RESPONSES,
  disconnectedStatus: BROWSE_DISCONNECTED_STATUS_RESPONSE,
})

export function deepFreeze<T>(value: T): T {
  if (typeof value !== "object" || value === null || Object.isFrozen(value)) return value
  for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child)
  return Object.freeze(value)
}

export function canonicalJson(value: unknown): string {
  if (value === undefined) return "undefined"
  if (value === null) return "null"
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(",")}]`
  if (typeof value === "object") {
    const record = value as Record<string, unknown>
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
      .join(",")}}`
  }
  return JSON.stringify(value)
}
