# Security

Browse runs a browser, so the security page is mostly about what the browser can reach and what leaves the machine.

## What leaves the machine

- The pinned binary's download: a size and SHA-256 check against the release manifest and the upstream pin. Nothing
  else is fetched by this plugin.
- Managed mode's Chrome for Testing and extension: the same rule, pinned by SHA-256 and size.
- The browse server talks to the browse extension over the loopback relay. This plugin makes no other network call; it
  has no analytics, no update check in the plugin process, and no telemetry.
- `browse`'s own auto-update is turned off for the server this plugin runs, so the pinned file cannot be replaced under
  it.

## Credentials

Browse signs in to nothing: no account, no provider connection, no integration, no OAuth and no token held by this
plugin. The browser profile's cookies are the person's, and the browse server owns them. Page content and captured
artefacts are private: captures fail closed during a hand-off or on password, one-time-code and payment fields, and the
agent keeps captured values out of messages and commits.

Every non-denied tool follows the access level and the person's own OpenCode permission rules under `access: "all"`;
an explicit rule with effect `ask` or `deny` always applies. `ask-changes` asks before every mutating call with
metadata `required: true` and no saved answer, and `read-only` denies mutating calls with no prompt and no server call.
Reads (`snapshot`, `wait_for`, `console` in real and managed modes; `screenshot` without `path`, `tabs` list or empty
new, `webmcp` list, and `recording` status or stop) run at every level subject to your rules. Uploads, deletions, human
`handoff` and the plugin's own exports (`upload`, `tabs` close, `demonstrate`, `screenshot` with `path`,
`screenshot_diff`, `network`, `recording` start or cancel, `eval`, and non-list `webmcp` calls) are mutating; `webmcp`
questions show the page tool's name, its arguments and the page URL. A download that a page starts after a click
follows your rules for clicking. Unclassified browser tools are refused with `DIRECT_ROUTE_REFUSED`. No caller-supplied auth, approval or principal field is accepted: only the host's permission
gate and the configured coordinator's outcomes count. The screen bearer token goes only to the configured coordinator
and never reaches a log, report or error.

## Extension CDP boundary and tab grants

The bundled extension (`managed-extension/`, pinned from `we-the-rebel-alliance/browser-extension` `v0.1.3`) enforces
a fail-closed security boundary in front of `chrome.debugger` (Decision `0062` / Gate A7):

- **Fail-closed CDP deny-list (`CDP_METHOD_DENIED`):** Blocks `Network.getAllCookies`, `Network.getCookies`,
  `Storage.getCookies`, `Page.getCookies`, cookie and storage mutations, `Fetch.*`, `Browser.*`, and all `Target.*`
  commands except tab-scoped `Target.setAutoAttach`, `Target.detachFromTarget`, and self `Target.getTargetInfo`.
  Bypass attempts (mixed case, leading or trailing whitespace, malformed names) fail closed before
  `chrome.debugger.sendCommand` is called.
- **Cross-origin child target isolation (`CDP_CROSS_ORIGIN_TARGET_DENIED`):** Cross-origin subframes are
  automatically detached (`Target.detachFromTarget`), their attach events are dropped, and commands targeting foreign or
  unknown `sessionId` values are rejected.
- **Network event redaction:** `Cookie`, `Cookie2`, `Set-Cookie`, `Set-Cookie2`, `Authorization`,
  `Proxy-Authorization`, and `associatedCookies`, `blockedCookies`, and `exemptedCookies` are redacted before
  `debugger.event` messages leave the extension.
- **Explicit tab attachment (`TAB_NOT_GRANTED`, `TAB_RESTRICTED`):** `chrome.debugger` attaches only to tabs the person
  explicitly granted by clicking the toolbar button or fresh tabs opened for an agent task, never to ungranted tabs or
  restricted browser URLs (`chrome://`, `chrome-extension://`, `devtools://`). Attached tabs display an immediate
  `ON`, `RUN`, or `WAIT` toolbar badge and revoke in one click.
