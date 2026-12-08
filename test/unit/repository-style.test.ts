// The repository reads to the repository style: the README's sections, the contract it states, an MkDocs site and the
// docs job the required `ci` check needs. The rules live in principles/how-we-work/repository-style.md.
import { describe, expect, test } from "vitest"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { parse } from "yaml"

const ROOT = fileURLToPath(new URL("../..", import.meta.url))
const read = (file: string) => readFileSync(join(ROOT, file), "utf8")

interface Job {
  readonly uses?: string
  readonly needs?: readonly string[] | string
  readonly permissions?: Record<string, string>
  readonly with?: Record<string, unknown>
  readonly if?: string
  readonly "runs-on"?: string
  readonly steps?: readonly Step[]
}

interface Step {
  readonly run?: string
  readonly uses?: string
  readonly with?: Record<string, unknown>
}

/** Every `run` line of a job, so a test names the command it reads. */
function runs(job: Job | undefined): string {
  return (job?.steps ?? []).map((step) => step.run ?? "").join("\n")
}

const SECTIONS = ["What it does", "Contract", "Highlights", "30-second start", "Documentation", "Development", "Release", "Licence"]
const CONTRACT = ["For", "Not for", "Publishes", "Consumes", "Run by"]

function prose(text: string): string {
  return text
    .replace(/(```|~~~).*?\1/gs, "")
    .replace(/<!--.*?-->/gs, "")
    .replace(/`[^`\n]*`/g, "")
}

function headings(text: string): string[] {
  return [...prose(text).matchAll(/^##\s+(.+)$/gm)].map((match) => match[1]!.trim().toLowerCase())
}

/** The README's five contract lines, each with the text that opens it. */
function contractLines(text: string): { label: string; body: string }[] {
  return [...text.matchAll(/^- \*\*(For|Not for|Publishes|Consumes|Run by):\*\*[ \t]*(.*)$/gm)].map((match) => ({ label: match[1]!, body: match[2]!.trim() }))
}

/** The README's contract section, from its heading to the next one. */
function contractSection(text: string): string {
  const start = text.search(/^## Contract$/m)
  if (start === -1) return ""
  const rest = text.slice(start + "## Contract".length)
  const end = rest.search(/^## /m)
  return end === -1 ? rest : rest.slice(0, end)
}

/** Whether one line of the text carries every value, so a pin is stated in one row or sentence. */
function namesPin(text: string, values: readonly string[]): boolean {
  return text.split("\n").some((line) => values.every((value) => line.includes(value)))
}

describe("the repository style", () => {
  test("the README carries the standard's sections, in order", () => {
    const found = headings(read("README.md"))
    let at = -1
    for (const section of SECTIONS) {
      const index = found.indexOf(section.toLowerCase())
      expect({ section, found: index > at }).toEqual({ section, found: true })
      at = index
    }
  })

  test("the README states the contract, right after What it does, with the standard's five lines", () => {
    const found = headings(read("README.md"))
    expect(found.indexOf("contract")).toBe(found.indexOf("what it does") + 1)
    const lines = contractLines(contractSection(read("README.md")))
    expect(lines.map((line) => line.label)).toEqual(CONTRACT)
    for (const line of lines) expect({ label: line.label, said: line.body !== "" }).toEqual({ label: line.label, said: true })
  })

  test("the docs site carries the contract page, under Reference, with the same five sections", () => {
    const file = "docs/reference/contract.md"
    expect({ file, present: existsSync(join(ROOT, file)) }).toEqual({ file, present: true })
    const nav = (parse(read("mkdocs.yml")) as { readonly nav?: readonly Record<string, unknown>[] }).nav ?? []
    const reference = nav.map((entry) => entry.Reference).find((value) => value !== undefined)
    expect(reference).toContainEqual({ Contract: "reference/contract.md" })
    const sections = [...read(file).matchAll(/^##\s+(.+)$/gm)].map((match) => match[1]!.trim())
    expect(sections).toEqual(CONTRACT)
  })

  test("the contract names the pins the lock file and the manifests hold", () => {
    const lock = JSON.parse(read("package-lock.json")) as { readonly packages: Record<string, { readonly version: string; readonly resolved: string }> }
    const contract = lock.packages["node_modules/@we-the-rebel-alliance/plugin-contract"]
    expect(contract).toBeDefined()
    const commit = contract!.resolved.split("#")[1] ?? ""
    expect(commit).toMatch(/^[a-f0-9]{40}$/)
    const browse = JSON.parse(read("manifest/browse.json")) as { readonly version: string }
    const extension = JSON.parse(read("manifest/extension.json")) as { readonly version: string }
    const chromium = JSON.parse(read("manifest/chromium.json")) as { readonly version: string }

    const page = read("docs/reference/contract.md")
    expect(namesPin(page, ["`plugin-contract`", `v${contract!.version}`, commit])).toBe(true)
    expect(namesPin(page, ["the browse MCP server", browse.version])).toBe(true)
    expect(namesPin(page, ["the browse extension", extension.version])).toBe(true)
    expect(namesPin(page, ["Chrome for Testing", chromium.version])).toBe(true)

    const readme = contractSection(read("README.md"))
    expect(readme).toContain(`plugin-contract v${contract!.version}`)
    expect(readme).toContain(commit.slice(0, 8))
    expect(readme).toContain(`the browse MCP server ${browse.version}`)
    expect(readme).toContain(`the browse extension ${extension.version}`)
    expect(readme).toContain(`Chrome for Testing ${chromium.version}`)
  })

  test("the docs site is present, on Material, strict, and pinned", () => {
    for (const file of ["mkdocs.yml", "docs/index.md", "docs/requirements.txt"]) expect({ file, present: existsSync(join(ROOT, file)) }).toEqual({ file, present: true })
    const mkdocs = read("mkdocs.yml")
    expect(mkdocs).toContain("name: material")
    expect(mkdocs).toMatch(/^strict: true$/m)
    expect(mkdocs).toMatch(/^repo_name: browse-plugin$/m)
    for (const line of read("docs/requirements.txt").split("\n").filter((item) => item.trim() !== "" && !item.startsWith("#"))) {
      expect({ line, pinned: line.includes("==") }).toEqual({ line, pinned: true })
    }
  })

  test("the ci workflow calls the reusable plugin CI, and the required check needs every job", () => {
    const workflow = parse(read(".github/workflows/ci.yml")) as {
      readonly on?: Record<string, unknown>
      readonly concurrency?: { readonly group?: string; readonly "cancel-in-progress"?: string }
      readonly jobs?: Record<string, Job>
    }
    const plugin = workflow.jobs?.plugin
    expect(plugin?.uses).toBe("we-the-rebel-alliance/.github/.github/workflows/reusable-plugin-ci.yml@9845d9676dc7424f09171cec82ebefa97e77b88a")
    expect(plugin?.with).toMatchObject({ runner: "boxd-public", install: true })
    expect(Object.keys(workflow.on ?? {})).toContain("merge_group")
    // biome-ignore lint/suspicious/noTemplateCurlyInString: GitHub's expression, not JavaScript's.
    expect(workflow.concurrency).toEqual({ group: "ci-${{ github.workflow }}-${{ github.ref }}", "cancel-in-progress": "${{ github.ref != 'refs/heads/master' }}" })
    expect(workflow.jobs?.ci?.if).toBe("always()")
    expect(workflow.jobs?.ci?.needs).toEqual(expect.arrayContaining(["plugin", "suite", "brand", "docs"]))
    expect(runs(workflow.jobs?.brand)).toContain("node scripts/brand-guard.mjs")
    expect(workflow.jobs?.docs?.steps?.some((step) => (step.run ?? "").includes("mkdocs build --strict"))).toBe(true)
    expect(workflow.jobs?.docs).toMatchObject({ "runs-on": "boxd-public" })
  })

  test("the docs workflow publishes to Pages itself, pinned, only from a push to master", () => {
    const workflow = parse(read(".github/workflows/docs.yml")) as {
      readonly on?: { readonly push?: { readonly branches?: readonly string[] } }
      readonly jobs?: Record<string, Job>
    }
    expect(workflow.on?.push?.branches).toContain("master")
    const deploy = workflow.jobs?.deploy
    expect(deploy?.if).toBe("github.event_name == 'push' && github.ref == 'refs/heads/master'")
    expect(deploy?.permissions).toMatchObject({ pages: "write", "id-token": "write" })
    const deployStep = deploy?.steps?.find((step) => step.uses?.startsWith("actions/deploy-pages@"))
    expect(deployStep?.uses).toMatch(/^actions\/deploy-pages@[0-9a-f]{40}$/)
    const buildStep = workflow.jobs?.build?.steps?.find((step) => step.uses?.startsWith("actions/upload-pages-artifact@"))
    expect(buildStep?.uses).toMatch(/^actions\/upload-pages-artifact@[0-9a-f]{40}$/)
    expect(buildStep?.with).toMatchObject({ path: "site" })
  })

  test("the organisation's defaults live in we-the-rebel-alliance/.github, not here", () => {
    for (const file of [".github/ISSUE_TEMPLATE/bug.yml", ".github/ISSUE_TEMPLATE/feature.yml", ".github/PULL_REQUEST_TEMPLATE.md", "SECURITY.md"]) {
      expect({ file, present: existsSync(join(ROOT, file)) }).toEqual({ file, present: false })
    }
    expect(existsSync(join(ROOT, ".github/CODEOWNERS"))).toBe(true)
  })
})
