// Where managed mode keeps its things. The browser profile and the extension copy live in this plugin's data folder,
// so they are separate from the user's own browser; the Chrome for Testing download lives in the cache and can be
// deleted at any time. The relay token is browse's own, in browse's data root.
//
// Two environment variables move these apart from their defaults without touching the plugin's code: browse's own
// `OPENCODE_BROWSER_HOME` names the relay's data root, and `OPENCODE_BROWSER_PORT` names the relay's port. The plugin's
// options set both (see `serverEnvironment`), so a host that runs several browsers side by side gives each one its own.
import { homedir } from "node:os"
import { join } from "node:path"

/** browse's default relay port, the one its own installer and extension use. */
const VENDOR_DEFAULT_PORT = 19988

const xdg = (variable: string, fallback: readonly string[]) => process.env[variable] ?? join(homedir(), ...fallback)

/** This plugin's data folder: `$XDG_DATA_HOME/browse-plugin`, or `~/.local/share/browse-plugin`. */
const dataRoot = () => join(xdg("XDG_DATA_HOME", [".local", "share"]), "browse-plugin")
/** This plugin's cache: `$XDG_CACHE_HOME/browse-plugin`, or `~/.cache/browse-plugin`. */
export const cacheRoot = () => join(xdg("XDG_CACHE_HOME", [".cache"]), "browse-plugin")

export const managedRoot = () => join(dataRoot(), "managed")
/** The managed browser's own profile. Its logins are separate from the user's browser. */
export const profileDir = () => join(managedRoot(), "profile")
/** The unpacked extension copy, with its one-time pairing file while pairing. */
export const extensionDir = () => join(managedRoot(), "extension")
/** The running browser's record, so a crash leaves a pid this plugin can recognise. */
export const statePath = () => join(managedRoot(), "browser.json")

/** browse's own data root, where the relay token and pairing codes live. */
const browseDataRoot = () => process.env.OPENCODE_BROWSER_HOME ?? join(xdg("XDG_DATA_HOME", [".local", "share"]), "browse")
export const relayTokenPath = () => join(browseDataRoot(), "relay-token")

/** A port as browse's own switch takes it: a whole number from 1 to 65535, or undefined. */
function portOf(value: unknown): number | undefined {
  const port = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : Number.NaN
  return Number.isInteger(port) && port > 0 && port < 65_536 ? port : undefined
}

/** The relay's port: browse's default 19988, or `OPENCODE_BROWSER_PORT` when it names a port. */
export const relayPort = () => portOf(process.env.OPENCODE_BROWSER_PORT) ?? VENDOR_DEFAULT_PORT
