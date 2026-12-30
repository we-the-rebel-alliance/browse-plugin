# Changelog

## [0.0.15] - 2026-12-30

- Reorders the README to the canonical ten-section layout: `Capabilities` and `Errors` replace the `Reference` wrapper, with the generated capabilities and errors blocks and Browse's own codes under `Errors`.
- Confirms the README, docs and both skills describe the allow-by-default permission behaviour under `options.access: "all"`: `ask-changes` asks before every mutating call, `read-only` denies mutating calls, explicit user rules always apply, and the upload, deletion and hand-off safety rules remain accurate.
- Pins install examples and release metadata to `v0.0.15`, updates the conformance fixture version, and rebuilds `dist/index.js` and `dist/tui.js`.

## [0.0.14] - 2026-12-30

- **Contract:** moves `@we-the-rebel-alliance/plugin-contract` to `plugin-contract` v0.8.3, commit
  `cccf84a31421717b335bde9f7d06bf86e5a863ec`, over `git+https://`, and rebuilds `dist/index.js`, `dist/tui.js` and
  `NOTICE`.
- **Allow-by-default permissions:** under the default `options.access: "all"`, every non-denied method and pass-through
  browser tool is allowed by default with no forced prompt and follows the person's OpenCode permission rules; explicit
  `ask` or `deny` rules, `options.access: "ask-changes"` (asks before every mutating call with required metadata and no
  saved answer), `options.access: "read-only"` (denies mutating calls with no prompt), and manifest `effect: "deny"`
  remain enforced. Removed the forced `effect: "ask"` declarations and the stale "asks every time" text; the manifest
  access option, tool descriptions, skills and docs now describe the contract's policy truthfully.
- **Sources and actions audit:** confirmed Browse is a local-machine, account-free browser MCP pass-through plugin with
  no cursor-based feed or plugin-owned preview/commit handlers. Its 26 `mcp:*` tools stay server-owned MCP declarations
  and `sources` and `actions` remain empty; no fake source or action is declared.
- **Release and workflow pins:** prepares plain version `0.0.14` and tag `v0.0.14`; updates `reusable-plugin-ci.yml`
  to `b05dc2ef3d171ecce412b4bae157f82f879744ac`, keeps `reusable-plugin-release.yml` at
  `676c58ee37ae4d3661ffca68150f37bfe84adabc`, and updates release metadata and docs to `v0.0.14`.

## 0.0.0-beta.3 (2026-12-28)

- **Contract:** moves to `plugin-contract` v0.0.0-beta.6, commit `c8fbd1b6d9af4bdb8459ef82f6979051c16aed23`.
- Rebuild `dist/` and refresh release metadata, docs, `NOTICE`, `fixtures/conformance.json` and version assertions for `0.0.0-beta.3`.

## 0.0.0-beta.2 (2026-12-27)

- **Contract:** moves to `plugin-contract` v0.0.0-beta.3, commit `adf52f959f68bab604d8a28c457f7d60a1517986`.
- Ship the neutral `Browse Extension` build from `we-the-rebel-alliance/browser-extension` `v0.1.3` (`browse-browser-unpacked-0.1.3.tar.gz`, commit `068f74231715dab4cd44a5aa6913e34cac260071`) in `managed-extension/` and `manifest/extension.json`, keeping extension id `nlcijaokigjjfdofpodlpjfbkhhdkelm` and pointing links and setup text at this repository.
- Run the full `test:host` suite in CI.
- Update the reusable release workflow pin to `676c58ee37ae4d3661ffca68150f37bfe84adabc`.

## 0.0.0-beta.1 (2026-12-27)

- **Contract:** moves to `plugin-contract` v0.0.0-beta.2, commit `e6eb2d0715665d27fbe5f921171c5de224d2c3bd`.
- Fall back to OpenCode's built-in runtime (with `--config=/dev/null`, `--no-env-file`, and `BUN_BE_BUN=1` stripped before spawning `browse`) when Node is not on `PATH`; report `error` when neither runtime is available.
- `status` reports a failed MCP server with its reason and a connecting server as `the server is still connecting`.

## 0.0.0-beta (2026-12-27)

- **Contract:** moves to `plugin-contract` v0.0.0-beta.1, commit `db6f0b6c3d407022e0ec8527df9063589a33fc10`.
- **Beta baseline bump:** the beta host baseline moves from OpenCode `2.6.6` to exact stock OpenCode `2.6.7`, with
  `tested: []` still empty pending stock binary verification and `@opencode/client`, `@opencode/plugin` and
  `@opencode/sdk` pinned to exact `2.6.7`.
