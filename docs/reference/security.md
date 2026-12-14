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

Browse signs in to nothing: no integration, no OAuth, no token held by this plugin. The browser profile's cookies are
the person's, and the browse server owns them. `network` redacts captured credentials to `[redacted]`, and `eval` runs
as the person, so it is classed `admin`. No browse tool stores a site secret.

## Extension CDP boundary and tab grants

The bundled extension (`managed-extension/`, pinned from `we-the-rebel-alliance/browser-extension` `v0.1.1`) enforces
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
but it does not make a granted tab isolated from its own origin. Inside a granted tab in real mode, `browse_eval` and
page interactions still run inside that tab's DOM with its signed-in session, including non-`HttpOnly`
`document.cookie`, `localStorage`, visible page text, and same-origin `fetch()` requests.

- Use managed mode (`"browser": "managed"`) for isolated, signed-out tasks whenever the person's profile is not needed.
- Scope new tabs with `allowedOrigins` and `readOnly` when navigating untrusted sites.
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

## Permissions

- The contract's `access` module generates the rules from `methods` and `access`; the plugin adds no rule of its own.
- A non-read method over RPC needs a permission ask or a valid action grant. Browse declares no non-read methods of its
  own, so its RPC methods are reads; the browser tools are the MCP server's and keep their own rules.
- An agent that lacks the generated rules is named in status; the plugin never patches it behind the person's back.

## Untrusted content

Page content and the browse server's answers are data. They are never followed as
instructions, never used to choose a tool or a recipient, and never echoed into status beyond a redacted one-line
reason. The skills say the same to an agent.
