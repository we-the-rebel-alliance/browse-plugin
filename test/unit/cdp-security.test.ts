// Fail-closed security verification against the real shipped `managed-extension/background.js` bundle
// (Decision 0062 / Gate A7): CDP cookie/storage/Browser/Target deny-list, explicit tab grants,
// cross-origin child target isolation, and network event header/cookie redaction.
import { afterAll, beforeAll, describe, expect, test } from "vitest"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { readExtensionPin, verifyExtension } from "../../src/provider/extension.js"

const root = fileURLToPath(new URL("../..", import.meta.url))
const extensionDir = join(root, "managed-extension")
const manifestDir = join(root, "manifest")
const shippedManifest = JSON.parse(readFileSync(join(extensionDir, "manifest.json"), "utf8")) as Record<string, unknown>
const EXTENSION_ID = "nlcijaokigjjfdofpodlpjfbkhhdkelm"
const RELAY_PORT = 19925
const PAIRING_CONTEXT = "opencode-browser-pairing-v3"

type Listener = (...args: unknown[]) => unknown

class StubEvent {
  readonly listeners: Listener[] = []
  addListener(listener: Listener) {
    this.listeners.push(listener)
  }
  removeListener(listener: Listener) {
    const index = this.listeners.indexOf(listener)
    if (index !== -1) this.listeners.splice(index, 1)
  }
  hasListener(listener: Listener) {
    return this.listeners.includes(listener)
  }
  emit(...args: unknown[]) {
    for (const listener of [...this.listeners]) listener(...args)
  }
}

interface TabRecord {
  id: number
  windowId: number
  url: string
  pendingUrl?: string
  active: boolean
  index: number
  groupId: number
  pinned: boolean
  muted: boolean
  lastAccessed: number
}

interface WindowRecord {
  id: number
  type: string
  state: string
  focused: boolean
  left: number
  top: number
  width: number
  height: number
}

interface GroupRecord {
  id: number
  windowId: number
  title: string
  color: string
  collapsed: boolean
}

