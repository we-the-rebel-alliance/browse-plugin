# Configuration

The plugin's options live under its entry in `opencode.json`. Every option is optional; the defaults are the narrowest
that work.

<!-- generated:configuration -->
| Option | Type | Default | Description |
|---|---|---|---|
| `access` | `all` \| `ask-changes` \| `read-only` | `"all"` | How much browse's tools may do without asking: everything, ask before changes, or reads only. |
| `allowUntestedHost` | boolean | `false` | Start on an OpenCode release outside the supported range. |
| `path` | string | none | A browse binary to run instead of the pinned release. It is reported unverified and untested. |
| `browser` | `real` \| `managed` \| `device` | `"real"` | "real" drives the browser the person is signed in to; "managed" runs a separate Chromium with its own profile; "device" routes safe remote calls to a lent Chrome over the host's device bridge. |
| `chromiumPath` | string | none | A Chromium or Chrome for Testing binary for managed mode, instead of the pinned download. |
| `headless` | boolean | `false` | Run the managed browser headless. Headed by default, so the person can watch. |
| `verifyBinary` | boolean | `true` | Check the pinned binary's SHA-256 before running it. |
<!-- /generated:configuration -->

## Examples

A signed-in browser, everything allowed:

```json
{ "plugins": [{ "package": "github:we-the-rebel-alliance/browse-plugin#v0.0.7" }] }
```

Ask before every change:

```json
{ "plugins": [{ "package": "github:we-the-rebel-alliance/browse-plugin#v0.0.7", "options": { "access": "ask-changes" } }] }
```

Managed mode, headed, with a Chromium you built yourself:

```json
{
  "plugins": [
    {
      "package": "github:we-the-rebel-alliance/browse-plugin#v0.0.7",
      "options": { "browser": "managed", "chromiumPath": "/Applications/Chromium.app/Contents/MacOS/Chromium" }
    }
  ]
}
```

## What the options do

- **`access`** generates the default rules for every agent: `all` runs everything, `ask-changes` asks before a method
  that is not a read (the default in `device` mode), and `read-only` turns those methods off. The classes are in
  [access and tabs](reference/access.md).
- **`path`** runs a browse binary you name instead of the pinned release. It is reported unverified and untested; only
  the pinned release is checked against a digest.
- **`browser`** chooses `"real"` (the person's browser, through the extension), `"managed"` (a separate Chromium the
  plugin starts and stops), or `"device"` (a lent Chrome reached through the host's device bridge, limited to the safe
  remote tool allowlist).
- **`chromiumPath`** uses your own Chromium build for managed mode; the pinned Chrome for Testing is used otherwise.
- **`headless`** hides the managed browser's window. Headed is the default so the person can watch.
- **`verifyBinary`** checks the pinned binary's SHA-256 at startup and at every use. Leave it on.
- **`allowUntestedHost`** starts on an OpenCode release outside `>=2.4.1 <2.5.0`. Status says the host is untested.
  Leave it off.

An unknown option, a wrong type or an unreadable value is refused with `OPTIONS_INVALID`, and the diagnostic report
says which option it was; the plugin stays loaded so you can read the report and fix it. The one exception is `access`: an invalid level
is refused at startup by the contract's access module, because a plugin may not fall back to a wider level.
