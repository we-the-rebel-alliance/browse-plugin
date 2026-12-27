// The plugins wave's invariants this repository can prove locally (principles#190): the release workflow is the
// organisation's reusable one, the site is set in OpenMono and Inter from its own files, the repository names no
// platform product, and package.json names a released version.
import { describe, expect, test } from "vitest"
import { createHash } from "node:crypto"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { parse } from "yaml"
import { brandFindings } from "../../scripts/brand-guard.mjs"

const ROOT = fileURLToPath(new URL("../..", import.meta.url))
const read = (file: string) => readFileSync(join(ROOT, file), "utf8")
// The `.github` commit that adds `extra-artifact` to the reusable plugin release (we-the-rebel-alliance/.github#9).
const RELEASE_PIN = "676c58ee37ae4d3661ffca68150f37bfe84adabc"

const OPENMONO = ["OpenMono-Regular.woff2", "OpenMono-Italic.woff2", "OpenMono-SemiBold.woff2", "OpenMono-Bold.woff2"]
const INTER = ["InterVariable.woff2", "InterVariable-Italic.woff2"]

/** The SHA-256 pins in an ATTRIBUTION.md table, keyed by face. */
function pins(page: string): Record<string, string> {
  const found: Record<string, string> = {}
  for (const match of page.matchAll(/^\|\s*`([^`]+\.woff2)`[^|]*\|[^|]*\|[^|]*\|\s*`([0-9a-f]{64})`\s*\|$/gm)) found[match[1]!] = match[2]!
  return found
}

const digest = (path: string) => createHash("sha256").update(readFileSync(join(ROOT, path))).digest("hex")

describe("the v0.0.0 wave", () => {
  test("the site sets code in OpenMono and text in Inter, from its own files", () => {
    const stylesheet = read("docs/stylesheets/extra.css")
    for (const [directory, faces] of [
      ["openmono", OPENMONO],
      ["inter", INTER],
    ] as const) {
      const attribution = read(`docs/fonts/${directory}/ATTRIBUTION.md`)
      const pinned = pins(attribution)
      for (const face of faces) {
        const path = `docs/fonts/${directory}/${face}`
        expect({ face, pinned: pinned[face] !== undefined }).toEqual({ face, pinned: true })
        expect({ face, bytes: digest(path) }).toEqual({ face, bytes: pinned[face] })
        expect(stylesheet).toContain(`url("../fonts/${directory}/${face}")`)
      }
      expect(read(`docs/fonts/${directory}/OFL.txt`)).toContain("SIL Open Font License")
    }
    expect(stylesheet).toContain('--md-code-font: "OpenMono"')
    expect(read("docs/fonts/openmono/ATTRIBUTION.md")).toContain("anomalyco/openmono")
    expect(stylesheet).toContain('--md-text-font: "Inter"')
    const mkdocs = read("mkdocs.yml")
    expect(mkdocs).toMatch(/^ {2}font: false$/m)
    expect(mkdocs).not.toContain("fonts.googleapis.com")
  })

  test("no page, stylesheet or theme asks a font host", () => {
    const host = /fonts\.googleapis\.com|fonts\.gstatic\.com|use\.typekit\.net|fonts\.bunny\.net|fontsource/
    for (const file of ["README.md", "mkdocs.yml", "docs/stylesheets/extra.css"]) expect({ file, host: host.test(read(file)) }).toEqual({ file, host: false })
    expect(host.test(read("docs/index.md"))).toBe(false)
  })

  test("the brand guard reads the repository's own text and its paths", () => {
    expect(brandFindings(ROOT)).toEqual([])
    const planted = mkdtempSync(join(tmpdir(), "brand-"))
    try {
      mkdirSync(join(planted, "docs"))
      writeFileSync(join(planted, "docs", "page.md"), "the Jel" + "ly way\n")
      const findings = brandFindings(planted)
      expect(findings).toHaveLength(1)
      expect(findings[0]).toContain("docs/page.md:1")
    } finally {
      rmSync(planted, { recursive: true, force: true })
    }
  })

  test("the release workflow is the organisation's reusable one, with no hand-written release job", () => {
    const workflow = parse(read(".github/workflows/release.yml")) as {
      readonly jobs?: Record<
        string,
        {
          readonly uses?: string
          readonly with?: Record<string, unknown>
          readonly steps?: readonly { readonly run?: string }[]
          readonly permissions?: Record<string, string>
        }
      >
    }
    const release = workflow.jobs?.release
    expect(release?.uses).toBe(`we-the-rebel-alliance/.github/.github/workflows/reusable-plugin-release.yml@${RELEASE_PIN}`)
    expect(release?.steps).toBeUndefined()
    expect(release?.permissions).toMatchObject({ contents: "write" })
    // The native files are the reusable's `extra-artifact`, so its sums are written over every asset and the Release
    // is created once. No job of ours uploads or rewrites an asset afterwards; `verify` only reads it back.
    expect(release?.with).toMatchObject({ "extra-artifact": "native-files" })
    const runs = (job: { readonly steps?: readonly { readonly run?: string }[] } | undefined) =>
      (job?.steps ?? []).map((step) => step.run ?? "").join("\n")
    expect(runs(workflow.jobs?.native)).not.toContain("sha256sum")
    expect(runs(workflow.jobs?.verify)).toContain("sha256sum")
  })

  test("the package is private and names the beta version", () => {
    const pkg = JSON.parse(read("package.json")) as { version: string; private?: boolean; publishConfig?: unknown }
    expect(pkg.version).toBe("0.0.0-beta.2")
    expect(pkg.private).toBe(true)
    expect(pkg.publishConfig).toBeUndefined()
    expect(read("CHANGELOG.md")).toMatch(/^## 0\.0\.0-beta\.2 \(/m)
    const fixture = JSON.parse(read("fixtures/conformance.json")) as { events: { status: { version: string } } }
    expect(fixture.events.status.version).toBe(pkg.version)
  })
})
