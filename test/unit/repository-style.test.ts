// The repository reads to the repository style: the README's sections, an MkDocs site and the docs job the required
// `ci` check needs. The rules live in principles/how-we-work/repository-style.md.
import { describe, expect, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { parse } from "yaml"

const ROOT = fileURLToPath(new URL("../..", import.meta.url))
const read = (file: string) => readFileSync(join(ROOT, file), "utf8")

const SECTIONS = ["What it does", "Highlights", "30-second start", "Documentation", "Development", "Release", "Licence"]

function prose(text: string): string {
  return text
    .replace(/(```|~~~).*?\1/gs, "")
    .replace(/<!--.*?-->/gs, "")
    .replace(/`[^`\n]*`/g, "")
}

function headings(text: string): string[] {
  return [...prose(text).matchAll(/^##\s+(.+)$/gm)].map((match) => match[1]!.trim().toLowerCase())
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

  test("the docs site is present, on Material, and pinned", () => {
    for (const file of ["mkdocs.yml", "docs/index.md", "docs/requirements.txt"]) expect({ file, present: existsSync(join(ROOT, file)) }).toEqual({ file, present: true })
    expect(read("mkdocs.yml")).toContain("name: material")
    for (const line of read("docs/requirements.txt").split("\n").filter((item) => item.trim() !== "" && !item.startsWith("#"))) {
      expect({ line, pinned: line.includes("==") }).toEqual({ line, pinned: true })
    }
  })

  test("the ci job needs a docs job that builds the site on boxd-public", () => {
    const ci = read(".github/workflows/ci.yml")
    expect(ci).toMatch(/docs:\s*\n(?:.*\n)*?\s*runs-on:\s*boxd-public/)
    expect(ci).toContain("mkdocs build --strict")
    expect(ci).toMatch(/needs:\s*\[docs\]/)
  })

  test("publishes the site only on a push to master", () => {
    const workflow = parse(read(".github/workflows/docs.yml")) as {
      readonly on?: { readonly push?: { readonly branches?: readonly string[] } }
      readonly jobs?: Record<string, { readonly needs?: string; readonly if?: string }>
    }
    expect(workflow.on?.push?.branches).toContain("master")
    expect(workflow.jobs?.["build"]?.if).toBeUndefined()
    expect(workflow.jobs?.["deploy"]?.needs).toBe("build")
    expect(workflow.jobs?.["deploy"]?.if).toBe("github.event_name == 'push' && github.ref == 'refs/heads/master'")
  })
})