- **Contract pin:** the pin moves to `@we-the-rebel-alliance/plugin-contract` v0.0.0-beta, at commit `f69c3b5ae77c52546e5e6c0a2def611dfeb46ec0`, over `git+https://`. The lock records the same commit and the package
  version `0.0.0-beta`.
- **Prerelease pins:** the contract pin check accepts a tag that carries a prerelease suffix, so a contract tag such as
  `v0.0.0-beta` passes the assertion that every page carries the same tag and commit.
- **v2 beta declaration:** `capabilities.version` is 2, the plugin version is `0.0.0-beta`, the host is exactly
  OpenCode `2.6.6` with `tested: []` pending stock binary verification, and `@opencode/client`, `@opencode/plugin` and
  `@opencode/sdk` are pinned to exact `2.6.6`. The manifest declares no accounts, sources, actions or bus events, and
  presentation stays at v1.
- **Confirmation effects:** `mcp:eval`, `mcp:upload`, `mcp:demonstrate`, `mcp:screenshot_diff` and `mcp:network` carry
  `effect: "ask"` so they ask even at `access: "all"`; `mcp:tabs`, `mcp:screenshot`, `mcp:recording` and `mcp:webmcp`
  are classified per call by `classifyBrowseMcpCall`; `read-only` refuses mutating calls. Skills and docs state this
  and the account-free install, private-data capture refusal and hand-off rules truthfully.
- **Host option:** `allowUntestedHost` stays in the options schema as reserved, defaults to false, and is ignored: other
  OpenCode versions start and are reported as untested. Reports say the supported release and do not claim a tested version.
- **Docs and notices:** the README, `docs/reference/contract.md` and `NOTICE` name the contract tag, commit and package
  version; install examples target the `v0.0.0-beta` tag, and host and skill references move to 2.6.7.
- **The bundle:** `dist/index.js` and `dist/tui.js` carry the new contract and are rebuilt in this change.
- **Release readiness:** every manifest method description is a single line of at most 300 characters naming its purpose,
  inputs and the Computer, PDF and Web routing boundary; the namespace line is at most 400 characters; both skills name
  exact tools with crisp triggers and layer boundaries; generated docs, fixture metadata and `dist/` are refreshed, and
  the pairing claim marker uses a non-secret variable name so the forbidden-pattern check passes. No permission,
  consent, security, relay-liveness or error rule is weakened.
- **Review follow-up:** `defaultTarget` is now report-only metadata and reports the active mode target separately; real
  and managed modes select separate relay settings by default (ports 19988 and 19991, separate data roots), explicit
  options select another, and managed mode refuses an existing relay and verifies version, pid, instance id and command
  line before sending the relay token or stopping it. Docs state that the managed profile starts signed out but persists
  and can gain sign-ins. Reads, human `handoff` and interactive writes (including `tabs` new with `url`) follow the
  person's rules; uploads, deletions and the plugin's own exports (`upload`, `tabs` close, `demonstrate`, `screenshot`
  with `path`, `screenshot_diff`, `network`, `recording` start or cancel, `eval` and non-list `webmcp` calls showing
  tool name, arguments and page URL) ask fresh every time; click-triggered downloads follow the rules for clicking;
  unclassified tools are refused with `DIRECT_ROUTE_REFUSED` before any lease or browser call. Handoff
  results disclose target screen and outcome and an unanswered wait reports an uncertain outcome without automatic
  retry. Tests cover mid-call pre-emption, concurrent lease claims and release failures, relay ownership dismissal and
  target/outcome disclosure via offline in-memory doubles.

## 0.0.13 (2026-12-20)

- Export `presentation.v1.json` and the SVG and PNG icons for neutral and branded hosts.
- Pin `plugin-contract` v0.10.0, commit `2b82d278d07186852382fba26b51f974f3529466`.
- Check the connection metadata and exported artwork in the packed plugin.

## 0.0.12 (2026-12-19)

