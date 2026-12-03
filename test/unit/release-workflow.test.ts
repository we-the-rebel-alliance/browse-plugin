// The release workflow calls the organisation's reusable plugin release, and keeps the two jobs the reusable has no
// input for: one builds and verifies the tag's native files before any Release exists, the other adds them to it.
import { describe, expect, test } from "vitest"
import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { parse } from "yaml"

const repo = fileURLToPath(new URL("../..", import.meta.url))
const PIN = "494b0603415be54b4028b4c33e4f64b1a3d98266"
const REUSABLE = `we-the-rebel-alliance/.github/.github/workflows/reusable-plugin-release.yml@${PIN}`
const read = (file: string) => readFileSync(join(repo, file), "utf8")
const workflow = parse(read(".github/workflows/release.yml")) as {
  readonly on?: { readonly push?: { readonly tags?: readonly string[] } }
  readonly concurrency?: { readonly group?: string; readonly "cancel-in-progress"?: boolean }
  readonly jobs?: Record<string, Job>
}
const runs = (job: Job | undefined): string => (job?.steps ?? []).map((step) => step.run ?? "").join("\n")
const pkg = JSON.parse(read("package.json")) as { version: string }

interface Step {
  readonly run?: string
  readonly uses?: string
  readonly with?: Record<string, unknown>
}

interface Job {
  readonly uses?: string
  readonly needs?: readonly string[] | string
  readonly permissions?: Record<string, string>
  readonly with?: Record<string, unknown>
  readonly steps?: readonly Step[]
}

/** Every Markdown page under docs/, so no install line keeps an older pin. */
function docsPages(directory = join(repo, "docs")): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name)
    return entry.isDirectory() ? docsPages(path) : entry.name.endsWith(".md") ? [path] : []
  })
}

describe("the release workflow", () => {
  test("runs on a version tag, one release at a time", () => {
    expect(workflow.on?.push?.tags).toEqual(["v*"])
    // biome-ignore lint/suspicious/noTemplateCurlyInString: GitHub's expression, not JavaScript's.
    expect(workflow.concurrency).toEqual({ group: "release-${{ github.ref }}", "cancel-in-progress": false })
  })

  test("calls the reusable plugin release at the reviewed commit, with a contents write token", () => {
    const release = workflow.jobs?.release
    expect(release?.uses).toBe(REUSABLE)
    expect(release?.with).toMatchObject({ runner: "boxd-public" })
    expect(release?.permissions).toMatchObject({ contents: "write" })
    expect(release?.steps).toBeUndefined()
  })

  test("builds and verifies the native files before the Release, then adds them to it", () => {
    const native = workflow.jobs?.native
    expect(native?.needs).toBeUndefined()
    expect(runs(native)).toContain("scripts/build-native.mjs")
    expect(runs(native)).toContain("scripts/verify-native.mjs")
    expect(native?.permissions).toMatchObject({ contents: "read", "id-token": "write", "attestations": "write" })
    expect(JSON.stringify(native?.steps)).toContain("attest-build-provenance")

    const release = workflow.jobs?.release
    expect([release?.needs].flat()).toEqual(["native"])

    const attach = workflow.jobs?.attach
    expect(attach?.needs).toEqual(expect.arrayContaining(["release", "native"]))
    expect(attach?.permissions).toMatchObject({ contents: "write" })
    expect(runs(attach)).toContain('gh release upload "$GITHUB_REF_NAME" "$RUNNER_TEMP"/native-files/*')
    expect(JSON.stringify(attach?.steps)).toContain('"name":"native-files"')
  })

  test("writes no sums of its own: the reusable names the files by bare name and checks them", () => {
    expect(runs(workflow.jobs?.native)).not.toMatch(/sha256(sum|256SUMS)/)
    expect(runs(workflow.jobs?.attach)).not.toMatch(/sha256(sum|256SUMS)/)
  })

  test("pins every organisation reusable workflow to the reviewed commit", () => {
    for (const file of ["ci.yml", "docs.yml", "release.yml"]) {
      const text = read(`.github/workflows/${file}`)
      for (const match of text.matchAll(/uses:\s*we-the-rebel-alliance\/\.github\/\.github\/workflows\/[^\s@]+@(\S+)/g)) {
        expect({ file, pin: match[1] }).toEqual({ file, pin: PIN })
      }
    }
  })
})

describe("the version to tag", () => {
  test("is the one the lock file, changelog, install lines, conformance fixture and native pin name", () => {
    const version = pkg.version
    const tag = `v${version}`
    const changelog = read("CHANGELOG.md")
    expect(changelog).toMatch(new RegExp(`^## ${version.replace(/\./g, "\\.")} \\(`, "m"))
    const lock = JSON.parse(read("package-lock.json"))
    expect({ root: lock.version, workspace: lock.packages[""].version }).toEqual({ root: version, workspace: version })
    const native = JSON.parse(read("manifest/native.json"))
    expect(native.tag).toBe(tag)
    const modules = Object.values(native.modules as Record<string, Record<string, { url: string }>>)
    const assets = [...modules.flatMap((platforms) => Object.values(platforms)), ...(native.licences as { url: string }[])]
    for (const asset of assets) expect(asset.url).toContain(`/releases/download/${tag}/`)
    const pages = [join(repo, "README.md"), ...docsPages()]
    const pins = pages.flatMap((page) => [...readFileSync(page, "utf8").matchAll(/browse-plugin#v\d+\.\d+\.\d+/g)].map((match) => match[0]))
    expect(pins.length).toBeGreaterThan(0)
    expect([...new Set(pins)]).toEqual([`browse-plugin#${tag}`])
    const fixture = JSON.parse(read("fixtures/conformance.json"))
    expect(fixture.events.status.version).toBe(version)
  })
})
