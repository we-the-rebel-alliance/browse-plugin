// Managed mode ownership is retained across unverifiable reads, disposal, connection timeout and relay shutdown
// failures, and a foreign relay is never stopped. All relays and binaries here are in-memory doubles or tiny local
// scripts in a private temporary directory: no socket, browser, real relay or user data is touched.
import { afterAll, describe, expect, test } from "vitest"
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { PINNED_VERSION } from "../../src/constants.js"
import { ManagedBrowser } from "../../src/provider/managed.js"
import { relaySettingsOf } from "../../src/provider/paths.js"

const root = fileURLToPath(new URL("../..", import.meta.url))
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })

const temporary: string[] = []
const saved = {
  data: process.env.XDG_DATA_HOME,
  cache: process.env.XDG_CACHE_HOME,
}
afterAll(() => {
  if (saved.data === undefined) delete process.env.XDG_DATA_HOME
  else process.env.XDG_DATA_HOME = saved.data
  if (saved.cache === undefined) delete process.env.XDG_CACHE_HOME
  else process.env.XDG_CACHE_HOME = saved.cache
  for (const directory of temporary) rmSync(directory, { recursive: true, force: true })
})

function isolated() {
  const directory = mkdtempSync(join(tmpdir(), "browse-managed-ownership-"))
  temporary.push(directory)
  process.env.XDG_DATA_HOME = join(directory, "data")
  process.env.XDG_CACHE_HOME = join(directory, "cache")
  const script = (name: string, body: string) => {
    const path = join(directory, name)
    writeFileSync(path, `#!/usr/bin/env node\n${body}\n`, { mode: 0o755 })
    chmodSync(path, 0o755)
    return path
  }
  const marker = join(directory, "paired")
  const standardPair = `const fs = require("node:fs"); if (process.argv[2] === "pair") { fs.writeFileSync(${JSON.stringify(marker)}, String(Date.now()) + "-" + Math.random()); console.log("Pairing code: ABCD-EFGH"); setInterval(() => {}, 1000) }`
  const browse = script("browse", standardPair)
  const setBrowse = (body: string) => script("browse", body)
  const chromium = (name: string, onBrowser: string) =>
    script(name, `if (process.argv.includes("--version")) { console.log("Chromium 141.0.7390.54"); process.exit(0) }\n${onBrowser}`)
  return { directory, marker, browse, setBrowse, standardPair, chromium }
}

async function waitFor(predicate: () => boolean) {
  for (let index = 0; index < 100; index += 1) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error("timed out waiting for the synthetic fixture")
}

