// The release workflow builds the tag's native files, verifies them against the committed manifest and attaches them
// by exact name; the separate native workflow is gone.
import { describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { parse } from "yaml"

const repo = fileURLToPath(new URL("../..", import.meta.url))
const workflow = parse(readFileSync(join(repo, ".github", "workflows", "release.yml"), "utf8")) as any
const runs = (job: any): string => (job.steps ?? []).map((step: any) => step.run ?? "").join("\n")
const nativeFiles = ["browse-darwin-arm64.gz", "browse-darwin-x64.gz", "browse-linux-arm64-gnu.gz", "browse-linux-x64-gnu.gz", "LICENSE.browse", "native.json"]
const pkg = JSON.parse(readFileSync(join(repo, "package.json"), "utf8")) as { version: string }

/** The `run` scripts of the workflow's steps, in order across its jobs. */
function stepScripts(): string[] {
  return Object.values(workflow.jobs ?? {}).flatMap((job: any) => (job.steps ?? []).map((step: any) => (typeof step.run === "string" ? step.run : "")))
}

/** The first step script and trimmed line that match the pattern, with the script's place in the workflow. */
function findLine(pattern: RegExp): { readonly at: number; readonly line: string } | undefined {
  for (const [at, script] of stepScripts().entries()) {
    for (const line of script.split("\n")) {
      if (pattern.test(line.trim())) return { at, line: line.trim() }
    }
  }
  return undefined
}

/** Every Markdown page under docs/, so no install line keeps an older pin. */
function docsPages(directory = join(repo, "docs")): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)
    return entry.isDirectory() ? docsPages(path) : entry.name.endsWith(".md") ? [path] : []
  })
}

describe("the release workflow", () => {
  test("has a native job with no guard that builds and verifies the tag's files", () => {
    const native = workflow.jobs.native
    expect(native).toBeDefined()
    expect(native.if).toBeUndefined()
    expect(runs(native)).toContain("scripts/build-native.mjs")
    expect(runs(native)).toContain("scripts/verify-native.mjs")
    expect(native.permissions).toMatchObject({ contents: "read", "id-token": "write", attestations: "write" })
    expect(JSON.stringify(native.steps)).toContain("attest-build-provenance")
  })

  test("publish waits for check and native, and names all six native files exactly", () => {
    expect(workflow.jobs.publish.needs).toEqual(expect.arrayContaining(["check", "native"]))
    const command = runs(workflow.jobs.publish)
    for (const name of nativeFiles) expect(command).toContain(name)
    expect(command).toContain("./*.tgz conformance.json SHA256SUMS")
    expect(command).not.toMatch(/native-files\/\*/)
  })

  test("the old separate native workflow is gone", () => {
    expect(existsSync(join(repo, ".github", "workflows", "native.yml"))).toBe(false)
  })

  test("the Release's SHA256SUMS names bare files, so sha256sum -c passes on a download", () => {
    const write = findLine(/sha256sum\b.*> .*SHA256SUMS\)?$/)
    expect(write, "release.yml writes no SHA256SUMS").toBeDefined()
    expect(write!.line, "release.yml writes SHA256SUMS with a folder in each name").toBe("sha256sum ./*.tgz conformance.json > SHA256SUMS")
    const check = findLine(/sha256sum -c SHA256SUMS\)?$/)
    expect(check, "release.yml does not check SHA256SUMS").toBeDefined()
    expect(check!.line, "release.yml checks SHA256SUMS outside the release folder").toBe('(cd "$RUNNER_TEMP/release" && sha256sum -c SHA256SUMS)')
    expect(check!.at, "release.yml checks SHA256SUMS before it writes them").toBeGreaterThan(write!.at)

    // The Release carries the tarball and the conformance report in the sums, and the native files beside them.
    const tarball = `we-the-rebel-alliance-browse-plugin-${pkg.version}.tgz`
    const directory = mkdtempSync(join(tmpdir(), "browse-release-sums-"))
    const download = mkdtempSync(join(tmpdir(), "browse-release-download-"))
    try {
      const release = join(directory, "release")
      mkdirSync(release)
      writeFileSync(join(release, tarball), "the tarball")
      writeFileSync(join(release, "conformance.json"), "{}\n")
      for (const file of nativeFiles) writeFileSync(join(release, file), `the ${file}\n`)
      execFileSync("bash", ["-c", `set -euo pipefail\ncd "$RUNNER_TEMP/release"\n${write!.line}\n${check!.line}`], {
        cwd: directory,
        env: { ...process.env, RUNNER_TEMP: directory },
        stdio: "pipe",
      })

      const sums = readFileSync(join(release, "SHA256SUMS"), "utf8").trim().split("\n")
      const names = sums.map((line) => line.split(/\s+/).slice(1).join(" "))
      expect(names).toEqual([`./${tarball}`, "conformance.json"])
      for (const name of names) expect(name).toMatch(/^(\.\/)?[^/]+$/)

      for (const file of [...names.map((name) => name.replace(/^\.\//, "")), "SHA256SUMS", ...nativeFiles]) {
        copyFileSync(join(release, file), join(download, file))
      }
      execFileSync("sha256sum", ["-c", "SHA256SUMS"], { cwd: download, stdio: "pipe" })
    } finally {
      rmSync(directory, { recursive: true, force: true })
      rmSync(download, { recursive: true, force: true })
    }
  })
})

describe("the version to tag", () => {
  test("is the one the lock file, changelog, install lines, conformance fixture and native pin name", () => {
    const version = pkg.version
    const tag = `v${version}`
    const changelog = readFileSync(join(repo, "CHANGELOG.md"), "utf8")
    expect(changelog).toMatch(new RegExp(`^## ${version.replace(/\./g, "\\.")} \\(`, "m"))
    const lock = JSON.parse(readFileSync(join(repo, "package-lock.json"), "utf8"))
    expect({ root: lock.version, workspace: lock.packages[""].version }).toEqual({ root: version, workspace: version })
    const native = JSON.parse(readFileSync(join(repo, "manifest", "native.json"), "utf8"))
    expect(native.tag).toBe(tag)
    const modules = Object.values(native.modules as Record<string, Record<string, { url: string }>>)
    const assets = [...modules.flatMap((platforms) => Object.values(platforms)), ...(native.licences as { url: string }[])]
    for (const asset of assets) expect(asset.url).toContain(`/releases/download/${tag}/`)
    const pages = [join(repo, "README.md"), ...docsPages()]
    const pins = pages.flatMap((page) => [...readFileSync(page, "utf8").matchAll(/browse-plugin#v\d+\.\d+\.\d+/g)].map((match) => match[0]))
    expect(pins.length).toBeGreaterThan(0)
    expect([...new Set(pins)]).toEqual([`browse-plugin#${tag}`])
    const fixture = JSON.parse(readFileSync(join(repo, "fixtures", "conformance.json"), "utf8"))
    expect(fixture.events.status.version).toBe(version)
    expect(readFileSync(join(repo, ".github", "ISSUE_TEMPLATE", "bug.yml"), "utf8")).toContain(`placeholder: "${version}"`)
  })
})