- **OpenCode 2.6.4 and contract pin (`v0.9.0`):** upgrades `@opencode/plugin` and `@opencode/sdk` to `2.6.4`, sets `host.opencode` to `>=2.5.1 <2.7.0` (`tested: ["2.6.4", "2.5.1"]`), and pins `@we-the-rebel-alliance/plugin-contract` (`plugin-contract` v0.9.0) at commit `d4a0d0db5b48e06d883555ab9fb39ba94e6c692a` over `git+https://`.
- **Metal screen bridge discovery (`src/provider/screens.ts`):** falls back to `globalThis[Symbol.for("opencode.plugin.screen")]` (`baseUrl` and sealed `fetch`) when `options.screenUrl` and `METAL_SCREEN_URL` are unset.

## 0.0.11 (2026-12-17)

Reconciles `/v1/screens` screen discovery and cross-screen safety locks with `computer-plugin`, updates agent tool-routing guidance across the three browser and desktop layers, and moves the contract pin to `plugin-contract` v0.8.0.

- **Contract pin (`package.json`, `package-lock.json`, `NOTICE`, `docs/reference/contract.md`, `README.md`):** updates `@we-the-rebel-alliance/plugin-contract` to `plugin-contract` v0.8.0 at commit `97fdf34a7deb0aebacf364b94174312a9ed41eff` over `git+https://` and rebuilds `dist/index.js` and `dist/tui.js`.
- **Distinct browser `screenId` resolution (`src/provider/screens.ts`, `src/provider/index.ts`, `src/options.ts`):** `screenConfigOf` honours `options.screenId` > `METAL_BROWSER_SCREEN_ID` (`explicitScreenId: true`) > fallback `METAL_SCREEN_ID ?? "default"` (`explicitScreenId: false`). `ScreenClient.list(signal)` queries `GET /v1/screens` (returning `undefined` on `404`/`405`/`501`, throwing `SCREEN_UNAVAILABLE` on network failure or malformed payloads), and `ScreenClient.resolveScreenId(signal)` picks an available `kind: "cdp"` screen (`id: "cdp"`, then `id: "browser"`, then first available `kind: "cdp"`) with a 15-second TTL and clean fallback.
- **Cross-screen locks with zero peer-agent contention (`src/provider/computer.ts`):** `guardToolCall` inspects both the target screen and peer screens from `GET /v1/screens`. Any screen with `holder: "person"` or an active sensitive hand-off fails captures closed (`CAPTURE_REFUSED`) and blocks or waits before writes, while a peer screen held by `holder: "agent"` (such as `computer-plugin` holding `default`) causes zero contention on `cdp`.
- **Three-layer agent skill and docs (`skills/browse/SKILL.md`, `README.md`, `docs/guides/real-browser.md`, `docs/configuration.md`, `docs/development/architecture.md`):** clearly separates the host app's in-app browser pane (`app_pane_get`, `app_pane_set`, `app_browser_tabs`), live browser automation (`browse_snapshot`, `browse_handoff` and the `"browse"` `client-mcp` 13-tool allowlist), and OS desktop automation (the Computer plugin's desktop tools).

## 0.0.10 (2026-12-14)

Fixes Metal `/v1/screens` 409 conflict code parsing, aligns the default screen id to `default`, and updates coordinator examples to port `8787`.

- **Conflict subtype parsing (`src/provider/screens.ts`):** reads `details.code` (`error.details.code`, then `body.details.code`) before falling back to `error.code` or `body.code` when parsing `/v1/screens` HTTP errors. Metal `0.1.0` flat `409` conflict payloads (`{"code":"conflict","details":{"code":"sensitive_handoff_active"}}` and `control_held_by_person`) now fail closed with `SENSITIVE_HANDOFF_ACTIVE` or `CONTROL_HELD_BY_PERSON` instead of `SCREEN_UNAVAILABLE`, and `release()` ignores flat `409` `control_held_by_person` responses cleanly.
- **Wire compatibility (`src/provider/screens.ts`):** `parseScreenSummary` accepts snake_case `handoff.session_id` alongside camelCase `handoff.sessionId`.
- **Default screen id and example URL (`src/provider/screens.ts`, `src/options.ts`, `package.json`, `docs/configuration.md`):** aligns `DEFAULT_SCREEN_ID` to `default` (matching `hosts/boxd/etc/metal/screens.json` and `computer-plugin`) and updates Metal coordinator example URLs to `http://127.0.0.1:8787`.
- **Regression tests (`test/unit/screens.test.ts`, `test/unit/computer.test.ts`, `test/host/screens.test.ts`, `test/unit/options.test.ts`):** covers flat and nested `409` conflict payloads, graceful `release()` handling, snake_case `session_id` summaries, and `/v1/screens/default` routing.
- The package moves to `0.0.10`.

