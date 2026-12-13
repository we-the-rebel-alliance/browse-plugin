# Errors

Every failure starts with a code: `CODE: What happened. Next step: What to do.` The contract's codes come from
plugin-contract; browse adds its own for the binary, relay, extension and managed browser.

## The contract's codes

| Code | Meaning |
|---|---|
| `NEEDS_SIGN_IN` | the account is not signed in |
| `SCOPE_MISSING` | the call needs a scope the person has not confirmed |
| `ACCOUNT_REQUIRED` | the plugin serves several accounts and the call names none |
| `ACCOUNT_UNKNOWN` | the call names an alias the plugin does not serve |
| `ACCOUNT_MISMATCH` | the item belongs to another account |
| `CURSOR_INVALID` | the cursor is malformed, or belongs to another source, account or scope |
| `CURSOR_EXPIRED` | the provider no longer keeps the history the cursor names |
| `RATE_LIMITED` | the provider asked the plugin to slow down |
| `BUDGET_EXCEEDED` | the read would cost more than the person allows |
| `SOURCE_DISABLED` | the person turned this source or action off |
| `TOO_LARGE` | the answer is larger than the source's maxBytes |
| `INPUT_INVALID` | the input does not match the method's schema |
| `SOURCE_UNKNOWN` | the plugin declares no such source |
| `SCHEMA_VIOLATION` | an answer does not keep the contract's shape |
| `PERMISSION_DENIED` | the person's grant does not cover the call, or the person declined the change |
| `PLAN_INVALID` | the plan is missing, or belongs to another method |
| `PLAN_USED` | the plan was already used by an earlier commit |
| `GRANT_INVALID` | the action grant did not verify, or was already spent |
| `HOST_UNTESTED` | OpenCode is outside the plugin's tested range |
| `OPTIONS_INVALID` | the plugin's options do not match their schema |
| `UNAVAILABLE` | the provider could not be reached |

## Browse's own codes

| Code | Meaning |
|---|---|
| `SERVER_NOT_REGISTERED` | the `browse` MCP server could not be registered; restart OpenCode |
| `SERVER_LEGACY` | an older `opencode-browser` server is still configured; remove that entry and restart |
| `BINARY_MISSING` | the pinned binary is not installed; run `/browse-install` |
| `BINARY_UNVERIFIED` | the binary does not match its pinned SHA-256 or its file mode; reinstall it |
| `UNSUPPORTED_PLATFORM` | this platform has no pinned binary; set `path` to your own |
| `RELAY_FAILED` | the browse relay reported an error; run `/browse-doctor` |
| `RELAY_NOT_OURS` | the relay on the port belongs to another installation, so it is left alone |
| `RELAY_STOP_FAILED` | the relay could not be stopped; see `/browse-doctor` |
| `STATUS_UNAVAILABLE` | the status report could not be read; restart OpenCode |
| `NOT_INSTALLED` | there is no pinned binary to identify the relay; reinstall the plugin |
| `CHROMIUM_MISSING` | managed mode's Chrome for Testing is not installed; run `/browse-install-browser` |
| `CHROMIUM_INVALID` | the Chrome for Testing download is not the pinned file; reinstall it |
| `CHROMIUM_BRANDED` | the named Chromium is a branded build managed mode does not run; set `chromiumPath` to a Chromium build |
| `CHROMIUM_UNSUPPORTED` | this platform has no pinned Chrome for Testing; set `chromiumPath` |
| `CHROMIUM_DOWNLOAD_FAILED` | the Chrome for Testing download failed; try again |
| `CHROMIUM_EXTRACT_FAILED` | the Chrome for Testing archive could not be extracted; try again |
| `CHROMIUM_UNVERIFIED` | the Chrome for Testing download does not match its pin; reinstall it |
| `CHROMIUM_INSTALL_FAILED` | managed mode's browser could not be installed; run `/browse-doctor` |
| `EXTENSION_UNVERIFIED` | the managed extension copy does not match its pin; reinstall the plugin |
| `DEVICE_UNAVAILABLE` | a call to the person's Chrome did not reach the desktop app, the host ended it without the desktop's answer (offline, timed out, held, cancelled or refused), its answer could not be read, or the host published no engine seal to check it against; check the app is open and lends its Chrome |
| `DEVICE_TOOL_REFUSED` | a browser tool is outside the safe remote tool allowlist in device mode and cannot run on a remote browser, or an allowed tool was asked to save a file on the person's computer (`screenshot` with `path`) |
| `CAPTURE_REFUSED` | a capture tool (`screenshot`, `screenshot_diff`, starting a `recording`, or `pdf`) was refused because a hand-off is in flight or ended without an answer, the page was seen to hold password, one-time-code or payment fields, or screen state could not be verified; or a hand-off was refused because a recording is still running |
| `COMPUTER_UNAVAILABLE` | while `computer` is declared, the host published no engine seal, its computer control bridge did not answer or refused, its reply was unsealed or named no known control holder or hand-off outcome, or a wait ended while a person still holds the screen; check that the host screen proxy is running |
| `SCREEN_UNAVAILABLE` | the host's `/v1/screens` coordinator did not answer, answered a screen state this plugin cannot read, or refused the request; check that the coordinator is running and `screenUrl` (or `METAL_SCREEN_URL`) points at it |
| `CONTROL_HELD_BY_PERSON` | a person holds the screen's control lease, so the agent did not take control, or a wait ended while they still held it; wait for them to hand back, or call `handoff` |
| `SENSITIVE_HANDOFF_ACTIVE` | a sensitive hand-off is open on the screen, so the agent did not take control; wait for the person to finish the sensitive step |
