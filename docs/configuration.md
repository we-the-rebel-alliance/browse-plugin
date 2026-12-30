# Configuration

The plugin's options live under its entry in `opencode.json`. Every option is optional; the defaults are the narrowest
that work.

<!-- generated:configuration -->
| Option | Type | Default | Description |
|---|---|---|---|
| `access` | `all` \| `ask-changes` \| `read-only` | `"all"` | How much browse may do without asking: everything, ask before changes, or reads only. Every non-denied tool follows the person's OpenCode permission rules; a method marked deny is always off. A download that a page starts after a click follows your rules for clicking. Handoff follows this level. |
| `allowUntestedHost` | boolean | `false` | Ignored. The plugin targets OpenCode 2.6.7; untested releases start and report untested status. |
| `path` | string | none | A browse binary to run instead of the pinned release. It is reported unverified and untested. |
| `browser` | `real` \| `managed` \| `device` | `"real"` | "real" drives the browser the person is signed in to; "managed" runs a separate Chromium whose own persistent profile starts signed out; "device" uses a remote desktop browser lent over OpenCode's /api/experimental/client-mcp. |
| `chromiumPath` | string | none | A Chromium or Chrome for Testing binary for managed mode, instead of the pinned download. |
| `headless` | boolean | `false` | Run the managed browser headless. Headed by default, so the person can watch. |
| `verifyBinary` | boolean | `true` | Check the pinned binary's SHA-256 before running it. |
| `storeId` | string | none | A browser store id the relay accepts a store extension from; sets OPENCODE_BROWSER_STORE_ID. |
| `extensionOrigins` | array | none | The extension origins the relay accepts, each "chrome-extension://" and 32 letters a to p; sets OPENCODE_BROWSER_EXTENSION_ORIGINS. |
| `dataHome` | string | none | The selected mode's relay data root; sets OPENCODE_BROWSER_HOME. Omitted, real mode uses browse's root and managed mode uses its own plugin folder. |
| `relayPort` | integer | none | The selected mode's relay port; sets OPENCODE_BROWSER_PORT. Omitted, real mode uses 19988 and managed mode uses its own separate port 19991. |
| `humanInput` | boolean | `false` | Let the relay move the pointer and type like a person. Off by default: an agent that pretends to be one is a stealth default this plugin refuses. |
| `defaultTarget` | `host` \| `real` \| `managed` \| `device` | none | Report-only diagnostic label. It does not select or bind a browser target; the browser option chooses the mode. |
| `screenUrl` | string | none | A host screen coordinator's /v1/screens base URL, such as http://127.0.0.1:8787; METAL_SCREEN_URL when omitted. Without one, nothing is coordinated and the plugin stands alone. |
| `screenId` | string | none | The host coordinator's screen id for this browser screen (METAL_BROWSER_SCREEN_ID when omitted; otherwise auto-discovers a cdp screen via GET /v1/screens, falling back to METAL_SCREEN_ID or "default"). |
<!-- /generated:configuration -->

## Examples

A signed-in browser where every non-denied tool is allowed by default and follows the person's OpenCode permission rules:

```json
{ "plugins": [{ "package": "github:we-the-rebel-alliance/browse-plugin#v0.0.14" }] }
```

Ask before every change:

```json
{ "plugins": [{ "package": "github:we-the-rebel-alliance/browse-plugin#v0.0.14", "options": { "access": "ask-changes" } }] }
```

Managed mode, headed, with a Chromium you built yourself:

```json
{
  "plugins": [
    {
      "package": "github:we-the-rebel-alliance/browse-plugin#v0.0.14",
      "options": { "browser": "managed", "chromiumPath": "/Applications/Chromium.app/Contents/MacOS/Chromium" }
    }
  ]
}
```

## What the options do

