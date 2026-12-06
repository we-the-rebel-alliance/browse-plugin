# Changelog

## Unreleased

### Added

- Phase 2 computer screen control and sensitive-field guardrails (`src/provider/computer.ts`): when the host declares
  `globalThis[Symbol.for("metal.capabilities")]?.computer === true`, local browser tools read control state, wait on
  `await-control` while a person holds the screen, route `handoff` through the host's core plugin `computer` bridge,
  and fail closed with `CAPTURE_REFUSED` on capture tools (`screenshot`, `screenshot_diff`, starting a `recording`, and
  `pdf`) while a hand-off is in flight, after one that ended without an answer, when the tab's last `snapshot` showed
  password, one-time-code or payment fields, or when screen state cannot be verified. Outside a host declaring
  `computer`, the control bridge is a graceful no-op.
- A hand-off the host answers is held to the access rules: the plugin asserts `browse_handoff` before it files the
  hand-off, so `read-only` denies it and `ask-changes` asks, as for the server's own tool.
- Every hand-off pauses capture unless the call passes the boolean `sensitive: false` and its words do not read like a
  login, a code or a payment. A recording's `stop`, `cancel` and `status` are never refused, and a hand-off is refused
  while a recording is still running, so a recording never spans the person's step.
- Every request to the host's core plugin is filed once, under `host.core` and under no other id, and needs the
  engine's seal: with none published nothing is asked, and only an answer the seal vouches for is read.
- The `computer` requests speak the host's core plugin's own wire: a hand-off sends `sessionId` and ends in `completed`,
  `declined` or `cancelled`, a wait names the screen alone, and the holder is read from `control.holder`. Any other
  outcome or holder is refused with `COMPUTER_UNAVAILABLE`.
- Field detection reads the snapshot's role and name, which carry no `type` or `autocomplete`: it recognises English
  labels only, and only on a tab that was read with `snapshot`. `docs/development/architecture.md` states the limit.
