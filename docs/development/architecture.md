# Architecture

```
src/
  index.ts          one `Plugin.define`, `assertHost`, one `register`, and setup's disposal
  manifest.ts       the installed `capabilities` manifest, read from package.json
  package.ts        the package root, one level up from `src/` and from `dist/`
  options.ts        the options schema's runtime checks; a bad value is a status problem
  report.ts         the report's types, its formatting, and the view's RPC definition
  report-build.ts   the report's builder and the manifest's access counts (server half only)
  skills.ts         the two shipped skills: YAML frontmatter parsed, then registered through ctx.skill
  commands.ts       /browse-status, /browse-doctor, /browse-install, /browse-install-browser, /browse-stop-relay
  tui.ts            the status view
  handlers/
    index.ts        the handler table register takes: status and report
    status.ts       the contract's short status answer
    report.ts       the diagnostic report handler
    unguarded.ts    the one place a handler reads the agents that lack the rules
  provider/
    index.ts        setup: binary, MCP server, managed browser, live reads
    binary.ts       the pin, resolution, verification, `browse status --json`
    native.ts       the native release installer (gzip + SHA-256 + size, from manifest/native.json)
    server.ts       the `browse` MCP server registration and adoption
    managed.ts      managed mode's Chromium, profile and pairing
    chromium.ts     the pinned Chrome for Testing download and verification
    extension.ts    the unpacked extension copy, dynamic extension id derivation and pairing file
    relay.ts        the relay's identity, ownership and shutdown
    device.ts       the 13-tool safe remote allowlist contract for OpenCode 2.6.7 `/api/experimental/client-mcp`
    device-tools.json  browse 0.4.0's plain tools, recorded from the fixture for the remote device contract
    screens.ts      the `/v1/screens` coordinator client: screen state, control lease, hand-off and its wait
    sensitive.ts    pure password/OTP/payment field detection and fail-closed capture guardrails
    computer.ts     screen coordination and the local tool wrapper around it
    paths.ts        the plugin's data and cache folders, and the relay's port
    recording.ts    ffmpeg readiness for recording
```

## The layers

- **`index.ts` is the only place the contract is wired.** `assertHost` checks the required host APIs and reports an untested release without refusing; `register` adds the
  tools, the one RPC registration and the access rules from the handler table; the provider is built before it and
  disposed with it.
- **Handlers are pure where possible.** `status` and `report` read values setup already resolved and the agents their
  own call returns. They never touch tools, RPC or permissions.
- **The provider is the only place a URL, a binary or a file path is named.** It runs the pinned binary with an argument
  list, never a shell; it starts the managed Chromium; it reads the relay's `/version`.
- **Commands and skills are host surfaces, not methods.** They are registered once in setup and add no method to the
  manifest. Skills are checked before anything registers: the frontmatter is parsed as YAML, so a folded or literal
  description keeps its text, and a malformed file fails setup with `SCHEMA_VIOLATION`.

## Two transports, one surface

The browser tools reach the person's Chrome in one of two ways, chosen by configuration:

- **Local.** The default (`"real"` or `"managed"`): the plugin registers the pinned `browse` MCP server, which drives a
  relay beside the engine, and the tools are the server's own tools, such as `browse_snapshot` and `browse_handoff`.
  Real and managed modes resolve
  separate relay settings: real defaults to port 19988 and browse's data root, managed to port 19991 and its own folder
  under the plugin's data directory; `relayPort` and `dataHome` select another relay explicitly. In `"managed"` mode,
  the plugin derives the unpacked extension origin (`chrome-extension://<id>`) from `managed-extension/manifest.json`'s
  `key`, passes `OPENCODE_BROWSER_EXTENSION_ORIGINS` so the `browse` `0.4.0` relay trusts the branded extension, and
  refuses to launch if a relay already answers on the managed port. It verifies the managed relay's version, pid,
  instance id and command line against the pinned binary before sending the relay token or stopping it; an unverifiable
  relay is dismissed. A pairing records its provisional claim and a unique process environment marker before `browse
  pair` spawns because browse can daemonise its relay before printing a code, and that relay can bind after the pairing
  process exits: disposal, timeout or a missing code keeps the provisional claim while it waits briefly for the relay
  to appear, then verifies and stops only the relay that attempt started. A quiet port is not proof that no daemon will
  bind later, so the exact claim is retained while any process carrying that marker is alive or its liveness is
  unknown; a later start refuses with `RELAY_STOP_FAILED` until reconciliation and disposal retries. Positive liveness
  proof that no marked process remains, or that a verified relay's pid is gone, releases stale ownership so the next
  stop or start recovers. A foreign, unverifiable or other live instance's relay is never stopped, and a newer attempt
  cannot inherit or lose ownership from a stale cleanup. A verified relay whose shutdown cannot be confirmed keeps
  ownership for a safe retry. Ownership is in memory: after the plugin process ends, an existing relay is not inferred
  to be ours and is refused. The managed Chromium profile is persistent: it starts signed out but can gain sign-ins if
  the person signs in there.
