// The relay one mode uses: its identity, ownership, extension status and shutdown. Managed mode stops only a relay it
// verifiably started with this plugin's pinned binary; a relay whose version, pid or command line cannot be verified is
// never reused, never sent the relay token and never stopped. A user's own relay is left alone.
import { execFile } from "node:child_process"
import { readFileSync } from "node:fs"
import { relaySettingsOf, type RelaySettings } from "./paths.js"

export interface RelayVersion {
  readonly version?: string
  readonly instanceId?: string
  readonly pid?: number
  readonly managed?: boolean
  readonly buildId?: string
  readonly shutdownProtocol?: number
}

/** Test seams for relay inspection and status: in-memory doubles stay off sockets and child processes. */
export interface RelayDeps {
  readonly fetchImpl?: typeof fetch
  readonly commandOf?: (pid: number) => Promise<string | undefined>
  readonly readToken?: (path: string) => string
  /** Whether a verified relay pid is still alive: true alive, false positively gone, undefined unknown. */
  readonly pidAlive?: (pid: number) => Promise<boolean | undefined>
  /** Whether any process from a pairing claim is still alive: true alive, false positively gone, undefined unknown. */
  readonly claimAlive?: (token: string) => Promise<boolean | undefined>
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value)

/** Parses a `/version` answer defensively. Missing or wrongly typed fields stay absent so ownership fails closed. */
export function parseRelayVersion(raw: unknown): RelayVersion | undefined {
  if (!isRecord(raw)) return undefined
  const text = (value: unknown) => (typeof value === "string" && value.trim() !== "" ? value : undefined)
  const int = (value: unknown) => (typeof value === "number" && Number.isInteger(value) ? value : undefined)
  return {
    ...(text(raw.version) === undefined ? {} : { version: text(raw.version) }),
    ...(text(raw.instanceId) === undefined ? {} : { instanceId: text(raw.instanceId) }),
    ...(int(raw.pid) === undefined ? {} : { pid: int(raw.pid) }),
    ...(typeof raw.managed === "boolean" ? { managed: raw.managed } : {}),
    ...(text(raw.buildId) === undefined ? {} : { buildId: text(raw.buildId) }),
    ...(int(raw.shutdownProtocol) === undefined ? {} : { shutdownProtocol: int(raw.shutdownProtocol) }),
  }
}

const base = (relay: Pick<RelaySettings, "port">) => `http://127.0.0.1:${relay.port}`

/** The running relay's identity, or undefined when nothing verifiable answers on the selected port. */
export async function relayVersion(timeoutMs = 2_000, relay: Pick<RelaySettings, "port"> = relaySettingsOf(), fetchImpl: typeof fetch = fetch): Promise<RelayVersion | undefined> {
  try {
    const response = await fetchImpl(`${base(relay)}/version`, { signal: AbortSignal.timeout(timeoutMs) })
    if (!response.ok) return undefined
    return parseRelayVersion(await response.json())
  } catch {
    return undefined
  }
}

/** The command line a pid runs, or undefined when it cannot be read (a pid we do not own, or no `ps`). */
async function processCommand(pid: number): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile("ps", ["-p", String(pid), "-o", "command="], { timeout: 2_000 }, (error, stdout) => {
      resolve(error ? undefined : String(stdout).trim() || undefined)
    })
  })
}

type RelayOwnership =
  | { readonly ours: true }
  | { readonly ours: false; readonly reason: string }

/**
 * Whether the relay answering on the port is verifiably the managed relay of this plugin's pinned binary: it must
 * report itself managed, name the exact pinned browse version, carry an instance id and pid, and its process command
 * line must name the pinned binary. Missing or malformed evidence is refused rather than treated as ours.
 */
export function relayOwnership(version: RelayVersion | undefined, command: string | undefined, expectedVersion: string, binaryPath?: string): RelayOwnership {
  if (version === undefined) return { ours: false, reason: "nothing is running on the relay port" }
  if (version.managed !== true) return { ours: false, reason: "the relay on the port was not started by this plugin's browse" }
  if (typeof version.version !== "string" || version.version === "") return { ours: false, reason: "the relay did not report a verifiable browse version" }
  if (version.version !== expectedVersion) return { ours: false, reason: `the relay runs browse ${version.version}, not the pinned ${expectedVersion}` }
  if (typeof version.instanceId !== "string" || version.instanceId === "") return { ours: false, reason: "the relay did not report an instance id" }
  if (typeof version.pid !== "number" || !Number.isInteger(version.pid) || version.pid <= 1) return { ours: false, reason: "the relay did not report a verifiable pid" }
  if (binaryPath === undefined || binaryPath === "") return { ours: false, reason: "there is no pinned binary path to verify the relay against" }
  if (command === undefined || command === "") return { ours: false, reason: `the command line of relay pid ${version.pid} could not be read` }
  if (!command.includes(binaryPath)) return { ours: false, reason: `the relay at pid ${version.pid} is not the pinned binary` }
  return { ours: true }
}

