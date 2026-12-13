// The plugin options: every option is optional, the defaults are narrow, and a bad value becomes a status problem
// instead of throwing the plugin away.
import { describe, expect, test } from "vitest"
import { parseOptions } from "../../src/options.js"

const optionsOf = (raw: unknown) => {
  const parsed = parseOptions(raw)
  if (!parsed.ok) throw new Error(parsed.problem)
  return parsed.options
}

describe("the defaults", () => {
  test("are the real browser, headed, verified, untested-host off, human input off and access all", () => {
    expect(optionsOf(undefined)).toEqual({ browser: "real", headless: false, verifyBinary: true, allowUntestedHost: false, access: "all", humanInput: false })
    expect(optionsOf(null)).toEqual(optionsOf(undefined))
    expect(optionsOf({})).toEqual(optionsOf(undefined))
  })
})

describe("the plugin's own options", () => {
  test("reads a binary path, managed mode and a chromium path", () => {
    expect(optionsOf({ path: " /opt/browse ", browser: "managed", chromiumPath: "/opt/chromium", headless: true, verifyBinary: false })).toMatchObject({
      path: "/opt/browse",
      browser: "managed",
      chromiumPath: "/opt/chromium",
      headless: true,
      verifyBinary: false,
    })
  })

  test("has no scope: the pinned browse has no sessions to pin", () => {
    // The option named a browse session, and the pinned browse has none. A config that still carries one is a bad option,
    // so it is reported rather than silently ignored.
    expect(parseOptions({ scope: { session: "task-1" } }).ok).toBe(false)
  })

  test("reads the three access levels", () => {
    for (const access of ["all", "ask-changes", "read-only"] as const) expect(optionsOf({ access }).access).toBe(access)
  })

  test("accepts browser device mode and defaults access safely to ask-changes", () => {
    expect(optionsOf({ browser: "device" })).toMatchObject({ browser: "device", access: "ask-changes" })
    expect(optionsOf({ browser: "device", access: "read-only" })).toMatchObject({ browser: "device", access: "read-only" })
    expect(optionsOf({ browser: "device", access: "all" })).toMatchObject({ browser: "device", access: "all" })
  })

  test("defaults browser to device and access to ask-changes when the host declares chrome", () => {
    const parsed = parseOptions({}, { deviceDeclared: true })
    expect(parsed).toEqual({
      ok: true,
      options: { browser: "device", headless: false, verifyBinary: true, allowUntestedHost: false, access: "ask-changes", humanInput: false },
    })
    const explicit = parseOptions({ access: "all" }, { deviceDeclared: true })
    expect(explicit).toEqual({
      ok: true,
      options: { browser: "device", headless: false, verifyBinary: true, allowUntestedHost: false, access: "all", humanInput: false },
    })
  })

  test("reads the brand and relay options, each optional and branding-neutral", () => {
    const options = optionsOf({
      storeId: "acme-browser",
      extensionOrigins: ["chrome-extension://abcdefghijklmnopabcdefghijklmnop", "chrome-extension://ponmlkjihgfedcbaponmlkjihgfedcba/"],
      dataHome: "/var/lib/browse",
      relayPort: 23456,
      humanInput: true,
      defaultTarget: "managed",
      screenUrl: "http://127.0.0.1:8788/",
      screenId: "desk-1",
    })
    expect(options).toMatchObject({
      storeId: "acme-browser",
      extensionOrigins: ["chrome-extension://abcdefghijklmnopabcdefghijklmnop", "chrome-extension://ponmlkjihgfedcbaponmlkjihgfedcba"],
      dataHome: "/var/lib/browse",
      relayPort: 23456,
      humanInput: true,
      defaultTarget: "managed",
      screenUrl: "http://127.0.0.1:8788",
      screenId: "desk-1",
    })
  })

  test("reads the extension origins as a comma-separated string too, and dedupes them", () => {
    const origin = "chrome-extension://abcdefghijklmnopabcdefghijklmnop"
    expect(optionsOf({ extensionOrigins: `${origin}, ${origin}` }).extensionOrigins).toEqual([origin])
  })

  test("leaves every brand and relay option out when the person names none", () => {
    const options = optionsOf({ access: "all" })
    for (const key of ["storeId", "extensionOrigins", "dataHome", "relayPort", "defaultTarget", "screenUrl", "screenId"]) {
      expect({ key, present: key in options }).toEqual({ key, present: false })
    }
  })
})

describe("a bad option", () => {
  const problem = (raw: unknown) => {
    const parsed = parseOptions(raw)
    expect(parsed.ok).toBe(false)
    return parsed.ok ? "" : parsed.problem
  }

  test("is OPTIONS_INVALID with a next step, never a throw", () => {
    for (const raw of [
      { nope: 1 },
      { browser: "brave" },
      { headless: "yes" },
      { verifyBinary: "no" },
      { allowUntestedHost: 1 },
      { access: "everything" },
      { path: "" },
      { scope: { session: "task-1" } },
      { storeId: "" },
      { storeId: "has spaces" },
      { extensionOrigins: [] },
      { extensionOrigins: ["https://example.com"] },
      { extensionOrigins: ["chrome-extension://tooshort"] },
      { extensionOrigins: "not an origin" },
      { dataHome: "" },
      { relayPort: 0 },
      { relayPort: 65_536 },
      { relayPort: "eighty" },
      { humanInput: "yes" },
      { defaultTarget: "laptop" },
      { screenUrl: "file:///etc/passwd" },
      { screenUrl: "http://a.example/?token=1" },
      { screenId: "a/b" },
      "options",
    ]) {
      const text = problem(raw)
      expect(text.startsWith("OPTIONS_INVALID: ")).toBe(true)
      expect(text).toContain("Next step: ")
    }
  })

  test("names the accepted options for an unknown key", () => {
    expect(problem({ nope: 1 })).toContain('Unknown option "nope"')
  })
})
