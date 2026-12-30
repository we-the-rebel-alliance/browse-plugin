# Access and tabs

`access` is the ceiling for every browse tool: `all` (the default), `ask-changes` or `read-only`. The plugin guard
routes every browser tool through the contract's shared MCP guard and classifies per-call reads and mutations:

- `all` allows every non-denied method by default under the person's own OpenCode permission rules; add a rule with
  effect `ask` or `deny` to narrow one tool. A method with manifest `effect: "deny"` is always off.
- `ask-changes` asks before every mutating call with `metadata: { required: true, input }` and no saved answer.
- `read-only` denies every mutating call with no prompt and no server call.

A download that a page starts after a click follows your rules for clicking.

| Level | Reads | `handoff` | Mutating calls |
|---|---|---|---|
| `all` | runs under your rules | runs under your rules | run under your rules |
| `ask-changes` | runs | asks first | ask first |
| `read-only` | runs | off | off |

The plugin's own methods are reads: `status` and `report`, with permission actions `browse.status` and
`browse.report`. The browse server's plain tools are classified in the manifest:

| Class | Tools |
|---|---|
| `read` | `status`, `tabs`, `snapshot`, `screenshot`, `wait_for`, `console`, `recording` |
| `write` | `handoff`, `settings`, `navigate`, `click`, `fill`, `type`, `press`, `select`, `hover`, `drag`, `scroll`, `dialog`, `upload`, `emulate`, `webmcp` |
| `export` | `demonstrate`, `screenshot_diff`, `network` |
| `admin` | `eval` |

`eval` is admin because it runs arbitrary JavaScript in the person's page, with their session. `tabs`, `screenshot`,
`webmcp` and `recording` are classified per input through `classifyMcpCall`: listing tabs, opening an empty tab, taking
a screenshot without `path`, `webmcp` with `action: "list"`, and checking or stopping a recording are reads; opening a
tab with `url` is a write; `screenshot` with `path`, closing tabs, starting or cancelling a recording, and any non-list
`webmcp` call (class `admin`, showing the page tool name, its arguments and the page URL) are mutating.
`demonstrate`, `screenshot_diff` and `network` are exports because their output leaves the browser; they, `upload`,
`eval`, `screenshot` with `path`, non-list `webmcp` calls and the mutating calls of `tabs` and `recording` are
mutating, so they ask under `ask-changes` and are denied under `read-only`; under `all` they follow your OpenCode
permission rules. If an ask or a rule is declined, nothing runs and no file is written. `handoff` is a write in the
permission table: `all` runs it under your rules, `ask-changes` asks before filing when the screen state allows it, and
`read-only` denies it. Reads run at every level subject to the agent's and person's own rules. Unclassified browser
tools are refused by the guard with `DIRECT_ROUTE_REFUSED` rather than left to follow the agent's own rules. Tools the
server adds later are refused until a plugin release classifies them.

The generated rules are inserted after each agent's base allow. An agent that lacks them is named in `status`; the
plugin never patches it behind the person's back.

When `"browser": "device"` is set, a desktop app lends Chrome over OpenCode 2.6.7's `/api/experimental/client-mcp` under
the 13-tool safe remote allowlist (`navigate`, `snapshot`, `click`, `fill`, `type`, `press`, `select`, `hover`, `scroll`,
`wait_for`, `screenshot`, `tabs`, `handoff`) and their matching permission actions such as `browse_snapshot` and
`browse_handoff`; `access` defaults to `ask-changes` unless another level is configured. High-risk tools (`execute`,
`eval`, `upload`, `network`, `settings`, `webmcp`, `recording`, `pdf`, `emulate`, `demonstrate`) and tools outside the
allowlist, including `console`, are refused remotely (`DEVICE_TOOL_REFUSED`). Allowed remote tools still follow the
access level and the person's rules; unclassified tools are refused with `DIRECT_ROUTE_REFUSED`, and `snapshot`,
`wait_for` and `handoff` remain usable.

When a `/v1/screens` coordinator is configured (`screenUrl` or `METAL_SCREEN_URL`), `handoff` routes through the
coordinator in the server's place. It fails closed with `CAPTURE_REFUSED` while any screen has `holder: "person"`, an
active sensitive hand-off, or unreadable state, and it is refused while a recording this plugin saw start is running.
The wrapper then asserts `browse_handoff` itself before filing the hand-off, so `read-only` denies it and `ask-changes`
asks once; state that already refuses the hand-off is checked first, so it does not prompt unnecessarily. Reads wait on
a person-held screen before claiming a lease (then `CONTROL_HELD_BY_PERSON` if still held), wait then fail with
`SENSITIVE_HANDOFF_ACTIVE` on an active sensitive hand-off, or fail with `SCREEN_UNAVAILABLE` when state cannot be read.
A hand-off is private by default: the coordinator pauses captures, and a capture or recording is refused with
`CAPTURE_REFUSED` while the person is at a sensitive step. The hand-off result discloses the resolved target screen and
outcome; if its wait fails, is malformed, or names another hand-off after the request was filed, the outcome is
uncertain and the agent must not retry automatically.

Real and managed modes select separate relays by default: real mode uses port 19988 and browse's data root, managed
mode uses port 19991 and its own folder under the plugin's data directory. `relayPort` and `dataHome` explicitly select
another relay for the mode this instance runs in. Managed mode refuses to reuse, trust or stop an existing relay whose
version, pid and command line it cannot verify as this plugin's pinned binary; it never sends the relay token to an
unverifiable relay. A pairing claims a relay only provisionally at spawn and waits briefly for a daemonised relay that
binds after the pairing process exits. The exact claim is retained while any process from that pairing is alive or its
liveness is unknown, because a quiet port does not prove no daemon will bind: a later start refuses with
`RELAY_STOP_FAILED` until reconciliation, while disposal retries cleanup. Positive liveness proof that no pairing
process remains, or that a verified relay's pid is gone, releases the claim for recovery. Only the relay that attempt
started is stopped, and never a foreign, unverifiable or other live instance's daemon or a later attempt's relay. After
the plugin process ends, an existing relay is refused rather than inferred to be ours.

`defaultTarget` is a report-only label. It does not select or bind a browser target; `browser` selects the mode, and
`report` shows the mode's active target and the configured label separately.