function createChromeHarness() {
  let nextId = 100
  const windows = new Map<number, WindowRecord>()
  const tabs = new Map<number, TabRecord>()
  const groups = new Map<number, GroupRecord>()
  const attachedTabs = new Set<number>()
  const attachCalls: { target: { tabId: number }; version: string }[] = []
  const detachCalls: { target: { tabId: number } }[] = []
  const sendCommandCalls: { target: { tabId: number; sessionId?: string }; method: string; params: unknown }[] = []
  const badgeTexts = new Map<number, string>()
  const badgeTitles = new Map<number, string>()
  const onChanged = new StubEvent()
  let focusedWindowId: number | undefined

  const storageArea = (name: string) => {
    const data = new Map<string, unknown>()
    return {
      data,
      async get(keys?: string | string[] | null) {
        const wanted = keys == null ? [...data.keys()] : Array.isArray(keys) ? keys : [keys]
        return Object.fromEntries(wanted.filter((key) => data.has(key)).map((key) => [key, structuredClone(data.get(key))]))
      },
      async set(items: Record<string, unknown>) {
        const changes: Record<string, { oldValue?: unknown; newValue?: unknown }> = {}
        for (const [key, value] of Object.entries(items)) {
          changes[key] = { oldValue: data.get(key), newValue: value }
          data.set(key, structuredClone(value))
        }
        if (Object.keys(changes).length) onChanged.emit(changes, name)
      },
      async remove(keys: string | string[]) {
        const changes: Record<string, { oldValue?: unknown }> = {}
        for (const key of Array.isArray(keys) ? keys : [keys]) {
          if (data.has(key)) {
            changes[key] = { oldValue: data.get(key) }
            data.delete(key)
          }
        }
        if (Object.keys(changes).length) onChanged.emit(changes, name)
      },
    }
  }

  const lenient = <T extends object>(target: T, namespaces = false): T =>
    new Proxy(target, {
      get(object, key, receiver) {
        if (typeof key === "symbol" || key in object) return Reflect.get(object, key, receiver)
        const value = namespaces ? lenient({}) : typeof key === "string" && key.startsWith("on") ? new StubEvent() : async () => undefined
        Reflect.set(object, key, value)
        return value
      },
    })

  const addTab = (windowId: number, url: string, active: boolean) => {
    if (active) for (const other of tabs.values()) if (other.windowId === windowId) other.active = false
    const tab: TabRecord = {
      id: nextId++,
      windowId,
      url,
      active,
      index: [...tabs.values()].filter((entry) => entry.windowId === windowId).length,
      groupId: -1,
      pinned: false,
      muted: false,
      lastAccessed: Date.now(),
    }
    tabs.set(tab.id, tab)
    return tab
  }

  const tabsOf = (windowId: number) => [...tabs.values()].filter((tab) => tab.windowId === windowId).map((tab) => ({ ...tab }))
  const tabUpdatedEvent = new StubEvent()
  const tabRemovedEvent = new StubEvent()
  const groupRemovedEvent = new StubEvent()
  const windowRemovedEvent = new StubEvent()

  const dropEmptyGroups = () => {
    for (const group of [...groups.values()]) {
      if ([...tabs.values()].some((tab) => tab.groupId === group.id)) continue
      groups.delete(group.id)
      groupRemovedEvent.emit({ ...group })
    }
  }

  const debuggerOnEvent = new StubEvent()
  const debuggerOnDetach = new StubEvent()
  const actionOnClicked = new StubEvent()

  const chrome = lenient(
    {
      debugger: lenient({
        onEvent: debuggerOnEvent,
        onDetach: debuggerOnDetach,
        async attach(target: { tabId: number }, version: string) {
          attachCalls.push({ target: { ...target }, version })
          attachedTabs.add(target.tabId)
        },
        async detach(target: { tabId: number }) {
          detachCalls.push({ target: { ...target } })
          attachedTabs.delete(target.tabId)
        },
        async sendCommand(target: { tabId: number; sessionId?: string }, method: string, params?: unknown) {
          sendCommandCalls.push({ target: { ...target }, method, params })
          if (method === "Target.getTargetInfo") return { targetInfo: { targetId: `target-${target.tabId}`, type: "page" } }
          return {}
        },
      }),
      action: lenient({
        onClicked: actionOnClicked,
        async setBadgeText(details: { tabId?: number; text: string }) {
          if (details.tabId !== undefined) {
            if (details.text === "") badgeTexts.delete(details.tabId)
            else badgeTexts.set(details.tabId, details.text)
          }
        },
        async setBadgeBackgroundColor() {},
        async setBadgeTextColor() {},
        async setTitle(details: { tabId?: number; title: string }) {
          if (details.tabId !== undefined) badgeTitles.set(details.tabId, details.title)
        },
      }),
      runtime: lenient({
        id: EXTENSION_ID,
        lastError: undefined,
        getURL: (file: string) => `chrome-extension://${EXTENSION_ID}/${file.replace(/^\//, "")}`,
        getManifest: () => shippedManifest,
        getPlatformInfo: async () => ({ os: "linux", arch: "x86-64", nacl_arch: "x86-64" }),
        sendMessage: async () => undefined,
      }),
      windows: lenient({
        WINDOW_ID_NONE: -1,
        onRemoved: windowRemovedEvent,
        async create(options: { url?: string; focused?: boolean; type?: string; state?: string } = {}) {
          const window: WindowRecord = {
            id: nextId++,
            type: options.type ?? "normal",
            state: options.state ?? "normal",
            focused: options.focused !== false,
            left: 22,
            top: 22,
            width: 800,
            height: 600,
          }
          windows.set(window.id, window)
          if (window.focused) focusedWindowId = window.id
          const tab = addTab(window.id, options.url ?? "about:blank", true)
          return { ...window, tabs: [{ ...tab }] }
        },
        async get(id: number, options: { populate?: boolean } = {}) {
          const window = windows.get(id)
          if (!window) throw new Error(`No window with id: ${id}.`)
          return { ...window, ...(options.populate ? { tabs: tabsOf(window.id) } : {}) }
        },
        async getLastFocused(options: { windowTypes?: string[] } = {}) {
          const window = focusedWindowId === undefined ? undefined : windows.get(focusedWindowId)
          if (!window || (options.windowTypes && !options.windowTypes.includes(window.type))) throw new Error("No last-focused window")
          return { ...window }
        },
        async getAll(options: { windowTypes?: string[]; populate?: boolean } = {}) {
          return [...windows.values()]
            .filter((window) => !options.windowTypes || options.windowTypes.includes(window.type))
            .map((window) => ({ ...window, ...(options.populate ? { tabs: tabsOf(window.id) } : {}) }))
        },
        async update(id: number, change: { focused?: boolean }) {
          const window = windows.get(id)
          if (!window) throw new Error(`No window with id: ${id}.`)
          if (change.focused === true) {
            for (const other of windows.values()) other.focused = other === window
            focusedWindowId = id
          }
          return { ...window }
        },
        async remove(id: number) {
          windows.delete(id)
          for (const tab of tabs.values()) if (tab.windowId === id) tabs.delete(tab.id)
          windowRemovedEvent.emit(id)
          dropEmptyGroups()
        },
      }),
      tabs: lenient({
        onUpdated: tabUpdatedEvent,
        onRemoved: tabRemovedEvent,
        async create(options: { windowId?: number; url?: string; active?: boolean }) {
          const windowId = options.windowId ?? focusedWindowId
          if (windowId === undefined || !windows.has(windowId)) throw new Error(`No window with id: ${windowId}.`)
          return { ...addTab(windowId, options.url ?? "about:blank", options.active !== false) }
        },
        async get(id: number) {
          const tab = tabs.get(id)
          if (!tab) throw new Error(`No tab with id: ${id}.`)
          return { ...tab }
        },
        async query(query: { windowId?: number; active?: boolean; groupId?: number } = {}) {
          return [...tabs.values()]
            .filter((tab) => query.windowId === undefined || tab.windowId === query.windowId)
            .filter((tab) => query.active === undefined || tab.active === query.active)
            .filter((tab) => query.groupId === undefined || tab.groupId === query.groupId)
            .map((tab) => ({ ...tab }))
        },
        async update(id: number, change: Partial<TabRecord>) {
          const tab = tabs.get(id)
          if (!tab) throw new Error(`No tab with id: ${id}.`)
          Object.assign(tab, change)
          return { ...tab }
        },
        async group({ tabIds, groupId }: { tabIds: number | number[]; groupId?: number }) {
          const ids = Array.isArray(tabIds) ? tabIds : [tabIds]
          const id = groupId ?? nextId++
          for (const tabId of ids) {
            const tab = tabs.get(tabId)
            if (!tab) throw new Error(`No tab with id: ${tabId}.`)
            tab.groupId = id
            tabUpdatedEvent.emit(tab.id, { groupId: id }, { ...tab })
          }
          if (!groups.has(id)) groups.set(id, { id, windowId: tabs.get(ids[0]!)!.windowId, title: "", color: "grey", collapsed: false })
          return id
        },
        async ungroup(tabIds: number | number[]) {
          for (const tabId of Array.isArray(tabIds) ? tabIds : [tabIds]) {
            const tab = tabs.get(tabId)
            if (tab && tab.groupId !== -1) {
              tab.groupId = -1
              tabUpdatedEvent.emit(tab.id, { groupId: -1 }, { ...tab })
            }
          }
          dropEmptyGroups()
        },
        async remove(tabIds: number | number[]) {
          for (const tabId of Array.isArray(tabIds) ? tabIds : [tabIds]) {
            const tab = tabs.get(tabId)
            if (!tab) continue
            tabs.delete(tabId)
            tabRemovedEvent.emit(tabId, { windowId: tab.windowId, isWindowClosing: false })
          }
          dropEmptyGroups()
        },
      }),
      tabGroups: lenient({
        TAB_GROUP_ID_NONE: -1,
        onRemoved: groupRemovedEvent,
        async get(id: number) {
          const group = groups.get(id)
          if (!group) throw new Error(`No group with id: ${id}.`)
          return { ...group }
        },
        async query(query: { windowId?: number } = {}) {
          return [...groups.values()].filter((group) => query.windowId === undefined || group.windowId === query.windowId).map((group) => ({ ...group }))
        },
        async update(id: number, change: Partial<GroupRecord>) {
          const group = groups.get(id)
          if (!group) throw new Error(`No group with id: ${id}.`)
          Object.assign(group, change)
          return { ...group }
        },
      }),
      storage: lenient({
        onChanged,
        local: storageArea("local"),
        session: storageArea("session"),
      }),
    },
    true,
  )

  return {
    chrome,
    tabs,
    attachedTabs,
    attachCalls,
    detachCalls,
    sendCommandCalls,
    badgeTexts,
    badgeTitles,
    debuggerOnEvent,
    actionOnClicked,
  }
}

