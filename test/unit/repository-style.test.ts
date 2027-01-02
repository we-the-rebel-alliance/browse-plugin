// The repository reads to the repository style: the README's sections, the contract it states, an MkDocs site and the
// docs job the required `ci` check needs. The rules live in principles/how-we-work/repository-style.md.
import { describe, expect, test } from "vitest"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import ts from "typescript"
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

const SECTIONS = ["What it does", "Contract", "Highlights", "30-second start", "Documentation", "Capabilities", "Errors", "Development", "Release", "Licence"]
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

  test("the README carries exactly the canonical ten sections, in order", () => {
    expect(headings(read("README.md"))).toEqual(SECTIONS.map((section) => section.toLowerCase()))
  })

  test("the README, docs and skills carry no stale beta or forced-prompt copy, and use British English", () => {
    const pages = ["README.md", ...["docs"].flatMap((folder) => {
      const found: string[] = []
      const walk = (path: string) => {
        for (const entry of readdirSync(join(ROOT, path), { withFileTypes: true })) {
          const child = `${path}/${entry.name}`
          if (entry.isDirectory()) walk(child)
          else if (entry.name.endsWith(".md") && !child.startsWith("docs/fonts/")) found.push(child)
        }
      }
      walk(folder)
      return found
    }), "skills/browse/SKILL.md", "skills/browse-capture/SKILL.md"]
    for (const page of pages) {
      const text = read(page)
      expect({ page, beta: /\bbeta\b/i.test(text) }).toEqual({ page, beta: false })
      expect({ page, forced: /asks? (?:every|fresh) time|forced (?:ask|prompt)/i.test(text) }).toEqual({ page, forced: false })
      expect({ page, dash: /[\u2013\u2014]/.test(text) }).toEqual({ page, dash: false })
      expect({ page, us: /\b(?:summarize|organization|unlabeled|catalog|license)\b/.test(text) }).toEqual({ page, us: false })
      expect({ page, contraction: /\b(?:isn't|aren't|can't|won't|don't|doesn't|didn't|it's|that's|there's|you're|we're|they're|I'm|I've|you've|we've|they've|shouldn't|wouldn't|couldn't|hasn't|haven't|hadn't|wasn't|weren't|let's)\b/i.test(text) }).toEqual({ page, contraction: false })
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
    expect(plugin?.uses).toBe("we-the-rebel-alliance/.github/.github/workflows/reusable-plugin-ci.yml@b05dc2ef3d171ecce412b4bae157f82f879744ac")
    expect(plugin?.with).toMatchObject({ runner: "boxd-public", install: true })
    expect(Object.keys(workflow.on ?? {})).toContain("merge_group")
    // biome-ignore lint/suspicious/noTemplateCurlyInString: GitHub's expression, not JavaScript's.
    expect(workflow.concurrency).toEqual({ group: "ci-${{ github.workflow }}-${{ github.ref }}", "cancel-in-progress": "${{ github.ref != 'refs/heads/master' }}" })
    expect(workflow.jobs?.ci?.if).toBe("always()")
    expect(workflow.jobs?.ci?.needs).toEqual(expect.arrayContaining(["plugin", "suite", "brand", "docs", "repo-check"]))
    expect(workflow.jobs?.["repo-check"]?.uses).toBe("we-the-rebel-alliance/.github/.github/workflows/reusable-repository-check-v2.yml@1d5cdcc4ce63e6419b3a53ed2f0ce13aa1f173d1")
    expect(workflow.jobs?.["repo-check"]?.with).toEqual({
      runner: "boxd-public",
      kind: "plugin",
      scripts_ref: "1d5cdcc4ce63e6419b3a53ed2f0ce13aa1f173d1",
      check_site_assets: true,
      check_llms: true,
    })
    // The suite job has exact steps for the pack and full host suites, and their package scripts expand to the whole
    // directories, not a file filter.
    const suiteSteps = (workflow.jobs?.suite?.steps ?? []).map((step) => (step.run ?? "").trim())
    expect(suiteSteps).toContain("npm run test:pack")
    expect(suiteSteps).toContain("npm run test:host")
    const scripts = (JSON.parse(read("package.json")) as { readonly scripts: Readonly<Record<string, string>> }).scripts
    expect(scripts["test:pack"]).toBe("bun test ./test/pack")
    expect(scripts["test:host"]).toBe("bun test ./test/host")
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
    const tag = `v${version}`
    const pins = pages().flatMap((page) => [...read(page).matchAll(/browse-plugin#((?:beta-)?v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/g)].map((match) => ({ page, pin: match[1]! })))
    expect(pins.length).toBeGreaterThan(0)
    for (const { page, pin } of pins) expect({ page, pin }).toEqual({ page, pin: tag })
  })

  test("every page names the supported OpenCode release, and no other", () => {
    const pkg = JSON.parse(read("package.json")) as {
      readonly capabilities: { readonly plugin: { readonly host: { readonly opencode: string; readonly tested: readonly string[] } } }
    }
    const supported = pkg.capabilities.plugin.host.opencode
    expect(supported).toMatch(/^\d+\.\d+\.\d+$/)
    // v2 leaves `tested` empty until a stock binary run records evidence; pages name the supported release without
    // claiming a test run.
    expect(pkg.capabilities.plugin.host.tested).toEqual([])
    const STATEMENTS = [
      /tested on `?(\d+\.\d+\.\d+)`?/g,
      /real (\d+\.\d+\.\d+) host/g,
      /OpenCode's public plugin API \| (\d+\.\d+\.\d+)/g,
      /OpenCode `?(\d+\.\d+\.\d+)`?/g,
    ]
    const stated: { page: string; version: string }[] = []
    for (const page of pages()) {
      for (const pattern of STATEMENTS) for (const match of read(page).matchAll(pattern)) stated.push({ page, version: match[1]! })
    }
    expect(stated.length).toBeGreaterThan(0)
    for (const { page, version } of stated) expect({ page, version }).toEqual({ page, version: supported })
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
    // block for it. The page repeats the table by hand in its own contract section, so that section is held to the
    // README row for row in both directions: a missing row, a changed meaning and a stale extra row each fail.
    const rows = (text: string) => [...text.matchAll(/^\| `([A-Z][A-Z0-9_]+)` \| (.+) \|$/gm)].map((match) => ({ code: match[1]!, meaning: match[2]!.trim() }))
    const section = (text: string) => {
      const start = text.search(/^## The contract's codes$/m)
      if (start === -1) return ""
      const rest = text.slice(start)
      const end = rest.slice(1).search(/^## /m)
      return end === -1 ? rest : rest.slice(0, end + 1)
    }
    const contract = rows(section(read("docs/reference/errors.md")))
    const start = read("README.md").indexOf("<!-- generated:errors -->")
    const end = read("README.md").indexOf("<!-- /generated:errors -->", start)
    const readme = rows(read("README.md").slice(start, end))
    expect(readme.length).toBeGreaterThan(0)
    expect(contract).toEqual(readme)
  })

  test("no module exports a name only its own file reads", () => {
    // Read the module graph, not the text: a comment that says "owned" is not a use, and a different file's own
    // `browseDataRoot` is not this module's. Every module's exports, in every folder `#59` sweeps, are paired with the
    // files that import them, and a test-only import does not make production code live: a `src/` export has to be
    // read by `src/`, `scripts/` or `bin/`, or read inside its own file, or it is dead however many tests touch it.
    // Every module `test/` and `scripts/` hold, `.ts` and `.mjs`, is compiled, so an export in either is checked the
    // same way.
    const roots = [...walkTs("src"), ...walkTs("test"), ...walkTestScripts(), ...walkShellScripts()]
    const configFile = ts.readConfigFile(join(ROOT, "tsconfig.json"), ts.sys.readFile)
    const options = ts.parseJsonConfigFileContent(configFile.config, ts.sys, ROOT).options
    const service = ts.createLanguageService({
      getScriptFileNames: () => roots.map((path) => join(ROOT, path)),
      getScriptVersion: () => "0",
      getScriptSnapshot: (file) => (ts.sys.fileExists(file) ? ts.ScriptSnapshot.fromString(ts.sys.readFile(file) ?? "") : undefined),
      getCurrentDirectory: () => ROOT,
      getCompilationSettings: () => options,
      getDefaultLibFileName: (settings) => ts.getDefaultLibFilePath(settings),
      fileExists: ts.sys.fileExists,
      readFile: ts.sys.readFile,
      readDirectory: ts.sys.readDirectory,
      directoryExists: ts.sys.directoryExists,
      getDirectories: ts.sys.getDirectories,
    })
    const compiled = service.getProgram()
    expect(compiled, "the test compiler resolves every source, test and script").toBeDefined()
    const program = compiled!
    const checker = program.getTypeChecker()

    /** The names each module's importing files take from it, by the module's own absolute file name. */
    const imported = new Map<string, Map<string, Set<string>>>()
    const note = (file: string, name: string, by: string) => {
      const readers = imported.get(file) ?? new Map<string, Set<string>>()
      readers.set(by, (readers.get(by) ?? new Set<string>()).add(name))
      imported.set(file, readers)
    }
    for (const source of program.getSourceFiles()) {
      if (!source.fileName.startsWith(ROOT) || source.fileName.includes("/node_modules/")) continue
      for (const statement of source.statements) {
        if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) continue
        const specifier = statement.moduleSpecifier
        if (specifier === undefined || !ts.isStringLiteral(specifier)) continue
        const resolved = ts.resolveModuleName(specifier.text, source.fileName, options, ts.sys).resolvedModule
        if (resolved === undefined) continue
        if (ts.isImportDeclaration(statement) && statement.importClause !== undefined) {
          // A default import reads the module's `default`, and a namespace import reads every export.
          if (statement.importClause.name !== undefined) note(resolved.resolvedFileName, "default", source.fileName)
          const bindings = statement.importClause.namedBindings
          if (bindings !== undefined && ts.isNamedImports(bindings)) for (const element of bindings.elements) note(resolved.resolvedFileName, (element.propertyName ?? element.name).text, source.fileName)
          if (bindings !== undefined && ts.isNamespaceImport(bindings)) note(resolved.resolvedFileName, "*", source.fileName)
        }
        if (ts.isExportDeclaration(statement) && statement.exportClause !== undefined && ts.isNamedExports(statement.exportClause)) {
          for (const element of statement.exportClause.elements) note(resolved.resolvedFileName, (element.propertyName ?? element.name).text, source.fileName)
        }
      }
    }

    /** True when the name is read inside the file that declares it, past its own declaration. */
    const readAtHome = (source: ts.SourceFile, exported: ts.Symbol): boolean => {
      for (const declaration of exported.declarations ?? []) {
        const name = "name" in declaration ? (declaration.name as ts.Node | undefined) : undefined
        if (name === undefined) continue
        const groups = service.findReferences(source.fileName, name.getStart(source)) ?? []
        for (const group of groups) {
          for (const reference of group.references) {
            const own = reference.fileName === source.fileName && reference.textSpan.start === name.getStart(source) && reference.textSpan.length === name.getWidth(source)
            if (reference.fileName === source.fileName && !own) return true
          }
        }
      }
      return false
    }

    const PRODUCTION = /^(?:src|scripts|bin)\//
    const orphans: string[] = []
    for (const source of program.getSourceFiles()) {
      const where = relative(source.fileName)
      if (!/^(?:src|test|scripts)\//.test(where)) continue
      const moduleSymbol = checker.getSymbolAtLocation(source)
      if (moduleSymbol === undefined) continue
      const readers = imported.get(source.fileName) ?? new Map<string, Set<string>>()
      const names = new Set([...readers.values()].flatMap((set) => [...set]))
      for (const exported of checker.getExportsOfModule(moduleSymbol)) {
        const name = exported.getName()
        // A tool entry point is loaded by the host from `package.json` `exports`, so its `default` is read there.
        if (ENTRY_POINTS.has(where) && name === "default") continue
        if (names.has(name) || names.has("*")) {
          // A name read by production code is live. A name read only by `test/` is live only when its own module reads
          // it too, which is what makes it a production symbol a test may observe rather than dead code a test props
          // up. That holds for a script as much as for the source: `scripts/` is build tooling, not a test.
          const byProduction = [...readers].some(([by, set]) => PRODUCTION.test(relative(by)) && (set.has(name) || set.has("*")))
          if (byProduction || where.startsWith("test/") || readAtHome(source, exported)) continue
          orphans.push(`${where}: ${name} (imported only by tests)`)
          continue
        }
        orphans.push(`${where}: ${name}`)
      }
    }
    expect(orphans).toEqual([])
  })

  test("the recorded namespace line is the manifest's, so a re-record cannot keep a stale host or tool", () => {
    // `fixtures/conformance.json` records the line T0 measures. A recording that names a tool this manifest does not
    // declare, or a host it does not pin, is a stale recording: the fixture must be the manifest's own summary.
    const manifest = JSON.parse(read("package.json")) as { readonly capabilities: { readonly plugin: { readonly summary: string } } }
    const fixture = JSON.parse(read("fixtures/conformance.json")) as { readonly namespace?: string }
    expect(fixture.namespace).toBe(manifest.capabilities.plugin.summary)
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

/** The two modules the host loads by path rather than any file importing them. */
const ENTRY_POINTS = new Set(["src/index.ts", "src/tui.ts"])

/** A path as the repository states it, which is how a test names a file. */
const relative = (absolute: string) => (absolute.startsWith(ROOT) ? absolute.slice(ROOT.length) : absolute)

/** Every TypeScript source under a folder, the way the lint sees it. */
function walkTs(folder: string, out: string[] = []): string[] {
  for (const entry of readdirSync(join(ROOT, folder), { withFileTypes: true })) {
    const path = `${folder}/${entry.name}`
    if (entry.isDirectory()) walkTs(path, out)
    else if (entry.name.endsWith(".ts")) out.push(path)
  }
  return out
}

/** The JavaScript under `test/`: the modules the build and the fakes load by path, which no TypeScript import names. */
function walkTestScripts(): string[] {
  const found: string[] = []
  const walk = (folder: string) => {
    for (const entry of readdirSync(join(ROOT, folder), { withFileTypes: true })) {
      const path = `${folder}/${entry.name}`
      if (entry.isDirectory()) walk(path)
      else if (entry.name.endsWith(".mjs")) found.push(path)
    }
  }
  walk("test")
  return found
}

/** The build's JavaScript: the wrapper the release ships and every script, which the lint reads as it reads the source. */
function walkShellScripts(): string[] {
  const scripts = readdirSync(join(ROOT, "scripts"), { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".mjs"))
    .map((entry) => `scripts/${entry.name}`)
  return ["bin/mcp.mjs", ...scripts].filter((path) => existsSync(join(ROOT, path)))
}
