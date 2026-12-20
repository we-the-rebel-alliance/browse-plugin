# Configuration

The plugin's options live under its entry in `opencode.json`. Every option is optional; the defaults are the narrowest
that work.

<!-- generated:configuration -->
| Option | Type | Default | Description |
|---|---|---|---|
| `access` | `all` \| `ask-changes` \| `read-only` | `"all"` | How much browse's tools may do without asking: everything, ask before changes, or reads only. |
| `allowUntestedHost` | boolean | `false` | Start on an OpenCode release outside the supported range. |
| `path` | string | none | A browse binary to run instead of the pinned release. It is reported unverified and untested. |
| `browser` | `real` \| `managed` \| `device` | `"real"` | "real" drives the browser the person is signed in to; "managed" runs a separate Chromium with its own profile; "device" uses a remote desktop browser lent over OpenCode's /api/experimental/client-mcp. |
| `chromiumPath` | string | none | A Chromium or Chrome for Testing binary for managed mode, instead of the pinned download. |
| `headless` | boolean | `false` | Run the managed browser headless. Headed by default, so the person can watch. |
| `verifyBinary` | boolean | `true` | Check the pinned binary's SHA-256 before running it. |
| `storeId` | string | none | A browser store id the relay accepts a store extension from; sets OPENCODE_BROWSER_STORE_ID. |
| `extensionOrigins` | array | none | The extension origins the relay accepts, each "chrome-extension://" and 32 letters a to p; sets OPENCODE_BROWSER_EXTENSION_ORIGINS. |
| `dataHome` | string | none | browse's data root, where the relay token and pairing codes live; sets OPENCODE_BROWSER_HOME. |
| `relayPort` | integer | none | The relay's port; sets OPENCODE_BROWSER_PORT. Omitted, browse's default 19988. |
| `humanInput` | boolean | `false` | Let the relay move the pointer and type like a person. Off by default: an agent that pretends to be one is a stealth default this plugin refuses. |
| `defaultTarget` | `host` \| `real` \| `managed` \| `device` | none | The browser target a new tab binds to. Omitted, the target the mode implies. |
| `screenUrl` | string | none | A host screen coordinator's /v1/screens base URL, such as http://127.0.0.1:8787; METAL_SCREEN_URL when omitted. Without one, nothing is coordinated and the plugin stands alone. |
| `screenId` | string | none | The host coordinator's screen id for this browser screen (METAL_BROWSER_SCREEN_ID when omitted; otherwise auto-discovers a cdp screen via GET /v1/screens, falling back to METAL_SCREEN_ID or "default"). |
<!-- /generated:configuration -->

## Examples

A signed-in browser, everything allowed:

```json
{ "plugins": [{ "package": "github:we-the-rebel-alliance/browse-plugin#v0.0.13" }] }
```

Ask before every change:

```json
{ "plugins": [{ "package": "github:we-the-rebel-alliance/browse-plugin#v0.0.13", "options": { "access": "ask-changes" } }] }
```

Managed mode, headed, with a Chromium you built yourself:

```json
{
  "plugins": [
    {
      "package": "github:we-the-rebel-alliance/browse-plugin#v0.0.13",
      "options": { "browser": "managed", "chromiumPath": "/Applications/Chromium.app/Contents/MacOS/Chromium" }
    }
  ]
}
```

## What the options do

- **`access`** generates the default rules for every agent: `all` runs everything, `ask-changes` asks before a method
  that is not a read (the default in `device` mode), and `read-only` turns those methods off. See the README's table.
- **`path`** runs a browse binary you name instead of the pinned release. It is reported unverified and untested; only
  the pinned release is checked against a digest.
- **`browser`** chooses `"real"` (the person's browser, through the extension), `"managed"` (a separate Chromium the
  plugin starts and stops), or `"device"` (a lent Chrome over OpenCode's `/api/experimental/client-mcp`, limited to the
  13-tool safe remote allowlist).
- **`chromiumPath`** uses your own Chromium build for managed mode; the pinned Chrome for Testing is used otherwise.
- **`headless`** hides the managed browser's window. Headed is the default so the person can watch.
- **`verifyBinary`** checks the pinned binary's SHA-256 at startup and at every use. Leave it on.
- **`allowUntestedHost`** starts on an OpenCode release outside `>=2.5.1 <2.7.0`. Status says the host is untested.
  Leave it off.
- **`storeId`, `extensionOrigins`** let an operator run the extension under their own browser store, instead of the
  vendor's listing. `storeId` is the store's id for the extension; each origin is `chrome-extension://` and the 32
  letters a to p Chrome derives from the extension's key. Both are passed to the relay as its own switches, and neither
  is needed to run against the vendor's extension.
- **`dataHome`, `relayPort`** move browse's data root (its relay token and pairing codes) and the relay's port. Set both
  when one machine runs several browsers side by side, so their relays and tokens do not collide. Omitted, the relay
  keeps its own defaults (`~/.local/share/browse` and port 19988).
- **`humanInput`** lets the relay move the pointer and type like a person. It is off by default, and the plugin writes
  `OPENCODE_BROWSER_HUMAN_INPUT=0` unless it is on: an agent that pretends to be a person is a stealth default this
  plugin refuses (decision 0054, rule 5.1). Turn it on only for a site that needs human-like motion, and know that the
  page can tell the difference.
- **`defaultTarget`** is the target a new tab binds to when the install can drive more than one: `host` (a hosted screen
  coordinator's screen), `real`, `managed` or `device`. `status` and `report` list the targets available and the one a
  new tab binds.
- **`screenUrl`, `screenId`** point at a host screen coordinator's `/v1/screens` route (`screenUrl` or
  `METAL_SCREEN_URL`). Screen id resolution follows `options.screenId` > `METAL_BROWSER_SCREEN_ID` > automatic
  `kind: "cdp"` discovery from `GET /v1/screens` (preferring `id: "cdp"`, then `id: "browser"`, then the first
  available `kind: "cdp"` screen, cached for 15 seconds) > `METAL_SCREEN_ID` > `"default"`. When a coordinator is
  active, a peer X11 screen held by `holder: "agent"` causes zero lease contention with the browser's `cdp` screen,
  while `holder: "person"` or an active sensitive hand-off on any screen refuses captures (`CAPTURE_REFUSED`) and blocks
  writes until control returns. With a token, `METAL_SCREEN_TOKEN` carries it and is never logged. Without a
  coordinator URL, the plugin stands alone: no request is made and the tools are the server's own.

An unknown option, a wrong type or an unreadable value is refused with `OPTIONS_INVALID`, and the diagnostic report
says which option it was; the plugin stays loaded so you can read the report and fix it. The one exception is `access`: an invalid level
is refused at startup by the contract's access module, because a plugin may not fall back to a wider level.
