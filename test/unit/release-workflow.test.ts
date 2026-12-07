// The release workflow calls the organisation's reusable plugin release, and keeps the two jobs the reusable has no
// input for: one builds and verifies the tag's native files before any Release exists, the other adds them to it.
import { describe, expect, test } from "vitest"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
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
  readonly env?: Record<string, string>
}

/** Every `env:` value a job's steps set, joined, so a variable's value is read wherever it is declared. */
const envs = (job: Job | undefined): string =>
  (job?.steps ?? []).flatMap((step) => Object.entries(step.env ?? {}).map(([key, value]) => `${key}=${value}`)).join("\n")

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
    expect(JSON.stringify(attach?.steps)).toContain('"name":"native-files"')
  })

  test("attach re-sums every released native file alongside the tarball and conformance.json", () => {
    // The reusable's sums name the tarball and conformance.json only, because the native files do not exist yet. A
    // host refuses a release with a file its SHA256SUMS does not name, so attach must download the release, add every
    // native file, rewrite the bare-filename sums over all of them and upload the result.
    const attachRuns = runs(workflow.jobs?.attach)
    const download = attachRuns.indexOf('gh release download "$GITHUB_REF_NAME" --repo "$GITHUB_REPOSITORY"')
    const verifyExisting = attachRuns.indexOf('sha256sum --check --quiet SHA256SUMS')
    const copyNative = attachRuns.indexOf('cp "$RUNNER_TEMP"/native-files/* "$FINAL"/')
    const regenerate = attachRuns.indexOf("LC_ALL=C find . -maxdepth 1 -type f ! -name SHA256SUMS ! -name '*.minisig'")
    const upload = attachRuns.indexOf('gh release upload "$GITHUB_REF_NAME"')

    expect(download).toBeGreaterThan(-1)
    expect(attachRuns).toContain('--pattern SHA256SUMS --pattern \'*.tgz\' --pattern conformance.json --dir "$FINAL"')
    // One folder holds the release's own files and every native file before the sums are rewritten.
    expect(envs(workflow.jobs?.attach)).toContain("FINAL=")
    // Every step is present, in the order that matters: fetch, prove, copy, re-sum, prove, upload.
    expect(verifyExisting).toBeGreaterThan(download)
    expect(copyNative).toBeGreaterThan(verifyExisting)
    expect(regenerate).toBeGreaterThan(copyNative)
    expect(attachRuns.lastIndexOf('sha256sum --check --quiet SHA256SUMS')).toBeGreaterThan(regenerate)
    expect(upload).toBeGreaterThan(regenerate)
    // Bare filenames, one byte order, and the two exclusions the release reader requires.
    expect(attachRuns).toContain('| LC_ALL=C sort | xargs sha256sum > "$RUNNER_TEMP/sums"')
    expect(attachRuns).toContain('mv "$RUNNER_TEMP/sums" "$FINAL/SHA256SUMS"')
    // Every asset is named and every name is an asset, proved in both directions.
    expect(attachRuns).toContain('diff -u "$RUNNER_TEMP/assets" "$RUNNER_TEMP/named"')
    // The rewritten sums replace the reusable's, and the exact native files are uploaded with it.
    expect(attachRuns).toContain(
      'gh release upload "$GITHUB_REF_NAME" "$RUNNER_TEMP"/native-files/* "$FINAL/SHA256SUMS" --clobber --repo "$GITHUB_REPOSITORY"',
    )
  })

  test("the sums it writes name every native file by bare name, and a later file breaks the check", () => {
    // The same pipeline the workflow runs, on a folder shaped like the release: the reusable's two files plus the
    // native files, with a stale SHA256SUMS from the reusable.
    const dir = mkdtempSync(join(tmpdir(), "final-release-"))
    const scratch = mkdtempSync(join(tmpdir(), "final-release-lists-"))
    try {
      for (const name of ["plugin-0.0.6.tgz", "conformance.json", "browse-linux-x64-gnu.gz", "browse-darwin-arm64.gz", "LICENSE.browse", "native.json"]) {
        writeFileSync(join(dir, name), `${name}\n`)
      }
      writeFileSync(join(dir, "SHA256SUMS"), `${"0".repeat(64)}  plugin-0.0.6.tgz\n${"0".repeat(64)}  conformance.json\n`)
      // The reusable's sums are stale for this fixture, so regeneration is what makes the release 1:1.
      const sums = execFileSync(
        "bash",
        ["-c", "LC_ALL=C find . -maxdepth 1 -type f ! -name SHA256SUMS ! -name '*.minisig' -printf '%f\\n' | LC_ALL=C sort | xargs sha256sum > SHA256SUMS && cat SHA256SUMS"],
        { cwd: dir, encoding: "utf8" },
      )
      const names = sums.trim().split("\n").map((row) => row.slice(66))
      expect(names).toEqual([...names].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0)))
      expect(names).toEqual(["LICENSE.browse", "browse-darwin-arm64.gz", "browse-linux-x64-gnu.gz", "conformance.json", "native.json", "plugin-0.0.6.tgz"])
      for (const name of names) expect(name).not.toContain("/")
      // `sha256sum -c` passes on exactly those files, and the workflow's own two-way diff names all of them and only them.
      execFileSync("sha256sum", ["--check", "--quiet", "SHA256SUMS"], { cwd: dir })
      const listing = (pattern: readonly string[]) => execFileSync("bash", ["-c", pattern.join(" && ")], { cwd: dir, encoding: "utf8" })
      const assets = listing(["LC_ALL=C find . -maxdepth 1 -type f ! -name SHA256SUMS ! -name '*.minisig' -printf '%f\\n' | LC_ALL=C sort"])
      const named = listing(["awk '{ print $2 }' SHA256SUMS | LC_ALL=C sort"])
      expect(named).toBe(assets)
      // `sha256sum -c` alone ignores a file the sums do not name; that is why attach diffs both directions. A host
      // refuses the release such a file makes, and the diff is what fails here.
      writeFileSync(join(dir, "browse-windows-x64.gz"), "extra\n")
      expect(() =>
        listing([
          `LC_ALL=C find . -maxdepth 1 -type f ! -name SHA256SUMS ! -name '*.minisig' -printf '%f\\n' | LC_ALL=C sort > '${scratch}/assets'`,
          `awk '{ print $2 }' SHA256SUMS | LC_ALL=C sort > '${scratch}/named'`,
          `diff -u '${scratch}/assets' '${scratch}/named'`,
        ]),
      ).toThrow()
    } finally {
      rmSync(dir, { recursive: true, force: true })
      rmSync(scratch, { recursive: true, force: true })
    }
  })

  test("the native job stages the files and writes no sums of its own", () => {
    // `native` builds and verifies; the sums are the release's, written by the reusable and rewritten in `attach`.
    expect(runs(workflow.jobs?.native)).not.toMatch(/sha256(sum|256SUMS)/)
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