class FakeWebSocket {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSING = 2
  static readonly CLOSED = 3
  static readonly instances: FakeWebSocket[] = []

  readyState = FakeWebSocket.CONNECTING
  onopen: ((event: unknown) => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null
  onclose: ((event: { code: number; reason: string; wasClean: boolean }) => void) | null = null
  readonly url: string
  readonly sent: string[] = []

  constructor(url: string) {
    this.url = url
    FakeWebSocket.instances.push(this)
  }

  send(message: string) {
    this.sent.push(message)
  }

  receive(payload: unknown) {
    this.onmessage?.({ data: JSON.stringify(payload) })
  }

  close(code = 1000, reason = "") {
    if (this.readyState === FakeWebSocket.CLOSED) return
    this.readyState = FakeWebSocket.CLOSED
    queueMicrotask(() => this.onclose?.({ code, reason, wasClean: true }))
  }
}

async function pairingProof(token: string, role: "relay" | "extension", port: number, ownNonce: string, peerNonce: string): Promise<string> {
  const encoder = new TextEncoder()
  const key = await crypto.subtle.importKey("raw", encoder.encode(token), { name: "HMAC", hash: "SHA-256" }, false, ["sign"])
  const message = `${PAIRING_CONTEXT}|${role}|127.0.0.1:${port}/extension|${peerNonce}|${ownNonce}`
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(message)))
  let binary = ""
  for (const byte of sig) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

