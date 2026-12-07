# Capabilities

This page is the manifest's declaration, generated between the markers, and a note on what each capability is. Edit
`package.json` `capabilities`, not this page, then run `npm run docs`.

<!-- generated:capabilities -->
### Methods

| Method | Class | Accounts | Operations |
|---|---|---|---|
| `status` | read | none | none |
| `report` | read | none | none |
| `mcp:status` | read | none | none |
| `mcp:tabs` | delete | none | none |
| `mcp:handoff` | write | none | none |
| `mcp:demonstrate` | export | none | none |
| `mcp:settings` | write | none | none |
| `mcp:navigate` | write | none | none |
| `mcp:snapshot` | read | none | none |
| `mcp:click` | write | none | none |
| `mcp:fill` | write | none | none |
| `mcp:type` | write | none | none |
| `mcp:press` | write | none | none |
| `mcp:select` | write | none | none |
| `mcp:hover` | write | none | none |
| `mcp:drag` | write | none | none |
| `mcp:scroll` | write | none | none |
| `mcp:eval` | admin | none | none |
| `mcp:wait_for` | read | none | none |
| `mcp:dialog` | write | none | none |
| `mcp:upload` | write | none | none |
| `mcp:emulate` | write | none | none |
| `mcp:webmcp` | write | none | none |
| `mcp:screenshot` | export | none | none |
| `mcp:screenshot_diff` | export | none | none |
| `mcp:network` | export | none | none |
| `mcp:console` | read | none | none |
| `mcp:recording` | export | none | none |

### Sources

| Source | Kind | Reads or output | Method | Cost |
|---|---|---|---|---|

### Actions

None.

### Bus events

None.
<!-- /generated:capabilities -->

## Notes

- `status` is the contract's short answer: the plugin's state, its host range and its (empty) account list. It is what
  an app reads.
- `report` is the diagnostic report the status view and `/browse-status` show: the pinned binary, the relay, the
  extension, the managed browser, recording readiness, and the one next step.
- **`browse_status` is the plugin's `status`.** The browse server also lists a tool named `status`, and OpenCode
  2.4.1 gives both the effective name `browse_status`; the plugin's tool is the one registered, and the server's own
  `status` tool is not separately callable. `report` carries the relay, extension and connected-browser details the
  server's `status` answer used to provide, so nothing is lost: an agent reads `status` for the contract answer and
  `report` for the details. The server's `status` stays declared here because the server lists it and its class and
  rule are the contract's.
- No method declares `operations`: browse has no sources and no actions, so no grant compiles to one. A pass-through
  tool keeps its own `browse_<tool>` permission action, which is what OpenCode checks when the server runs it.
- The 26 `mcp:` methods belong to the `browse` MCP server's plain surface, the tools an OpenCode agent composes. The
  plugin declares and classifies each one so access rules and consumers know how risky it is, and keeps the server
  registered through `ctx.mcp.transform`; it does not proxy them. OpenCode runs them under their own `browse_<tool>`
  permission action. The server registers with `OPENCODE_BROWSER_TOOLS=plain`, so these are the tools it lists.
- **Device mode is the one exception.** When the host declares `chrome` (or `"browser": "device"` is set), a desktop app
  on the person's own computer lends their Chrome, and no server runs beside the engine. The plugin then registers only
  the 13 safe remote tools (`navigate`, `snapshot`, `click`, `fill`, `type`, `press`, `select`, `hover`, `scroll`,
  `wait_for`, `screenshot`, `tabs`, `handoff`) under their `browse_<tool>` permission actions, defaults `access` safely
  to `ask-changes`, refuses high-risk tools (`execute`, `eval`, `upload`, `network`, `settings`, `webmcp`, `recording`,
  `pdf`, `emulate`, `demonstrate`) remotely, and sends each allowed call to the host as one `device.chrome` request. The
  classes above are the same either way.
- `eval` is admin because it runs arbitrary JavaScript as the person in their signed-in page. `tabs` is delete because
  it closes agent tabs. The reads are `status`, `snapshot`, `wait_for` and `console`; the captures (`screenshot`,
  `screenshot_diff`, `network`, `recording`) are exports because their output leaves the browser.
- browse 0.1.5 removed what 0.0.15 had: the `session_*` tools, the `secrets_*` tools, `tabs_cleanup`, `execute` and the
  flight recorder. The tab is the handle now, and an OpenCode agent composes the plain tools instead of a script.
- There are no sources: browse has no cursor-based feed. There are no actions: browse's writes are MCP tools the server
  owns, not plugin methods with a preview and commit.
- There are no bus events: the plugin makes no write of its own to announce, and the MCP server owns its tools. An app
  reads `report` or `status` on its own cadence.
