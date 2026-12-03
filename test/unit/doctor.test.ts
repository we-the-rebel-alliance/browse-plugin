import { describe, expect, test } from "vitest"
import { renderDoctor } from "../../src/commands.js"

const host = { version: "2.4.1", range: ">=2.4.1 <2.5.0", tested: true }
const binary = { path: "/opt/browse", version: "0.1.5", source: "package" as const, verified: true, tested: true, supported: true, pinned: true, platform: "darwin-arm64" }
const relay = { version: "0.1.5", buildId: "2026-11-17T22:58:45.000Z", managed: true }
const live = {
  status: {
    relay: { running: true, version: "0.1.5", stale: false },
    extension: { connected: true, version: "0.1.5", pairingState: "connected", protocolCompatible: true, nextStep: null },
    autoUpdate: "off",
    updateAvailable: null,
    relayError: null,
  },
}

describe("renderDoctor", () => {
  test("says nothing to do when everything is right", () => {
    const text = renderDoctor({ binary, host, live, relay, problems: [] })
    expect(text).toContain("- Binary: /opt/browse")
    expect(text).toContain("browse 0.1.5 · verified against its manifest · the pinned 0.1.5 · darwin-arm64")
    expect(text).toContain("- Relay: running · 0.1.5 · auto-update off")
    expect(text).toContain("- Extension: connected · 0.1.5")
    expect(text.endsWith("- Next step: Nothing to do.")).toBe(true)
  })

  test("no binary is a reinstall", () => {
    const text = renderDoctor({ host, live: {}, problems: [] })
    expect(text).toContain("- Binary: none")
    expect(text).toContain("Next step: Run /browse-install")
  })

  test("an unverified or untested binary is named", () => {
    expect(renderDoctor({ binary: { ...binary, verified: false, source: "option" }, host, live, relay, problems: [] })).toContain("your own path option")
    expect(renderDoctor({ binary: { ...binary, tested: false, version: "0.1.4" }, host, live, relay, problems: [] })).toContain("not the pinned 0.1.5")
    // DR-19: the packaged binary with verifyBinary off is not called the user's own path.
    expect(renderDoctor({ binary: { ...binary, verified: false }, host, live, relay, problems: [] })).not.toContain("remove \"path\"")
  })

  test("managed mode shows the browser, its verification and the install command", () => {
    const text = renderDoctor(
      {
        binary,
        host,
        live,
        relay,
        problems: [],
        managed: {
          mode: "managed",
          state: "not_installed",
          chromium: { path: null, version: null, source: null, verified: false },
          chromiumPin: { version: "157.0.8103.38", supported: true, bytes: 196_562_867 },
          extension: { version: "0.1.5", directory: null },
          profile: "/p",
          pid: null,
          headless: false,
          lastError: null,
        },
      },
    )
    expect(text).toContain("- Mode: managed browser · not_installed")
    expect(text).toContain("pinned Chrome for Testing 157.0.8103.38")
    expect(text).toContain("/browse-install-browser")
    expect(text).toContain("Next step: Run /browse-install-browser")
  })

  test("a stopped relay and an unpaired extension are both shown", () => {
    const text = renderDoctor({
      binary,
      host,
      live: { status: { ...live.status, relay: { running: false, version: null, stale: false }, extension: { connected: false, version: null, pairingState: "not-seen", protocolCompatible: null, nextStep: "Run browse pair." }, relayError: null } },
      problems: [],
    })
    expect(text).toContain("- Relay: stopped")
    expect(text).toContain("- Extension: not connected (not-seen)")
    expect(text).toContain("Next step: Ask the agent to open a page")
  })

  test("a relay that is running but not answering as browse asks for another port", () => {
    const text = renderDoctor({ binary, host, live, relay: undefined, problems: [] })
    expect(text).toContain("Next step: Something answers on the relay port")
    expect(text).toContain("OPENCODE_BROWSER_PORT")
  })

  test("a relay of another build is named as not this CLI's", () => {
    const text = renderDoctor({ binary, host, live: { status: { ...live.status, relay: { running: true, version: "0.1.4", stale: true } } }, relay: { version: "0.1.4" }, problems: [] })
    expect(text).toContain("not this CLI's build")
  })

  test("a binary that cannot answer is reported, not guessed", () => {
    const text = renderDoctor({ binary, host, live: { reason: "the status command timed out" }, problems: [] })
    expect(text).toContain("- Relay: unknown (the status command timed out)")
    expect(text).toContain("Next step: Run `/opt/browse status` in a terminal")
  })

  test("a problem setup recorded is shown with the next step", () => {
    const shown = renderDoctor({ binary, host, live, relay, problems: ["SCHEMA_VIOLATION: The \"browse\" skill frontmatter is not valid YAML."] })
    expect(shown).toContain('Problems: SCHEMA_VIOLATION: The "browse" skill frontmatter is not valid YAML.')
  })
})
