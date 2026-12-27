// Managed mode: a separate Chromium with its own persistent profile, the pinned extension loaded unpacked, paired with
// our own separate relay through browse's own pairing protocol. The user's own browser is never touched.
//
// Pairing: `browse pair` mints a one-time code at the relay and waits; the code is written to the extension copy's
// `relay-pairing.json`, which the unpacked build reads and exchanges for its own key. That is exactly the mechanism
// browse's installer uses for an unpacked build. This plugin never mints, guesses or bypasses a code.
import { spawn, execFile } from "node:child_process"
import { randomUUID } from "node:crypto"
import { existsSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { browseError, PINNED_VERSION } from "../constants.js"
import { shortReason } from "../redact.js"
import { installChromium, managedPlatform, readPin, resolveChromium, type ChromiumInfo } from "./chromium.js"
import {
  clearPairingCode,
  mergeExtensionOrigins,
  prepareExtension,
  readExtensionPin,
  unpackedExtensionOrigin,
  writePairingCode,
  type ExtensionPin,
} from "./extension.js"
import { inspectRelay, relayVersion, stopManagedRelay, type RelayDeps } from "./relay.js"
import { extensionDir, managedRoot, profileDir, relaySettingsOf, statePath, type RelaySettings } from "./paths.js"
import { stripDangerousBrowserEnv } from "./server.js"

type ManagedState = "stopped" | "starting" | "running" | "not_installed" | "failed"

export interface ManagedStatus {
  readonly mode: "managed"
  readonly state: ManagedState
  readonly chromium: { readonly path: string | null; readonly version: string | null; readonly source: "installed" | "option" | null; readonly verified: boolean }
  readonly chromiumPin: { readonly version: string; readonly supported: boolean; readonly bytes?: number } | undefined
  readonly extension: { readonly version: string | null; readonly directory: string | null }
  readonly profile: string
  readonly pid: number | null
  readonly headless: boolean
  readonly lastError: string | null
}

interface ManagedOptions {
  readonly chromiumPath?: string
  readonly headless: boolean
  /** Where manifest/chromium.json and managed-extension/ live: the package root. */
  readonly packageRoot: string
  /** The pinned browse binary; managed mode runs its `pair` and `status` and verifies relay ownership against it. */
  readonly binary: string
  /** Additional extension origins configured by options, merged with the bundled extension's derived origin. */
  readonly extensionOrigins?: readonly string[]
  /** The separate managed relay this browser pairs with. Defaults to managed-mode settings, never real-mode defaults. */
  readonly relay?: RelaySettings
  /** Offline test seams for relay inspection; production uses ps and fetch. */
  readonly relayDeps?: RelayDeps
  /** Re-verifies the pinned binary at every spawn; throws BINARY_UNVERIFIED when it changed. */
  readonly verify?: () => unknown
  readonly platform?: ReturnType<typeof managedPlatform>
}

interface BrowserRecord {
  readonly pid: number
  readonly executable: string
  readonly startedAt: string
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** How long a provisional pairing claim waits for its daemonised relay to bind after `browse pair` exits. */
const PROVISIONAL_RELAY_WAIT_MS = 2_000
const PROVISIONAL_RELAY_POLL_MS = 100

/** Verified relays owned by live ManagedBrowser instances in this process, so stale cleanup never stops a newer one. */
const liveRelayOwners = new Map<number, { readonly owner: object; readonly instanceId: string }>()

const PAIR_CLAIM_ENV = "OPENCODE_BROWSER_PLUGIN_CLAIM"

type RelayLiveness = boolean | undefined

/** True when the pid exists; false on ESRCH; undefined when existence cannot be established. */
async function pidAlive(pid: number): Promise<RelayLiveness> {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH" ? false : undefined
  }
}

/** The command line for a pid, or undefined when it cannot be read. */
function commandOf(pid: number): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile("ps", ["-p", String(pid), "-o", "command="], { timeout: 2_000 }, (error, stdout) => {
      resolve(error ? undefined : String(stdout).trim() || undefined)
    })
  })
}

/**
 * Whether any process still carries this pairing attempt's claim environment variable. Linux reads the local
 * process environment table; macOS asks ps; other platforms report unknown rather than inferring absence.
 */
