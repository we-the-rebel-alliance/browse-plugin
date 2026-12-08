# Captures and recording

The browse server has tools for traffic, video, the tab's own console and screenshots. They are the server's own tools,
not plugin methods.

## Traffic

`network` captures one tab's requests and responses and redacts credentials to `[redacted]`. JSON, form and multipart
bodies come back as text; other bodies are only described. The capture is an export, so `ask-changes` asks before it
runs and `read-only` turns it off. It ends itself after `maxDurationMs`, and a second capture on the same tab must wait
for the first to stop or be cancelled.

## Video

`recording` records a tab through the CDP screencast. `.mkv` writes MJPEG Matroska directly at device resolution and
needs nothing; `.webm` and `.mp4` are transcoded with `ffmpeg` when the recording stops, so check it is on `PATH` first.
One recording per tab; `stop` returns the file's path, size, duration and frame count, and `cancel` discards it.

## The tab's console

`console` is off by default, because it enables a CDP domain that pages and bot checks can detect. Start it, reproduce,
read what it captured, then stop it. The buffer keeps the newest 1000 entries.

## Screenshots

`screenshot` returns the viewport, the full page, one element or a rectangle, or saves a file with `path`.
`screenshot_diff` compares a fresh screenshot with a baseline and returns what changed, which is a cheap check that an
action did something.

## Check readiness

`/browse-status` and `/browse-doctor` report whether recording is ready. If `ffmpeg` is missing, install it on `PATH`
and run the doctor again. An artefact is written where the `path` argument says; keep it out of the repository.