/** Reads and verifies the relay on `relay`'s port, using injectable seams for offline tests. */
export async function inspectRelay(
  relay: RelaySettings,
  expectedVersion: string,
  binaryPath: string,
  deps: RelayDeps & { readonly timeoutMs?: number } = {},
): Promise<{ readonly version?: RelayVersion; readonly ownership: RelayOwnership }> {
  const version = await relayVersion(deps.timeoutMs ?? 2_000, relay, deps.fetchImpl)
  if (version === undefined) return { ownership: relayOwnership(undefined, undefined, expectedVersion, binaryPath) }
  const command = version.pid === undefined ? undefined : await (deps.commandOf ?? processCommand)(version.pid)
  return { version, ownership: relayOwnership(version, command, expectedVersion, binaryPath) }
}

export type RelayStop =
  | { readonly state: "stopped" }
  | { readonly state: "not_running" }
  | { readonly state: "refused"; readonly reason: string }
  | { readonly state: "failed" }

/**
 * Stops the relay this installation runs, through browse's own `/shutdown` with the relay token. Never kills by name,
 * never stops an unverifiable or another browse's relay, and never reports the token.
 */
export async function stopRelaySafely(options: { readonly expectedVersion: string; readonly binaryPath?: string; readonly relay?: RelaySettings; readonly deps?: RelayDeps }): Promise<RelayStop> {
  const relay = options.relay ?? relaySettingsOf()
  const inspected = await inspectRelay(relay, options.expectedVersion, options.binaryPath ?? "", options.deps)
  if (inspected.version === undefined) return { state: "not_running" }
  if (!inspected.ownership.ours) return { state: "refused", reason: inspected.ownership.reason }
  const running = inspected.version
  if (running.instanceId === undefined) return { state: "failed" }
  return (await stopManagedRelay(relay, running.instanceId, running.buildId ?? "", options.deps)) ? { state: "stopped" } : { state: "failed" }
}

/** The text `/browse-stop-relay` prints. Never contains the relay token. */
export function formatRelayStop(result: RelayStop, port = relaySettingsOf().port): string {
  if (result.state === "stopped") return `The browse relay on 127.0.0.1:${port} is stopped. The next tool call starts a new one when it needs the browser.`
  if (result.state === "not_running") return `No browse relay is running on 127.0.0.1:${port}.`
  if (result.state === "refused") return `RELAY_NOT_OURS: ${result.reason}. Next step: Stop it yourself only if you know what it is, or use the browse install that started it.`
  return `RELAY_STOP_FAILED: The relay accepted the request but did not stop. Next step: Run /browse-doctor and follow its next step.`
}

/**
 * Stops a verified managed relay through browse's own `/shutdown`, the route its uninstall uses: the instance id from
 * `/version`, a request id, and the relay token at the selected relay home. Waits until the port no longer answers.
 * Never throws; returns whether the relay is gone.
 */
export async function stopManagedRelay(relay: RelaySettings, instanceId: string, buildId: string, deps: RelayDeps = {}): Promise<boolean> {
  try {
    const readCredential = deps.readToken ?? ((path: string) => readFileSync(path, "utf8"))
    const credential = readCredential(relay.tokenPath).trim()
    await (deps.fetchImpl ?? fetch)(`${base(relay)}/shutdown`, {
      method: "POST",
      headers: { authorization: `Bearer ${credential}`, "content-type": "application/json" },
      signal: AbortSignal.timeout(15_000),
      body: JSON.stringify({
        instanceId,
        requestId: `managed-${Date.now()}`,
        reason: "explicit-restart",
        force: true,
        client: { kind: "sdk", instanceId: `managed-${process.pid}`, buildId: buildId || "0.0.0" },
      }),
    })
  } catch {
    return (await relayVersion(2_000, relay, deps.fetchImpl)) === undefined
  }
  for (let index = 0; index < 100; index++) {
    if ((await relayVersion(500, relay, deps.fetchImpl)) === undefined) return true
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  return false
}
