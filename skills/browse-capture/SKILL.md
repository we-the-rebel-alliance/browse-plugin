---
name: browse-capture
description: "Record or capture a browser session with browse: a tab video, a redacted HAR of an authenticated flow, a screenshot, or the tab's own console. Use when the deliverable is a video, a HAR, a screenshot or a page's errors."
---

# Captures: recordings, network, console, screenshots

Captures are real page content: a recording shows whatever is on the tab, and a HAR holds request and response bodies.
Credential-bearing fields become `[redacted]`, not values, but everything else (names, addresses, messages, personal
data) stays in clear. Write artifacts outside the repository, in a folder you own.

The capture tools run without asking by default. That does not make them free: say in one sentence what will be
captured and where it will be written before the call, and tell the person what the result holds. If they want them to
ask or stay off, they add a rule for that agent (`browse_network`, `browse_recording`, `browse_screenshot` or
`browse_console`) with `"effect": "ask"` or `"deny"`.

Get the exact inputs from `search({ namespace: "browse", query })` in Code Mode before the first call; never guess a
field.

## Recording the tab

`browse_recording` with `action: "start"` needs `path`, ending in `.mkv`, `.webm` or `.mp4`. `.mkv` writes MJPEG
Matroska directly at device resolution and needs nothing; `.webm` (VP8) and `.mp4` (H.264) are transcoded with
**ffmpeg on PATH** when the recording stops. If ffmpeg is missing, `/browse-status` says so: ask the person to install
it or record to `.mkv`. Do not start a transcoded recording you know will fail.

Then `action: "stop"` finalizes it and returns the path, its bytes, its duration and its frame count; `action:
"cancel"` discards it. One recording per tab, and it stops itself after `maxDurationMs` or when the tab closes.

Recording shows only the page. A handoff during a recording shows a system notification instead of the card. Inspect
the file you produced (open it, or check its size and duration) before reporting it as done, and report the path you
actually tested.

## Capturing an API flow

One capture per tab. `browse_network` `action: "start"` with a `urlFilter` such as `/api/`, `resourceTypes: ["XHR",
"Fetch"]`, and `bodies: true` (the default). Do the flow, then `action: "stop"`: it returns every exchange (method,
URL, headers, status, bodies), up to 1000 requests. `action: "status"` returns counters only, and `action: "cancel"`
discards the capture.

JSON, form and multipart bodies come back as text (1 MB each, 25 MB per capture); other bodies (HTML, scripts, CSS,
images) are only described, since they cannot be checked for credentials. Credentials are always redacted:
authorization and API-key headers, cookie values, secret-named fields and token-like path segments.

Capture a flow at least twice with different inputs when you need to tell constants from parameters. Inspect what came
back, write one typed request per observed flow, then verify each with a harmless live call.

A capture blocks sensitive authenticated requests while it runs, and leaving one running is a privacy cost: stop it as
soon as the flow is done. It ends itself after `maxDurationMs`.

## The tab's console

`browse_console` is off by default because it enables a CDP domain that pages (and bot checks) can detect. `action:
"start"`, reproduce, then `action: "read"` returns the buffered entries oldest first (`errorsOnly`, `filter`, `since`
and `limit` narrow them) and drops what it returned. `action: "stop"` ends it. The buffer keeps the newest 1000.

## Screenshots

`browse_screenshot` returns the viewport, the full page, one element (a ref or selector) or a rectangle. Inline images
are scaled down; `path` saves the file instead and returns its size. `browse_screenshot_diff` compares a fresh
screenshot with a baseline PNG and returns what changed, which is a cheap way to check that an action did something.

Compare the picture with what you expected before reporting it: a screenshot of the wrong tab proves nothing.

## What not to do

- Never capture a page the person did not ask about, and never leave a capture or a recording running "just in case".
- Never write an artifact into the repository or a folder that is committed.
- Never put a captured value into a message, a commit, a test fixture or a script.
- Never record a tab that is showing a payment, a password manager or a private message without saying so first.