- Phase 4 device transport hardening: `browser` option now accepts `"device"` alongside `"real"` and `"managed"`;
  `device` mode defaults safely to `access: "ask-changes"` when `access` is omitted, enforces the 13-tool safe remote
  allowlist (`navigate`, `snapshot`, `click`, `fill`, `type`, `press`, `select`, `hover`, `scroll`, `wait_for`,
  `screenshot`, `tabs`, `handoff`), refuses `execute`, `eval`, `upload`, `network`, `settings`, `webmcp`, `recording`,
  `pdf`, `emulate` and `demonstrate` remotely with `DEVICE_TOOL_REFUSED`, refuses a `screenshot` that names a `path`
  (the file would be saved on the person's computer), supports the `"done"` answer kind, and applies Phase 2
  sensitive-field capture guardrails (`CAPTURE_REFUSED`).
- `DEVICE_TOOL_REFUSED`, `CAPTURE_REFUSED` and `COMPUTER_UNAVAILABLE` error codes.
- A device transport. When the host declares that a desktop app lends the person's Chrome
  (`globalThis[Symbol.for("metal.capabilities")]?.chrome === true`), each browser tool call is sent to the host as one
  `device.chrome` request, whose body is the tool and its input and nothing else. The host answers
  `{ state: "answered", answer }` with the device's own answer: its text, picture or network capture becomes the tool's
  result, and its refusal (`refused`, `approval`, `not_found`, `exists`, `too_large`, `stopped`, `failed`) becomes the
  tool's error in the device's own words. A call the host ends without one (`offline`, `timeout`, `slow_down`,
  `cancelled`, `refused`) is `DEVICE_UNAVAILABLE` with the host's own words. The tools keep the browse server's names,
  descriptions and input schemas; the server's `status` is left out because the plugin's own `status` method already
  takes `browse_status`.
- With the declaration, the local relay, the pinned binary and the managed "Separate browser" are not started or
  offered, and the plugin's own per-task gate is off: the desktop holds the allowance. `/browse-doctor`,
  `/browse-install`, `/browse-install-browser` and `/browse-stop-relay` are not offered, and status and report say the
  plugin is in device mode. Without the declaration nothing changes.
- `DEVICE_UNAVAILABLE`, raised when a call does not reach the desktop, its answer does not arrive or cannot be read, or
  the host published no engine seal to check it against.

### Changed

- The pinned browse binary and managed extension move from 0.1.5 to 0.3.1 (`manifest/browse.json`, `manifest/extension.json`,
  `manifest/native.json`, `managed-extension/`, `test/fixtures/live-tools.json` and `src/provider/device-tools.json`),
  bringing guarded handoff input (#477), deferred debugger recovery during handoff (#493), Firefox and Zen beta support,
  the PDF Labs toggle (off by default) and the skill-loading fix (#501). The 26 plain tools and their manifest classes
  are unchanged (`npm run drift` matches).
- The pinned browse binary moves from 0.0.15 to 0.1.5, the relay a desktop app runs beside the person's browser: its
  tarball and its executable are recorded per target by size and SHA-256 in `manifest/browse.json`, and its four release
  files are built from that pin. The tarballs are about 3 MB each now, so a first-use download is about 5 to 7 MB rather than 115 to 135 MB.
- `capabilities.methods` classifies browse 0.1.5's plain tools, the surface an OpenCode agent composes: 26 of them,
  from `status` and `snapshot` to `eval` (admin), `tabs` (delete) and the four captures (export). The manifest's tool
  names equal the pinned release's, which `npm run drift` compares against `test/fixtures/live-tools.json` captured
  from the binary with `OPENCODE_BROWSER_TOOLS=plain`.
- The MCP entry pins `OPENCODE_BROWSER_TOOLS=plain`, so the tools OpenCode lists are the ones the manifest classifies.
  It no longer sets `OPENCODE_BROWSER_MCP_DIRECT`, which 0.1.5 removed; `OPENCODE_BROWSER_AUTO_UPDATE=off` stays.
- The managed extension moves to 0.1.5 with the CLI, and its unpacked key is unchanged, so the relay still accepts it.
- The README, the documentation site and both skills describe 0.1.5's tools: tab ids instead of sessions, `navigate`
  and `snapshot` in place of `execute`, and `recording`, `network`, `console` and the screenshots for captures.

### Removed

- The `scope` option and `src/scope.ts`. 0.1.5 has no sessions to pin; a tab carries its own `allowedOrigins`,
  `readOnly` and `group` options on the call that opens it, so the manifest's `access` level is the whole rule.
- The vendor `browse doctor` call in `/browse-doctor`, the `browse session` calls, and the codes they could raise
  (`DOCTOR_FAILED`, `SCOPE_LOST`, `SCOPE_UNREACHABLE`). `/browse-doctor` reads `browse status --json` and the relay's
  `/version` and prints the one next step; 0.1.5 removed `browse doctor`.
- The caller-isolation probe. 0.1.5 addresses tabs, not sessions, so the probe has nothing left to measure.

## 0.0.6 (2026-12-02)

- CI, the docs build and the Release call the organisation's reusable workflows, pinned to the reviewed commit, so
  the repository carries one reviewed set of actions. The required `ci` check is a job of its own, and a `suite` job
  runs the pack, skills and parity suites with Bun and the pinned binary.
- The unit suite runs on Node through Vitest and `npm run lint` runs Biome, so the reusable CI's code gate needs
  neither Bun nor the pinned binary.
- The `plugin-contract` dependency resolves over HTTPS, so a fresh `npm ci` needs no SSH key.
- The repository no longer copies the organisation's issue forms, pull request template or security policy; GitHub
  serves them from `we-the-rebel-alliance/.github`.
- The documentation site builds with `strict: true`, and the package description and the MkDocs repository name follow
  the repository style.

## 0.0.2 (2026-12-01)

- The plugin runs on plugin-contract 0.1.1, whose event envelope records the status read.
- The dependency tree is past GHSA-ghv9-86vm-4v8m: `overrides` takes `cross-spawn` to ^7.1.2, and every path to it is a
  development dependency, so the plugin's own code is unchanged.

## 0.0.1 (2026-11-30)

- The README states the contract: what browse is for and not for, what its releases publish and consume, and who runs
  it. The documentation carries the same contract in full.
- The README and the documentation site follow the repository style, with getting-started, guide and reference pages.

## 0.0.0 (2026-11-25)

The first release on plugin-contract v0.

- A `capabilities` manifest: plugin identity and vendor, the host range `>=2.4.1 <2.5.0` with `2.4.1` tested, the
  options schema, and a `methods` table of 20 entries — `status`, `report`, and the browse server's 18 pass-through
  tools as `mcp:<tool>`, each with its class and `accounts: "none"`.
- The pinned `browse` MCP server: its binary is resolved from the committed release manifest `manifest/native.json`,
  checked against its SHA-256 at startup and at every use, and served through the verifying wrapper `bin/mcp.mjs`. The
  binary's first-use download runs at `access: "all"`; `/browse-install` downloads it at any level.
- `status` through the contract's `statusAnswer` (`NO_ACCOUNTS`), and `report`, the diagnostic answer the status dialog
  and `/browse-status` read: binary, relay, extension, scope, managed browser, recording readiness and the next step.
- One `register` call for the agent tool, Code Mode and the RPC id `browse`; access rules generated from `methods` and
  the `access` option by the contract's `access` module, with `scope` narrowing them to a pinned session.
- Managed mode: a separate Chromium (pinned Chrome for Testing) with its own profile, the extension loaded unpacked and
  paired through browse's own protocol, started and stopped with the plugin.
- Five commands (`/browse-status`, `/browse-doctor`, `/browse-install`, `/browse-install-browser`,
  `/browse-stop-relay`), two skills (`browse`, `browse-capture`, read from their YAML frontmatter, so a folded or
  literal description registers its text), a status dialog, and freshly written docs.
- Tests: unit, the plugin's own suite against the real `@opencode/sdk` 2.4.1 host, managed mode against the real
  Chrome for Testing, the packed tarball, and the contract's conformance kit (T0 and T1).

### Removed since v0.0.5

- **The `browse.tools` RPC.** Contract v0's `register` does not proxy a vendor MCP server's tools over RPC. The 18
  pass-through tools remain agent tools and Code Mode entries, and the plugin's own `status` and `report` are on the
  `browse` RPC. The old RPC's `describe` method goes with it.
- **The old data and cache folders `opencode-browse`** are not migrated to `browse-plugin`. v0.0.0 is greenfield; a first
  run recreates them, so a managed profile made by v0.0.5 is not carried over.
- **The server's own `status` tool is not separately callable.** OpenCode 2.4.1 gives it and the plugin's required
  `status` the same effective name (`browse_status`), so the plugin's `status` owns that name; the server's relay,
  extension and connected-browser detail is in `report`.
- **The old detailed status RPC response** is split into the contract's `status` (the short answer) and the plugin's
  `report` (the binary, relay, extension, scope, managed browser, recording and next step).
- **`NOTICE` carries every package inlined into `dist/`** — `@we-the-rebel-alliance/plugin-contract` 0.0.0, `yaml`
  2.9.1 and `zod` 4.6.7 — with each package's licence text verbatim.
