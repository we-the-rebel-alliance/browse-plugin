// Pins the two artefacts managed mode needs:
//   managed-extension/      the built extension unpacked from we-the-rebel-alliance/browser-extension Releases (MIT)
//   manifest/extension.json the release's pin file: zip SHA-256 and size, extensionId, and every shipped file's SHA-256 and size
//   manifest/chromium.json  a Chrome for Testing version, and for each platform the download URL, size and SHA-256 we
//                           measured ourselves (CfT publishes no hashes)
//
//   node scripts/pin-managed.mjs             pin the current extension release and the latest CfT stable
//   node scripts/pin-managed.mjs --refresh   re-pin both, after review
//
// Downloads are checked by byte length and SHA-256 before writing. Nothing is installed or launched.
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join, relative, sep } from "node:path"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("..", import.meta.url))
const ARTIFACTS = join(root, "manifest")
const EXTENSION_DIR = join(root, "managed-extension")
const EXTENSION_REPO = process.env.BROWSER_EXTENSION_REPO ?? "we-the-rebel-alliance/browser-extension"
const EXTENSION_BRAND = process.env.BROWSER_EXTENSION_BRAND ?? "normal"
const EXTENSION_TAG = process.env.BROWSER_EXTENSION_TAG
const CFT_API = "https://googlechromelabs.github.io/chrome-for-testing/last-known-good-versions-with-downloads.json"

/** CfT platform names, and the plugin platform keys they serve. */
const CFT_PLATFORMS = {
  "mac-arm64": "darwin-arm64",
  "mac-x64": "darwin-x64",
  linux64: "linux-x64-gnu",
  "linux-arm64": "linux-arm64-gnu",
}

const sha256 = (data) => createHash("sha256").update(data).digest("hex")
const fetchBytes = async (url) => {
  const response = await fetch(url, { redirect: "follow", headers: { "user-agent": "browse-plugin-pin/0.0.0" } })
  if (!response.ok) throw new Error(`${url} answered HTTP ${response.status}`)
  return Buffer.from(await response.arrayBuffer())
}

/** Derives Chrome's 32-character extension ID from the base64 DER public key in manifest.json. */
function extensionIdOf(key) {
  const digest = createHash("sha256").update(Buffer.from(key, "base64")).digest()
  let id = ""
  for (let index = 0; index < 16; index++) {
    id += String.fromCharCode(97 + (digest[index] >> 4)) + String.fromCharCode(97 + (digest[index] & 15))
  }
  return id
}

/** Downloads a 150 MB zip to a temporary file once, measures it, and removes it. */
function measured(url) {
  const file = join(ARTIFACTS, `cft-${process.pid}.zip`)
  try {
    execFileSync("curl", ["-fsSL", "--max-time", "900", "-o", file, url])
    const data = readFileSync(file)
    if (data.length < 1_000_000) throw new Error(`${url}: only ${data.length} bytes`)
    return { sha256: sha256(data), bytes: data.length }
  } finally {
    rmSync(file, { force: true })
  }
}

async function resolveExtensionTag() {
  if (EXTENSION_TAG) return EXTENSION_TAG.startsWith("v") ? EXTENSION_TAG : `v${EXTENSION_TAG}`
  const release = JSON.parse((await fetchBytes(`https://api.github.com/repos/${EXTENSION_REPO}/releases/latest`)).toString("utf8"))
  if (typeof release.tag_name !== "string" || !release.tag_name.startsWith("v")) {
    throw new Error(`unexpected release tag from ${EXTENSION_REPO}: ${String(release.tag_name)}`)
  }
  return release.tag_name
}