function fakeRelay(port: number, directory: string, marker: string, binary: string) {
  const version = { version: PINNED_VERSION, managed: true, instanceId: "inst-1", pid: 42, buildId: "build-1" }
  const state = {
    mode: "ours" as "ours" | "foreign" | "malformed",
    running: true,
    processAlive: true as boolean | undefined,
    bindDelayMs: 0,
    binding: false,
    connected: true,
    shutdownCalls: 0,
    versionCalls: 0,
  }
  let bindTimer: ReturnType<typeof setTimeout> | undefined
  let markerValue: string | undefined
  const clearBindTimer = () => {
    if (bindTimer !== undefined) clearTimeout(bindTimer)
    bindTimer = undefined
    state.binding = false
  }
  let releaseVersion: (() => void) | undefined
  let delayedVersion: Promise<void> | undefined
  let versionStarted: (() => void) | undefined
  const started = new Promise<void>((resolve) => {
    versionStarted = resolve
  })
  const versionResponse = (): Response => {
    const markerExists = existsSync(marker)
    const markerText = markerExists ? readFileSync(marker, "utf8") : undefined
    if (markerExists && markerText !== markerValue) {
      markerValue = markerText
      state.processAlive = true
      if (state.bindDelayMs > 0) {
        state.binding = true
        const delay = state.bindDelayMs
        state.bindDelayMs = 0
        bindTimer = setTimeout(() => {
          bindTimer = undefined
          state.binding = false
          state.running = true
        }, delay)
        bindTimer.unref?.()
      } else {
        state.running = true
      }
    }
    if (state.binding) return json(503, { error: { code: "not_running", message: "not running" } })
    if (!markerExists || !state.running) return json(503, { error: { code: "not_running", message: "not running" } })
    if (state.mode === "foreign") return json(200, { ...version, managed: false })
    if (state.mode === "malformed") return json(200, { version: PINNED_VERSION, managed: true })
    return json(200, version)
  }
  const fetchImpl = Object.assign(
    async (input: string | URL | Request): Promise<Response> => {
      const url = new URL(input instanceof Request ? input.url : String(input))
      if (url.pathname === "/version") {
        state.versionCalls += 1
        if (state.versionCalls === 2 && delayedVersion !== undefined) {
          // Answer as the relay was when asked, so a stop during the delay cannot change this late response.
          const response = versionResponse()
          versionStarted?.()
          await delayedVersion
          return response
        }
        return versionResponse()
      }
      if (url.pathname === "/shutdown") {
        state.shutdownCalls += 1
        state.running = false
        state.processAlive = false
        state.mode = "ours"
        return json(200, { ok: true })
      }
      if (url.pathname === "/extension/status") return json(200, { connected: state.connected })
      return json(404, { error: { code: "not_found", message: "not found" } })
    },
    { preconnect: fetch.preconnect },
  ) as typeof fetch
  return {
    state,
    relay: relaySettingsOf({ relayPort: port, dataHome: join(directory, "relay") }, "managed", {}),
    deps: {
      fetchImpl,
      commandOf: async () => `${binary} serve`,
      readToken: () => "synthetic-relay-token",
      pidAlive: async () => state.processAlive,
      claimAlive: async () => existsSync(marker),
    },
    /** Removes the relay now; the next `browse pair` brings an owned relay back on the marker. */
    restartOnNextPair() {
      clearBindTimer()
      rmSync(marker, { force: true })
      markerValue = undefined
      state.running = false
      state.processAlive = false
      state.mode = "ours"
      state.bindDelayMs = 0
    },
    /** Holds the next relay behind a 503 for `ms` after the marker first appears, modelling a late daemon bind. */
    delayNextBind(ms: number) {
      state.bindDelayMs = ms
    },
    /** Models a verified relay disappearing, optionally with unknown liveness. */
    vanish(alive?: boolean) {
      clearBindTimer()
      state.running = false
      state.processAlive = alive
    },
    /** Models a provisional daemon exiting without ever binding. */
    daemonDiesWithoutBinding() {
      clearBindTimer()
      rmSync(marker, { force: true })
      markerValue = undefined
      state.running = false
      state.processAlive = false
    },
    /** Delay the launch's post-pair relay inspection so a test can dispose during it. */
    delaySecondVersion() {
      delayedVersion = new Promise<void>((resolve) => {
        releaseVersion = resolve
      })
      return {
        started,
        release: () => releaseVersion?.(),
      }
    },
  }
}