- **`access`** generates the default permission rules for every agent. Under `all` every non-denied tool is allowed by
  default and follows the person's own OpenCode permission rules; an explicit rule with effect `ask` or `deny` always
  applies, and a manifest `effect: "deny"` is always off. `ask-changes` asks before every mutating call (`upload`, `tabs`
  close, `demonstrate`, `screenshot` with `path`, `screenshot_diff`, `network`, `recording` start or cancel, `eval`,
  non-list `webmcp` calls, interactive writes and `handoff`) with metadata `required: true`, the call input summary and
  no saved answer; `webmcp` questions show the page tool name, its arguments and the page URL. `read-only` denies every
  mutating call with no prompt and no server call. A download that a page starts after a click follows your rules for
  clicking. A screenshot without `path`, listing or opening an empty tab, `webmcp` list, and recording status or stop are
  per-call reads. Unclassified tools are refused with `DIRECT_ROUTE_REFUSED` before any lease or browser call. Device
  mode defaults to `ask-changes` unless another level is configured. See the [access reference](reference/access.md).
- **`allowUntestedHost`** is reserved and ignored. Every OpenCode release starts; one outside the manifest's tested
  list reports untested status in `host.note`. Leave it off.
- **`path`** runs a browse binary you name instead of the pinned release. It is reported unverified and untested; only
  the pinned release is checked against a digest.
- **`browser`** chooses `"real"` (the person's browser, through the extension), `"managed"` (a separate Chromium the
  plugin starts and stops, whose own persistent profile starts signed out and can gain sign-ins later), or `"device"`
  (a lent Chrome over OpenCode's `/api/experimental/client-mcp`, limited to the 13-tool safe remote allowlist).
- **`chromiumPath`** uses your own Chromium build for managed mode; the pinned Chrome for Testing is used otherwise.
- **`headless`** hides the managed browser's window. Headed is the default so the person can watch.
- **`verifyBinary`** checks the pinned binary's SHA-256 at startup and at every use. Leave it on.
- **`storeId`, `extensionOrigins`** let an operator run the extension under their own browser store, instead of the
  vendor's listing. `storeId` is the store's id for the extension; each origin is `chrome-extension://` and the 32
  letters a to p Chrome derives from the extension's key. Both are passed to the relay as its own switches, and neither
  is needed to run against the vendor's extension.
- **`dataHome`, `relayPort`** explicitly select the relay data root (its token and pairing codes) and port for the mode
  this instance runs in. Real mode defaults to browse's data root (`~/.local/share/browse`) and port 19988; managed
  mode defaults to its own folder under the plugin's data directory and port 19991, so the two modes do not share a
  relay. Managed mode refuses to reuse or stop an existing relay it cannot verify as the pinned binary's managed relay,
  and never sends the relay token to an unverifiable relay.
- **`humanInput`** lets the relay move the pointer and type like a person. It is off by default, and the plugin writes
  `OPENCODE_BROWSER_HUMAN_INPUT=0` unless it is on: an agent that pretends to be a person is a stealth default this
  plugin refuses (decision 0054, rule 5.1). Turn it on only for a site that needs human-like motion, and know that the
  page can tell the difference.
- **`defaultTarget`** is a report-only diagnostic label. It does not select, bind or switch a browser target. The
  `browser` option selects the active mode, and `report` shows that mode's target plus the configured `defaultTarget`
  as report-only metadata.
- **`screenUrl`, `screenId`** point at a host screen coordinator's `/v1/screens` route (`screenUrl` or
  `METAL_SCREEN_URL`). Screen id resolution follows `options.screenId` > `METAL_BROWSER_SCREEN_ID` > automatic
  `kind: "cdp"` discovery from `GET /v1/screens` (preferring `id: "cdp"`, then `id: "browser"`, then the first
  available `kind: "cdp"` screen, cached for 15 seconds) > `METAL_SCREEN_ID` > `"default"`. When a coordinator is
  active, a peer X11 screen held by `holder: "agent"` causes zero lease contention with the browser's `cdp` screen,
  while `holder: "person"` or an active sensitive hand-off on any screen blocks reads and handoff, refuses captures
  (`CAPTURE_REFUSED`), and may wait until control returns. With a token, `METAL_SCREEN_TOKEN` carries it to the
  configured coordinator only and is never logged. Without a coordinator URL, the plugin stands alone: no coordinator
  request is made, while unclassified tools are still refused and the access level and your OpenCode rules still apply.

An unknown option, a wrong type or an unreadable value is refused with `OPTIONS_INVALID`, and the diagnostic report
says which option it was; the plugin stays loaded so you can read the report and fix it. The one exception is `access`: an invalid level
is refused at startup by the contract's access module, because a plugin may not fall back to a wider level.
