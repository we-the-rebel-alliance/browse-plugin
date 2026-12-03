# Troubleshooting

Start with `/browse-status`. It shows the binary, relay, extension and the one next step. `/browse-doctor` reads the
same state and prints what to do next; it never runs a vendor command, because browse 0.1.5 removed `browse doctor`.

## The binary is missing or unverified

Run `/browse-install`, then restart OpenCode. On a platform with no pinned build, set `path` to a browse binary you
built or trust; it is reported unverified and untested.

## The relay is stopped

The first browser call starts it. If the extension is not connected, pair it with the `Pair:` command `/browse-doctor`
prints. An extension that is out of date says so in `status`.

## A browse MCP entry conflicts

If `mcp.servers.browse` in your config is not this plugin's command, its tools are denied. Remove or rename the entry,
then restart OpenCode. An older `opencode-browser` entry is denied for the same reason. The plugin registers the server
with `OPENCODE_BROWSER_TOOLS=plain`, browse's plain browser tools, so the tools it classifies are the ones that run.

## Managed mode will not start

`/browse-install-browser` downloads and verifies the pinned Chrome for Testing. `chromiumPath` uses your own Chromium;
branded Google Chrome is refused. The managed profile starts signed out.

## Recording needs ffmpeg

An agent-opened tab records through CDP and needs `ffmpeg` on `PATH`. A tab the person lends records through the
toolbar button and needs nothing.

## Read the code

Every failure starts with a code. The [errors reference](../reference/errors.md) lists the contract's codes and
browse's own codes, with the next step for each.
