# Managed browser

Managed mode runs a separate Chromium with its own persistent profile and its own separate relay. The plugin starts
the browser and stops it when it unloads. The profile starts signed out, but it persists between runs, so it can gain sign-ins
if the person signs in there later and those sign-ins stay in that managed profile. It is not a guarantee that the
profile can never be signed in.

Managed mode defaults to a separate relay port (19991) and a relay data folder under the plugin's own data directory,
so it does not share the real-mode relay (port 19988 and browse's own data root). Set `relayPort` and `dataHome` to
select another relay explicitly. Managed mode refuses to start if a relay is already running on its selected port and
never reuses, trusts or stops an unverifiable relay.

Pairing starts the relay before it prints a code. When pairing stops, times out or exits without a code, the plugin
keeps a provisional claim and waits briefly for a daemonised relay that binds after the pairing process exits. A quiet
port does not prove that a late relay will not bind, so the exact claim is retained while a process from that pairing
is alive or its liveness is unknown; a later start refuses with `RELAY_STOP_FAILED` until reconciliation, while a
disposal retries. Positive liveness proof that no process from the pairing remains, or that a verified relay's pid is
gone, releases the stale claim so the next stop or start recovers. A late relay verified as this plugin's pinned
managed relay is stopped only through browse's own shutdown; a foreign, unverifiable or other live instance's relay is
never stopped. A verified relay whose shutdown cannot be confirmed stays owned so a later stop or start can retry it.
Ownership is held in memory: after the plugin process ends, an existing relay is not inferred to belong to this plugin
and managed mode refuses it rather than stopping it.

Managed mode follows the same permission rules as real mode: reads, human `handoff` and interactive browser actions
follow your OpenCode permission rules. Uploads, deletions and the plugin's own exports ask every time. A download that
a page starts after a click follows your rules for clicking (browse has no option to block downloads in the managed
profile). Unclassified tools are refused with `DIRECT_ROUTE_REFUSED`.

## Turn it on

```json
{
  "plugins": [
    {
      "package": "github:we-the-rebel-alliance/browse-plugin#v0.0.0-beta.1",
      "options": { "browser": "managed" }
    }
  ]
}
```

`/browse-install-browser` downloads and verifies the pinned Chrome for Testing. The plugin pairs its own extension copy,
so there is no extension to install in the person's browser.

## Use your own Chromium

Set `chromiumPath` to a Chromium or Chrome for Testing binary. A branded Google Chrome build is refused with
`CHROMIUM_BRANDED`. A person's own build is reported unverified.

## Headless

`headless` hides the managed browser's window. Headed is the default, so the person can watch. Recording still needs
`ffmpeg` on `PATH` when an agent opens the tab.

## When it does not start

Run `/browse-doctor`. It reports the browser state, the pinned version, the profile and the last error. If the pinned
build is missing, run `/browse-install-browser`; if the browser failed, read the error in the report and run the doctor
again after fixing it.