## 0.0.9 (2026-12-14)

Decision `0062` (Gate A7) security hardening: fail-closed CDP deny-list via `browser-extension` `v0.1.1`, wrapper environment hardening, and residual-risk documentation (`#72`).

- **Pinned `we-the-rebel-alliance/browser-extension` `v0.1.1` (`normal-browser-unpacked-0.1.1.tar.gz`, `extension.json`) into `managed-extension/` and `manifest/extension.json`:** enforces the fail-closed CDP deny-list (`CDP_METHOD_DENIED` on `Network.getAllCookies`, `Network.getCookies`, `Storage.getCookies`, `Page.getCookies`, cookie/storage mutations, `Fetch.*`, `Browser.*`, and disallowed `Target.*`), cross-origin child target isolation (`CDP_CROSS_ORIGIN_TARGET_DENIED`), `Cookie`/`Set-Cookie`/`Authorization`/`associatedCookies` redaction on `debugger.event`, strict explicit tab-grant enforcement (`TAB_NOT_GRANTED`, `TAB_RESTRICTED`), and an immediate visible `ON` badge upon attach.
- **Defence-in-depth environment hardening (`bin/mcp.mjs`, `src/provider/server.ts`, `src/provider/managed.ts`, `src/provider/binary.ts`):** strips `OPENCODE_BROWSER_ALLOW_ALL_COOKIES`, `OPENCODE_BROWSER_ALLOW_ALL_STORAGE`, and `OPENCODE_BROWSER_ALLOW_FILE_URLS` from adopted server configs and every `browse` subprocess environment before spawning.
- **Shipped bundle security tests (`test/unit/cdp-security.test.ts`, `test/unit/wrapper.test.ts`, `test/unit/server.test.ts`):** exercises the real `managed-extension/background.js` bundle end-to-end against stubbed Chrome/WebSocket APIs to prove fail-closed CDP denial, tab-grant isolation, cross-origin child target detachment, network event redaction, and wrapper env stripping.
- **Security boundary and residual risk docs (`skills/browse/SKILL.md`, `docs/reference/security.md`):** documents the CDP deny-list, explicit tab grants, and honest residual risk inside granted tabs (`browse_eval`, non-`HttpOnly` `document.cookie`, `localStorage`, and same-origin `fetch()`).
- The package moves to `0.0.9`.

## 0.0.8 (2026-12-14)

OpenCode `2.5.1`, `plugin-contract` v0.6.0, `browser-extension` v0.1.0, `browse-binaries` v0.4.0, `/v1/screens` coordination, and Decision 0058 alignment.

