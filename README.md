# Browse

<!-- header:start -->
<!-- header:meta {"title":"Browse Plugin","tagline_1":"Give an agent your browser, under your rules.","tagline_2":"Pinned browse 0.4 relay, branded extension and /v1/screens leases.","strip":"26 browser tools \u00b7 Managed & real modes \u00b7 /v1/screens leases \u00b7 OpenCode 2.6.7","licence":"MIT","lang":"TypeScript","has_release":true} -->

<div align="center">

[![ci](https://github.com/we-the-rebel-alliance/browse-plugin/actions/workflows/ci.yml/badge.svg?branch=master)](https://github.com/we-the-rebel-alliance/browse-plugin/actions/workflows/ci.yml)
[![docs](https://img.shields.io/badge/docs-mkdocs%20material-blue.svg)](https://we-the-rebel-alliance.github.io/browse-plugin/)
[![release](https://img.shields.io/github/v/release/we-the-rebel-alliance/browse-plugin?include_prereleases&label=release&logo=github)](https://github.com/we-the-rebel-alliance/browse-plugin/releases)
[![licence](https://img.shields.io/badge/licence-MIT-yellow.svg)](LICENSE)
[![runtime](https://img.shields.io/badge/runtime-TypeScript-orange.svg)](#development)

</div>

```text
 ____                               ____  _             _
| __ ) _ __ _____      _____  ___  |  _ \| |_   _  __ _(_)_ __
|  _ \| '__/ _ \ \ /\ / / __|/ _ \ | |_) | | | | |/ _` | | '_ \
| |_) | | | (_) \ V  V /\__ \  __/ |  __/| | |_| | (_| | | | | |
|____/|_|  \___/ \_/\_/ |___/\___| |_|   |_|\__,_|\__, |_|_| |_|
                                                  |___/

   Give an agent your browser, under your rules.
   Pinned browse 0.4 relay, branded extension and /v1/screens leases.
```

<div align="center">

**Give an agent your browser, under your rules. Pinned browse 0.4 relay, branded extension and /v1/screens leases.**
26 browser tools · Managed & real modes · /v1/screens leases · OpenCode 2.6.7

[Docs](https://we-the-rebel-alliance.github.io/browse-plugin/) · [Quickstart](#30-second-start) · [Contract](docs/reference/contract.md) · [Development](#development) · [Security](https://github.com/we-the-rebel-alliance/browse-plugin/security/policy)

</div>

<!-- header:end -->

Browse gives an OpenCode agent the person's own Chromium browser through the browse extension: their tabs, logins and
2FA. The plugin pins the `browse` MCP server, verifies its binary, and can run a separate Chromium with its own
persistent profile when the person wants separation.

**Stock OpenCode behaviour:** under the default `access: "all"`, every non-denied browser tool is allowed by default
and follows the person's own OpenCode permission rules; add a rule with effect `ask` or `deny`, or set
`access: "ask-changes"` or `read-only`, to narrow it. `ask-changes` asks before every mutating call with metadata
`required: true`, the call input summary and no saved answer; `read-only` denies mutating calls with no prompt. Reads
(`snapshot`, `wait_for`, `console` in real and managed modes; `screenshot` without `path`, `tabs` list or empty new,
`webmcp` list, and `recording` status or stop) run at every level subject to your rules. Uploads, deletions, human
`handoff` and exports (`upload`, `tabs` close, `demonstrate`, `screenshot` with `path`, `screenshot_diff`, `network`,
`recording` start or cancel, `eval` and non-list `webmcp` calls) are mutating and ask or are denied when the level says
so; under `all` they run unless your rules ask or deny. A download that a page starts after a click follows your rules
for clicking. `webmcp` questions show the page tool name, its arguments and the page URL. Unclassified browser tools are
refused with `DIRECT_ROUTE_REFUSED` before any browser call; `device` mode refuses `console` with `DEVICE_TOOL_REFUSED`
because it is outside the 13-tool safe remote allowlist. See [Access and tabs](docs/reference/access.md) and the
`browse` skill.

An unofficial plugin. It is not affiliated with OpenCode or with the browse product's vendor.

## What it does

- **Drives the browser the person already uses.** Their tabs, their logins and their extensions, through the browse
  extension. They can watch or take over at any time.
- **Runs a separate Chromium when asked.** Managed mode starts its own Chromium with its own persistent profile. The
  profile starts signed out, but it persists between runs and can gain sign-ins if the person signs in there; the
  plugin stops the browser when it unloads and uses its own separate relay.
- **Reads, interactive actions and handoff.** Every non-denied tool follows the person's own OpenCode permission rules
  under `access: "all"`; `ask-changes` asks before every mutating call with the call input summary and no saved answer,
  and `read-only` denies mutating calls with no prompt. Uploads, deletions, human `handoff` and exports (including
  `screenshot` with `path`, closing tabs, starting or cancelling a recording, `eval` and non-list `webmcp` calls) are
  mutating, so they ask or are denied at the narrower levels and run under your rules at `all`. A download that a page
  starts after a click follows your rules for clicking. Unclassified tools are refused with `DIRECT_ROUTE_REFUSED`.
- **Stops at the private steps.** The agent hands logins, 2FA and payments to the person, and the coordinator pauses
  captures during a sensitive handoff.
- **Says what is running.** `status` is the short contract answer and `report` adds the binary, relay, extension,
  active target, report-only `defaultTarget` label when configured, and the one next step. `defaultTarget` does not
  select or bind a browser target; the `browser` option does.

### Choosing the right layer

- **Host app in-app pane (`app_pane_get`, `app_pane_set`, `app_browser_tabs`):** shows, focuses, or resizes Artifacts
  and live preview tabs side by side inside the host app's workspace. Not for external web DOM automation.
- **Live browser tools (`browse_snapshot`, `browse_wait_for`, `browse_console` and `browse_handoff`):** live Chromium
  work in `managed` (a separate Chromium whose own persistent profile starts signed out), `real` (the person's browser
  through the paired extension), or `device` (the person's real Chrome lent by the desktop app over OpenCode
  `client-mcp` under server name `"browse"`, enforcing the 13-tool safe remote allowlist). Every non-denied tool follows
  the person's permission rules and the access level; a download that a page starts after a click follows your rules for
  clicking; unclassified tools are refused with `DIRECT_ROUTE_REFUSED`.
- **OS desktop automation (the Computer plugin's desktop tools):** OS-level X11 (`:100`), macOS, or Windows pixel and
  keyboard/mouse automation outside the browser DOM (native apps, OS dialogues, canvas workflows).
- **Use another layer instead:** Web search and fetch tools for pages that do not need the person's signed-in browser,
  PDF tools for PDF documents, and Computer for native desktop apps outside Chromium.
- **Screen coordination (`/v1/screens`):** resolves `options.screenId` > `METAL_BROWSER_SCREEN_ID` > automatic
  `kind: "cdp"` screen discovery via `GET /v1/screens` > `METAL_SCREEN_ID` > `"default"`, avoiding lease contention
  with peer X11 agent leases while still blocking reads and handoff on any cross-screen `person` takeover or
  `sensitive` hand-off.

## Contract

- **For:** giving an OpenCode agent the person's own Chromium browser through the browse extension, with their tabs,
  logins and 2FA, or a separate managed Chromium with its own persistent profile when they want a separate browser.
- **Not for:** reading a page fetched over HTTP, which `tavily-plugin` does with web search, page reading and citations;
  working on PDF documents, where PDF tools apply; native desktop apps outside the browser DOM, where the Computer
  plugin applies; or publishing the browse CLI's own tarballs, which `browse-binaries` mirrors byte for byte.
- **Publishes:** on each release tag, a GitHub Release with the package tarball
  `we-the-rebel-alliance-browse-plugin-<version>.tgz` (its plugin declaration at `capabilities.version` 2 against
  plugin-contract v0.8.3), `conformance.json` (plugin-contract v0.8.3), `SHA256SUMS` (sha256sum format), the four
  `browse-<platform>.gz` native files (browse 0.4.0), `LICENSE.browse` and `native.json` (schema 1).
- **Consumes:** `@we-the-rebel-alliance/plugin-contract` v0.8.3, at commit `cccf84a31421717b335bde9f7d06bf86e5a863ec`
  (plugin-contract v0.8.3); the browse MCP server 0.4.0 (mirrored by `we-the-rebel-alliance/browse-binaries` v0.4.0),
  the browse extension 0.1.3 (from `we-the-rebel-alliance/browser-extension` v0.1.3) and
  Chrome for Testing 157.0.8103.38, pinned in `manifest/` by size and SHA-256; and OpenCode's public plugin API 2.6.7
  (the plugin targets `2.6.7`, other releases start and report untested status, and `tested` stays empty until stock
  binary verification).
  Real and managed modes select separate relays by default (ports 19988 and 19991, with separate data roots); managed
  never reuses an existing relay and verifies relay identity before sending a token or stopping it.
- **Run by:** a person's own OpenCode, from a release tag, and managed hosts that pin a release.

### Connection display

Hosts can load `./package.json` and `./presentation.v1.json` from the installed package without starting the plugin.
Use `./icon.svg`, `./icon-128.png` or `./icon-256.png` for the plugin. Supply your own product name, logo and theme through
[the presentation API](https://github.com/we-the-rebel-alliance/plugin-contract/blob/v0.8.3/docs/reference/presentation.md).
This plugin declares no separate account flow. Check service and local prerequisites before showing it as ready.

## Highlights

- The person's real profile, with no separate automation account.
- One pinned binary, checked against its release SHA-256 at startup and at every use.
- Fail-closed CDP deny-list and explicit tab grants in the pinned extension (`0.1.3`), blocking bulk cookie/storage extraction (`Network.getAllCookies`, `Storage.getCookies`, `Browser.*`, cross-origin `Target.*`) and redacting cookie/auth headers on network events.
- Tabs with an allowed-origin list and read-only input, per call.
- Managed mode with a pinned Chrome for Testing, checked the same way.
- Three access levels: `all`, `ask-changes` and `read-only`.
- The browse server's 26 plain tools are classified in the manifest and per call by `classifyMcpCall`, so each agent's
  rules ask or deny truthfully. Under `access: "all"` every non-denied tool is allowed by default and follows the
  person's own OpenCode rules; `ask-changes` asks before every mutating call with metadata `required: true`, the call
  input summary and no saved answer, and `read-only` denies mutating calls with no prompt. Uploads, deletions, human
  `handoff` and exports (`upload`, `tabs` close, `demonstrate`, `screenshot` with `path`, `screenshot_diff`, `network`,
  `recording` start or cancel, `eval` and non-list `webmcp` calls) are mutating. A download that a page starts after a
  click follows your rules for clicking. Unclassified tools are refused with `DIRECT_ROUTE_REFUSED`.
- No accounts, no sign-in, no OAuth and no credential held by the plugin. An account-free installation presents no
  provider connection step.
- Interactive actions can change pages under the person's rules; `ask-changes` asks before every mutating call and
  `read-only` denies them, while an explicit OpenCode rule with effect `ask` or `deny` always applies.
- Clicking, typing, opening pages and `handoff` (`click`, `fill`, `type`, `press`, `select`, `hover`, `drag`, `scroll`,
  `dialog`, `emulate`, `navigate`, `tabs` new with `url`, and `handoff`) follow the access level and your OpenCode
  permission rules.

## 30-second start

```sh
opencode plugin add github:we-the-rebel-alliance/browse-plugin#v0.0.15
opencode
```

This release targets OpenCode `2.6.7`; other releases start and report untested status, and it presents no provider sign-in. Node is not needed: the plugin uses Node on `PATH` when available, and otherwise starts its MCP wrapper with OpenCode's own runtime. On first use, `/browse-status` names the one next step. `/browse-doctor` says whether the extension is paired; run
`browse pair`, enter the code on the extension's options page, then ask the agent to read a page with `snapshot` or
hand off a person-only step. The binary is downloaded and verified on first use at `access: "all"`, or with
`/browse-install` at any level (about 5 to 7 MB).
Managed mode's Chrome for Testing is downloaded with `/browse-install-browser` (about 195 to 210 MB).

## Documentation

- **Getting started:** [installation](https://we-the-rebel-alliance.github.io/browse-plugin/getting-started/installation/)
  and [quick start](https://we-the-rebel-alliance.github.io/browse-plugin/getting-started/quick-start/).
- **Guides:** [the person's browser](https://we-the-rebel-alliance.github.io/browse-plugin/guides/real-browser/),
  [managed browser](https://we-the-rebel-alliance.github.io/browse-plugin/guides/managed-browser/),
  [access and tabs](https://we-the-rebel-alliance.github.io/browse-plugin/reference/access/),
  [captures and recording](https://we-the-rebel-alliance.github.io/browse-plugin/guides/recording/) and
  [troubleshooting](https://we-the-rebel-alliance.github.io/browse-plugin/guides/troubleshooting/).
- **Reference:** [contract](https://we-the-rebel-alliance.github.io/browse-plugin/reference/contract/),
  [capabilities](https://we-the-rebel-alliance.github.io/browse-plugin/capabilities/),
  [configuration](https://we-the-rebel-alliance.github.io/browse-plugin/configuration/),
  [errors](https://we-the-rebel-alliance.github.io/browse-plugin/reference/errors/),
  [access](https://we-the-rebel-alliance.github.io/browse-plugin/reference/access/),
  [commands](https://we-the-rebel-alliance.github.io/browse-plugin/reference/commands/),
  [security](https://we-the-rebel-alliance.github.io/browse-plugin/reference/security/),
  [accounts](https://we-the-rebel-alliance.github.io/browse-plugin/accounts/) and
  [automations](https://we-the-rebel-alliance.github.io/browse-plugin/automations/).
- **Development:** [architecture](https://we-the-rebel-alliance.github.io/browse-plugin/development/architecture/),
  [testing](https://we-the-rebel-alliance.github.io/browse-plugin/development/testing/),
  [CI](https://we-the-rebel-alliance.github.io/browse-plugin/development/ci/) and
  [release](https://we-the-rebel-alliance.github.io/browse-plugin/development/release/).

## Capabilities

The plugin's contract surface, generated from `package.json`.

<!-- generated:capabilities -->
### Methods

| Method | Class | Accounts | Operations |
|---|---|---|---|
| `status` | read | none | none |
| `report` | read | none | none |
| `mcp:status` | read | none | none |
| `mcp:tabs` | read | none | none |
| `mcp:handoff` | write | none | none |
| `mcp:demonstrate` | export | none | none |
| `mcp:settings` | write | none | none |
| `mcp:navigate` | write | none | none |
| `mcp:snapshot` | read | none | none |
| `mcp:click` | write | none | none |
| `mcp:fill` | write | none | none |
| `mcp:type` | write | none | none |
| `mcp:press` | write | none | none |
| `mcp:select` | write | none | none |
| `mcp:hover` | write | none | none |
| `mcp:drag` | write | none | none |
| `mcp:scroll` | write | none | none |
| `mcp:eval` | admin | none | none |
| `mcp:wait_for` | read | none | none |
| `mcp:dialog` | write | none | none |
| `mcp:upload` | write | none | none |
| `mcp:emulate` | write | none | none |
| `mcp:webmcp` | write | none | none |
| `mcp:screenshot` | read | none | none |
| `mcp:screenshot_diff` | export | none | none |
| `mcp:network` | export | none | none |
| `mcp:console` | read | none | none |
| `mcp:recording` | read | none | none |

### Sources

| Source | Kind | Reads or output | Method | Category | Private | Operations | Cost |
|---|---|---|---|---|---|---|---|

### Actions

None.

### Bus events

None.
<!-- /generated:capabilities -->

## Errors

The contract's codes, generated from the contract, then Browse's own codes.

<!-- generated:errors -->
| Code | Meaning |
|---|---|
| `NEEDS_SIGN_IN` | the account is not signed in |
| `SCOPE_MISSING` | the call needs a scope the person has not confirmed |
| `ACCOUNT_REQUIRED` | the plugin serves several accounts and the call names none |
| `ACCOUNT_UNKNOWN` | the call names an alias the plugin does not serve |
| `ACCOUNT_MISMATCH` | the item belongs to another account |
| `CURSOR_INVALID` | the cursor is malformed, or belongs to another source, account or scope |
| `CURSOR_EXPIRED` | the provider no longer keeps the history the cursor names |
| `RATE_LIMITED` | the provider asked the plugin to slow down |
| `BUDGET_EXCEEDED` | the read would cost more than the person allows |
| `SOURCE_DISABLED` | the person turned this source or action off |
| `TOO_LARGE` | the answer is larger than the source's maxBytes |
| `INPUT_INVALID` | the input does not match the method's schema |
| `SOURCE_UNKNOWN` | the plugin declares no such source |
| `NOT_FOUND` | the requested item does not exist |
| `SCHEMA_VIOLATION` | an answer does not keep the contract's shape |
| `PERMISSION_DENIED` | the person's grant does not cover the call, or the person declined the change |
| `PLAN_INVALID` | the plan is missing, or belongs to another method |
| `PLAN_USED` | the plan is already in flight or failed after starting |
| `GRANT_INVALID` | the action grant did not verify, or was already spent |
| `HOST_UNTESTED` | OpenCode is outside the plugin's tested range |
| `OPTIONS_INVALID` | the plugin's options do not match their schema |
| `UNAVAILABLE` | the provider could not be reached |
<!-- /generated:errors -->

### Browse's own codes

| Code | Meaning |
|---|---|
| `SERVER_NOT_REGISTERED` | the `browse` MCP server could not be registered; restart OpenCode |
| `SERVER_LEGACY` | an older `opencode-browser` server is still configured; remove that entry and restart |
| `BINARY_MISSING` | the pinned binary is not installed; run `/browse-install` |
| `BINARY_UNVERIFIED` | the binary does not match its pinned SHA-256 or its file mode; reinstall it |
| `UNSUPPORTED_PLATFORM` | this platform has no pinned binary; set `path` to your own |
| `RELAY_FAILED` | the browse relay reported an error; run `/browse-doctor` |
| `RELAY_NOT_OURS` | the relay on the port belongs to another installation, so it is left alone |
| `RELAY_STOP_FAILED` | the relay could not be stopped; see `/browse-doctor` |
| `STATUS_UNAVAILABLE` | the status report could not be read; restart OpenCode |
| `NOT_INSTALLED` | there is no pinned binary to identify the relay; reinstall the plugin |
| `CHROMIUM_MISSING` | managed mode's Chrome for Testing is not installed; run `/browse-install-browser` |
| `CHROMIUM_INVALID` | the Chrome for Testing download is not the pinned file; reinstall it |
| `CHROMIUM_BRANDED` | the named Chromium is a branded build managed mode does not run; set `chromiumPath` to a Chromium build |
| `CHROMIUM_UNSUPPORTED` | this platform has no pinned Chrome for Testing; set `chromiumPath` |
| `CHROMIUM_DOWNLOAD_FAILED` | the Chrome for Testing download failed; try again |
| `CHROMIUM_EXTRACT_FAILED` | the Chrome for Testing archive could not be extracted; try again |
| `CHROMIUM_UNVERIFIED` | the Chrome for Testing download does not match its pin; reinstall it |
| `CHROMIUM_INSTALL_FAILED` | managed mode's browser could not be installed; run `/browse-doctor` |
| `EXTENSION_UNVERIFIED` | the managed extension copy does not match its pin; reinstall the plugin |
| `DEVICE_TOOL_REFUSED` | a browser tool is outside the 13-tool safe remote allowlist in device mode and cannot run on a remote browser, or an allowed tool was asked to save a file on the person's computer (`screenshot` with `path`) |
| `DIRECT_ROUTE_REFUSED` | an unclassified browser tool was refused before any lease or browser call |
| `CAPTURE_REFUSED` | a capture tool (`screenshot`, `screenshot_diff`, starting a `recording`, or `pdf`) was refused because a hand-off is in flight or ended without an answer, the page was seen to hold password, one-time-code or payment fields, or screen state could not be verified; or a hand-off was refused because a person holds a screen, a sensitive hand-off is active, screen state could not be verified, or a recording is still running |
| `SCREEN_UNAVAILABLE` | the host's `/v1/screens` coordinator did not answer, answered a screen state this plugin cannot read, or refused the request; a hand-off wait or lease release failed after an action may have run, so the outcome or cleanup is uncertain and the agent must not retry automatically; check that the coordinator is running and `screenUrl` (or `METAL_SCREEN_URL`) points at it |
| `CONTROL_HELD_BY_PERSON` | a person holds the screen's control lease, so the agent did not take control, or a wait ended while they still held it; wait for them to hand back, or call `handoff` |
| `SENSITIVE_HANDOFF_ACTIVE` | a sensitive hand-off is open on the screen, so the agent did not take control; wait for the person to finish the sensitive step |

## Development

Node 24, and Bun for the host suites: 1.4.4 or newer. CI uses the runner's own Bun, 1.4.5 or newer.

```sh
npm ci --ignore-scripts
npm run check
npm run test:host
```

`npm run check` runs the lint, fetches and verifies the pinned binary, then runs the typecheck, the bundle, the unit
suite on Vitest, the pack, skills and parity host tests, `plugin-kit check` and the docs check. `npm run test:host` puts
the plugin in an OpenCode 2.6.7 host and is slower; untested host releases start and report untested status. `npm run
bundle` writes the committed `dist/`, so commit it with
a source change.

Build the documentation site the way CI does:

```sh
python3 -m venv .venv
.venv/bin/pip install -r docs/requirements.txt
.venv/bin/mkdocs build --strict
```

See [CONTRIBUTING.md](CONTRIBUTING.md).

## Release

An annotated tag `v<version>` on a green commit of `master` starts `release.yml`. The organisation's
reusable release workflow creates the Release from the committed `dist/` with the package tarball, the conformance
report, the four `browse-<platform>.gz` files, `LICENSE.browse` and a tag-time `native.json`, all named by one
bare-name `SHA256SUMS`, on [GitHub Releases](https://github.com/we-the-rebel-alliance/browse-plugin/releases). The
steps are in [release](https://we-the-rebel-alliance.github.io/browse-plugin/development/release/).

## Licence

MIT. See [LICENSE](LICENSE).