- **Device.** When `"browser": "device"` is configured, a desktop app on the person's own computer lends its Chrome
  directly over OpenCode 2.6.7's `/api/experimental/client-mcp` WebSocket transport (`name: "browse"`). This engine's
  machine is not that computer, so no local relay, binary or managed browser is started or offered. The plugin defaults
  `access` safely to `ask-changes`, enforces the 13-tool safe remote allowlist (`navigate`, `snapshot`, `click`, `fill`,
  `type`, `press`, `select`, `hover`, `scroll`, `wait_for`, `screenshot`, `tabs`, `handoff`) and rejects high-risk
  tools (`execute`, `eval`, `upload`, `network`, `settings`, `webmcp`, `recording`, `pdf`, `emulate`, `demonstrate`)
  and `screenshot` calls with a local `path` using `DEVICE_TOOL_REFUSED`.

## Screen control and capture

A hosted install publishes a screen coordinator: the `/v1/screens` HTTP contract that lists the host's screens, holds a
single-holder control lease per screen, records a sensitive hand-off and waits on it. The plugin activates it from
`screenUrl` (or `METAL_SCREEN_URL`) and nothing else, so a standalone install has none, makes no request and wraps no
tool.

When `options.screenId` and `METAL_BROWSER_SCREEN_ID` are unset, `ScreenClient` queries `GET /v1/screens` on first use
(15-second TTL) and binds to an available `kind: "cdp"` screen (preferring `id: "cdp"`, then `id: "browser"`, then the
first available `kind: "cdp"` screen), falling back cleanly to `METAL_SCREEN_ID` or `"default"` when `/v1/screens`
answers `404`/`405`/`501` or advertises no `kind: "cdp"` screen.

```text
GET  /v1/screens                           -> { screens: ScreenSummary[] } | ScreenSummary[]
GET  /v1/screens/{id}                      -> { id, kind: "x11" | "cdp", size?, available,
                                                control: { holder: "none" | "agent" | "person" },
                                                handoff: { id, reason, sensitive, status, at } | null }
POST /v1/screens/{id}/lease                -> { action: "claim" | "release" | "renew", holder: "agent" | "person", sessionId? }
                                              409 control_held_by_person | sensitive_handoff_active
POST /v1/screens/{id}/handoff              -> { action: "request" | "complete" | "decline" | "cancel", sessionId?, reason?,
                                               sensitive?, handoffId? }
GET  /v1/screens/{id}/wait?mode=control|handoff&handoffId=…&timeoutMs=…  -> the summary the wait ended on
```

A caller sends `Authorization: Bearer <METAL_SCREEN_TOKEN>` when the coordinator's token is set, and the token never
reaches a log, a message or a report. A summary whose holder is not one of the three is refused, and so is one a
coordinator answers in an unknown shape; network errors or malformed `GET /v1/screens` responses throw
`SCREEN_UNAVAILABLE` so captures still fail closed (`CAPTURE_REFUSED`).

The local and device tools are always wrapped by the tool guard (`provider/computer.ts`). Every non-denied tool follows
the access level and the person's own OpenCode permission rules through the kit's shared MCP guard and
`classifyBrowseMcpCall`: under `all` it is allowed by default; `ask-changes` asks before every mutating call with
metadata `required: true`, the call input summary and no saved answer; `read-only` denies mutating calls with no prompt.
Uploads, deletions, `handoff` and the plugin's own exports (`upload`, `tabs` close, `demonstrate`, `screenshot` with
`path`, `screenshot_diff`, `network`, `recording` start or cancel, `eval`, and non-list `webmcp` calls) are mutating; an
outer wrapper on `webmcp` reads the tab's live address from `tabs` list so a question shows the tool name, its arguments
and the page URL, while `installScreenGuard` restores the original input before calling the server. A download that a
page starts after a click follows your rules for clicking. Unclassified tools are refused with `DIRECT_ROUTE_REFUSED`
before any lease or browser call. The device allowlist is enforced in the same guard even without a coordinator.

