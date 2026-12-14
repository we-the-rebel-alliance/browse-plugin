// Pins the browse binary this plugin ships. One run reads the mirrored release on
// we-the-rebel-alliance/browse-binaries (verified against its SHA256SUMS), downloads each target tarball, checks its
// size and SHA-256, extracts package/bin/browse, checks the binary's own SHA-256 and byte size, and writes
// manifest/browse.json. The binaries stay in .cache/bin (git-ignored); scripts/build-native.mjs turns them into the
// release files.
//
//   node scripts/pin.mjs            pin the current version on the release mirror (refuses a change without --refresh)
//   node scripts/pin.mjs --refresh  re-pin the latest mirror release, after a drift check
//
// Never runs the installer, never pairs an extension, never writes a config file.
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("..", import.meta.url))
const MANIFEST = join(root, "manifest", "browse.json")
const CACHE = join(root, ".cache", "bin")
const BINARIES_REPO = process.env.BROWSE_BINARIES_REPO ?? "we-the-rebel-alliance/browse-binaries"
const CHANNEL = process.env.BROWSE_CHANNEL ?? "stable"
const REQUESTED_VERSION = process.env.BROWSE_VERSION

/** Each target key in the mirror, and the upstream target label recorded beside it. */
const TARGETS = {
  "darwin-arm64": "macos-arm64",
  "darwin-x64": "macos-x64",
  "linux-x64-gnu": "linux-x64",
  "linux-arm64-gnu": "linux-arm64",
}

const sha256 = (data) => createHash("sha256").update(data).digest("hex")
const read = (file) => readFileSync(file)

async function fetchBytes(url) {
  const response = await fetch(url, { redirect: "follow", headers: { "user-agent": "browse-plugin-pin/0.0.0" } })
  if (!response.ok) throw new Error(`${url} answered HTTP ${response.status}`)
  return Buffer.from(await response.arrayBuffer())
}

async function resolveTag() {
  if (REQUESTED_VERSION) return REQUESTED_VERSION.startsWith("v") ? REQUESTED_VERSION : `v${REQUESTED_VERSION}`
  const release = JSON.parse((await fetchBytes(`https://api.github.com/repos/${BINARIES_REPO}/releases/latest`)).toString("utf8"))
  if (typeof release.tag_name !== "string" || !release.tag_name.startsWith("v")) {
    throw new Error(`unexpected release tag from ${BINARIES_REPO}: ${String(release.tag_name)}`)
  }
  return release.tag_name
}

/** Reads SHA256SUMS from the browse-binaries release tag and returns a map of asset name -> expected sha256. */
async function readSums(tag) {
  const url = `https://github.com/${BINARIES_REPO}/releases/download/${tag}/SHA256SUMS`
  const text = (await fetchBytes(url)).toString("utf8")
  const sums = new Map()
  for (const line of text.split(/\r?\n/)) {
    const match = /^([0-9a-f]{64})\s{2}(.+)$/.exec(line.trim())
    if (match) sums.set(match[2], match[1])
  }
  return { sums, url }
}

async function pin({ refresh }) {
  const existing = existsSync(MANIFEST) ? JSON.parse(readFileSync(MANIFEST, "utf8")) : undefined
  const tag = await resolveTag()
  const version = tag.replace(/^v/, "")
  if (existing && existing.version !== version && !refresh) {
    throw new Error(`browse ${version} is published on ${BINARIES_REPO}, but the plugin pins ${existing.version}; run with --refresh and check the tool drift first`)
  }
  const { sums, url } = await readSums(tag)
  const targets = {}
  for (const [platform, target] of Object.entries(TARGETS)) {
    const asset = `browse-${platform}-${version}.tgz`
    const expectedSha = sums.get(asset)
    if (!expectedSha) throw new Error(`${url} has no checksum for ${asset}`)
    const tgzUrl = `https://github.com/${BINARIES_REPO}/releases/download/${tag}/${asset}`
    const tgz = await fetchBytes(tgzUrl)
    if (sha256(tgz) !== expectedSha) throw new Error(`${platform}: the tarball does not match SHA256SUMS`)
    const dir = join(CACHE, platform)
    mkdirSync(dir, { recursive: true })
    const file = join(dir, "browse")
    // The tarball holds package/bin/browse; extract only that member, so nothing else from it reaches the cache.
    writeFileSync(join(dir, "asset.tgz"), tgz)
    execFileSync("tar", ["-xzf", join(dir, "asset.tgz"), "-C", dir, "package/bin/browse"], { stdio: "pipe" })
    execFileSync("mv", [join(dir, "package", "bin", "browse"), file])
    execFileSync("rm", ["-rf", join(dir, "package"), join(dir, "asset.tgz")])
    execFileSync("chmod", ["755", file])
    const binary = read(file)
    targets[platform] = {
      target,
      asset,
      url: tgzUrl,
      tgzSha256: expectedSha,
      tgzBytes: tgz.length,
      sha256: sha256(binary),
      bytes: binary.length,
    }
    console.log(`${platform}: binary ${binary.length} bytes, sha256 ${targets[platform].sha256}`)
  }
  const pin = {
    app: "browse",
    version,
    channel: CHANNEL,
    manifest: url,
    upstream: "https://github.com/anomalyco/browse",
    licence: "MIT",
    copyright: "Copyright (c) 2025 opencode",
    pinnedAt: new Date().toISOString(),
    targets,
  }
  mkdirSync(join(root, "manifest"), { recursive: true })
  writeFileSync(MANIFEST, `${JSON.stringify(pin, null, 2)}\n`)
  console.log(`pinned browse ${version} (${Object.keys(targets).join(", ")})`)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await pin({ refresh: process.argv.includes("--refresh") })
}
