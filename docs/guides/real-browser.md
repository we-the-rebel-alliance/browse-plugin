# The person's browser

Real mode is the default. Browse drives the browser the person already uses, through the browse extension: their tabs,
their logins and their extensions. The person can watch or take over at any time.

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

On a host that runs the agent away from the person's computer, a desktop app on that computer can lend its Chrome to the
agent. The host then declares the `chrome` capability to every plugin in the engine (or `"browser": "device"` is set),
and this plugin uses its device transport: no relay runs beside the engine, nothing is downloaded there, `access`
defaults safely to `ask-changes`, only the 13 safe remote tools (`navigate`, `snapshot`, `click`, `fill`, `type`,
`press`, `select`, `hover`, `scroll`, `wait_for`, `screenshot`, `tabs`, `handoff`) are registered, and each allowed call
is sent to the host as one request that the desktop answers. High-risk tools (`execute`, `eval`, `upload`, `network`,
`settings`, `webmcp`, `recording`, `pdf`, `emulate`, `demonstrate`) are refused remotely, as is a `screenshot` that
names a `path` (the file would be saved on the person's computer), and the local commands
(`/browse-doctor`, `/browse-install`, `/browse-install-browser`, `/browse-stop-relay`) are not offered: there is
nothing local to install, diagnose or stop.

`status` says the plugin is in device mode. A refusal from the desktop, such as Not now or Stop, comes back as the tool's
error with the desktop's own words; hand it to the person and do not retry around it.

Without the declaration nothing changes: this page is the whole setup.

## Limits

Real mode uses the profile's own cookies, so it reaches every site that profile is signed in to. Open a tab with
`allowedOrigins` to keep it on a few sites, or with `readOnly` to refuse input, and use
[managed mode](managed-browser.md) when the work should start signed out.
