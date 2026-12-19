# Access and tabs

`access` is the ceiling for every browse tool: `all` (the default), `ask-changes` or `read-only`.

| Level | Reads | Everything else |
|---|---|---|
| `all` | runs | runs |
| `ask-changes` | runs | asks first |
| `read-only` | runs | off |

The plugin's own methods follow the same table. `status` and `report` are reads. The browse server's plain tools are
classified in the manifest:

| Class | Tools |
|---|---|
| `read` | `status`, `snapshot`, `wait_for`, `console` |
| `write` | `handoff`, `settings`, `navigate`, `click`, `fill`, `type`, `press`, `select`, `hover`, `drag`, `scroll`, `dialog`, `upload`, `emulate`, `webmcp` |
| `delete` | `tabs` |
| `export` | `demonstrate`, `screenshot`, `screenshot_diff`, `network`, `recording` |
| `admin` | `eval` |

`eval` is admin because it runs arbitrary JavaScript in the person's page, with their session; `tabs` is delete because
it closes agent tabs. `demonstrate` is export because it returns the steps of a flow the person showed in their tab, and
those steps are page content leaving for the agent. So `ask-changes` asks before each non-read call, and `read-only`
turns those calls off. An agent's own rules and the person's rules still win. A tool the server adds later is not in this
manifest until the plugin's next release; it follows the agent's own rules.

The generated rules are inserted after each agent's base allow. An agent that lacks them is named in `status`; the
plugin never patches it behind the person's back.

When `"browser": "device"` is set, a desktop app lends Chrome over OpenCode 2.6.4's `/api/experimental/client-mcp` under
the 13-tool safe remote allowlist (`navigate`, `snapshot`, `click`, `fill`, `type`, `press`, `select`, `hover`, `scroll`,
`wait_for`, `screenshot`, `tabs`, `handoff`) and their `browse_<tool>` actions, and `access` defaults to `ask-changes`
unless another level is configured. High-risk tools (`execute`, `eval`, `upload`, `network`, `settings`, `webmcp`,
`recording`, `pdf`, `emulate`, `demonstrate`) are refused remotely (`DEVICE_TOOL_REFUSED`).

When a `/v1/screens` coordinator is configured (`screenUrl` or `METAL_SCREEN_URL`), `handoff` routes through the
coordinator in the server's place. The wrapper asserts `browse_handoff` itself before filing the hand-off, so `read-only`
denies it and `ask-changes` asks.

## One tab at a time

browse 0.4.0 has no sessions: a tab is the handle, and every tool takes `tab`. `navigate` without a `tab` opens a new
background tab and returns its id; `tabs` lists every agent tab and every tab the person lent. A tab can carry its own
limits when it is opened:

- `allowedOrigins` limits the hosts or origins the tab may load. Navigations elsewhere are refused or sent back to
  `about:blank`, and popups inherit the list.
- `readOnly` refuses input and later navigation in the tab, though `eval` and `webmcp` still run page JavaScript, so it
  is not a data boundary.
- `group` labels the tab (and its popups) so a whole task can be listed or closed at once.

The plugin does not pin these for you: they are arguments on the call that opens the tab, so the agent and the person
choose them per task, and the manifest's `access` level decides whether the call runs, asks or is off.
