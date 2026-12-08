// The repository reads to the repository style: the README's sections, the contract it states, an MkDocs site and the
// docs job the required `ci` check needs. The rules live in principles/how-we-work/repository-style.md.
import { describe, expect, test } from "vitest"
import { existsSync, readFileSync, readdirSync } from "node:fs"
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

/** Every Markdown page the site builds: the README and each docs page, at any depth, except a font's attribution. */
function pages(): string[] {
  const found: string[] = []
  const walk = (folder: string) => {
    for (const entry of readdirSync(join(ROOT, folder), { withFileTypes: true })) {
      const path = `${folder}/${entry.name}`
      if (entry.isDirectory()) walk(path)
      else if (entry.name.endsWith(".md")) found.push(path)
    }
  }
  walk("docs")
  return ["README.md", ...found.filter((path) => !path.startsWith("docs/fonts/"))]
}

/** The relative links a page carries, with its fenced code, comments and inline code removed. */
function relativeLinks(page: string): string[] {
  const text = prose(read(page))
  return [...text.matchAll(/\]\(([^)\s]+)\)/g)].map((match) => match[1]!).filter((target) => !/^[a-z][a-z0-9+.-]*:/i.test(target) && !target.startsWith("#"))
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

  test("the Pages workflow trusts the runner's intercepting CA, so its three Pages actions reach GitHub", () => {
    const workflow = parse(read(".github/workflows/docs.yml")) as { readonly env?: Record<string, string>; readonly jobs?: Record<string, Job> }
    // `boxd-public` intercepts TLS and Node trusts only its bundled roots, so a Pages action without the CA fails with
    // SELF_SIGNED_CERT_IN_CHAIN. Ubuntu's bundle carries the intercepting CA, and only an Ubuntu runner has that file.
    expect(workflow.env?.NODE_EXTRA_CA_CERTS).toBe("/etc/ssl/certs/ca-certificates.crt")
    for (const job of ["build", "deploy"]) expect(workflow.jobs?.[job]?.["runs-on"]).toBe("boxd-public")
    for (const action of ["actions/configure-pages@", "actions/upload-pages-artifact@", "actions/deploy-pages@"]) {
      expect({ action, used: Object.values(workflow.jobs ?? {}).some((job) => job.steps?.some((step) => step.uses?.startsWith(action))) }).toEqual({ action, used: true })
    }
  })

  test("every install line pins the tag of the package's own version", () => {
    // The README and the docs install the plugin from a release tag, so a version bump that misses one page would
    // publish an install line pointing at an older release. The install line lives in a fenced block, which `prose()`
    // strips, so the whole page is read here.
    const { version } = JSON.parse(read("package.json")) as { readonly version: string }
    const pins = pages().flatMap((page) => [...read(page).matchAll(/browse-plugin#v(\d+\.\d+\.\d+)/g)].map((match) => ({ page, pin: match[1]! })))
    expect(pins.length).toBeGreaterThan(0)
    for (const { page, pin } of pins) expect({ page, pin }).toEqual({ page, pin: version })
  })

  test("every page names the OpenCode release the package tests, and no other", () => {
    const pkg = JSON.parse(read("package.json")) as { readonly capabilities: { readonly plugin: { readonly host: { readonly tested: readonly string[] } } } }
    const tested = pkg.capabilities.plugin.host.tested
    expect(tested.length).toBeGreaterThan(0)
    // The ways a page states the release it was built and tested against. A stale one sends a reader to a release this
    // handful of commits never ran on. The supported range is a different thing, and these patterns do not read it.
    const STATEMENTS = [/tested on `?(\d+\.\d+\.\d+)`?/g, /real (\d+\.\d+\.\d+) host/g, /OpenCode's public plugin API \| (\d+\.\d+\.\d+)/g]
    const stated: { page: string; version: string }[] = []
    for (const page of pages()) {
      for (const pattern of STATEMENTS) for (const match of read(page).matchAll(pattern)) stated.push({ page, version: match[1]! })
    }
    expect(stated.length).toBeGreaterThan(0)
    for (const { page, version } of stated) expect({ page, version }).toEqual({ page, version: tested[0] })
  })

  test("every relative link in the README and each docs page resolves", () => {
    const broken: string[] = []
    for (const page of pages()) {
      for (const target of relativeLinks(page)) {
        const path = (target.split("#")[0] ?? "").split("?")[0] ?? ""
        if (path !== "" && !existsSync(join(ROOT, page, "..", path))) broken.push(`${page}: ${target}`)
      }
    }
    expect(broken).toEqual([])
  })

  test("the errors page carries the contract's code table, exactly as the README's generated one does", () => {
    // The kit renders the README's `errors` section from the contract, and no page but the README carries a generated
    // block for it. The page repeats the table by hand, so it is held to the README row for row, in both directions.
    const rows = (text: string) => [...text.matchAll(/^\| `([A-Z][A-Z0-9_]+)` \| (.+) \|$/gm)].map((match) => ({ code: match[1]!, meaning: match[2]!.trim() }))
    const readme = rows(read("README.md"))
    const page = rows(read("docs/reference/errors.md"))
    const contract = new Map(readme.map((row) => [row.code, row.meaning]))
    const documented = page.filter((row) => contract.has(row.code))
    expect(documented.length).toBe(contract.size)
    for (const row of documented) expect(row).toEqual({ code: row.code, meaning: contract.get(row.code) })
  })

  test("no source exports a name only its own file reads", () => {
    const files = [...walkTs("src"), ...walkTs("test"), ...walkTs("scripts")]
    const text = new Map(files.map((file) => [file, read(file)]))
    const orphans: string[] = []
    for (const file of files.filter((path) => path.startsWith("src/"))) {
      const body = text.get(file) ?? ""
      for (const match of body.matchAll(/^export (?:async )?(?:const|function|class) ([A-Za-z_][A-Za-z0-9_]*)/gm)) {
        const name = match[1]!
        // An export is dead when nothing outside its file names it; the contract's public surface is `register`, which
        // this plugin reaches through `package.json` `capabilities`, not through a named export.
        if (!files.some((other) => other !== file && new RegExp(`\\b${name}\\b`).test(text.get(other) ?? ""))) orphans.push(`${file}: ${name}`)
      }
    }
    expect(orphans).toEqual([])
  })

  test("the site loads no script or style from another host, and draws no diagram no page uses", () => {
    const config = parse(read("mkdocs.yml")) as { readonly extra_javascript?: readonly unknown[]; readonly extra_css?: readonly unknown[]; readonly markdown_extensions?: readonly unknown[] }
    // A page fetches nothing from a third party: the fonts are local, and no page draws a diagram that would need a
    // renderer from a CDN. So there is no custom fence either; a page that adds a Mermaid block adds it with its own
    // renderer decision, not a script this file loads for every reader.
    for (const entry of [...(config.extra_javascript ?? []), ...(config.extra_css ?? [])]) expect({ entry, remote: /^https?:/i.test(String(entry)) }).toEqual({ entry, remote: false })
    expect(JSON.stringify(config.markdown_extensions ?? [])).not.toContain("custom_fences")
    expect(pages().filter((page) => read(page).includes("```mermaid"))).toEqual([])
  })
})

/** Every TypeScript source under a folder, the way the lint sees it. */
function walkTs(folder: string, out: string[] = []): string[] {
  for (const entry of readdirSync(join(ROOT, folder), { withFileTypes: true })) {
    const path = `${folder}/${entry.name}`
    if (entry.isDirectory()) walkTs(path, out)
    else if (entry.name.endsWith(".ts")) out.push(path)
  }
  return out
}
