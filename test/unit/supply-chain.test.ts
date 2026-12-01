// The lock file resolves no cross-spawn inside GHSA-ghv9-86vm-4v8m (>=7.0.0 <7.1.0), and package.json keeps it out:
// `@opencode/util` names cross-spawn 7.0.6 exactly, so an override is the only way past it without forking OpenCode.
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = fileURLToPath(new URL("../..", import.meta.url))
const read = (file: string) => readFileSync(join(ROOT, file), "utf8")

/** The first released cross-spawn past the advisory. */
const FLOOR = "7.1.2"

/** Whether a released version is at or above another; a prerelease is never the fix. */
function atLeast(version: string, floor: string): boolean {
  if (version.includes("-")) return false
  const parts = (value: string) => value.split(".")
  const mine = parts(version)
  const theirs = parts(floor)
  for (let index = 0; index < Math.max(mine.length, theirs.length); index++) {
    const left = mine[index] ?? "0"
    const right = theirs[index] ?? "0"
    if (!/^\d+$/.test(left) || !/^\d+$/.test(right)) return false
    if (Number(left) !== Number(right)) return Number(left) > Number(right)
  }
  return true
}

describe("the supply chain", () => {
  test("the lock file resolves no cross-spawn inside GHSA-ghv9-86vm-4v8m", () => {
    const lock = JSON.parse(read("package-lock.json")) as { readonly packages: Record<string, { readonly version?: string }> }
    const found = Object.entries(lock.packages).filter(([path]) => path === "node_modules/cross-spawn" || path.endsWith("/node_modules/cross-spawn"))
    // Not vacuous: the tree still carries the package the override exists for.
    expect(found.length).toBeGreaterThan(0)
    for (const [path, entry] of found) expect({ path, version: entry.version, past: atLeast(entry.version ?? "0.0.0", FLOOR) }).toEqual({ path, version: entry.version, past: true })
  })

  test("package.json overrides cross-spawn no lower than the floor, so a regeneration keeps it", () => {
    const pkg = JSON.parse(read("package.json")) as { readonly overrides?: Record<string, string> }
    const range = (pkg.overrides?.["cross-spawn"] ?? "").replace(/^[\^~<>=\sv]+/, "")
    expect({ range, past: atLeast(range, FLOOR) }).toEqual({ range, past: true })
  })
})