async function claimAlive(marker: string): Promise<RelayLiveness> {
  if (marker === "") return undefined
  const needle = `${PAIR_CLAIM_ENV}=${marker}`
  if (process.platform === "linux") {
    try {
      readFileSync("/proc/self/environ")
    } catch {
      return undefined
    }
    let entries: string[]
    try {
      entries = readdirSync("/proc")
    } catch {
      return undefined
    }
    const encoded = Buffer.from(needle)
    let scanned = 0
    for (const entry of entries) {
      if (!/^\d+$/.test(entry)) continue
      let raw: Buffer
      try {
        raw = readFileSync(`/proc/${entry}/environ`)
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (code === "ENOENT" || code === "ESRCH" || code === "EACCES" || code === "EPERM") continue
        return undefined
      }
      scanned += 1
      if (raw.includes(encoded)) return true
    }
    return scanned > 0 ? false : undefined
  }
  if (process.platform === "darwin") {
    return new Promise((resolve) => {
      execFile("ps", ["-E", "-ww", "-ax", "-o", "command="], { timeout: 3_000, maxBuffer: 16 * 1024 * 1024 }, (error, stdout) => {
        resolve(error ? undefined : String(stdout).includes(needle))
      })
    })
  }
  return undefined
}

interface RelayIdentity {
  readonly instanceId: string
  readonly pid: number
  readonly buildId: string
}

/**
 * Reads the relay's extension status only after verifying the relay is this plugin's managed relay of the pinned
 * binary. An unverifiable relay, malformed answer or missing token is dismissed: no token is sent and `false` is
 * returned. No code, token or page URL leaves this function.
 */
export async function readExtensionConnected(
  relay: RelaySettings,
  expectedVersion: string,
  binaryPath: string,
  deps: RelayDeps & { readonly timeoutMs?: number } = {},
): Promise<boolean> {
  const inspected = await inspectRelay(relay, expectedVersion, binaryPath, deps)
  if (!inspected.ownership.ours) return false
  let token: string
  try {
    const raw = (deps.readToken ?? ((path: string) => readFileSync(path, "utf8")))(relay.tokenPath)
    token = raw.trim()
  } catch {
    return false
  }
  if (token === "") return false
  try {
    const response = await (deps.fetchImpl ?? fetch)(`http://127.0.0.1:${relay.port}/extension/status`, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(deps.timeoutMs ?? 800),
    })
    if (!response.ok) return false
    const body = (await response.json()) as { connected?: unknown }
    return body.connected === true
  } catch {
    return false
  }
}

/** True when the process is our browser: its command line names the executable we launched. */
function isOurProcess(pid: number, executable: string): Promise<boolean> {
  return new Promise((resolve) => {
    execFile("ps", ["-p", String(pid), "-o", "command="], { timeout: 2_000 }, (error, stdout) => {
      resolve(!error && String(stdout).includes(executable))
    })
  })
}

export class ManagedBrowser {
  private child: ReturnType<typeof spawn> | undefined
  private pairChild: ReturnType<typeof spawn> | undefined
  /** True only after this launch verified its own relay; cleared only after a verified stop or proven process death. */
  private relayOwned = false
  /** Exact verified identity of the owned relay, used to prove it is gone or refuse another owner. */
  private relayIdentity: RelayIdentity | undefined
  /** Attempt whose pairing may have started a relay that is not verified yet; never disposed unverified. */
  private relayPending: number | undefined
  /** Unique environment marker of that pairing attempt, used only to prove whether any process from it is still alive. */
  private relayPendingMarker: string | undefined
  /** One in-flight verified relay stop shared by dispose, failure and retry paths. */
  private relayStop: Promise<boolean> | undefined
  /** Set by stop(): an in-flight start must not leave a browser or a relay behind. */
  private disposed = false
  /** Invalidates continuations from an earlier start after stop or restart. */
  private attempt = 0
  /** An in-flight stop; a restart waits for it so stop and start never interleave. */
  private stopping: Promise<void> | undefined
  private state: ManagedState = "stopped"
  private chromium: ChromiumInfo | undefined
  private extensionVersion: string | undefined
  private lastError: string | undefined
  private starting: Promise<void> | undefined
  private readonly pin: ExtensionPin

  private readonly options: ManagedOptions

  private readonly manifestDir: string

