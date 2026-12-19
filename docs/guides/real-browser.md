# The person's browser

Real mode is the default. Browse drives the browser the person already uses, through the browse extension: their tabs,
their logins and their extensions. The person can watch or take over at any time.

## Choosing the right layer

On a workspace that exposes an in-app preview pane, a live browser plugin, and OS desktop control, pick the narrowest
layer for the task:

1. **Host app in-app pane (`app_pane_get`, `app_pane_set`, `app_browser_tabs`):** shows, focuses, or resizes Artifacts
   and live preview tabs side by side inside the host app's workspace. It is not for external web DOM automation.
2. **Live browser automation (`browse` / `browse_*` tools):** structured DOM and Playwright-style automation in live
   Chromium, either in `managed` mode (an isolated, signed-out Chromium on the host), `real` mode (the person's browser
   through the paired extension), or `device` mode (the person's real Chrome lent by the desktop app over OpenCode
   `client-mcp` under server name `"browse"`, enforcing the 13-tool safe remote allowlist).
3. **OS desktop automation (`computer` / `computer_*` tools):** OS-level X11 (`:100`), macOS, or Windows pixel and
   keyboard/mouse automation when the task sits outside the browser DOM (native apps, OS dialogues, canvas workflows).

## Pair once

The extension pairs with the pinned binary over the local relay. Run `browse pair` in a terminal, then enter the code on
the extension's options page. `/browse-doctor`'s next step says whether the extension is connected.

An extension that is out of date says so in `status`.

## Hand back the private steps

The agent stops when a step needs the person: a login, a 2FA code, a payment or a confirmation. The person finishes it
in the browser they already have open, then the agent continues.

## When the extension is not connected

Ask the agent to open a page. The first call starts the relay. If the extension is still not connected, run
`/browse-doctor` again and pair it with `browse pair`.

## When a desktop app lends the browser

On a host that runs the agent away from the person's computer, a desktop app on that computer can lend its Chrome over
OpenCode 2.6.4's `/api/experimental/client-mcp` (`name: "browse"`). Set `"browser": "device"` in this plugin's options:
no local relay runs beside the engine, nothing is downloaded there, `access` defaults safely to `ask-changes`, only the
13-tool safe remote allowlist (`navigate`, `snapshot`, `click`, `fill`, `type`, `press`, `select`, `hover`, `scroll`,
`wait_for`, `screenshot`, `tabs`, `handoff`) is permitted remotely, and the local commands (`/browse-doctor`,
`/browse-install`, `/browse-install-browser`, `/browse-stop-relay`) are not offered: there is nothing local to install,
diagnose or stop. High-risk tools (`execute`, `eval`, `upload`, `network`, `settings`, `webmcp`, `recording`, `pdf`,
`emulate`, `demonstrate`) and a `screenshot` naming a local `path` are refused (`DEVICE_TOOL_REFUSED`).

`/browse-status` says the plugin is in device mode and reports whether a remote `/api/experimental/client-mcp` client is
connected. A refusal from the desktop comes back as the tool's error; hand it to the person and do not retry around it.

Without `"browser": "device"` nothing changes: real mode is the default.

## Limits

Real mode uses the profile's own cookies, so it reaches every site that profile is signed in to. Open a tab with
`allowedOrigins` to keep it on a few sites, or with `readOnly` to refuse input, and use
[managed mode](managed-browser.md) when the work should start signed out.
