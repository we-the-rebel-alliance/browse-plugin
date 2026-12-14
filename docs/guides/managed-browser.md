# Managed browser

Managed mode runs a separate Chromium with its own profile. The plugin starts it and stops it when it unloads. The
profile starts signed out of every site.

## Turn it on

```json
{
  "plugins": [
    {
      "package": "github:we-the-rebel-alliance/browse-plugin#v0.0.10",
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
