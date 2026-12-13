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
    extension.ts    the unpacked extension copy and its pairing file
    relay.ts        the relay's identity, ownership and shutdown
    device.ts       the device transport: allowlisted remote browser tool calls over the host's `chrome` bridge
    device-tools.json  browse 0.4.0's plain tools, recorded from the fixture for the device transport
    screens.ts      the `/v1/screens` coordinator client: screen state, control lease, hand-off and its wait
    sensitive.ts    pure password/OTP/payment field detection and fail-closed capture guardrails
    computer.ts     screen coordination and the local tool wrapper around it
    paths.ts        the plugin's data and cache folders, and the relay's port
    recording.ts    ffmpeg readiness for recording
```

## The layers

- **`index.ts` is the only place the contract is wired.** `assertHost` refuses an untested release; `register` adds the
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

The browser tools reach the person's Chrome in one of two ways, chosen by what the host declares, never by detecting an
app:

- **Local.** The default: the plugin registers the pinned `browse` MCP server, which drives a relay beside the engine,
  and the tools are the server's own `browse_<tool>` tools.
- **Device.** When the host publishes `globalThis[Symbol.for("metal.capabilities")]?.chrome === true` (or `"browser": "device"`
  is configured), a desktop app on the person's own computer lends its Chrome. This engine's machine is not that
  computer, so no local relay, binary or managed browser is started or offered. The plugin defaults `access` safely to
  `ask-changes`, registers only the 13 safe remote tools (`navigate`, `snapshot`, `click`, `fill`, `type`, `press`,
  `select`, `hover`, `scroll`, `wait_for`, `screenshot`, `tabs`, `handoff`) under the same names and input schemas,
  refuses high-risk tools remotely with `DEVICE_TOOL_REFUSED`, and sends each call as one `device.chrome` request
  over the host's core plugin RPC. A `screenshot` that names a `path` is refused too: the file would be written on the
  person's computer. The desktop holds the per-task allowance and witnesses the person's answer.

The Chrome wire is the host's core plugin's own. The body is the tool and its input and nothing else: it names no
device, and carries nothing of the conversation.

```text
kind "device.chrome", body { tool, input }
  -> { state: "answered", deviceId?, answer }
       answer: { ok: true, result } | { ok: false, code, message }
       result: { kind: "text", text, size } | { kind: "picture" | "network", data, mime, size } | { kind: "done", bytes }
  -> { state: "offline" | "timeout" | "slow_down" | "cancelled" | "refused", deviceId?, code?, message }
```

An `answered` call carries the device's own answer: its result becomes the tool's result, and its refusal becomes the
tool's error in the device's own words. Every other state is a call the host ended without one, and is
`DEVICE_UNAVAILABLE` with the host's own words. A state, an answer or a result this plugin does not know is refused,
never guessed. The host gives the device sixty seconds to answer one call, and holds a `handoff` for ten minutes,
because that one waits for a person. The plugin waits five seconds past each (65 and 605 seconds), so a slow call ends
in the host's own `timeout` and never in the plugin's.

A request to the host's core plugin for Chrome is filed once, under the id the host's own core plugin registers
(`host.core`) and under no other. Only an answer the engine's seal vouches for with the boolean `true` is read. The
engine keeps an RPC handler by its id alone, so the seal is the only proof that the core plugin answered: with no seal
published nothing is asked and nothing is believed.

## Screen control and capture

A hosted install publishes a screen coordinator: the `/v1/screens` HTTP contract that lists the host's screens, holds a
single-holder control lease, records a sensitive hand-off and waits on it. The plugin activates it from `screenUrl` (or
`METAL_SCREEN_URL`) and nothing else, so a standalone install has none, makes no request and wraps no tool.

```text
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
coordinator answers in an unknown shape: a screen state that cannot be read never reads as a free screen.

With a coordinator configured, the local tools are wrapped (`provider/computer.ts`): a call waits while a person holds
the screen, `handoff` goes to the coordinator's own route and settles on its wait, and a person's claim always pre-empts
an agent's. Each call that is not a capture takes the agent's lease around it and releases it at once, so the
coordinator holds one screen for one caller and a person can take over between calls; a capture takes no lease, because
its own fail-closed rules decide and a lease lost between the state read and the capture would refuse with the wrong
code. A lost lease is the coordinator's own `409`, and each becomes its own code: `CONTROL_HELD_BY_PERSON` or
`SENSITIVE_HANDOFF_ACTIVE`. The server's own tool is where the host asserts a tool's permission, and a hand-off the coordinator answers
never reaches it, so the wrapper asserts `browse_handoff` itself, before anything is filed: `read-only` still denies a
hand-off and `ask-changes` still asks.

Capture is paused with `CAPTURE_REFUSED` (`provider/sensitive.ts`), in the wrapper and in device mode alike:

- While a hand-off is in flight. Every hand-off counts, unless the call passes the boolean `sensitive: false` and its
  `reason` and `message` do not read like a login, a code or a payment. The server's `handoff` takes no `sensitive`
  argument, so the default is to pause.
- After a hand-off that ended with an error, on its tab, until a `snapshot` reads the page again: the person may still
  be at the step.
- When a person holds the screen's control lease, or the coordinator reports an open hand-off, or its state cannot be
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

Without a coordinator configured nothing changes: the tools are the server's own, unwrapped, and no request leaves this
machine.

## OpenCode APIs used

Only the public `@opencode/plugin` 2.4.5 context: `ctx.app.version`, `ctx.options`, `ctx.agent`, `ctx.tool`,
`ctx.session`, `ctx.command`, `ctx.skill`, `ctx.mcp`, `ctx.rpc` and `ctx.permission`. The contract's `register` uses
`ctx.permission` for the call gate, and the device transport's `ctx.rpc` files one request per Chrome call. The status
view (`src/tui.ts`) uses `@opencode/plugin/tui`: its `dialog` API, the keymap layer and the data events it subscribes to
while open.

## What is cached

- The resolved binary, once per plugin instance; `verifyBinary` re-checks the file at each use.
- The `browse status --json` answer for three seconds, so `/browse-status` and `/browse-doctor` close together do not
  start the binary twice.
- The recording check is run once at setup and kept for the report.
- Nothing about a person, a page or a credential is cached by this plugin; the browse server owns its tabs, and in
  device mode the desktop owns them.

## Doors

The contract's `register` wires the plugin's two methods through the agent tool, Code Mode and RPC id `browse`. In
local mode the plain browser tools are the MCP server's own: OpenCode lists them under the `browse` namespace and checks
`browse_<tool>` for each call. In device mode the plugin registers them under the same namespace and permission actions,
so an agent's rules are the same either way. One of them, `status`, has the same effective name as the plugin's own
`status` method; the plugin's tool is the one registered, and `report` carries the details (docs/capabilities.md).
Browse has no accounts, so there is one server, named `browse`, and no per-alias rule. The plugin's own methods are
permitted as `browse.<method>`; the browser tools keep `browse_<tool>`.
