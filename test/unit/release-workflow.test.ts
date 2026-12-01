// The release workflow builds the tag's native files, verifies them against the committed manifest and attaches them
// by exact name; the separate native workflow is gone.
import { describe, expect, test } from "bun:test"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { parse } from "yaml"

const repo = fileURLToPath(new URL("../..", import.meta.url))
const workflow = parse(readFileSync(join(repo, ".github", "workflows", "release.yml"), "utf8")) as any
const runs = (job: any): string => (job.steps ?? []).map((step: any) => step.run ?? "").join("\n")
const nativeFiles = ["browse-darwin-arm64.gz", "browse-darwin-x64.gz", "browse-linux-arm64-gnu.gz", "browse-linux-x64-gnu.gz", "LICENSE.browse", "native.json"]
const pkg = JSON.parse(readFileSync(join(repo, "package.json"), "utf8")) as { version: string }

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