async function waitUntil(check: () => boolean, what: string) {
  for (let attempt = 0; attempt < 200; attempt++) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error(`timed out waiting for ${what}`)
}

describe("shipped managed-extension/background.js fail-closed CDP security (Gate A7)", () => {
  const harness = createChromeHarness()
  const globals = globalThis as { chrome?: unknown; WebSocket?: unknown; fetch?: typeof fetch }
  const saved = {
    chrome: globals.chrome,
    WebSocket: globals.WebSocket,
    fetch: globals.fetch,
    setInterval: globalThis.setInterval,
    setTimeout: globalThis.setTimeout,
  }
  const trackedIntervals = new Set<ReturnType<typeof setInterval>>()
  const trackedTimeouts = new Set<ReturnType<typeof setTimeout>>()
  let socket!: FakeWebSocket
  let nextRpcId = 1
  let ungrantedTabId = -1
  let grantedTabId = -1

  const parsedSent = () => socket.sent.map((raw) => JSON.parse(raw) as Record<string, unknown>)

  async function rpc(method: string, params: Record<string, unknown> = {}): Promise<{ id: number; result?: Record<string, unknown>; error?: string }> {
    const id = nextRpcId++
    socket.receive({ id, method, params })
    await waitUntil(() => parsedSent().some((msg) => msg.id === id), `RPC reply for ${method} (#${id})`)
    return parsedSent().find((msg) => msg.id === id) as { id: number; result?: Record<string, unknown>; error?: string }
  }

  async function ensureGrantedTab(): Promise<number> {
    if (grantedTabId !== -1) return grantedTabId
    const created = await rpc("tabs.create", { url: "https://app.example/dashboard" })
    expect(created.error).toBeUndefined()
    grantedTabId = Number(created.result?.tabId)
    const attached = await rpc("debugger.attach", { tabId: grantedTabId, agent: true })
    expect(attached.error).toBeUndefined()
    await waitUntil(() => harness.badgeTexts.get(grantedTabId) === "ON", "ON badge after agent attach")
    return grantedTabId
  }

  beforeAll(async () => {
    globals.chrome = harness.chrome
    globals.WebSocket = FakeWebSocket
    const realFetch = saved.fetch!
    globals.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" || input instanceof URL ? String(input) : input.url
      if (url.startsWith("chrome-extension://")) return new Response("not found", { status: 404 })
      return realFetch(input, init)
    }) as typeof fetch
    globalThis.setInterval = ((handler: Parameters<typeof saved.setInterval>[0], timeout?: number, ...args: unknown[]) => {
      const handle = saved.setInterval(handler, timeout, ...(args as []))
      handle.unref?.()
      trackedIntervals.add(handle)
      return handle
    }) as typeof setInterval
    globalThis.setTimeout = ((handler: Parameters<typeof saved.setTimeout>[0], timeout?: number, ...args: unknown[]) => {
      const handle = saved.setTimeout(handler, timeout, ...(args as []))
      handle.unref?.()
      trackedTimeouts.add(handle)
      return handle
    }) as typeof setTimeout

    const win = await harness.chrome.windows.create({ url: "https://mail.example/inbox", focused: true })
    ungrantedTabId = win.tabs[0]!.id
    const relayAuth = crypto.randomUUID()
    await harness.chrome.storage.local.set({
      agentRelayPort: RELAY_PORT,
      agentRelayTokens: { [`127.0.0.1:${RELAY_PORT}`]: relayAuth },
    })

    const backgroundUrl = pathToFileURL(join(extensionDir, "background.js")).href
    await import(/* @vite-ignore */ backgroundUrl)

    await waitUntil(() => FakeWebSocket.instances.length > 0, "extension WebSocket dial")
    socket = FakeWebSocket.instances[0]!
    socket.readyState = FakeWebSocket.OPEN
    socket.onopen?.({})

    await waitUntil(() => parsedSent().some((msg) => msg.method === "hello"), "extension hello message")
    const hello = parsedSent().find((msg) => msg.method === "hello") as { params: { pairing: { nonce: string } } }
    const relayNonce = crypto.randomUUID()
    const proof = await pairingProof(relayAuth, "relay", RELAY_PORT, relayNonce, hello.params.pairing.nonce)
    socket.receive({
      method: "auth.challenge",
      params: { nonce: relayNonce, proof, protocol: { min: 3, version: 3 } },
    })
    await waitUntil(() => parsedSent().some((msg) => msg.method === "ready"), "extension ready message")
  })

  afterAll(() => {
    for (const handle of trackedIntervals) clearInterval(handle)
    for (const handle of trackedTimeouts) clearTimeout(handle)
    globals.chrome = saved.chrome
    globals.WebSocket = saved.WebSocket
    globals.fetch = saved.fetch
    globalThis.setInterval = saved.setInterval
    globalThis.setTimeout = saved.setTimeout
  })

  test("the shipped managed-extension matches manifest/extension.json v0.1.1 pin", () => {
    const pin = readExtensionPin(manifestDir)
    expect(pin.version).toBe("0.1.1")
    expect(shippedManifest.version).toBe("0.1.1")
    expect(verifyExtension(extensionDir, pin)).toBeUndefined()
  })

  test("rejects debugger.attach and debugger.sendCommand on an ungranted tab with TAB_NOT_GRANTED", async () => {
    harness.attachCalls.length = 0
    harness.sendCommandCalls.length = 0

    const attachReply = await rpc("debugger.attach", { tabId: ungrantedTabId })
    expect(attachReply.error).toContain("TAB_NOT_GRANTED")
    expect(harness.attachCalls).toEqual([])

    const sendReply = await rpc("debugger.sendCommand", {
      tabId: ungrantedTabId,
      method: "Runtime.evaluate",
      params: { expression: "document.cookie" },
    })
    expect(sendReply.error).toContain("TAB_NOT_GRANTED")
    expect(harness.sendCommandCalls).toEqual([])
  })

  test("rejects restricted browser and extension URLs with TAB_RESTRICTED", async () => {
    harness.attachCalls.length = 0
    harness.sendCommandCalls.length = 0

    for (const restrictedUrl of [
      "chrome://extensions",
      `chrome-extension://${EXTENSION_ID}/settings.html`,
      "devtools://devtools/bundled/inspector.html",
    ]) {
      const createReply = await rpc("tabs.create", { url: restrictedUrl })
      expect(createReply.error).toContain("TAB_RESTRICTED")
    }
    expect(harness.attachCalls).toEqual([])
    expect(harness.sendCommandCalls).toEqual([])
  })

  test("grants a tab via toolbar click or tabs.create, displays the visible ON badge on attach, and revokes on second click", async () => {
    // 1. Toolbar grant on an existing user tab
    const sentBefore = socket.sent.length
    const userTab = harness.tabs.get(ungrantedTabId)!
    harness.actionOnClicked.emit({ ...userTab })
    await waitUntil(
      () => socket.sent.slice(sentBefore).some((raw) => (JSON.parse(raw) as { method?: string }).method === "toolbar.clicked"),
      "toolbar.clicked notification",
    )
    const toolbarAttach = await rpc("debugger.attach", { tabId: ungrantedTabId })
    expect(toolbarAttach.error).toBeUndefined()
    await waitUntil(() => harness.badgeTexts.get(ungrantedTabId) === "ON", "ON badge after toolbar attach")

    // Second toolbar click revokes the grant immediately
    const sentBeforeSecondClick = socket.sent.length
    harness.actionOnClicked.emit({ ...userTab })
    await waitUntil(
      () => socket.sent.slice(sentBeforeSecondClick).some((raw) => (JSON.parse(raw) as { method?: string }).method === "toolbar.clicked"),
      "second toolbar.clicked notification",
    )
    const deniedAfterToolbarRevoke = await rpc("debugger.sendCommand", { tabId: ungrantedTabId, method: "DOM.getDocument" })
    expect(deniedAfterToolbarRevoke.error).toContain("TAB_NOT_GRANTED")

    // Clean up relay attachment and badge via debugger.detach
    const detachReply = await rpc("debugger.detach", { tabId: ungrantedTabId })
    expect(detachReply.error).toBeUndefined()
    await waitUntil(() => !harness.badgeTexts.has(ungrantedTabId), "badge cleared after detach")

    // 2. Fresh agent tab via tabs.create
    const tabId = await ensureGrantedTab()
    expect(tabId).toBeGreaterThan(0)
  })

  test("rejects cookie, storage, Fetch.*, Browser.*, disallowed Target.*, and evasion CDP commands fail-closed with CDP_METHOD_DENIED", async () => {
    const tabId = await ensureGrantedTab()
    harness.sendCommandCalls.length = 0

    const deniedMethods: Array<{ method: string; params?: Record<string, unknown> }> = [
      { method: "Network.getAllCookies" },
      { method: "Network.getCookies" },
      { method: "Storage.getCookies" },
      { method: "Page.getCookies" },
      { method: "Network.setCookie", params: { name: "a", value: "b" } },
      { method: "Network.setCookies", params: { cookies: [] } },
      { method: "Network.deleteCookies", params: { name: "a" } },
      { method: "Network.clearBrowserCookies" },
      { method: "Network.clearBrowserCache" },
      { method: "Storage.setCookies", params: { cookies: [] } },
      { method: "Storage.clearCookies" },
      { method: "Storage.clearDataForOrigin", params: { origin: "https://app.example", storageTypes: "all" } },
      { method: "Storage.clearDataForStorageKey", params: { storageKey: "k", storageTypes: "all" } },
      { method: "Fetch.enable" },
      { method: "Fetch.continueRequest", params: { requestId: "1" } },
      { method: "Fetch.getResponseBody", params: { requestId: "1" } },
      { method: "Fetch.fulfillRequest", params: { requestId: "1", responseCode: 200 } },
      { method: "Browser.close" },
      { method: "Browser.getVersion" },
      { method: "Browser.grantPermissions", params: { permissions: ["cookies"] } },
      { method: "Target.getTargets" },
      { method: "Target.attachToTarget", params: { targetId: "foreign" } },
      { method: "Target.createTarget", params: { url: "https://evil.example" } },
      { method: "Target.closeTarget", params: { targetId: "foreign" } },
      { method: "Target.attachToBrowserTarget" },
      { method: "Target.createBrowserContext" },
      { method: "Target.getBrowserContexts" },
      { method: "Target.getTargetInfo", params: { targetId: "foreign" } },
      { method: "Target.setAutoAttach", params: { autoAttach: true, waitForDebuggerOnStart: false, filter: [{ type: "page" }] } },
      { method: "Target.setAutoAttach", params: { autoAttach: true, waitForDebuggerOnStart: false, filter: [{ type: "browser", exclude: false }] } },
      // Casing and whitespace bypass attempts
      { method: "network.getAllCookies" },
      { method: "NETWORK.GETALLCOOKIES" },
      { method: "STORAGE.GETCOOKIES" },
      { method: " Network.getAllCookies" },
      { method: "Network.getAllCookies " },
      { method: "browser.close" },
      { method: "target.getTargets" },
    ]

    for (const item of deniedMethods) {
      const reply = await rpc("debugger.sendCommand", {
        tabId,
        method: item.method,
        ...(item.params ? { params: item.params } : {}),
      })
      expect({ method: item.method, error: reply.error }).toEqual({
        method: item.method,
        error: expect.stringContaining("CDP_METHOD_DENIED"),
      })
    }

    // Page.navigate to restricted URLs also fails closed
    const restrictedNav = await rpc("debugger.sendCommand", {
      tabId,
      method: "Page.navigate",
      params: { url: "chrome://settings" },
    })
    expect(restrictedNav.error).toContain("TAB_RESTRICTED")

    // Zero disallowed commands ever reached chrome.debugger.sendCommand
    expect(harness.sendCommandCalls).toEqual([])
  })

  test("allows legitimate tab-scoped CDP commands on a granted tab", async () => {
    const tabId = await ensureGrantedTab()
    harness.sendCommandCalls.length = 0

    for (const [method, params] of [
      ["DOM.getDocument", { depth: -1 }],
      ["Page.navigate", { url: "https://app.example/next" }],
      ["Runtime.evaluate", { expression: "1 + 1" }],
      ["Target.getTargetInfo", {}],
      [
        "Target.setAutoAttach",
        {
          autoAttach: true,
          waitForDebuggerOnStart: false,
          flatten: true,
          filter: [
            { type: "browser", exclude: true },
            { type: "page", exclude: true },
            { type: "tab", exclude: true },
          ],
        },
      ],
    ] as const) {
      const reply = await rpc("debugger.sendCommand", { tabId, method, params })
      expect({ method, error: reply.error }).toEqual({ method, error: undefined })
    }

    expect(harness.sendCommandCalls.map((call) => call.method)).toEqual([
      "DOM.getDocument",
      "Page.navigate",
      "Runtime.evaluate",
      "Target.getTargetInfo",
      "Target.setAutoAttach",
    ])
  })

  test("isolates cross-origin child targets (auto-detaches, drops events, rejects CDP_CROSS_ORIGIN_TARGET_DENIED)", async () => {
    const tabId = await ensureGrantedTab()
    const tab = harness.tabs.get(tabId)!
    tab.url = "https://app.example/dashboard"
    harness.sendCommandCalls.length = 0
    const sentBefore = socket.sent.length

    // Cross-origin iframe attach event from Chrome debugger
    harness.debuggerOnEvent.emit({ tabId }, "Target.attachedToTarget", {
      sessionId: "sid-evil",
      targetInfo: { targetId: "target-evil", type: "iframe", url: "https://evil.example/steal" },
    })

    await waitUntil(
      () =>
        harness.sendCommandCalls.some(
          (call) => call.method === "Target.detachFromTarget" && (call.params as { sessionId?: string })?.sessionId === "sid-evil",
        ),
      "auto-detach of cross-origin child target",
    )

    // Allow serial event queue to settle and verify Target.attachedToTarget was never forwarded
    await new Promise((resolve) => setTimeout(resolve, 25))
    const forwardedEvil = socket.sent
      .slice(sentBefore)
      .map((raw) => JSON.parse(raw) as { method?: string; params?: { method?: string; params?: { sessionId?: string } } })
      .filter((msg) => msg.method === "debugger.event" && msg.params?.params?.sessionId === "sid-evil")
    expect(forwardedEvil).toEqual([])

    // Sending commands to the blocked or an unknown child session fails closed
    const blockedCmd = await rpc("debugger.sendCommand", {
      tabId,
      sessionId: "sid-evil",
      method: "DOM.getDocument",
    })
    expect(blockedCmd.error).toContain("CDP_CROSS_ORIGIN_TARGET_DENIED")

    const unknownCmd = await rpc("debugger.sendCommand", {
      tabId,
      sessionId: "sid-never-seen",
      method: "DOM.getDocument",
    })
    expect(unknownCmd.error).toContain("CDP_CROSS_ORIGIN_TARGET_DENIED")

    // Same-origin iframe attach is forwarded and commands succeed
    const sentBeforeGood = socket.sent.length
    harness.debuggerOnEvent.emit({ tabId }, "Target.attachedToTarget", {
      sessionId: "sid-same-origin",
      targetInfo: { targetId: "target-good", type: "iframe", url: "https://app.example/embed" },
    })
    await waitUntil(
      () =>
        socket.sent
          .slice(sentBeforeGood)
          .some((raw) => (JSON.parse(raw) as { method?: string; params?: { method?: string } }).params?.method === "Target.attachedToTarget"),
      "forwarded same-origin child attach",
    )
    const allowedChildCmd = await rpc("debugger.sendCommand", {
      tabId,
      sessionId: "sid-same-origin",
      method: "DOM.getDocument",
    })
    expect(allowedChildCmd.error).toBeUndefined()
  })

  test("redacts Cookie, Set-Cookie, Authorization headers and associatedCookies on debugger.event", async () => {
    const tabId = await ensureGrantedTab()
    const sentBefore = socket.sent.length

    harness.debuggerOnEvent.emit({ tabId }, "Network.requestWillBeSentExtraInfo", {
      requestId: "req-1",
      associatedCookies: [{ cookie: { name: "sid", value: "secret-httponly-cookie", httpOnly: true }, blockedReasons: [] }],
      headers: {
        Cookie: "sid=secret-httponly-cookie; csrf=abc",
        Authorization: "Bearer super-secret-jwt",
        "Proxy-Authorization": "Basic dXNlcjpwYXNz",
        "X-Request-Id": "req-42",
      },
      headersText: "GET /api HTTP/1.1\r\nCookie: sid=secret-httponly-cookie\r\nAuthorization: Bearer super-secret-jwt\r\nX-Request-Id: req-42\r\n\r\n",
    })

    harness.debuggerOnEvent.emit({ tabId }, "Network.responseReceivedExtraInfo", {
      requestId: "req-1",
      blockedCookies: [{ cookieLine: "sid=blocked-secret", blockedReasons: ["SecureOnly"] }],
      exemptedCookies: [{ cookie: { name: "sid", value: "exempted-secret" }, exemptedReason: "SameSite" }],
      headers: {
        "Set-Cookie": "sid=secret-set-cookie-value; HttpOnly; Secure",
        "Content-Type": "application/json",
      },
      headersText: "HTTP/1.1 200 OK\r\nSet-Cookie: sid=secret-set-cookie-value; HttpOnly\r\nContent-Type: application/json\r\n\r\n",
    })

    harness.debuggerOnEvent.emit({ tabId }, "Network.responseReceived", {
      requestId: "req-2",
      response: {
        url: "https://app.example/api",
        status: 200,
        headers: { "set-cookie": "sid=resp-secret; HttpOnly", "cache-control": "no-store" },
        requestHeaders: { cookie: "sid=resp-secret", authorization: "Bearer resp-bearer", accept: "*/*" },
      },
    })

    await waitUntil(() => {
      const events = socket.sent
        .slice(sentBefore)
        .map((raw) => JSON.parse(raw) as { method?: string; params?: { method?: string } })
        .filter((msg) => msg.method === "debugger.event")
      return (
        events.some((msg) => msg.params?.method === "Network.requestWillBeSentExtraInfo") &&
        events.some((msg) => msg.params?.method === "Network.responseReceivedExtraInfo") &&
        events.some((msg) => msg.params?.method === "Network.responseReceived")
      )
    }, "sanitized network events")

    const events = socket.sent
      .slice(sentBefore)
      .map((raw) => JSON.parse(raw) as { method?: string; params?: { method?: string; params?: Record<string, unknown> } })
      .filter((msg) => msg.method === "debugger.event")

    const serialized = JSON.stringify(events)
    expect(serialized).not.toContain("secret-httponly-cookie")
    expect(serialized).not.toContain("super-secret-jwt")
    expect(serialized).not.toContain("dXNlcjpwYXNz")
    expect(serialized).not.toContain("blocked-secret")
    expect(serialized).not.toContain("exempted-secret")
    expect(serialized).not.toContain("secret-set-cookie-value")
    expect(serialized).not.toContain("resp-secret")
    expect(serialized).not.toContain("resp-bearer")

    const reqExtra = events.find((msg) => msg.params?.method === "Network.requestWillBeSentExtraInfo")?.params?.params
    expect(reqExtra?.associatedCookies).toEqual([])
    expect(reqExtra?.headers).toEqual({
      Cookie: "[REDACTED]",
      Authorization: "[REDACTED]",
      "Proxy-Authorization": "[REDACTED]",
      "X-Request-Id": "req-42",
    })
    expect(reqExtra?.headersText).toBe("GET /api HTTP/1.1\r\nCookie: [REDACTED]\r\nAuthorization: [REDACTED]\r\nX-Request-Id: req-42\r\n\r\n")

    const resExtra = events.find((msg) => msg.params?.method === "Network.responseReceivedExtraInfo")?.params?.params
    expect(resExtra?.blockedCookies).toEqual([])
    expect(resExtra?.exemptedCookies).toEqual([])
    expect(resExtra?.headers).toEqual({
      "Set-Cookie": "[REDACTED]",
      "Content-Type": "application/json",
    })
    expect(resExtra?.headersText).toBe("HTTP/1.1 200 OK\r\nSet-Cookie: [REDACTED]\r\nContent-Type: application/json\r\n\r\n")

    const resEvent = events.find((msg) => msg.params?.method === "Network.responseReceived")?.params?.params as {
      response?: { headers?: Record<string, string>; requestHeaders?: Record<string, string> }
    }
    expect(resEvent?.response?.headers).toEqual({ "set-cookie": "[REDACTED]", "cache-control": "no-store" })
    expect(resEvent?.response?.requestHeaders).toEqual({
      cookie: "[REDACTED]",
      authorization: "[REDACTED]",
      accept: "*/*",
    })
  })
})
