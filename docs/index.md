# Browse

Browse gives an OpenCode agent the person's own Chromium browser through the browse extension: their tabs, logins and
2FA. The plugin pins the `browse` MCP server, verifies its binary, and can run a separate Chromium with its own
persistent profile when the person wants separation. It is an unofficial plugin and is not affiliated with OpenCode or
with the browse product's vendor.

Under the default `access: "all"`, every non-denied browser tool is allowed by default and follows the person's
OpenCode permission rules; add an `ask` or `deny` rule, or set `access: "ask-changes"` or `read-only`, to narrow it.
`ask-changes` asks before every mutating call with no saved answer, and `read-only` denies them with no prompt. Uploads,
deletions, human `handoff` and exports are mutating. A download that a page starts after a click follows your rules for
clicking. Unclassified tools are refused with `DIRECT_ROUTE_REFUSED`. A managed profile starts signed out, but it
persists between runs and can gain sign-ins if the person signs in there.

## Start here

- [Contract](reference/contract.md) says what Browse is for, what it publishes and consumes, and who runs it.
- [Installation](getting-started/installation.md) installs the plugin and the pinned binary.
- [Quick start](getting-started/quick-start.md) pairs the extension and reads the first page or hands off.
- [The person's browser](guides/real-browser.md) explains real mode and the hand-back.
- [Configuration](configuration.md) lists every option and its default.
- [Troubleshooting](guides/troubleshooting.md) starts with `/browse-status` and `/browse-doctor`.

## Requirements

- OpenCode `2.6.7` (other releases start and report untested status; only a missing required host API is refused).
- macOS arm64 or x64, or Linux x64 or arm64, for the pinned binary.
- The browse extension, paired once, for real mode. Managed mode pairs its own copy.

## What it is not

Browse is not a page fetcher and not a second account. It drives the browser the person already uses, or a separate
Chromium whose own persistent profile starts signed out. Use Web search and fetch tools for pages that do not need that
signed-in browser, PDF tools for PDF documents, and the Computer plugin for native desktop apps outside Chromium. The
plugin holds no credential and does not proxy browser tools; the browse server owns its tools and tabs. Every
non-denied tool follows the access level and your OpenCode permission rules; a download that a page starts after a click
follows your rules for clicking.
