import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { realpathSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { PINNED_VERSION } from "../../src/constants.js"
import { resolveBinary } from "../../src/provider/binary.js"
import { findMethod, type Manifest } from "@we-the-rebel-alliance/plugin-contract/manifest"
import { cachePath, readNativeManifest } from "../../src/provider/native.js"

const root = fileURLToPath(new URL("../..", import.meta.url))
const work = realpathSync(mkdtempSync(join(realpathSync("/tmp"), "browse-pack-")))
const tarball = (() => {
  if (process.env.PACK_TARBALL) return process.env.PACK_TARBALL
  // A checkout with core.fileMode off loses the executable bit; the package's wrapper needs it in the tarball.
  chmodSync(join(root, "bin", "mcp.mjs"), 0o755)
  const out = execFileSync("npm", ["pack", "--ignore-scripts", "--pack-destination", work], { cwd: root, encoding: "utf8" })
  return join(work, out.trim().split("\n").at(-1)!)
})()

const unpacked = join(work, "unpacked")
const packageRoot = join(unpacked, "package")
const unpack = () => {
  rmSync(unpacked, { recursive: true, force: true })
  mkdirSync(unpacked, { recursive: true })
  execFileSync("tar", ["-xzf", tarball, "-C", unpacked])
  return packageRoot
}

beforeAll(() => {
  if (!existsSync(join(root, "dist", "index.js"))) execFileSync("node", ["scripts/build.mjs"], { cwd: root })
  unpack()
})

afterAll(() => rmSync(work, { recursive: true, force: true }))

describe("the tarball", () => {
  const files = () => execFileSync("tar", ["-tzf", tarball], { encoding: "utf8" }).split("\n").filter(Boolean).map((line) => line.replace(/^package\//, ""))

  test("ships the two bundles and the data files, and no source", () => {
    const listed = files()
    for (const wanted of ["dist/index.js", "dist/tui.js", "bin/mcp.mjs", "managed-extension/manifest.json", "manifest/browse.json", "manifest/native.json", "manifest/extension.json", "manifest/chromium.json", "NOTICE", "vendor/LICENSE.browse", "README.md", "LICENSE", "CHANGELOG.md", "skills/browse/SKILL.md", "skills/browse-capture/SKILL.md", "assets/icon.svg", "assets/icon-128.png", "assets/icon-256.png"]) {
      expect(listed, wanted).toContain(wanted)
    }
    const notice = execFileSync("tar", ["-xzOf", tarball, "package/NOTICE"], { encoding: "utf8" })
    expect(notice).toContain("managed-extension/")
    expect(notice).toContain("vendor/LICENSE.browse")
    expect(notice).toContain("we-the-rebel-alliance/browser-extension")
    expect(notice).toContain("public manifest key")
    expect(notice).toContain("solid-js 1.9.21")
    expect(notice).toContain("Copyright (c) 2016-2025 Ryan Carniato")
    expect(notice).toContain("9f66c2429fec2f9b2b7ccc6186b816934db5d6de")
    expect(notice).toContain("@kobalte/core 0.13.13")
    expect(notice).toContain("Copyright (c) 2024 jer3m01")
    expect(notice).toContain("yaml 2.9.1 (ISC), in dist/index.js")
    expect(notice).toContain("Copyright Eemeli Aro <eemeli@gmail.com>")
    expect(notice).toContain("Permission to use, copy, modify, and/or distribute this software")
    expect(notice).not.toContain("@we-the-rebel-alliance/source-contract")
    // The manifest key is public, but the NOTICE describes it without printing it.
    expect(notice).not.toMatch(/MIIB[A-Za-z0-9+/]{20,}/)
    const licence = execFileSync("tar", ["-xzOf", tarball, "package/vendor/LICENSE.browse"], { encoding: "utf8" })
    expect(licence).toContain("Copyright (c) 2025 opencode")
    expect(listed.filter((file) => file.startsWith("src/"))).toEqual([])
    expect(listed.filter((file) => file.endsWith(".d.ts"))).toEqual([])
    expect(existsSync(join(root, "dist", "index.js"))).toBe(true)
  })

  test("the packed declaration keeps status and mcp:status exact and distinct, and unknown names refuse", () => {
    const pkg = JSON.parse(execFileSync("tar", ["-xzOf", tarball, "package/package.json"], { encoding: "utf8" })) as {
      capabilities: Manifest
    }
    const methods = pkg.capabilities.methods
    expect(Object.keys(methods).filter((name) => name.includes("status")).sort()).toEqual(["mcp:status", "status"])
    expect(methods.status).toMatchObject({ class: "read", accounts: "none" })
    expect(methods["mcp:status"]).toMatchObject({ class: "read", accounts: "none" })
    expect(methods.status?.description).not.toBe(methods["mcp:status"]?.description)
    expect(findMethod(pkg.capabilities, "status")).toBe(methods.status)
    expect(findMethod(pkg.capabilities, "mcp:status")).toBe(methods["mcp:status"])
    for (const unknown of ["Status", "mcp_status", "status2", "mcp:missing", "missing"]) {
      expect({ unknown, found: findMethod(pkg.capabilities, unknown) }).toEqual({ unknown, found: undefined })
    }
  })

  test("the package names no platform package: the binary is downloaded from the release on first use", () => {
    const pkg = JSON.parse(execFileSync("tar", ["-xzOf", tarball, "package/package.json"], { encoding: "utf8" }))
    expect(pkg.optionalDependencies).toBeUndefined()
    expect(pkg.dependencies).toBeUndefined()
    expect(pkg.peerDependencies).toBeUndefined()
  })

  test("the bundles are self-contained, and the TUI bundle is small", () => {
    for (const name of ["index.js", "tui.js"]) {
      const text = execFileSync("tar", ["-xzOf", tarball, `package/dist/${name}`], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 })
      expect(text, name).not.toMatch(/from\s+["']\.\.?\//)
      expect(text, name).not.toMatch(/import\(\s*["']\.\.?\//)
    }
    const tui = execFileSync("tar", ["-xzOf", tarball, "package/dist/tui.js"], { encoding: "utf8" })
    expect(Buffer.byteLength(tui)).toBeLessThan(30 * 1024)
    expect(tui).not.toContain("zod")
  })

  test("the managed artefacts are pinned: the extension per file, Chrome for Testing per platform", () => {
    const extension = JSON.parse(execFileSync("tar", ["-xzOf", tarball, "package/manifest/extension.json"], { encoding: "utf8" }))
    // browser-extension pins its own version independently of the CLI binary, while naming upstreamTag v0.4.0.
    expect(extension.version).toBe("0.1.3")
    expect(extension.upstreamTag).toBe(`v${PINNED_VERSION}`)
    expect(extension.extensionId).toBe("nlcijaokigjjfdofpodlpjfbkhhdkelm")
    expect(extension.zip.sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(extension.files.length).toBeGreaterThan(10)
    for (const file of extension.files) expect(file.sha256).toMatch(/^[0-9a-f]{64}$/)
    const chromium = JSON.parse(execFileSync("tar", ["-xzOf", tarball, "package/manifest/chromium.json"], { encoding: "utf8" }))
    expect(chromium.version).toMatch(/^\d+\.\d+\.\d+\.\d+$/)
    for (const key of ["darwin-arm64", "darwin-x64", "linux-x64-gnu", "linux-arm64-gnu"]) {
      expect(chromium.platforms[key].sha256).toMatch(/^[0-9a-f]{64}$/)
      expect(chromium.platforms[key].bytes).toBeGreaterThan(1_000_000)
    }
    // The MCP wrapper is executable in the tarball: OpenCode spawns the path directly.
    const listing = execFileSync("tar", ["-tvzf", tarball, "package/bin/mcp.mjs"], { encoding: "utf8" })
    expect(listing.trim()).toStartWith("-rwxr-xr-x")
    expect(execFileSync("tar", ["-xzOf", tarball, "package/bin/mcp.mjs"], { encoding: "utf8" }).startsWith("#!/usr/bin/env node")).toBe(true)
  })

  test("the pinned manifest records four targets, each with a digest and a size", () => {
    const pin = JSON.parse(execFileSync("tar", ["-xzOf", tarball, "package/manifest/browse.json"], { encoding: "utf8" }))
    expect(pin.app).toBe("browse")
    expect(pin.version).toMatch(/^\d+\.\d+\.\d+$/)
    expect(Object.keys(pin.targets).sort()).toEqual(["darwin-arm64", "darwin-x64", "linux-arm64-gnu", "linux-x64-gnu"])
    for (const target of Object.values(pin.targets) as { sha256: string; bytes: number; tgzSha256: string }[]) {
      expect(target.sha256).toMatch(/^[0-9a-f]{64}$/)
      expect(target.tgzSha256).toMatch(/^[0-9a-f]{64}$/)
      expect(target.bytes).toBeGreaterThan(0)
    }
  })

  test("the release manifest covers every platform and pins the upstream binaries", () => {
    const native = JSON.parse(execFileSync("tar", ["-xzOf", tarball, "package/manifest/native.json"], { encoding: "utf8" }))
    const pin = JSON.parse(execFileSync("tar", ["-xzOf", tarball, "package/manifest/browse.json"], { encoding: "utf8" }))
    expect(native.repository).toBe("we-the-rebel-alliance/browse-plugin")
    // The release job refuses a native manifest that names another tag than the one it releases.
    const pkg = JSON.parse(execFileSync("tar", ["-xzOf", tarball, "package/package.json"], { encoding: "utf8" }))
    expect(native.tag).toBe(`v${pkg.version}`)
    expect(Object.keys(native.modules.browse).sort()).toEqual(["darwin-arm64", "darwin-x64", "linux-arm64-gnu", "linux-x64-gnu"])
    for (const [platform, entry] of Object.entries(native.modules.browse) as [string, { url: string; executable: { sha256: string; bytes: number } }][]) {
      expect(entry.url).toContain(`/releases/download/${native.tag}/`)
      expect(entry.executable.sha256).toBe(pin.targets[platform].sha256)
      expect(entry.executable.bytes).toBe(pin.targets[platform].bytes)
    }
    for (const licence of native.licences as { url: string }[]) {
      expect(licence.url).toContain(`/releases/download/${native.tag}/`)
    }
  })
})

describe("the released binary", () => {
  const key = process.platform === "darwin" ? (process.arch === "arm64" ? "darwin-arm64" : "darwin-x64") : process.arch === "arm64" ? "linux-arm64-gnu" : "linux-x64-gnu"
  const cacheRoot = join(work, "cache")

  test("the packed install's manifest resolves this platform's released binary", async () => {
    const manifest = await readNativeManifest(packageRoot)
    expect(manifest).toBeDefined()
    const cached = cachePath({ manifest: manifest!, module: "browse", key, cacheRoot, installCommand: "/browse-install" })
    mkdirSync(dirname(cached), { recursive: true })
    writeFileSync(cached, "fake-browse-binary-for-pack-test")
    chmodSync(cached, 0o755)
    const info = await resolveBinary({ packageRoot, cacheRoot, verify: false })
    expect(info).toMatchObject({ source: "package", version: PINNED_VERSION, tested: true })
    expect(info.path).toBe(cached)
  })

  test("a packed install without manifest/native.json is refused", async () => {
    const copy = join(work, "no-native")
    cpSync(packageRoot, copy, { recursive: true })
    rmSync(join(copy, "manifest", "native.json"))
    expect(await readNativeManifest(copy)).toBeUndefined()
    await expect(resolveBinary({ packageRoot: copy, cacheRoot, verify: false })).rejects.toMatchObject({ code: "BINARY_MISSING" })
  })

  test("the pin records this platform's digest and size, and the cached bytes match it", () => {
    const pin = JSON.parse(readFileSync(join(root, "manifest", "browse.json"), "utf8"))
    const target = pin.targets[key] as { sha256: string; bytes: number } | undefined
    expect(target).toBeDefined()
    expect(target!.sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(target!.bytes).toBeGreaterThan(0)
    const platform = join(root, ".cache", "bin", key, "browse")
    expect(createHash("sha256").update(readFileSync(platform)).digest("hex")).toBe(target!.sha256)
    expect(statSync(platform).size).toBe(target!.bytes)
    // Hashes the whole pinned binary (about 115 MB) in the test body; a loaded runner needs more than the default 5 seconds.
  }, 120_000)
})