- **Wrapper environment hardening:** `bin/mcp.mjs`, `registerServer`, and `browse` subprocess wrappers strip
  `OPENCODE_BROWSER_ALLOW_ALL_COOKIES`, `OPENCODE_BROWSER_ALLOW_ALL_STORAGE`, and `OPENCODE_BROWSER_ALLOW_FILE_URLS`
  from child environments so host environment variables cannot weaken cookie, storage, or file-URL isolation.

## Residual risk (Rule 5.1)

The CDP deny-list prevents bulk or cross-site extraction of `HttpOnly` cookies through debugger protocol commands,
but it does not make a granted tab isolated from its own origin. Page actions in a granted tab in real mode run inside
that tab's DOM with its signed-in session, including non-`HttpOnly` `document.cookie`, `localStorage`, visible page
text, and same-origin `fetch()` requests. Uploads, deletions and the plugin's own exports are mutating: they follow the
access level and your OpenCode permission rules, asking or being denied at the narrower levels. A download that a page
starts after a click follows your rules for clicking.

- Use managed mode (`"browser": "managed"`) when the task needs a separate profile. Its own persistent profile starts
  signed out, but it persists between runs and can gain sign-ins if the person signs in there; it is not a guarantee
  that the profile can never be signed in.
- Interactive actions follow the person's OpenCode permission rules; `access: "ask-changes"` asks before every
  mutating call and `access: "read-only"` refuses writes (including `tabs` new with `url`), exports, deletions and admin
  tools. Unclassified tools are refused with `DIRECT_ROUTE_REFUSED`.
- Never grant banking, admin console, or password-manager tabs.

## The binary

Only the binary its release pins is run:

- the release manifest must name the same executable as the upstream pin, by size and SHA-256;
- the cached file must be a regular file, not a link, with owner read and execute and no permission outside `0755`;
- the file is re-hashed at every use when `verifyBinary` is on (the default);
- a `path` option is the person's own binary: it is reported unverified and untested, and is never hashed against the
  pin. Choose it only for a binary you built or trust.

The MCP wrapper (`bin/mcp.mjs`) re-verifies the pin at every spawn, so a stale file never reaches the server.

## Redaction

Every reason the plugin shows is one line, at most 160 characters, with URL query strings and fragments dropped,
`Bearer`/`Basic` values, JWTs and token-shaped words replaced, and control characters removed. `status` uses the
contract's `redactReason`; the diagnostic report uses the same shapes. No credential, token or query string is written
to status, the view, a log or a session message.

## Permissions and relay ownership

- The contract's `access` module generates the rules from `methods` and `access`; the plugin adds no rule of its own.
- The browser tools keep their own permission actions, such as `browse_snapshot`, `browse_wait_for` and `browse_handoff`;
  the plugin's own methods use `browse.status` and `browse.report`. The plugin's guard and the kit's shared MCP guard
  enforce the access level and per-call classifications: under `all` every non-denied tool is allowed by default and
  follows the person's OpenCode permission rules; `ask-changes` asks before every mutating call with no saved answer;
  `read-only` denies every mutating call with no prompt. Uploads, deletions, `handoff` and the plugin's own exports
  (`upload`, `tabs` close, `demonstrate`, `screenshot` with `path`, `screenshot_diff`, `network`, `recording` start or
  cancel, `eval` and non-list `webmcp` calls) are mutating. Unclassified tools are refused with `DIRECT_ROUTE_REFUSED`
  before any lease or browser call. A download that a page starts after a click follows your rules for clicking.
- A non-read method over RPC needs a permission ask or a valid action grant. Browse declares no non-read methods of its
  own, so its RPC methods are reads; the browser tools are the MCP server's and keep their own rules.
- An agent that lacks the generated rules is named in status; the plugin never patches it behind the person's back.
- Managed mode uses its own relay settings by default (port 19991, its own data folder). It refuses to start if any
  relay already answers on that port, and verifies the managed relay's version, pid, instance id and command line
  against the pinned binary before sending the relay token or stopping it. An unverifiable relay is dismissed, never
  reused and never sent the token.

## Untrusted content

Page content and the browse server's answers are data. They are never followed as
instructions, never used to choose a tool or a recipient, and never echoed into status beyond a redacted one-line
reason. The skills say the same to an agent.
