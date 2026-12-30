# Installation

## Requirements

- OpenCode `2.6.7` (other releases start and report untested status; only a missing required host API is refused).
- Node is not needed: the plugin uses Node on `PATH` when available, and otherwise starts its MCP wrapper with OpenCode's own runtime.
- macOS arm64 or x64, or Linux x64 or arm64, for the pinned binary.
- The browse extension, paired once, for real mode. Managed mode pairs its own copy.

## Install the plugin

```sh
opencode plugin add github:we-the-rebel-alliance/browse-plugin#v0.0.15
```

The binary is downloaded and verified on first use at `access: "all"` (the default), or with `/browse-install` at any
access level. It is about 5 to 7 MB.

The plugin needs no account and no OAuth flow. Browse is local and account-free: there is no provider sign-in, no
`/connect` entry and no connection step, and it never asks for the browser profile's own logins.

Under `access: "all"` (the default), every non-denied tool is allowed by default and follows your OpenCode permission
rules; an `ask` or `deny` rule always applies. `ask-changes` asks before every mutating call with no saved answer, and
`read-only` denies them with no prompt. Uploads, deletions, human `handoff` and exports are mutating. A download that a
page starts after a click follows your rules for clicking. Unclassified tools are refused with
`DIRECT_ROUTE_REFUSED`. Managed mode uses its own separate relay (port 19991 and
its own data folder by default) and its own persistent profile, which starts signed out but can gain sign-ins if the
person signs in there.

## Pair the extension

In real mode, pair the browse extension once: run `browse pair` in a terminal and enter the code on the extension's
options page. `/browse-doctor`'s next step says whether the extension is connected. Managed mode pairs its own copy.

## Managed mode

Managed mode needs its own Chrome for Testing. `/browse-install-browser` downloads and verifies the pinned build, about
195 to 210 MB. A person who already has a Chromium build can set `chromiumPath` instead; a branded Google Chrome is
refused.

## Next

Continue with the [quick start](quick-start.md), or read the options in [configuration](../configuration.md).