  private readonly relay: RelaySettings

  constructor(options: ManagedOptions) {
    this.options = options
    this.manifestDir = join(options.packageRoot, "manifest")
    this.pin = readExtensionPin(this.manifestDir)
    this.relay = options.relay ?? relaySettingsOf({}, "managed")
  }

  status(): ManagedStatus {
    return {
      mode: "managed",
      state: this.state,
      chromium: {
        path: this.chromium?.path ?? null,
        version: this.chromium?.version ?? null,
        source: this.chromium?.source ?? null,
        verified: this.chromium?.verified ?? false,
      },
      chromiumPin: (() => {
        try {
          const pin = readPin(this.manifestDir)
          const platform = this.options.platform ?? managedPlatform()
          return { version: pin.version, supported: platform !== undefined && pin.platforms[platform] !== undefined, ...(platform && pin.platforms[platform] ? { bytes: pin.platforms[platform]!.bytes } : {}) }
        } catch {
          return undefined
        }
      })(),
      extension: { version: this.extensionVersion ?? this.pin.version, directory: existsSync(extensionDir()) ? extensionDir() : null },
      profile: profileDir(),
      pid: this.child?.pid ?? null,
      headless: this.options.headless,
      lastError: this.lastError ?? null,
    }
  }

  /** Idempotent: a second call joins the first. Never throws; a failure is the state and `lastError`. */
  start(): Promise<void> {
    if (this.stopping !== undefined) return this.stopping.then(() => this.start())
    this.disposed = false
    if (this.starting !== undefined && this.state === "starting") return this.starting
    if (this.state === "running") return Promise.resolve()
    const attempt = ++this.attempt
    this.starting = this.launch(attempt).catch(async (error: unknown) => {
      if (this.isCurrent(attempt)) await this.fail(error, attempt)
    })
    return this.starting
  }

  private isCurrent(attempt: number): boolean {
    return this.attempt === attempt && !this.disposed
  }

  private rememberRelayOwner(instanceId: string) {
    liveRelayOwners.set(this.relay.port, { owner: this, instanceId })
  }

  private forgetRelayOwner(instanceId: string) {
    const entry = liveRelayOwners.get(this.relay.port)
    if (entry?.owner === this && entry.instanceId === instanceId) liveRelayOwners.delete(this.relay.port)
  }

  private ownedByAnother(instanceId: string): boolean {
    const entry = liveRelayOwners.get(this.relay.port)
    return entry !== undefined && entry.owner !== this && entry.instanceId === instanceId
  }

  private clearRelayPending(attempt?: number) {
    if (attempt !== undefined && this.relayPending !== attempt) return
    this.relayPending = undefined
    this.relayPendingMarker = undefined
  }

  private clearRelayOwned(instanceId: string) {
    this.relayOwned = false
    this.relayIdentity = undefined
    this.forgetRelayOwner(instanceId)
  }

  /** Positive proof that the verified relay process is gone and its pid is not running another command. */
  private async relayProcessGone(identity: RelayIdentity): Promise<boolean> {
    const deps = this.options.relayDeps
    const alive = await (deps?.pidAlive ?? pidAlive)(identity.pid)
    if (alive === false) return true
    if (alive !== true) return false
    const command = await (deps?.commandOf ?? commandOf)(identity.pid)
    if (command === undefined) return false
    return !command.includes(this.options.binary)
  }

  /** Installs Chrome for Testing now (the user asked), then starts. */
  async installAndStart(): Promise<void> {
    const platform = this.options.platform ?? managedPlatform()
    if (platform === undefined) throw browseError("CHROMIUM_UNSUPPORTED", "There is no Chrome for Testing build for this platform.", "Set \"chromiumPath\" to a Chromium binary you have.")
    await installChromium(this.manifestDir, platform)
    this.starting = undefined
    await this.start()
  }

  private async fail(error: unknown, attempt?: number, stopRelay = true): Promise<void> {
    if (attempt !== undefined && !this.isCurrent(attempt)) return
    this.state = "failed"
    this.lastError = shortReason(error instanceof Error ? error.message : String(error))
    this.starting = undefined
    this.stopChild()
    if (stopRelay) await this.stopOwnRelay()
  }