async function pinExtension() {
  const tag = await resolveExtensionTag()
  const baseUrl = `https://github.com/${EXTENSION_REPO}/releases/download/${tag}`
  const release = JSON.parse((await fetchBytes(`${baseUrl}/release.json`)).toString("utf8"))
  const brand = release.brands?.[EXTENSION_BRAND]
  if (!brand?.unpackedTarball?.url || !brand?.pin?.url) {
    throw new Error(`${EXTENSION_REPO}@${tag} release.json has no brand "${EXTENSION_BRAND}" unpacked tarball or pin`)
  }

  const [tarball, pinBytes] = await Promise.all([fetchBytes(brand.unpackedTarball.url), fetchBytes(brand.pin.url)])
  if (tarball.length !== brand.unpackedTarball.bytes) {
    throw new Error(`extension tarball: expected ${brand.unpackedTarball.bytes} bytes, got ${tarball.length}`)
  }
  if (sha256(tarball) !== brand.unpackedTarball.sha256) {
    throw new Error("extension tarball: does not match release.json SHA-256")
  }
  if (pinBytes.length !== brand.pin.bytes) {
    throw new Error(`extension pin: expected ${brand.pin.bytes} bytes, got ${pinBytes.length}`)
  }
  if (sha256(pinBytes) !== brand.pin.sha256) {
    throw new Error("extension pin: does not match release.json SHA-256")
  }

  const pin = JSON.parse(pinBytes.toString("utf8"))
  rmSync(EXTENSION_DIR, { recursive: true, force: true })
  mkdirSync(EXTENSION_DIR, { recursive: true })
  const tarballPath = join(ARTIFACTS, `extension-${process.pid}.tar.gz`)
  writeFileSync(tarballPath, tarball)
  try {
    execFileSync("tar", ["-xzf", tarballPath, "-C", EXTENSION_DIR])
  } finally {
    rmSync(tarballPath, { force: true })
  }

  const manifestJson = JSON.parse(readFileSync(join(EXTENSION_DIR, "manifest.json"), "utf8"))
  if (typeof manifestJson.key !== "string" || manifestJson.key === "") {
    throw new Error("extension: unpacked manifest.json has no public key")
  }
  const derivedId = extensionIdOf(manifestJson.key)
  if (derivedId !== brand.unpackedExtensionId || (pin.extensionId && derivedId !== pin.extensionId)) {
    throw new Error(`extension: derived id ${derivedId} does not match pinned id ${brand.unpackedExtensionId}`)
  }

  const seen = new Map()
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (entry.isFile()) {
        const data = readFileSync(path)
        seen.set(relative(EXTENSION_DIR, path).split(sep).join("/"), { sha256: sha256(data), bytes: data.length })
      }
    }
  }
  walk(EXTENSION_DIR)
  if (seen.size !== pin.files.length) {
    throw new Error(`extension: unpacked ${seen.size} files, pin names ${pin.files.length}`)
  }
  for (const file of pin.files) {
    const actual = seen.get(file.path)
    if (!actual || actual.bytes !== file.bytes || actual.sha256 !== file.sha256) {
      throw new Error(`extension: ${file.path} does not match ${brand.pin.name}`)
    }
  }

  writeFileSync(join(ARTIFACTS, "extension.json"), `${pinBytes.toString("utf8").trimEnd()}\n`)
  console.log(`extension ${pin.version} (${EXTENSION_BRAND}, id ${derivedId}): ${pin.files.length} files, ${pin.totalBytes} bytes, tarball sha256 ${brand.unpackedTarball.sha256}`)
  return pin
}

async function pinChromium() {
  const existing = existsSync(join(ARTIFACTS, "chromium.json")) ? JSON.parse(readFileSync(join(ARTIFACTS, "chromium.json"), "utf8")) : undefined
  const cft = JSON.parse((await fetchBytes(CFT_API)).toString("utf8"))
  const stable = cft.channels?.Stable
  if (!stable?.version) throw new Error("the CfT API has no stable channel")
  const version = existing && !process.argv.includes("--refresh") ? existing.version : stable.version
  if (existing && existing.version === version && !process.argv.includes("--refresh")) {
    console.log(`chromium ${version}: already pinned`)
    return existing
  }
  const downloads = new Map(stable.downloads.chrome.map((entry) => [entry.platform, entry.url]))
  const latest = stable.version
  const base = `https://storage.googleapis.com/chrome-for-testing-public/${version}`
  const platforms = {}
  for (const [cftPlatform, key] of Object.entries(CFT_PLATFORMS)) {
    // A pinned version older than the latest has the same URL shape; rebuild it rather than trusting `stable`'s URLs.
    const url = version === latest ? downloads.get(cftPlatform) : `${base}/${cftPlatform}/chrome-${cftPlatform}.zip`
    if (!url) {
      console.log(`chromium ${version}: no ${cftPlatform} build; managed mode will not support ${key}`)
      continue
    }
    const size = measured(url)
    platforms[key] = { cftPlatform, url, sha256: size.sha256, bytes: size.bytes }
    console.log(`chromium ${version} ${cftPlatform} (${key}): ${size.bytes} bytes, sha256 ${size.sha256}`)
  }
  const pin = {
    app: "chrome-for-testing",
    version,
    source: "https://googlechromelabs.github.io/chrome-for-testing/",
    licence: "Chrome for Testing is distributed by Google under its own terms; the plugin downloads it on demand and does not ship it.",
    platforms,
    pinnedAt: new Date().toISOString(),
  }
  writeFileSync(join(ARTIFACTS, "chromium.json"), `${JSON.stringify(pin, null, 2)}\n`)
  console.log(`pinned Chrome for Testing ${version} for ${Object.keys(platforms).join(", ")}`)
  return pin
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (!process.argv.includes("--chromium")) await pinExtension()
  if (!process.argv.includes("--extension")) await pinChromium()
}
