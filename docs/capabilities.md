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
| `mcp:tabs` | read | none | none |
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
| `mcp:screenshot` | read | none | none |
| `mcp:screenshot_diff` | export | none | none |
| `mcp:network` | export | none | none |
| `mcp:console` | read | none | none |
| `mcp:recording` | read | none | none |

### Sources

| Source | Kind | Reads or output | Method | Category | Private | Operations | Cost |
|---|---|---|---|---|---|---|---|

### Actions

None.

### Bus events

None.
<!-- /generated:capabilities -->

## Notes

- `status` is the contract's short answer: the plugin's state, its host range and its (empty) account list. It is what
  an app reads. The manifest keeps both status names exact: `status` is the plugin's RPC method and `mcp:status` is the
  browse server's status tool. A consumer must not strip the prefix, rename one or alias one to the other.
- `report` is the diagnostic report the status view and `/browse-status` show: the pinned binary, the relay, the
  extension, the managed browser, recording readiness, and the one next step.
- **`browse_status` is the plugin's `status`.** The browse server also lists a tool named `status`, and OpenCode
  2.6.7 gives both the effective name `browse_status`; the plugin's tool is the one registered, with permission action
  `browse.status`, and the server's own `status` tool is not separately callable as a second OpenCode tool. The
  manifest still declares it as `mcp:status`, and an MCP client calling the browse server's status tool reaches that
  declaration directly over the server transport. `report` carries the relay, extension and connected-browser details
  the server's `status` answer used to provide, so nothing is lost: an agent reads `status` for the contract answer and
  `report` for the details. The server's `status` stays declared here because the server lists it and its class and
  rule are the contract's.
- No method declares `operations`: browse has no sources and no actions, so no grant compiles to one. A pass-through
  tool keeps its own permission action, such as `browse_snapshot` or `browse_handoff`, which is what OpenCode checks
  when the server runs it.
- The 26 `mcp:` methods belong to the `browse` MCP server's plain surface, the tools an OpenCode agent composes. The
  plugin declares and classifies each one so access rules and consumers know how risky it is, and keeps the server
  registered through `ctx.mcp.transform`; it does not proxy them. OpenCode runs them under their own permission actions
  named for each tool (`browse_snapshot`, `browse_handoff`, `browse_navigate` and the rest). The server registers with
  `OPENCODE_BROWSER_TOOLS=plain`, so these are the tools it lists.
- **Device mode is the remote lending transport.** When `"browser": "device"` is set, a desktop app on the person's
  own computer lends their Chrome directly over OpenCode 2.6.7's `/api/experimental/client-mcp` (`name: "browse"`),
  and no local server or relay runs beside the engine. The remote client exposes only the 13-tool safe remote allowlist
  (`navigate`, `snapshot`, `click`, `fill`, `type`, `press`, `select`, `hover`, `scroll`, `wait_for`, `screenshot`,
  `tabs`, `handoff`) under their matching permission actions such as `browse_snapshot` and `browse_handoff`, `access`
  defaults safely to `ask-changes`, and high-risk tools (`execute`, `eval`, `upload`, `network`, `settings`, `webmcp`,
  `recording`, `pdf`, `emulate`, `demonstrate`) and tools outside the allowlist, including `console`, are refused
  remotely (`DEVICE_TOOL_REFUSED`). The classes above are the same either way.
- `eval` is admin because it runs arbitrary JavaScript as the person in their signed-in page. `tabs` is classified per
  input: listing or opening an empty tab is a read, opening a tab with `url` is a write, and closing tabs is a `delete`.
  `screenshot` without `path` is a read; `screenshot` with `path` is an `export`. `webmcp` with `action: "list"` is a
  read; every other `webmcp` call is `admin`, and a question about it shows the page tool name, its arguments and the
  page URL. The reads are `status`, `snapshot`, `wait_for` and `console`; the plugin's own exports (`demonstrate`,
  `screenshot` with `path`, `screenshot_diff`, `network`, and starting or cancelling `recording`) are mutating along
  with `upload`, `tabs` close, `eval` and non-list `webmcp` calls. Under `access: "all"` every non-denied tool is
  allowed by default and follows the person's OpenCode permission rules; `ask-changes` asks before every mutating call
  with `metadata: { required: true, input }` and no saved answer, and `read-only` denies them with no prompt. A download
  that a page starts after a click follows your rules for clicking. Unclassified tools are refused with
  `DIRECT_ROUTE_REFUSED`.
- Browse is account-free: there is no provider sign-in, no connection block and no credential. The browser profile's
  own sign-in belongs to the person and stays inside the browser; page content is private, untrusted data. A managed
  profile is separate but persistent: it starts signed out and can gain sign-ins if the person signs in there.
- `defaultTarget` is report-only metadata; the `browser` option chooses the mode, and report shows the active mode's
  target separately. Real and managed modes use separate relay defaults (real 19988 and browse's root; managed 19991 and
  its own folder under the plugin's data directory), and managed never reuses or trusts an unverifiable relay.
- browse 0.4.0 has no sessions: a tab is the handle, and an OpenCode agent composes the plain tools instead of a script.
- There are no sources: browse has no cursor-based feed. There are no actions: browse's writes are MCP tools the server
  owns, not plugin methods with a preview and commit.
- There are no bus events: the plugin makes no write of its own to announce, and the MCP server owns its tools. An app
  reads `report` or `status` on its own cadence.
