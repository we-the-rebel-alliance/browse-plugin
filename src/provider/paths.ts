// Where managed mode keeps its things. The browser profile and the extension copy live in this plugin's data folder,
// so they are separate from the user's own browser; the Chrome for Testing download lives in the cache and can be
// deleted at any time. The relay token is browse's own, in browse's data root.
//
// The real and managed modes use separate relay settings: real mode defaults to browse's own data root and port
// 19988, while managed mode defaults to its own relay folder and port 19991. Options (`relayPort`, `dataHome`) and the
// vendor environment switches explicitly override the settings for the mode an instance runs in. Each settings record
// carries its port, home and token path, so no caller falls back to an ambient process default.
import { homedir } from "node:os"
import { join } from "node:path"

/** browse's default relay port for the person's own real-mode browser. */
const VENDOR_DEFAULT_PORT = 19988
/** Managed mode's separate default relay port; the bundled extension copy is patched to the selected port. */
const MANAGED_DEFAULT_PORT = 19991

type Env = Readonly<Record<string, string | undefined>>

const xdg = (variable: string, fallback: readonly string[], env: Env = process.env) => env[variable] ?? join(homedir(), ...fallback)

/** This plugin's data folder: `$XDG_DATA_HOME/browse-plugin`, or `~/.local/share/browse-plugin`. */
const dataRoot = (env: Env = process.env) => join(xdg("XDG_DATA_HOME", [".local", "share"], env), "browse-plugin")
/** This plugin's cache: `$XDG_CACHE_HOME/browse-plugin`, or `~/.cache/browse-plugin`. */
export const cacheRoot = () => join(xdg("XDG_CACHE_HOME", [".cache"]), "browse-plugin")

export const managedRoot = () => join(dataRoot(), "managed")
/** The managed browser's own profile. Its logins are separate from the user's browser, but the profile persists. */
export const profileDir = () => join(managedRoot(), "profile")
/** The unpacked extension copy, with its one-time pairing file while pairing. */
export const extensionDir = () => join(managedRoot(), "extension")
/** The running browser's record, so a crash leaves a pid this plugin can recognise. */
export const statePath = () => join(managedRoot(), "browser.json")

/** A port as browse's own switch takes it: a whole number from 1 to 65535, or undefined. */
function portOf(value: unknown): number | undefined {
  const port = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : Number.NaN
  return Number.isInteger(port) && port > 0 && port < 65_536 ? port : undefined
}

/** Which local transport mode a relay belongs to. */
type RelayMode = "real" | "managed"

/** The relay one mode or instance uses: its port, data root and token path. */
export interface RelaySettings {
  readonly mode: RelayMode
  readonly port: number
  readonly home: string
  readonly tokenPath: string
  /** True when an option or environment variable explicitly selected the port. */
  readonly explicitPort: boolean
  /** True when an option or environment variable explicitly selected the data root. */
  readonly explicitHome: boolean
}

/**
 * Resolves the relay for `mode`. Real mode defaults to browse's own data root and port 19988; managed mode uses a
 * separate folder under this plugin's data directory and port 19991. `relayPort`/`dataHome` options win, then the
 * vendor environment switches, so a caller selects one relay explicitly rather than sharing whichever process answers.
 */
export function relaySettingsOf(
  options: { readonly relayPort?: number; readonly dataHome?: string } = {},
  mode: RelayMode = "real",
  env: Env = process.env,
): RelaySettings {
  const envPort = portOf(env.OPENCODE_BROWSER_PORT)
  const envHome = typeof env.OPENCODE_BROWSER_HOME === "string" && env.OPENCODE_BROWSER_HOME.trim() !== "" ? env.OPENCODE_BROWSER_HOME.trim() : undefined
  const explicitPort = options.relayPort !== undefined || envPort !== undefined
  const explicitHome = options.dataHome !== undefined || envHome !== undefined
  const port = options.relayPort ?? envPort ?? (mode === "managed" ? MANAGED_DEFAULT_PORT : VENDOR_DEFAULT_PORT)
  const home =
    options.dataHome ??
    envHome ??
    (mode === "managed" ? join(dataRoot(env), "managed", "relay") : join(xdg("XDG_DATA_HOME", [".local", "share"], env), "browse"))
  return { mode, port, home, tokenPath: join(home, "relay-token"), explicitPort, explicitHome }
}

/** The relay port default for the given mode, for callers without options. */
export const relayPort = (mode: RelayMode = "real") => relaySettingsOf({}, mode).port