  /**
   * Stops the relay this launch verified as its own, never an unverifiable one or a user's own. Verified ownership is
   * kept until a stop is verified, so a failed shutdown or an unverifiable read is retried safely and never mistaken
   * for permission to stop a foreign relay. A pairing's provisional claim waits briefly for a daemonised relay to bind
   * and is retained if none appears: a quiet port does not prove that a late daemon will not bind, so a later start or
   * disposal reconciles the exact claim. It is dropped once a relay is observed (stopped only when proven ours), never
   * stopping a foreign or unknown one.
   */
  private stopOwnRelay(): Promise<boolean> {
    if (!this.relayOwned && this.relayPending === undefined) return Promise.resolve(true)
    if (this.relayStop !== undefined) return this.relayStop
    this.relayStop = this.stopOwnRelayOnce().finally(() => {
      this.relayStop = undefined
    })
    return this.relayStop
  }

  private async stopOwnRelayOnce(): Promise<boolean> {
    const verifiedOwned = this.relayOwned
    const verifiedIdentity = this.relayIdentity
    const pendingAttempt = this.relayPending
    const pendingMarker = this.relayPendingMarker
    const clearPending = () => {
      if (pendingAttempt !== undefined) this.clearRelayPending(pendingAttempt)
    }
    try {
      const deadline = Date.now() + PROVISIONAL_RELAY_WAIT_MS
      let inspected = await inspectRelay(this.relay, PINNED_VERSION, this.options.binary, this.options.relayDeps)
      // `browse pair` can daemonise its relay and exit before that serve binds. While the claim is provisional, keep
      // inspecting for a bounded window so a late relay is observed and proven ours before the claim is cleared.
      while (
        !verifiedOwned &&
        pendingAttempt !== undefined &&
        this.relayPending === pendingAttempt &&
        inspected.version === undefined &&
        Date.now() < deadline
      ) {
        await sleep(PROVISIONAL_RELAY_POLL_MS)
        if (this.relayPending !== pendingAttempt) break
        inspected = await inspectRelay(this.relay, PINNED_VERSION, this.options.binary, this.options.relayDeps)
      }
      if (inspected.version === undefined) {
        if (verifiedOwned) {
          if (verifiedIdentity === undefined) return false
          if (await this.relayProcessGone(verifiedIdentity)) {
            // Positive liveness proof that our verified relay process is gone: release ownership for recovery.
            this.clearRelayOwned(verifiedIdentity.instanceId)
            return true
          }
          return false
        }
        if (pendingAttempt !== undefined && this.relayPending === pendingAttempt) {
          // A quiet port is not proof that no late daemon will bind. Only positive proof that no process from this
          // pairing claim remains alive releases the claim; an alive or unknown process keeps it for refusal.
          if (pendingMarker === undefined) return false
          const alive = await (this.options.relayDeps?.claimAlive ?? claimAlive)(pendingMarker)
          if (alive !== false) return false
          clearPending()
          return true
        }
        return true
      }
      if (!inspected.ownership.ours || inspected.version.instanceId === undefined) {
        // A relay answered and its identity is not this plugin's managed relay: never stop it.
        if (verifiedOwned) {
          if (verifiedIdentity === undefined) return false
          if (inspected.version.instanceId !== verifiedIdentity.instanceId && (await this.relayProcessGone(verifiedIdentity))) {
            this.clearRelayOwned(verifiedIdentity.instanceId)
            return true
          }
          return false
        }
        clearPending()
        return true
      }
      if (verifiedOwned && verifiedIdentity !== undefined && inspected.version.instanceId !== verifiedIdentity.instanceId) {
        // A different managed relay now answers on the port. Never stop it; release our ownership only when our own
        // verified process is positively gone.
        if (await this.relayProcessGone(verifiedIdentity)) {
          this.clearRelayOwned(verifiedIdentity.instanceId)
          return true
        }
        return false
      }
      if (this.ownedByAnother(inspected.version.instanceId)) {
        if (!verifiedOwned) {
          clearPending()
          return true
        }
        return false
      }
      const stopped = await stopManagedRelay(this.relay, inspected.version.instanceId, inspected.version.buildId ?? "", this.options.relayDeps)
      if (stopped) {
        this.clearRelayOwned(inspected.version.instanceId)
        clearPending()
      } else if (!verifiedOwned) {
        // The relay verified as ours, but its shutdown was not confirmed: keep ownership to retry safely.
        this.relayOwned = true
        this.relayIdentity = { instanceId: inspected.version.instanceId, pid: inspected.version.pid ?? -1, buildId: inspected.version.buildId ?? "" }
        this.rememberRelayOwner(inspected.version.instanceId)
        clearPending()
      }
      return stopped
    } catch {
      // An unverifiable read is neither a verified stop nor proof that the claim is gone.
      return false
    }
  }

