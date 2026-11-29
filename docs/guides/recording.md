# Captures and recording

The browse server has tools for traffic, video and the flight recorder. They are the server's own tools, not plugin
methods.

## Traffic

`network` captures requests and responses for a session and redacts credentials to `${BC_SECRET_N}` or
`${BC_REDACTED_N}` references. The capture is an export, so `ask-changes` asks before it runs and `read-only` turns it
off.

## Video

`recording` records a tab. A tab an agent opened records through CDP and needs `ffmpeg` on `PATH`. A tab the person
lends records through the extension's toolbar button and needs nothing.

## Flight recorder

`flight_recorder` keeps the recent history of a session so an agent can inspect what happened without recording the
whole run.

## Stored site secrets

`secrets_list` and `secrets_status` read the names and state of the browse server's stored site secrets. `secrets_run`
and `secrets_refresh` use them; both are admin calls. The plugin never reads a value, and the server redacts captured
credentials in `network` output.

## Check readiness

`/browse-status` and `/browse-doctor` report whether recording is ready. If `ffmpeg` is missing, install it on `PATH`
and run the doctor again.
