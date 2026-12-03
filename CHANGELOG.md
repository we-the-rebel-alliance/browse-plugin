# Changelog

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