  /** After disposal of this exact attempt, reconcile a claim that still exists; never recreate a settled one. */
  private async settleDisposedAttempt(attempt: number): Promise<void> {
    if (this.attempt !== attempt || !this.disposed) return
    if (!this.relayOwned && this.relayPending === undefined) return
    const stopped = await this.stopOwnRelay()
    if (this.attempt !== attempt) return
    if (!stopped && (this.relayOwned || this.relayPending === attempt) && this.state !== "failed") this.state = "failed"
  }

  private async launch(attempt: number): Promise<void> {
    if (this.state === "running" && this.child !== undefined && this.child.exitCode === null) return
    this.state = "starting"
    this.lastError = undefined
    // A previous start whose relay stop could not be verified keeps ownership: stop it first, never forget it.
    if (this.relayOwned || this.relayPending !== undefined) {
      const stopped = await this.stopOwnRelay()
      if (!this.isCurrent(attempt)) return
      if (!stopped) {
        // The claim was just reconciled and remains exact; fail without immediately waiting on it a second time.
        await this.fail(
          browseError(
            "RELAY_STOP_FAILED",
            `The managed relay on port ${this.relay.port} from a previous start could not be verified as stopped.`,
            "Stop that relay yourself if you know what it is, or run /browse-doctor and follow its next step, then retry.",
          ),
          attempt,
          false,
        )
        return
      }
    }
    // Managed mode uses its own relay. An existing relay on that port is never reused or assumed to be ours.
    const existing = await relayVersion(2_000, this.relay, this.options.relayDeps?.fetchImpl)
    if (!this.isCurrent(attempt)) return
    if (existing !== undefined) {
      await this.fail(
        browseError(
          "RELAY_NOT_OURS",
          `A relay is already running on the managed relay port ${this.relay.port}; managed mode will not reuse or stop an existing relay.`,
          "Stop the other relay, or set a different \"relayPort\" option for the managed mode, then run /browse-install-browser again.",
        ),
        attempt,
      )
      return
    }
    await this.clearStale(attempt)
    if (!this.isCurrent(attempt)) return

    // The Chromium: the user's explicit path, or the pinned CfT. Missing CfT is a state, not an error: status says
    // which command installs it.
    let chromium: ChromiumInfo | undefined
    try {
      chromium = await resolveChromium(this.manifestDir, { ...(this.options.chromiumPath ? { chromiumPath: this.options.chromiumPath } : {}), ...(this.options.platform ? { platform: this.options.platform } : {}) })
    } catch (error) {
      if (this.isCurrent(attempt)) await this.fail(error, attempt)
      return
    }
    if (!this.isCurrent(attempt)) return
    this.chromium = chromium
    if (chromium === undefined) {
      this.state = "not_installed"
      return
    }

    let extension: string
    try {
      extension = prepareExtension(this.options.packageRoot, this.pin, this.relay.port)
    } catch (error) {
      if (this.isCurrent(attempt)) await this.fail(error, attempt)
      return
    }
    this.extensionVersion = this.pin.version
    mkdirSync(profileDir(), { recursive: true })

    // browse's own pairing: a one-time code at the managed relay, handed to the unpacked extension's startup file.
    const pairing = await this.mintCode(attempt)
    if (!this.isCurrent(attempt)) {
      pairing?.stop()
      await this.settleDisposedAttempt(attempt)
      return
    }
    if (pairing === undefined) {
      // Pairing failed or timed out after spawning. Verify and stop only a relay that is ours, even with no code.
      await this.stopOwnRelay()
      return
    }
    // `relayPending` was recorded at spawn: `browse pair` can daemonise the relay before it prints a code.
    // Never launch the browser against a relay whose identity cannot be verified as this plugin's pinned binary.
    const started = await inspectRelay(this.relay, PINNED_VERSION, this.options.binary, this.options.relayDeps)
    if (!this.isCurrent(attempt)) {
      pairing.stop()
      await this.settleDisposedAttempt(attempt)
      return
    }
    if (!started.ownership.ours) {
      // Drop the provisional claim only when a relay was observed and proved not ours. With nothing observed, keep
      // it so cleanup can reconcile a late bind and never touch a foreign relay.
      if (started.version !== undefined) this.clearRelayPending(attempt)
      pairing.stop()
      await this.fail(
        browseError(
          "RELAY_NOT_OURS",
          `The managed relay on port ${this.relay.port} could not be verified as the pinned browse relay (${started.ownership.reason}), so the browser was not launched.`,
          "Stop any other process on that port, or set a different \"relayPort\" option, then run /browse-install-browser again.",
        ),
        attempt,
      )
      return
    }
    this.clearRelayPending(attempt)
    this.relayOwned = true
    this.relayIdentity = { instanceId: started.version!.instanceId!, pid: started.version!.pid!, buildId: started.version!.buildId ?? "" }
    this.rememberRelayOwner(started.version!.instanceId!)
    try {
      writePairingCode(extension, pairing.code, this.relay.port)
    } catch (error) {
      pairing.stop()
      await this.fail(error, attempt)
      return
    }

    this.launchBrowser(extension, attempt)
    const connected = await this.waitForConnection(60_000, attempt)
    if (!this.isCurrent(attempt)) {
      pairing.stop()
      return
    }
    pairing.stop()
    clearPairingCode(extension)

    if (!connected) {
      this.stopChild()
      this.state = "failed"
      this.lastError = "the managed browser started but its extension never connected to the relay"
      await this.stopOwnRelay()
      return
    }
    this.state = "running"
  }