With a coordinator configured, `guardToolCall` inspects both the resolved target screen and peer screens returned by
`GET /v1/screens`. A peer screen with `holder: "agent"` (such as `computer-plugin` holding `"default"`) causes zero
lease contention with `browse` on `"cdp"`. By contrast, if any screen on the host has `holder: "person"`, reads wait on
the blocking screen before claiming a lease and fail with `CONTROL_HELD_BY_PERSON` if the person still holds it; a
capture or `handoff` fails closed with `CAPTURE_REFUSED`. If any screen has an active sensitive hand-off, reads wait on
the blocking screen and then fail with `SENSITIVE_HANDOFF_ACTIVE` if it is still active without claiming a lease; a
capture or `handoff` fails closed with `CAPTURE_REFUSED`. Unreadable screen state refuses a capture or `handoff` with
`CAPTURE_REFUSED` and a read with `SCREEN_UNAVAILABLE`. `handoff` goes to the coordinator's own route and settles on its
wait, and a person's claim always pre-empts an agent's. Each readable call that is not a capture takes the agent's lease
around it and releases it at once, so the coordinator holds one screen for one caller and a person can take over between
calls; a capture takes no lease, because its own fail-closed rules decide and a lease lost between the state read and
the capture would refuse with the wrong code. A lost lease is the coordinator's own `409`, and each becomes its own
code: `CONTROL_HELD_BY_PERSON` or `SENSITIVE_HANDOFF_ACTIVE`. A release failure after the tool ran is disclosed as
`SCREEN_UNAVAILABLE` with an uncertain cleanup outcome, and the plugin never automatically retries the tool. The
server's own tool is where the host asserts a tool's permission, and a hand-off the coordinator answers never reaches
the server's own tool, so the wrapper asserts `browse_handoff` itself after the screen-state check and before anything
is filed: `read-only` still denies a hand-off and `ask-changes` still asks once. The hand-off result discloses the
resolved target screen and outcome; if its wait fails, is malformed or names another hand-off after the request is
filed, the error says the outcome is uncertain and no automatic retry is made.

Capture is paused with `CAPTURE_REFUSED` (`provider/sensitive.ts`), in the wrapper and in device mode alike:

- While a hand-off is in flight. Every hand-off counts, unless the call passes the boolean `sensitive: false` and its
  `reason` and `message` do not read like a login, a code or a payment. The server's `handoff` takes no `sensitive`
  argument, so the default is to pause.
- After a hand-off that ended with an uncertain error (for example a filed request whose wait failed, was malformed or
  named another hand-off), on its tab, until a `snapshot` reads the page again: the person may still be at the step. A
  coordinator refusal that filed nothing does not leave the tab closed.
- When a person holds a screen's control lease, any screen has an active sensitive hand-off, or the state cannot be
  read.
- On a tab whose last `snapshot` showed a password, one-time-code or payment field.

Starting a `recording` is a capture; its `stop`, `cancel` and `status` are never refused, so a recording can always be
ended. A hand-off is refused while a recording this plugin saw start is still running, so a recording never spans the
person's step.

The last rule is a best effort, not a boundary. The server's snapshot gives a field's role and name (`textbox
"Password"`), never its `type` or `autocomplete`, so a field is recognised by its English label alone: an unlabelled or
translated password field, and a one-time-code field named "Code", are not seen. A page that was never read with
`snapshot`, or was read under another handle of the same tab (a tab answers to its number and to a chosen id), is not
known either. The hand-off rules above do not depend on the page, and they are the ones to rely on.

Without a coordinator configured no coordinator request leaves this machine, but the always-on guard still enforces
`DIRECT_ROUTE_REFUSED` for unclassified tools and the kit's shared MCP guard still enforces the access level and
per-call classification.

## OpenCode APIs used

Only the public `@opencode/plugin` 2.6.7 context: `ctx.app.version`, `ctx.options`, `ctx.agent`, `ctx.tool`,
`ctx.session`, `ctx.command`, `ctx.skill`, `ctx.mcp`, `ctx.rpc` and `ctx.permission`. The contract's `register` uses
`ctx.permission` for the call gate and `ctx.rpc` for `status` and `report`. The status
view (`src/tui.ts`) uses `@opencode/plugin/tui`: its `dialog` API, the keymap layer and the data events it subscribes to
while open.

## What is cached

- The resolved binary, once per plugin instance; `verifyBinary` re-checks the file at each use.
- The `browse status --json` answer for three seconds, so `/browse-status` and `/browse-doctor` close together do not
  start the binary twice.
- The recording check is run once at setup and kept for the report.
- Nothing about a person, a page or a credential is cached by this plugin; the browse server owns its tabs, and in
  device mode the desktop owns them.

## Doors and target reporting

The contract's `register` wires the plugin's two methods through the agent tool, Code Mode and RPC id `browse`. In
local mode the plain browser tools are the MCP server's own: OpenCode lists them under the `browse` namespace and
checks each browser tool's permission action, such as `browse_snapshot` or `browse_handoff`. In device mode the desktop
app attaches the 13 allowlisted tools over OpenCode's `/api/experimental/client-mcp` under the same namespace and
permission actions, so an agent's rules are the same either way. The plugin's own `browse_status` tool (permission
`browse.status`) owns that effective name; the browse server's own `status` tool is shadowed and not separately
callable, and `browse_report` (permission `browse.report`) carries the details (docs/capabilities.md). Browse has no
accounts, so there is one server, named `browse`, and no per-alias rule. The plugin's own methods are permitted as
`browse.status` and `browse.report`; the browser tools keep actions named for each tool. `report`'s `targets` shows
the active mode's target and, separately, any configured `defaultTarget` label as report-only metadata; it never
claims that label selects or binds a target.
