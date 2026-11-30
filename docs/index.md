# Browse

Browse gives an OpenCode agent the person's own Chromium browser through the browse extension: their tabs, logins and
2FA. The plugin pins the `browse` MCP server, verifies its binary, and can run a separate Chromium with its own profile
when the person wants isolation. It is an unofficial plugin and is not affiliated with OpenCode or with the browse
product's vendor.

Use Browse when a task needs the browser the person is already signed in to, when a separate managed Chromium is
safer, or when an agent should stay inside one session and one set of origins.

## Start here

- [Contract](reference/contract.md) says what Browse is for, what it publishes and consumes, and who runs it.
- [Installation](getting-started/installation.md) installs the plugin and the pinned binary.
- [Quick start](getting-started/quick-start.md) pairs the extension and opens the first page.
- [The person's browser](guides/real-browser.md) explains real mode and the hand-back.
- [Configuration](configuration.md) lists every option and its default.
- [Troubleshooting](guides/troubleshooting.md) starts with `/browse-status` and `/browse-doctor`.

## Requirements

- OpenCode `>=2.4.1 <2.5.0`, tested on `2.4.1`.
- macOS arm64 or x64, or Linux x64 or arm64, for the pinned binary.
- The browse extension, paired once, for real mode. Managed mode pairs its own copy.

## What it is not

Browse is not a page fetcher and not a second account. It drives the browser the person already uses, or a separate
Chromium that starts signed out. The plugin holds no credential and makes no write of its own: the browse server owns
its tools and its sessions.
