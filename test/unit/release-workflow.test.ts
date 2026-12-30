// The release workflow calls the organisation's reusable plugin release with the native files as its `extra-artifact`,
// so one sums names every asset and the Release is created once, and it reads the Release back in a read-only job.
import { describe, expect, test } from "vitest"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { parse } from "yaml"

const repo = fileURLToPath(new URL("../..", import.meta.url))
// The `.github` commit that adds `extra-artifact` to the reusable plugin release (we-the-rebel-alliance/.github#9).
const RELEASE_PIN = "676c58ee37ae4d3661ffca68150f37bfe84adabc"
const REUSABLE = `we-the-rebel-alliance/.github/.github/workflows/reusable-plugin-release.yml@${RELEASE_PIN}`
const read = (file: string) => readFileSync(join(repo, file), "utf8")
const workflow = parse(read(".github/workflows/release.yml")) as {
  readonly on?: { readonly push?: { readonly tags?: readonly string[] } }
  readonly permissions?: Record<string, string>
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

  test("calls the reusable plugin release at the reviewed commit, naming the native files as its extra artifact", () => {
    const release = workflow.jobs?.release
    expect(release?.uses).toBe(REUSABLE)
    // The native files join the release folder before its sums are written, so the Release carries one sums over
    // every asset and is created once.
    expect(release?.with).toMatchObject({ runner: "boxd-public", "extra-artifact": "native-files" })
    expect(release?.permissions).toMatchObject({ contents: "write" })
    expect(release?.steps).toBeUndefined()
  })

  test("builds and verifies the native files before the Release, and uploads them as one artifact", () => {
    const native = workflow.jobs?.native
    expect(native?.needs).toBeUndefined()
    expect(runs(native)).toContain("scripts/build-native.mjs")
    expect(runs(native)).toContain("scripts/verify-native.mjs")
    expect(native?.permissions).toMatchObject({ contents: "read", "id-token": "write", "attestations": "write" })
    expect(JSON.stringify(native?.steps)).toContain("attest-build-provenance")
    // The artifact the reusable reads is the one `native` uploads, by the same name.
    expect(JSON.stringify(native?.steps)).toContain('"name":"native-files"')
    expect([workflow.jobs?.release?.needs].flat()).toEqual(["native"])
  })

  test("keeps one write token, in the reusable, and no job of its own rewrites an asset", () => {
    // The reusable `release` job holds the only contents write token: `native` reads and attests, `verify` reads.
    expect(workflow.permissions).toMatchObject({ contents: "read" })
    for (const [name, job] of Object.entries(workflow.jobs ?? {})) {
      if (name === "release") continue
      expect({ name, contents: job.permissions?.contents }).toEqual({ name, contents: "read" })
    }
    // A published asset is never replaced: nothing uploads, rewrites or clobbers it after the Release exists.
    const text = read(".github/workflows/release.yml")
    expect(text).not.toContain("gh release upload")
    expect(text).not.toContain("--clobber")
    expect(text).not.toContain("gh release create")
  })

  test("reads the Release back: every asset and only those are named in SHA256SUMS", () => {
    const verify = workflow.jobs?.verify
    expect(verify?.permissions).toMatchObject({ contents: "read" })
    expect([verify?.needs].flat()).toEqual(["release"])
    const verifyRuns = runs(verify)
    expect(verifyRuns).toContain('gh release download "$GITHUB_REF_NAME" --repo "$GITHUB_REPOSITORY" --dir "$RELEASE"')
    expect(verifyRuns).toContain('sha256sum --check SHA256SUMS')
    expect(verifyRuns.indexOf("sha256sum --check SHA256SUMS")).toBeLessThan(verifyRuns.indexOf('diff -u "$RUNNER_TEMP/assets" "$RUNNER_TEMP/named"'))
  })

  test("the sums it checks name every native file by bare name, and a later file breaks the check", () => {
    // The same two-way pipeline the verify job runs, on a folder shaped like the Release: the tarball,
    // `conformance.json` and every native file, with the sums the reusable writes over all of them.
    const dir = mkdtempSync(join(tmpdir(), "final-release-"))
    const scratch = mkdtempSync(join(tmpdir(), "final-release-lists-"))
    try {
      for (const name of ["plugin-0.0.7.tgz", "conformance.json", "browse-linux-x64-gnu.gz", "browse-darwin-arm64.gz", "LICENSE.browse", "native.json"]) {
        writeFileSync(join(dir, name), `${name}\n`)
      }
      const sums = execFileSync(
        "bash",
        ["-c", "LC_ALL=C find . -maxdepth 1 -type f ! -name SHA256SUMS ! -name '*.minisig' -printf '%f\\n' | LC_ALL=C sort | xargs sha256sum > SHA256SUMS && cat SHA256SUMS"],
        { cwd: dir, encoding: "utf8" },
      )
      const names = sums.trim().split("\n").map((row) => row.slice(66))
      expect(names).toEqual([...names].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0)))
      expect(names).toEqual(["LICENSE.browse", "browse-darwin-arm64.gz", "browse-linux-x64-gnu.gz", "conformance.json", "native.json", "plugin-0.0.7.tgz"])
      for (const name of names) expect(name).not.toContain("/")
      // `sha256sum -c` passes on exactly those files, and the workflow's own two-way diff names all of them and only them.
      execFileSync("sha256sum", ["--check", "SHA256SUMS"], { cwd: dir })
      const listing = (pattern: readonly string[]) => execFileSync("bash", ["-c", pattern.join(" && ")], { cwd: dir, encoding: "utf8" })
      const assets = listing(["LC_ALL=C find . -maxdepth 1 -type f ! -name SHA256SUMS ! -name '*.minisig' -printf '%f\\n' | LC_ALL=C sort"])
      const named = listing(["awk '{ print $2 }' SHA256SUMS | LC_ALL=C sort"])
      expect(named).toBe(assets)
      // `sha256sum -c` alone ignores a file the sums do not name, and a host refuses such a Release; the diff is
      // what fails here.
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
    // `native` builds and verifies; the sums are the release's, written by the reusable over every file it was handed.
    expect(runs(workflow.jobs?.native)).not.toMatch(/sha256(sum|256SUMS)/)
  })

  test("pins every organisation reusable workflow by a reviewed commit (and reusable-repository-check at master)", () => {
    const pins: Record<string, string> = {}
    for (const file of ["ci.yml", "docs.yml", "release.yml"]) {
      const text = read(`.github/workflows/${file}`)
      for (const match of text.matchAll(/uses:\s*we-the-rebel-alliance\/\.github\/\.github\/workflows\/([^\s@]+)@(\S+)/g)) {
        const ref = match[2]!
        if (match[1] === "reusable-repository-check.yml") {
          expect({ file, workflow: match[1], ref }).toEqual({ file, workflow: match[1], ref: "master" })
        } else {
          expect({ file, pin: ref }).toMatchObject({ file, pin: expect.stringMatching(/^[0-9a-f]{40}$/) })
        }
        pins[`${file} ${match[1]}`] = ref
      }
    }
    // The release workflow names the `.github` commit that carries `extra-artifact`, the one it reviewed; the plugin CI
    // workflow keeps the commit it reviewed, and reusable-repository-check pins @master per Decision 0058.
    expect(pins["release.yml reusable-plugin-release.yml"]).toBe(RELEASE_PIN)
    expect(pins["ci.yml reusable-repository-check.yml"]).toBe("master")
    expect(new Set(Object.values(pins).filter((pin) => pin !== RELEASE_PIN && pin !== "master"))).toEqual(new Set(["b05dc2ef3d171ecce412b4bae157f82f879744ac"]))
  })
})

