// The pinned browser extension shipped in `managed-extension/`: verify the shipped files against
// `manifest/extension.json`, derive the unpacked extension ID and origin from `manifest.json`'s `key`, copy them to
// the managed profile's folder, point the copy at this relay's port, and leave the one-time pairing file the
// extension reads.
import { createHash } from "node:crypto"
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join, relative, sep } from "node:path"
import { browseError } from "../constants.js"
import { extensionDir, relayPort } from "./paths.js"

export interface ExtensionPin {
  readonly version: string
  readonly upstreamTag?: string
  readonly extensionId?: string
  readonly zip: { readonly url: string; readonly sha256: string; readonly bytes: number }
  readonly files: readonly { readonly path: string; readonly sha256: string; readonly bytes: number }[]
}

const VALID_EXTENSION_ID = /^[a-p]{32}$/

/** Chrome's id for an unpacked extension: sha256 of the DER key, first 16 bytes, each nibble as a-p. */
export function extensionIdOf(key: string): string | undefined {
  try {
    const der = Buffer.from(key, "base64")
    if (der.length === 0) return undefined
    const digest = createHash("sha256").update(der).digest()
    let id = ""
    for (let index = 0; index < 16; index++) id += String.fromCharCode(97 + (digest[index]! >> 4)) + String.fromCharCode(97 + (digest[index]! & 15))
    return id
  } catch {
    return undefined
  }
}

/** Derives the unpacked extension id from `managed-extension/manifest.json`'s `key`. */
export function unpackedExtensionId(packageRoot: string): string | undefined {
  try {
    const manifest = JSON.parse(readFileSync(join(packageRoot, "managed-extension", "manifest.json"), "utf8")) as { key?: unknown }
    if (typeof manifest.key !== "string" || manifest.key.trim() === "") return undefined
    const id = extensionIdOf(manifest.key)
    return id !== undefined && VALID_EXTENSION_ID.test(id) ? id : undefined
  } catch {
    return undefined
  }
}

/** Returns `chrome-extension://<id>` derived from `managed-extension/manifest.json`'s `key`. */
export function unpackedExtensionOrigin(packageRoot: string): string | undefined {
  const id = unpackedExtensionId(packageRoot)
  return id === undefined ? undefined : `chrome-extension://${id}`
}

/** Combines configured extension origins with a required origin without duplicates. */
export function mergeExtensionOrigins(configured: readonly string[] | undefined, required: string | undefined): readonly string[] | undefined {
  const out: string[] = []
  for (const item of [...(configured ?? []), ...(required === undefined ? [] : [required])]) {
    const trimmed = item.trim().replace(/\/+$/, "")
    if (trimmed !== "" && !out.includes(trimmed)) out.push(trimmed)
  }
  return out.length === 0 ? undefined : out
}

export const readExtensionPin = (manifestDir: string): ExtensionPin =>
  JSON.parse(readFileSync(join(manifestDir, "extension.json"), "utf8")) as ExtensionPin

/** True when every shipped file matches its recorded digest and there is no extra file. */
export function verifyExtension(directory: string, pin: ExtensionPin): string | undefined {
  const seen = new Set<string>()
  const walk = (dir: string): string | undefined => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) {
        const nested = walk(path)
        if (nested !== undefined) return nested
      } else if (entry.isFile()) {
        const name = relative(directory, path).split(sep).join("/")
        seen.add(name)
        const expected = pin.files.find((file) => file.path === name)
        if (expected === undefined) return `${name} is not part of the pinned extension`
        const data = readFileSync(path)
        if (data.length !== expected.bytes) return `${name} is ${data.length} bytes, the pin says ${expected.bytes}`
        if (createHash("sha256").update(data).digest("hex") !== expected.sha256) return `${name} does not match its pinned SHA-256`
      }
    }
    return undefined
  }
  if (!existsSync(directory)) return "the extension is missing"
  const problem = walk(directory)
  if (problem !== undefined) return problem
  const missing = pin.files.filter((file) => !seen.has(file.path))
  if (missing.length > 0) return `${missing[0]!.path} is missing`
  try {
    const manifest = JSON.parse(readFileSync(join(directory, "manifest.json"), "utf8")) as { key?: unknown }
    if (typeof manifest.key !== "string" || manifest.key.trim() === "") return "manifest.json does not carry a public key"
    const derived = extensionIdOf(manifest.key)
    if (derived === undefined || !VALID_EXTENSION_ID.test(derived)) return "manifest.json key did not derive a valid extension id"
    if (pin.extensionId !== undefined && derived !== pin.extensionId) return `manifest.json id (${derived}) does not match pinned id (${pin.extensionId})`
  } catch {
    return "manifest.json could not be read"
  }
  return undefined
}

const DEFAULT_RELAY_PORTS = /\b(?:19988|19991)\b/g

/**
 * Copies the pinned extension into the managed folder and points its hard-coded relay port at the relay explicitly
 * selected for managed mode. The copy is what Chromium loads unpacked; the package's own copy is never modified.
 */
export function prepareExtension(packageRoot: string, pin: ExtensionPin, relayPortNumber: number = relayPort("managed")): string {
  const source = join(packageRoot, "managed-extension")
  const problem = verifyExtension(source, pin)
  if (problem !== undefined) {
    throw browseError("EXTENSION_UNVERIFIED", `The bundled browse extension does not match its pin (${problem}), so managed mode will not load it.`, "Reinstall the plugin.")
  }
  const destination = extensionDir()
  rmSync(destination, { recursive: true, force: true })
  mkdirSync(dirname(destination), { recursive: true })
  cpSync(source, destination, { recursive: true })
  const port = String(relayPortNumber)
  for (const entry of readdirSync(destination, { recursive: true })) {
    const file = join(destination, String(entry))
    if (!/\.(js|json)$/.test(file) || !existsSync(file)) continue
    const text = readFileSync(file, "utf8")
    if (DEFAULT_RELAY_PORTS.test(text)) {
      DEFAULT_RELAY_PORTS.lastIndex = 0
      writeFileSync(file, text.replaceAll(DEFAULT_RELAY_PORTS, port))
    }
    DEFAULT_RELAY_PORTS.lastIndex = 0
  }
  return destination
}

/**
 * Writes the one-time pairing file the unpacked extension reads (`relay-pairing.json`, fetched with
 * `chrome.runtime.getURL`). It is used once: the extension exchanges the code for its own key at the relay. The file is
 * owner-only and removed as soon as the pairing attempt ends.
 */
export function writePairingCode(directory: string, code: string, port?: number) {
  const payload = port === undefined ? { code } : { code, port }
  writeFileSync(join(directory, "relay-pairing.json"), `${JSON.stringify(payload)}\n`, { mode: 0o600 })
}

export function clearPairingCode(directory: string) {
  rmSync(join(directory, "relay-pairing.json"), { force: true })
}
