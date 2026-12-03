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

## Limits

Real mode uses the profile's own cookies, so it reaches every site that profile is signed in to. Open a tab with
`allowedOrigins` to keep it on a few sites, or with `readOnly` to refuse input, and use
[managed mode](managed-browser.md) when the work should start signed out.