describe("the version to tag", () => {
  test("is the one the lock file, changelog, install lines, conformance fixture and native pin name", () => {
    const version = pkg.version
    const tag = `v${version}`
    const changelog = read("CHANGELOG.md")
    expect(changelog).toMatch(new RegExp(`^## \\[${version.replace(/\./g, "\\.")}\\] - `, "m"))
    const lock = JSON.parse(read("package-lock.json"))
    expect({ root: lock.version, workspace: lock.packages[""].version }).toEqual({ root: version, workspace: version })
    const native = JSON.parse(read("manifest/native.json"))
    // The release job refuses a native manifest that names another tag than the one it releases.
    expect(native.tag).toBe(`v${version}`)
    const modules = Object.values(native.modules as Record<string, Record<string, { url: string }>>)
    const assets = [...modules.flatMap((platforms) => Object.values(platforms)), ...(native.licences as { url: string }[])]
    for (const asset of assets) expect(asset.url).toContain(`/releases/download/${native.tag}/`)
    const pages = [join(repo, "README.md"), ...docsPages()]
    const pins = pages.flatMap((page) => [...readFileSync(page, "utf8").matchAll(/browse-plugin#((?:beta-)?v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/g)].map((match) => match[1]!))
    expect(pins.length).toBeGreaterThan(0)
    expect([...new Set(pins)]).toEqual([tag])
    const fixture = JSON.parse(read("fixtures/conformance.json"))
    expect(fixture.events.status.version).toBe(version)
  })
})
