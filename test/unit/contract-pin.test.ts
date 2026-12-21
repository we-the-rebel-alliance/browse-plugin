// The contract pin: one tag and one commit, named the same way everywhere (the plugins v0.0.0 wave, principles#190).
// The lockfile resolves over `git+https://`, every page that repeats the pin agrees with it, and the committed bundle
// carries no product brand and no em dash in a generated table.
import { describe, expect, test } from "vitest"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = fileURLToPath(new URL("../..", import.meta.url))
const read = (file: string) => readFileSync(join(ROOT, file), "utf8")
const pkg = JSON.parse(read("package.json")) as { readonly devDependencies: Record<string, string> }

/** The contract's entry in the lockfile, and the commit its `resolved` names. */
function lockEntry(): { readonly version: string; readonly resolved: string; readonly commit: string } {
  const lock = JSON.parse(read("package-lock.json")) as { readonly packages: Record<string, { readonly version: string; readonly resolved: string }> }
  const entry = lock.packages["node_modules/@we-the-rebel-alliance/plugin-contract"]
  expect(entry).toBeDefined()
  const commit = entry!.resolved.split("#")[1] ?? ""
  expect(commit).toMatch(/^[a-f0-9]{40}$/)
  return { version: entry!.version, resolved: entry!.resolved, commit }
}

describe("the contract pin", () => {
  test("package.json names the release tag, and the lockfile resolves it over git+https", () => {
    const spec = pkg.devDependencies["@we-the-rebel-alliance/plugin-contract"] ?? ""
    const tag = spec.split("#")[1] ?? ""
    expect(spec.startsWith("git+https://github.com/we-the-rebel-alliance/plugin-contract.git#")).toBe(true)
    expect(tag).toMatch(/^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/)
    const lock = lockEntry()
    expect(lock.resolved.startsWith("git+https://github.com/we-the-rebel-alliance/plugin-contract.git#")).toBe(true)
    expect(lock.version).toBe(tag.slice(1))
  })

  test("the README, the contract page and NOTICE name the same release as the lockfile", () => {
    const lock = lockEntry()
    const version = `v${lock.version}`
    const readme = read("README.md")
    expect(readme).toContain(`plugin-contract ${version}`)
    expect(readme).toContain(lock.commit.slice(0, 8))
    const page = read("docs/reference/contract.md")
    expect(page).toContain(`plugin-contract ${version}`)
    expect(page).toContain(lock.commit)
    expect(read("NOTICE")).toContain(`@we-the-rebel-alliance/plugin-contract ${lock.version} (MIT)`)
  })

  test("the CHANGELOG names the pin and its commit in the section of the release that moved to it", () => {
    const lock = lockEntry()
    const sections = read("CHANGELOG.md").split(/\n(?=## )/)
    const section = sections.find((part) => part.includes(`plugin-contract\` v${lock.version}`))
    expect(section, `no CHANGELOG section names plugin-contract v${lock.version}`).toBeDefined()
    expect(section).toContain(lock.commit)
  })

  test("the committed bundle carries no product brand and no em dash in a generated table", () => {
    const bundle = read("dist/index.js")
    // Assembled from fragments, so this test carries no product name of its own beyond the pattern it builds.
    const words = [
      ["to", "qan"],
      ["jel", "ly"],
      ["ru", "ne"],
    ].map(([first, second]) => `${first}${second}`)
    expect(new RegExp(`\\b(?:${words.join("|")})\\b`, "i").test(bundle)).toBe(false)
    for (const page of ["README.md", "docs/capabilities.md", "docs/configuration.md"]) {
      const text = read(page)
      const generated = text.match(/<!-- generated:[a-z-]+ -->[\s\S]*?<!-- \/generated:[a-z-]+ -->/g) ?? []
      for (const block of generated) expect({ page, dash: block.includes("\u2014") }).toEqual({ page, dash: false })
    }
  })
})