describe("managed relay ownership", () => {
  test("keeps ownership across an unverifiable read and never stops a foreign relay, then stops once verified", async () => {
    const { directory, marker, browse, chromium } = isolated()
    const relay = fakeRelay(24501, directory, marker, browse)
    const browser = new ManagedBrowser({
      packageRoot: root,
      binary: browse,
      chromiumPath: chromium("chromium", "setInterval(() => {}, 1000)"),
      headless: true,
      relay: relay.relay,
      relayDeps: relay.deps,
    })
    await browser.start()
    expect(browser.status().state).toBe("running")

    relay.state.mode = "foreign"
    await browser.stop()
    expect(relay.state.shutdownCalls).toBe(0)
    expect(relay.state.running).toBe(true)
    expect(browser.status().state).toBe("failed")

    relay.state.mode = "ours"
    await browser.stop()
    expect(relay.state.shutdownCalls).toBe(1)
    expect(relay.state.running).toBe(false)
    expect(browser.status().state).toBe("stopped")

    await browser.stop()
    expect(relay.state.shutdownCalls).toBe(1)
  })

  test("disposal while the post-pair relay check is in flight still stops the relay and does not reclaim ownership", async () => {
    const { directory, marker, browse, chromium } = isolated()
    const relay = fakeRelay(24502, directory, marker, browse)
    const delayed = relay.delaySecondVersion()
    const browser = new ManagedBrowser({
      packageRoot: root,
      binary: browse,
      chromiumPath: chromium("chromium", "setInterval(() => {}, 1000)"),
      headless: true,
      relay: relay.relay,
      relayDeps: relay.deps,
    })
    const starting = browser.start()
    await delayed.started
    const stopping = browser.stop()
    delayed.release()
    await Promise.all([starting, stopping])
    expect(relay.state.shutdownCalls).toBe(1)
    expect(relay.state.running).toBe(false)
    expect(browser.status().state).toBe("stopped")

    // The disposed launch's late answer must not retain ownership and block a fresh start.
    relay.restartOnNextPair()
    await browser.start()
    expect(browser.status().state).toBe("running")
    expect(browser.status().lastError).toBeNull()
    expect(relay.state.running).toBe(true)
    expect(relay.state.shutdownCalls).toBe(1)

    await browser.stop()
    expect(browser.status().state).toBe("stopped")
    expect(relay.state.shutdownCalls).toBe(2)
  })

  test("an unverifiable relay after pairing fails closed without stopping it and does not block a later start", async () => {
    const { directory, marker, browse, chromium } = isolated()
    const relay = fakeRelay(24503, directory, marker, browse)
    relay.state.mode = "foreign"
    const browser = new ManagedBrowser({
      packageRoot: root,
      binary: browse,
      chromiumPath: chromium("chromium", "setInterval(() => {}, 1000)"),
      headless: true,
      relay: relay.relay,
      relayDeps: relay.deps,
    })
    await browser.start()
    expect(browser.status().state).toBe("failed")
    expect(browser.status().lastError).toContain("RELAY_NOT_OURS")
    expect(relay.state.shutdownCalls).toBe(0)
    expect(relay.state.running).toBe(true)

    relay.restartOnNextPair()
    await browser.start()
    expect(browser.status().state).toBe("running")
    expect(browser.status().lastError).toBeNull()
    expect(relay.state.running).toBe(true)
    expect(relay.state.shutdownCalls).toBe(0)

    await browser.stop()
    expect(relay.state.shutdownCalls).toBe(1)
    expect(relay.state.running).toBe(false)
  })

  test("disposal during a pending unverified relay leaves it alone and allows a later start", async () => {
    const { directory, marker, browse, chromium } = isolated()
    const relay = fakeRelay(24505, directory, marker, browse)
    relay.state.mode = "foreign"
    const delayed = relay.delaySecondVersion()
    const browser = new ManagedBrowser({
      packageRoot: root,
      binary: browse,
      chromiumPath: chromium("chromium", "setInterval(() => {}, 1000)"),
      headless: true,
      relay: relay.relay,
      relayDeps: relay.deps,
    })
    const starting = browser.start()
    await delayed.started
    const stopping = browser.stop()
    delayed.release()
    await Promise.all([starting, stopping])
    expect(browser.status().state).toBe("stopped")
    expect(relay.state.shutdownCalls).toBe(0)
    expect(relay.state.running).toBe(true)

    relay.restartOnNextPair()
    await browser.start()
    expect(browser.status().state).toBe("running")
    await browser.stop()
    expect(relay.state.shutdownCalls).toBe(1)
    expect(relay.state.running).toBe(false)
  })

  test("a stale start cannot write state or stop the relay of a newer start after restart", async () => {
    const { directory, marker, browse, chromium } = isolated()
    const relay = fakeRelay(24506, directory, marker, browse)
    const delayed = relay.delaySecondVersion()
    const browser = new ManagedBrowser({
      packageRoot: root,
      binary: browse,
      chromiumPath: chromium("chromium", "setInterval(() => {}, 1000)"),
      headless: true,
      relay: relay.relay,
      relayDeps: relay.deps,
    })
    const staleStart = browser.start()
    await delayed.started
    await browser.stop()
    expect(browser.status().state).toBe("stopped")
    expect(relay.state.shutdownCalls).toBe(1)

    relay.restartOnNextPair()
    const freshStart = browser.start()
    await freshStart
    expect(browser.status().state).toBe("running")
    // Let the old post-pair inspection answer as it saw the relay before disposal. It must be ignored.
    delayed.release()
    await staleStart
    expect(browser.status().state).toBe("running")
    expect(browser.status().lastError).toBeNull()
    expect(relay.state.running).toBe(true)
    expect(relay.state.shutdownCalls).toBe(1)

    await browser.stop()
    expect(browser.status().state).toBe("stopped")
    expect(relay.state.shutdownCalls).toBe(2)
    expect(relay.state.running).toBe(false)
  })

  test("disposal during pairing without a code still stops the daemonised relay it spawned", async () => {
    const { directory, marker, browse, setBrowse, standardPair, chromium } = isolated()
    const relay = fakeRelay(24507, directory, marker, browse)
    const missingCode = `const fs = require("node:fs"); if (process.argv[2] === "pair") { fs.writeFileSync(${JSON.stringify(marker)}, "1"); setInterval(() => {}, 1000) }`
    setBrowse(missingCode)
    const browser = new ManagedBrowser({
      packageRoot: root,
      binary: browse,
      chromiumPath: chromium("chromium-no-code-stop", "setInterval(() => {}, 1000)"),
      headless: true,
      relay: relay.relay,
      relayDeps: relay.deps,
    })
    const starting = browser.start()
    await waitFor(() => existsSync(marker))
    const stopping = browser.stop()
    await Promise.all([starting, stopping])
    expect(browser.status().state).toBe("stopped")
    expect(relay.state.shutdownCalls).toBe(1)
    expect(relay.state.running).toBe(false)

    setBrowse(standardPair)
    relay.restartOnNextPair()
    await browser.start()
    expect(browser.status().state).toBe("running")
    expect(relay.state.shutdownCalls).toBe(1)

    await browser.stop()
    expect(relay.state.shutdownCalls).toBe(2)
    expect(relay.state.running).toBe(false)
  })

  test("pairing that exits without a code stops its daemonised relay and retry succeeds", async () => {
    const { directory, marker, browse, setBrowse, standardPair, chromium } = isolated()
    const relay = fakeRelay(24508, directory, marker, browse)
    const missingCode = `const fs = require("node:fs"); if (process.argv[2] === "pair") { fs.writeFileSync(${JSON.stringify(marker)}, "1"); process.exit(0) }`
    setBrowse(missingCode)
    const browser = new ManagedBrowser({
      packageRoot: root,
      binary: browse,
      chromiumPath: chromium("chromium-no-code-exit", "setInterval(() => {}, 1000)"),
      headless: true,
      relay: relay.relay,
      relayDeps: relay.deps,
    })
    await browser.start()
    expect(browser.status().state).toBe("failed")
    expect(browser.status().lastError).toContain("could not mint")
    expect(relay.state.shutdownCalls).toBe(1)
    expect(relay.state.running).toBe(false)

    setBrowse(standardPair)
    relay.restartOnNextPair()
    await browser.start()
    expect(browser.status().state).toBe("running")
    expect(relay.state.shutdownCalls).toBe(1)

    await browser.stop()
    expect(relay.state.shutdownCalls).toBe(2)
    expect(relay.state.running).toBe(false)
  })

  test("a missing-code pairing never stops a foreign daemon and retry succeeds after it leaves", async () => {
    const { directory, marker, browse, setBrowse, standardPair, chromium } = isolated()
    const relay = fakeRelay(24509, directory, marker, browse)
    relay.state.mode = "foreign"
    const missingCode = `const fs = require("node:fs"); if (process.argv[2] === "pair") { fs.writeFileSync(${JSON.stringify(marker)}, "1"); process.exit(0) }`
    setBrowse(missingCode)
    const browser = new ManagedBrowser({
      packageRoot: root,
      binary: browse,
      chromiumPath: chromium("chromium-no-code-foreign", "setInterval(() => {}, 1000)"),
      headless: true,
      relay: relay.relay,
      relayDeps: relay.deps,
    })
    await browser.start()
    expect(browser.status().state).toBe("failed")
    expect(relay.state.shutdownCalls).toBe(0)
    expect(relay.state.running).toBe(true)

    setBrowse(standardPair)
    relay.restartOnNextPair()
    await browser.start()
    expect(browser.status().state).toBe("running")
    expect(relay.state.shutdownCalls).toBe(0)

    await browser.stop()
    expect(relay.state.shutdownCalls).toBe(1)
    expect(relay.state.running).toBe(false)
  })

  test("an old missing-code cleanup does not clobber a newer start or its relay", async () => {
    const { directory, marker, browse, setBrowse, standardPair, chromium } = isolated()
    const relay = fakeRelay(24510, directory, marker, browse)
    const delayed = relay.delaySecondVersion()
    const missingCode = `const fs = require("node:fs"); if (process.argv[2] === "pair") { fs.writeFileSync(${JSON.stringify(marker)}, "1"); process.exit(0) }`
    setBrowse(missingCode)
    const browser = new ManagedBrowser({
      packageRoot: root,
      binary: browse,
      chromiumPath: chromium("chromium-no-code-stale", "setInterval(() => {}, 1000)"),
      headless: true,
      relay: relay.relay,
      relayDeps: relay.deps,
    })
    const staleStart = browser.start()
    await delayed.started

    setBrowse(standardPair)
    relay.restartOnNextPair()
    const freshStart = browser.start()
    delayed.release()
    await Promise.all([staleStart, freshStart])
    expect(browser.status().state).toBe("running")
    expect(browser.status().lastError).toBeNull()
    expect(relay.state.running).toBe(true)
    expect(relay.state.shutdownCalls).toBe(1)

    await browser.stop()
    expect(relay.state.shutdownCalls).toBe(2)
    expect(relay.state.running).toBe(false)
  })

  test("missing-code cleanup waits for a late daemonised relay bind, stops it, and retry succeeds", async () => {
    const { directory, marker, browse, setBrowse, standardPair, chromium } = isolated()
    const relay = fakeRelay(24511, directory, marker, browse)
    relay.delayNextBind(300)
    const missingCode = `const fs = require("node:fs"); if (process.argv[2] === "pair") { fs.writeFileSync(${JSON.stringify(marker)}, "1"); process.exit(0) }`
    setBrowse(missingCode)
    const browser = new ManagedBrowser({
      packageRoot: root,
      binary: browse,
      chromiumPath: chromium("chromium-late-bind-exit", "setInterval(() => {}, 1000)"),
      headless: true,
      relay: relay.relay,
      relayDeps: relay.deps,
    })
    await browser.start()
    expect(browser.status().state).toBe("failed")
    expect(browser.status().lastError).toContain("could not mint")
    expect(relay.state.shutdownCalls).toBe(1)
    expect(relay.state.running).toBe(false)

    setBrowse(standardPair)
    relay.restartOnNextPair()
    await browser.start()
    expect(browser.status().state).toBe("running")
    expect(browser.status().lastError).toBeNull()
    expect(relay.state.shutdownCalls).toBe(1)

    await browser.stop()
    expect(relay.state.shutdownCalls).toBe(2)
    expect(relay.state.running).toBe(false)
  })

  test("disposal during missing-code pairing waits for a late relay bind and a restart succeeds", async () => {
    const { directory, marker, browse, setBrowse, standardPair, chromium } = isolated()
    const relay = fakeRelay(24512, directory, marker, browse)
    relay.delayNextBind(300)
    const missingCode = `const fs = require("node:fs"); if (process.argv[2] === "pair") { fs.writeFileSync(${JSON.stringify(marker)}, "1"); process.exit(0) }`
    setBrowse(missingCode)
    const browser = new ManagedBrowser({
      packageRoot: root,
      binary: browse,
      chromiumPath: chromium("chromium-late-bind-stop", "setInterval(() => {}, 1000)"),
      headless: true,
      relay: relay.relay,
      relayDeps: relay.deps,
    })
    const starting = browser.start()
    await waitFor(() => existsSync(marker))
    const stopping = browser.stop()
    await Promise.all([starting, stopping])
    expect(browser.status().state).toBe("stopped")
    expect(relay.state.shutdownCalls).toBe(1)
    expect(relay.state.running).toBe(false)

    setBrowse(standardPair)
    relay.restartOnNextPair()
    await browser.start()
    expect(browser.status().state).toBe("running")
    expect(browser.status().lastError).toBeNull()
    expect(relay.state.shutdownCalls).toBe(1)

    await browser.stop()
    expect(relay.state.shutdownCalls).toBe(2)
    expect(relay.state.running).toBe(false)
  })

  test("a foreign relay that binds late during provisional cleanup is never stopped and releases the claim", async () => {
    const { directory, marker, browse, setBrowse, standardPair, chromium } = isolated()
    const relay = fakeRelay(24513, directory, marker, browse)
    relay.state.mode = "foreign"
    relay.delayNextBind(300)
    const missingCode = `const fs = require("node:fs"); if (process.argv[2] === "pair") { fs.writeFileSync(${JSON.stringify(marker)}, "1"); process.exit(0) }`
    setBrowse(missingCode)
    const browser = new ManagedBrowser({
      packageRoot: root,
      binary: browse,
      chromiumPath: chromium("chromium-late-bind-foreign", "setInterval(() => {}, 1000)"),
      headless: true,
      relay: relay.relay,
      relayDeps: relay.deps,
    })
    await browser.start()
    expect(browser.status().state).toBe("failed")
    expect(relay.state.shutdownCalls).toBe(0)
    expect(relay.state.running).toBe(true)

    setBrowse(standardPair)
    relay.restartOnNextPair()
    await browser.start()
    expect(browser.status().state).toBe("running")
    expect(relay.state.shutdownCalls).toBe(0)

    await browser.stop()
    expect(relay.state.shutdownCalls).toBe(1)
    expect(relay.state.running).toBe(false)
  })

  test("a never-bind pairing with no live process proves absence, clears its claim, and retry succeeds", async () => {
    const { directory, marker, browse, setBrowse, standardPair, chromium } = isolated()
    const relay = fakeRelay(24514, directory, marker, browse)
    const noRelay = `if (process.argv[2] === "pair") process.exit(0)`
    setBrowse(noRelay)
    const browser = new ManagedBrowser({
      packageRoot: root,
      binary: browse,
      chromiumPath: chromium("chromium-no-relay", "setInterval(() => {}, 1000)"),
      headless: true,
      relay: relay.relay,
      relayDeps: relay.deps,
    })
    await browser.start()
    expect(browser.status().state).toBe("failed")
    expect(relay.state.shutdownCalls).toBe(0)

    await browser.stop()
    expect(browser.status().state).toBe("stopped")
    expect(relay.state.shutdownCalls).toBe(0)

    setBrowse(standardPair)
    await browser.start()
    expect(browser.status().state).toBe("running")
    expect(browser.status().lastError).toBeNull()
    expect(relay.state.shutdownCalls).toBe(0)

    await browser.stop()
    expect(relay.state.shutdownCalls).toBe(1)
    expect(relay.state.running).toBe(false)
  }, 15_000)

  test("a live provisional daemon that never binds retains the claim, refuses, and recovers after it exits", async () => {
    const { directory, marker, browse, setBrowse, standardPair, chromium } = isolated()
    const relay = fakeRelay(24520, directory, marker, browse)
    relay.delayNextBind(10_000)
    const missingCode = `const fs = require("node:fs"); if (process.argv[2] === "pair") { fs.writeFileSync(${JSON.stringify(marker)}, "live-never"); process.exit(0) }`
    setBrowse(missingCode)
    const browser = new ManagedBrowser({
      packageRoot: root,
      binary: browse,
      chromiumPath: chromium("chromium-live-never", "setInterval(() => {}, 1000)"),
      headless: true,
      relay: relay.relay,
      relayDeps: relay.deps,
    })
    await browser.start()
    expect(browser.status().state).toBe("failed")
    expect(relay.state.shutdownCalls).toBe(0)

    setBrowse(standardPair)
    await browser.start()
    expect(browser.status().state).toBe("failed")
    expect(browser.status().lastError).toContain("RELAY_STOP_FAILED")
    expect(relay.state.shutdownCalls).toBe(0)

    relay.daemonDiesWithoutBinding()
    await browser.start()
    expect(browser.status().state).toBe("running")
    expect(browser.status().lastError).toBeNull()
    expect(relay.state.shutdownCalls).toBe(0)

    await browser.stop()
    expect(relay.state.shutdownCalls).toBe(1)
    expect(relay.state.running).toBe(false)
  }, 20_000)

  test("a relay binding after the bounded wait is reconciled by the next start, which then recovers", async () => {
    const { directory, marker, browse, setBrowse, standardPair, chromium } = isolated()
    const relay = fakeRelay(24515, directory, marker, browse)
    relay.delayNextBind(2_400)
    const missingCode = `const fs = require("node:fs"); if (process.argv[2] === "pair") { fs.writeFileSync(${JSON.stringify(marker)}, "late-start"); process.exit(0) }`
    setBrowse(missingCode)
    const browser = new ManagedBrowser({
      packageRoot: root,
      binary: browse,
      chromiumPath: chromium("chromium-late-start", "setInterval(() => {}, 1000)"),
      headless: true,
      relay: relay.relay,
      relayDeps: relay.deps,
    })
    await browser.start()
    expect(browser.status().state).toBe("failed")
    expect(relay.state.shutdownCalls).toBe(0)

    setBrowse(standardPair)
    await browser.start()
    expect(browser.status().state).toBe("running")
    expect(browser.status().lastError).toBeNull()
    expect(relay.state.shutdownCalls).toBe(1)
    expect(relay.state.running).toBe(true)

    await browser.stop()
    expect(browser.status().state).toBe("stopped")
    expect(relay.state.shutdownCalls).toBe(2)
    expect(relay.state.running).toBe(false)
  }, 15_000)

  test("disposal reconciles a relay that binds after the bounded wait and stops it before restart", async () => {
    const { directory, marker, browse, setBrowse, standardPair, chromium } = isolated()
    const relay = fakeRelay(24516, directory, marker, browse)
    relay.delayNextBind(2_400)
    const missingCode = `const fs = require("node:fs"); if (process.argv[2] === "pair") { fs.writeFileSync(${JSON.stringify(marker)}, "late-dispose"); process.exit(0) }`
    setBrowse(missingCode)
    const browser = new ManagedBrowser({
      packageRoot: root,
      binary: browse,
      chromiumPath: chromium("chromium-late-dispose", "setInterval(() => {}, 1000)"),
      headless: true,
      relay: relay.relay,
      relayDeps: relay.deps,
    })
    await browser.start()
    expect(browser.status().state).toBe("failed")
    expect(relay.state.shutdownCalls).toBe(0)

    await browser.stop()
    expect(browser.status().state).toBe("stopped")
    expect(relay.state.shutdownCalls).toBe(1)
    expect(relay.state.running).toBe(false)

    setBrowse(standardPair)
    relay.restartOnNextPair()
    await browser.start()
    expect(browser.status().state).toBe("running")
    expect(relay.state.shutdownCalls).toBe(1)

    await browser.stop()
    expect(relay.state.shutdownCalls).toBe(2)
    expect(relay.state.running).toBe(false)
  }, 15_000)

  test("a stale provisional claim never stops a foreign owner that binds after the bounded wait", async () => {
    const { directory, marker, browse, setBrowse, standardPair, chromium } = isolated()
    const relay = fakeRelay(24517, directory, marker, browse)
    relay.delayNextBind(2_400)
    const missingCode = `const fs = require("node:fs"); if (process.argv[2] === "pair") { fs.writeFileSync(${JSON.stringify(marker)}, "late-foreign"); process.exit(0) }`
    setBrowse(missingCode)
    const browser = new ManagedBrowser({
      packageRoot: root,
      binary: browse,
      chromiumPath: chromium("chromium-late-foreign", "setInterval(() => {}, 1000)"),
      headless: true,
      relay: relay.relay,
      relayDeps: relay.deps,
    })
    await browser.start()
    expect(browser.status().state).toBe("failed")
    expect(relay.state.shutdownCalls).toBe(0)

    relay.state.mode = "foreign"
    await browser.stop()
    expect(browser.status().state).toBe("stopped")
    expect(relay.state.shutdownCalls).toBe(0)
    expect(relay.state.running).toBe(true)

    setBrowse(standardPair)
    relay.restartOnNextPair()
    await browser.start()
    expect(browser.status().state).toBe("running")
    expect(relay.state.shutdownCalls).toBe(0)

    await browser.stop()
    expect(relay.state.shutdownCalls).toBe(1)
    expect(relay.state.running).toBe(false)
  }, 15_000)

  test("a new instance never infers ownership of a relay another instance left running", async () => {
    const { directory, marker, browse, chromium } = isolated()
    const relay = fakeRelay(24518, directory, marker, browse)
    const options = {
      packageRoot: root,
      binary: browse,
      chromiumPath: chromium("chromium-shared", "setInterval(() => {}, 1000)"),
      headless: true,
      relay: relay.relay,
      relayDeps: relay.deps,
    }
    const first = new ManagedBrowser(options)
    await first.start()
    expect(first.status().state).toBe("running")

    const second = new ManagedBrowser(options)
    await second.start()
    expect(second.status().state).toBe("failed")
    expect(second.status().lastError).toContain("RELAY_NOT_OURS")
    expect(relay.state.shutdownCalls).toBe(0)
    expect(relay.state.running).toBe(true)

    await first.stop()
    expect(relay.state.shutdownCalls).toBe(1)
    expect(relay.state.running).toBe(false)
  }, 15_000)

  test("a stale provisional claim from one instance never stops a relay owned by another", async () => {
    const { directory, marker, browse, setBrowse, standardPair, chromium } = isolated()
    const relay = fakeRelay(24519, directory, marker, browse)
    relay.delayNextBind(2_400)
    const missingCode = `const fs = require("node:fs"); if (process.argv[2] === "pair") { fs.writeFileSync(${JSON.stringify(marker)}, "stale-owner"); process.exit(0) }`
    setBrowse(missingCode)
    const options = {
      packageRoot: root,
      binary: browse,
      chromiumPath: chromium("chromium-stale-owner", "setInterval(() => {}, 1000)"),
      headless: true,
      relay: relay.relay,
      relayDeps: relay.deps,
    }
    const stale = new ManagedBrowser(options)
    await stale.start()
    expect(stale.status().state).toBe("failed")

    setBrowse(standardPair)
    relay.restartOnNextPair()
    const owner = new ManagedBrowser(options)
    await owner.start()
    expect(owner.status().state).toBe("running")

    await stale.start()
    expect(stale.status().state).toBe("failed")
    expect(stale.status().lastError).toContain("RELAY_NOT_OURS")
    expect(relay.state.shutdownCalls).toBe(0)
    expect(owner.status().state).toBe("running")

    await stale.stop()
    expect(stale.status().state).toBe("stopped")
    expect(relay.state.shutdownCalls).toBe(0)
    expect(relay.state.running).toBe(true)
    expect(owner.status().state).toBe("running")

    await owner.stop()
    expect(relay.state.shutdownCalls).toBe(1)
    expect(relay.state.running).toBe(false)
  }, 15_000)

  test("a verified relay that disappears is released only by positive pid death and restart recovers", async () => {
    const { directory, marker, browse, setBrowse, standardPair, chromium } = isolated()
    const relay = fakeRelay(24521, directory, marker, browse)
    const browser = new ManagedBrowser({
      packageRoot: root,
      binary: browse,
      chromiumPath: chromium("chromium-vanish", "setInterval(() => {}, 1000)"),
      headless: true,
      relay: relay.relay,
      relayDeps: relay.deps,
    })
    await browser.start()
    expect(browser.status().state).toBe("running")

    relay.vanish(undefined)
    await browser.stop()
    expect(browser.status().state).toBe("failed")
    expect(relay.state.shutdownCalls).toBe(0)

    relay.vanish(false)
    await browser.stop()
    expect(browser.status().state).toBe("stopped")
    expect(relay.state.shutdownCalls).toBe(0)

    setBrowse(standardPair)
    relay.restartOnNextPair()
    await browser.start()
    expect(browser.status().state).toBe("running")
    expect(browser.status().lastError).toBeNull()
    expect(relay.state.shutdownCalls).toBe(0)

    await browser.stop()
    expect(relay.state.shutdownCalls).toBe(1)
    expect(relay.state.running).toBe(false)
  }, 15_000)

  test("a slow post-pair inspect does not replay a claim after disposal already stopped its relay", async () => {
    const { directory, marker, browse, setBrowse, standardPair, chromium } = isolated()
    const relay = fakeRelay(24522, directory, marker, browse)
    const delayed = relay.delaySecondVersion()
    setBrowse(standardPair)
    const browser = new ManagedBrowser({
      packageRoot: root,
      binary: browse,
      chromiumPath: chromium("chromium-settled", "setInterval(() => {}, 1000)"),
      headless: true,
      relay: relay.relay,
      relayDeps: relay.deps,
    })
    const starting = browser.start()
    await delayed.started
    await browser.stop()
    expect(browser.status().state).toBe("stopped")
    expect(relay.state.shutdownCalls).toBe(1)
    expect(relay.state.running).toBe(false)

    delayed.release()
    await starting
    expect(browser.status().state).toBe("stopped")
    expect(browser.status().lastError).toBeNull()
    expect(relay.state.shutdownCalls).toBe(1)

    relay.restartOnNextPair()
    await browser.start()
    expect(browser.status().state).toBe("running")
    expect(browser.status().lastError).toBeNull()
    expect(relay.state.shutdownCalls).toBe(1)

    await browser.stop()
    expect(relay.state.shutdownCalls).toBe(2)
    expect(relay.state.running).toBe(false)
  }, 15_000)

  test("connection timeout stops the browser and verifies the relay stop", async () => {
    const { directory, marker, browse, chromium } = isolated()
    const relay = fakeRelay(24504, directory, marker, browse)
    relay.state.connected = false
    const browser = new ManagedBrowser({
      packageRoot: root,
      binary: browse,
      chromiumPath: chromium("chromium-timeout", "process.exit(1)"),
      headless: true,
      relay: relay.relay,
      relayDeps: relay.deps,
    })
    await browser.start()
    expect(browser.status().state).toBe("failed")
    expect(browser.status().lastError).toContain("never connected")
    expect(relay.state.shutdownCalls).toBe(1)
    expect(relay.state.running).toBe(false)
  })
})