Decision 0054 (`principles` PR #221) and Decision 0058: browser and computer use split into neutral capability plugins, one live-screen and lease protocol, a brand-templated extension release, and `/api/experimental/client-mcp` remote device lending.

- The host target moves to OpenCode `2.5.1` (`@opencode/client`, `@opencode/plugin` and `@opencode/sdk` `2.5.1`) with `capabilities.plugin.host.opencode` set to `>=2.4.5 <2.6.0` and `tested` set to `["2.5.1"]`.
- The contract pin moves to `plugin-contract` v0.6.0, commit `b3af392c48abf670a85706b13230af0db119d63e`, over `git+https://`, with `telemetry: { version }` passed to `register(...)`.
- The pinned browse moves to `0.4.0` (`manifest/browse.json`, `PINNED_VERSION`), fetched from the verified `we-the-rebel-alliance/browse-binaries` `v0.4.0` release mirror (`browse-<target>-0.4.0.tgz`). The tool surface, the plain 26 tools, is unchanged; the fixture (`test/fixtures/live-tools.json`) and `device-tools.json` are captured from `0.4.0`.
- The managed extension adopts `we-the-rebel-alliance/browser-extension` `v0.1.0` (`normal-browser-unpacked-0.1.0.tar.gz` and `extension.json` in `managed-extension/` and `manifest/extension.json`). `src/provider/extension.ts` derives the unpacked extension ID dynamically from `managed-extension/manifest.json`'s `key` (`nlcijaokigjjfdofpodlpjfbkhhdkelm`) instead of hardcoding Anomaly's store ID, and managed mode passes `OPENCODE_BROWSER_EXTENSION_ORIGINS` so the `browse` `0.4.0` relay trusts it (`#66`).
- Legacy `host.core`, `metal.capabilities`, and `metal.engine-seal` RPC stubs are retired (`#68`); `src/provider/device.ts` keeps the 13-tool safe remote allowlist (`DEVICE_ALLOWED_TOOLS`, `deviceToolDefinitions`, `assertDeviceToolCall`) for OpenCode `2.5.1` `/api/experimental/client-mcp` remote browser lending.
- New brand-neutral, configurable options (`src/options.ts`, `package.json` capabilities): `storeId`, `extensionOrigins`, `dataHome`, `relayPort`, `humanInput`, `defaultTarget`, `screenUrl` and `screenId`. `serverEnvironment(options)` writes each as browse's own switch (`OPENCODE_BROWSER_STORE_ID`, `OPENCODE_BROWSER_EXTENSION_ORIGINS`, `OPENCODE_BROWSER_HOME`, `OPENCODE_BROWSER_PORT`), and always pins `OPENCODE_BROWSER_TOOLS=plain` and `OPENCODE_BROWSER_AUTO_UPDATE=off`.
- `OPENCODE_BROWSER_HUMAN_INPUT=0` is written unless `humanInput: true`: an agent that pretends to be a person is a stealth default this plugin refuses (rule 5.1). `relayPort()` reads the port the options set, and `OPENCODE_BROWSER_HOME` names browse's data root.
- `src/provider/computer.ts` is rebuilt on a clean `/v1/screens` HTTP client (`src/provider/screens.ts`): screen state, the agent's control lease, a person's pre-emption, the sensitive hand-off and its wait. It is activated by `screenUrl` or `METAL_SCREEN_URL`, sends `Authorization: Bearer <METAL_SCREEN_TOKEN>` when set and never logs it, and is a graceful no-op in standalone OpenCode.
- Fail-closed capture is preserved and widened: `CAPTURE_REFUSED` while a person holds the screen's lease, while a sensitive hand-off is open, while `/v1/screens` state cannot be read when a coordinator is configured, and on a page whose last snapshot held password, OTP or payment fields. `CONTROL_HELD_BY_PERSON`, `SENSITIVE_HANDOFF_ACTIVE`, and `SCREEN_UNAVAILABLE` report coordinator state cleanly.
- Applied Decision 0058 (`repo-check --fix`, `reusable-repository-check.yml@master`, concise `AGENTS.md`, canonical `LICENSE`).
- The package moves to `0.0.8`.

## 0.0.7 (2026-12-08)

The move to OpenCode 2.4.5 and plugin-contract v0.4.3.

- The tested OpenCode release moves to 2.4.5: `@opencode/client`, `@opencode/plugin` and `@opencode/sdk` are `2.4.5`,
  and the manifest's tested list is `["2.4.5"]`. The supported range stays `>=2.4.1 <2.5.0`, so a 2.4.5 host is tested
  and 2.4.2 to 2.4.4 stay in range but untested. The host, pack, skills and parity suites run on 2.4.5.
- The contract pin moves to `plugin-contract` v0.4.3, commit `a1c2ddc6f4337d061285081cb70a884ce8891f90`, over
  `git+https://`. `dist/`, `NOTICE`, `fixtures/conformance.json` and the generated docs are rebuilt from it.
- `ci.yml` and `release.yml` call the organisation's reusable workflows at the reviewed `.github` commit
  `9845d9676dc7424f09171cec82ebefa97e77b88a`, whose install smoke test runs OpenCode 2.4.5.
- `ci.yml`, `docs.yml` and `release.yml` set `NODE_EXTRA_CA_CERTS` to the runner's CA bundle, so their own Node steps,
  the pinned binary's download and the Pages actions trust the `boxd-public` proxy.
- The `suite` job no longer runs the Bun setup action, whose download the runner's proxy certificate breaks. It uses
  the runner's own Bun when that is 1.4.5 or newer, and installs 1.4.5 from `bun.sh` otherwise.
- The package moves to 0.0.7: `package.json`, `package-lock.json`, this changelog, `fixtures/conformance.json`, the
  `manifest/native.json` tag and asset URLs, and every `#v0.0.7` install pin in the README and the docs.

## 0.0.6 (2026-12-07)

The release every host can install: `SHA256SUMS` now names every asset the GitHub Release carries, so a metal host
accepts the release instead of refusing it.

- `attach` downloads the Release's own `SHA256SUMS`, `*.tgz` and `conformance.json` into `$RUNNER_TEMP/final-release`,
  proves the existing `SHA256SUMS` with `sha256sum -c`, copies every `$RUNNER_TEMP/native-files/*` file in by bare name,
  and regenerates `SHA256SUMS` with `LC_ALL=C` over every file in that folder except `SHA256SUMS` and `*.minisig`. It
  then runs `sha256sum -c SHA256SUMS` and a two-way `diff` (every asset is named, every name is an asset), and uploads
  the native files and the rewritten `SHA256SUMS` with `--clobber`.
- `test/unit/release-workflow.test.ts` holds the defect: it asserts the order of download, verify, copy, regenerate,
  verify and upload, and runs the same `LC_ALL=C` pipeline on a fixture shaped like the release, proving the bare-name
  sums cover the tarball, `conformance.json` and every native file and that a later extra file breaks the check.
- The package moves to 0.0.6: `package.json`, `package-lock.json`, this changelog, `fixtures/conformance.json`, the
  `manifest/native.json` tag and asset URLs, and every `#v0.0.6` install pin in the README and the docs.

## 0.0.0 (2026-12-06)

The first release of the v0.0.0 line: an agent drives the person's own Chromium browser through the browse extension,
their tabs, logins and 2FA, and hands logins and payments back to them.

- The plugin pins the browse MCP server binary (0.3.1), verifies it against its release SHA-256 at startup and at every
  use, and registers the server with OpenCode. A first-use download is about 5 to 7 MB, and `/browse-install` fetches it
  at any access level.
- The browse server's 26 plain tools are classified in the manifest (`capabilities.methods`), so each agent's rules ask
  or deny truthfully: reads (`status`, `snapshot`, `wait_for`, `console`), the input and navigation tools, the four
  captures (`export`), `tabs` (`delete`) and `eval` (`admin`). The manifest's tool names equal the pinned release's, and
  `npm run drift` compares them with the recorded `OPENCODE_BROWSER_TOOLS=plain` surface.
- Three access levels (`all`, `ask-changes`, `read-only`), one browser profile for the person's own signed-in browser,
  and no account, OAuth client or credential held by the plugin. The plugin reads and reports; the browse server writes.
- Managed mode runs a separate Chromium, Chrome for Testing 157.0.8103.38, downloaded with `/browse-install-browser`
  and checked the same way, with the pinned browse extension unpacked beside it.
- Captures: `screenshot`, `screenshot_diff`, `network`, `console` and `recording` (start, stop, cancel, status).
- A device transport: when the host declares a desktop that lends the person's Chrome, each allowed browser tool call
  goes out as one `device.chrome` request, the media tools are refused remotely with `DEVICE_TOOL_REFUSED`, and
  high-risk tools stay local.
- A computer bridge: when the host declares computer control, local browser tools read control state, wait while a
  person holds the screen, route `handoff` through the host's core plugin, and refuse capture (`CAPTURE_REFUSED`) while
  a hand-off is in flight or a sensitive field is on screen.
- A hand-off asserts `browse_handoff` before it is filed, so `read-only` denies it and `ask-changes` asks, as for the
  server's own tool.
- The status view (`/browse`, `/browse-status`) and the diagnostic report (`/browse-doctor`), the install and relay
  commands `/browse-install`, `/browse-install-browser` and `/browse-stop-relay`, and the two skills `browse` and
  `browse-capture`.
- The site sets code in OpenMono 1.001 and text in Inter 4.1, both self-hosted in `docs/fonts/` with their licences and
  SHA-256 pins, and the theme loads no font from another host.
- Releases use the organisation's reusable plugin release workflow, carry bare-filename `SHA256SUMS` that a person
  checks in the download folder, and are not published to npm.
- The contract pin moves to `plugin-contract` v0.4.1, commit `ae5b758c92cc6652d8738ce130b766026cfbbabd`, over
  `git+https://`. `package.json`, the lockfile and the contract pages name the tag and the commit, and `dist/` is rebuilt
  from it. The plugin declares no action, so the manifest is unchanged. This release validates an RPC method's output
  schema on OpenCode 2.4.1 with the same Standard Schema marker its input takes, no longer ships the sign-in page's
  default brand constant, and writes `none` rather than an em dash for an empty cell in generated tables.