  private launchBrowser(extension: string, attempt: number) {
    const chromium = this.chromium!
    const log = (() => {
      try {
        mkdirSync(managedRoot(), { recursive: true })
        return openSync(join(managedRoot(), "browser.log"), "a", 0o600)
      } catch {
        return "ignore" as const
      }
    })()
    const args = [
      `--user-data-dir=${profileDir()}`,
      `--load-extension=${extension}`,
      `--disable-extensions-except=${extension}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-component-update",
      "--disable-sync",
      "--disable-background-networking",
      ...(this.options.headless ? ["--headless=new"] : []),
      "about:blank",
    ]
    const child = spawn(chromium.path, args, { detached: false, stdio: ["ignore", log, log] })
    this.child = child
    child.once("exit", () => {
      if (this.child !== child) return
      this.child = undefined
      if (this.state === "running") this.state = "stopped"
      rmSync(statePath(), { force: true })
    })
    child.once("error", (error) => {
      if (this.child !== child) return
      void this.fail(error, attempt)
    })
    mkdirSync(managedRoot(), { recursive: true })
    const record: BrowserRecord = { pid: child.pid ?? -1, executable: chromium.path, startedAt: new Date().toISOString() }
    writeFileSync(statePath(), `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 })
  }

  /**
   * Runs `browse pair`, which starts the relay and mints the code, and returns the code with a stop function. The
   * output is piped, never forwarded: the code must not reach a log or a transcript.
   */
  private async mintCode(attempt: number): Promise<{ code: string; stop: () => void } | undefined> {
    try {
      this.options.verify?.()
    } catch (error) {
      if (this.isCurrent(attempt)) await this.fail(error, attempt)
      return undefined
    }
    const derivedOrigin = unpackedExtensionOrigin(this.options.packageRoot)
    if (derivedOrigin === undefined) {
      if (this.isCurrent(attempt)) await this.fail(browseError("EXTENSION_UNVERIFIED", "The bundled browse extension has no public key in manifest.json.", "Reinstall the plugin."), attempt)
      return undefined
    }
    const envOrigins = process.env.OPENCODE_BROWSER_EXTENSION_ORIGINS?.split(",")
      .map((entry) => entry.trim())
      .filter(Boolean)
    const origins = mergeExtensionOrigins([...(this.options.extensionOrigins ?? []), ...(envOrigins ?? [])], derivedOrigin)
    const claimMarker = randomUUID()
    const env = {
      ...stripDangerousBrowserEnv(process.env),
      OPENCODE_BROWSER_AUTO_UPDATE: "off",
      OPENCODE_BROWSER_PORT: String(this.relay.port),
      OPENCODE_BROWSER_HOME: this.relay.home,
      [PAIR_CLAIM_ENV]: claimMarker,
      ...(origins === undefined ? {} : { OPENCODE_BROWSER_EXTENSION_ORIGINS: origins.join(",") }),
    }
    // Record the provisional claim and its unique process marker before spawning: browse can daemonise its relay
    // before printing a code, and that daemon inherits this environment.
    this.relayPending = attempt
    this.relayPendingMarker = claimMarker
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(this.options.binary, ["pair", "--wait-seconds", "120"], { env, stdio: ["ignore", "pipe", "pipe"] })
    } catch (error) {
      this.clearRelayPending(attempt)
      throw error
    }
    this.pairChild = child
    child.once("exit", () => {
      if (this.pairChild === child) this.pairChild = undefined
    })
    const stop = () => {
      if (child.exitCode === null) child.kill("SIGTERM")
      setTimeout(() => {
        if (child.exitCode === null) child.kill("SIGKILL")
      }, 2_000).unref()
      if (this.pairChild === child) this.pairChild = undefined
    }
    const code = await new Promise<string | undefined>((resolve) => {
      let output = ""
      const timer = setTimeout(() => {
        stop()
        resolve(undefined)
      }, 20_000)
      child.stdout?.on("data", (chunk: Buffer) => {
        output += chunk.toString("utf8")
        const match = /Pairing code:\s*([0-9A-Z]{4}-[0-9A-Z]{4})/.exec(output)
        if (match?.[1]) {
          clearTimeout(timer)
          resolve(match[1])
        }
      })
      child.once("error", () => {
        clearTimeout(timer)
        resolve(undefined)
      })
      child.once("exit", () => {
        clearTimeout(timer)
        resolve(undefined)
      })
    })
    if (code === undefined) {
      if (this.isCurrent(attempt)) {
        this.state = "failed"
        this.lastError = "browse could not mint a pairing code; is the relay able to start?"
      }
      return undefined
    }
    return { code, stop }
  }

  private async waitForConnection(timeoutMs: number, attempt: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      if (!this.isCurrent(attempt)) return false
      if (await readExtensionConnected(this.relay, PINNED_VERSION, this.options.binary, this.options.relayDeps)) return true
      if (this.child === undefined) return false
      await sleep(200)
    }
    return false
  }

  /** Kills a browser a previous run left behind, only when its command line is the executable we launch. */
  private async clearStale(attempt: number) {
    let record: BrowserRecord | undefined
    try {
      record = JSON.parse(readFileSync(statePath(), "utf8")) as BrowserRecord
    } catch {
      return
    }
    if (record?.pid && record.pid > 1 && (await isOurProcess(record.pid, record.executable))) {
      if (!this.isCurrent(attempt)) return
      try {
        process.kill(record.pid, "SIGTERM")
      } catch {
        // Already gone.
      }
    }
    if (!this.isCurrent(attempt)) return
    rmSync(statePath(), { force: true })
  }

  private stopChild() {
    const pair = this.pairChild
    if (pair !== undefined && pair.exitCode === null) pair.kill("SIGTERM")
    this.pairChild = undefined
    const child = this.child
    if (child === undefined) return
    this.child = undefined
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM")
      setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL")
      }, 5_000).unref()
    }
    rmSync(statePath(), { force: true })
  }

  /** Disposes: the browser is stopped, the pairing file removed, the state file deleted. */
  async stop(): Promise<void> {
    this.disposed = true
    this.starting = undefined
    const stopping = this.stopOnce()
    this.stopping = stopping
    try {
      await stopping
    } finally {
      if (this.stopping === stopping) this.stopping = undefined
    }
  }

  private async stopOnce(): Promise<void> {
    this.stopChild()
    await new Promise((resolve) => setTimeout(resolve, 150))
    if (existsSync(extensionDir())) clearPairingCode(extensionDir())
    // The browser is gone; the relay we started with it goes too, through browse's own shutdown.
    const stopped = await this.stopOwnRelay()
    if (stopped) this.state = "stopped"
    else this.state = "failed"
  }
}
