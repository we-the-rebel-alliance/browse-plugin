# Installation

## Requirements

- OpenCode `>=2.5.1 <2.7.0`, tested on `2.6.4`.
- macOS arm64 or x64, or Linux x64 or arm64, for the pinned binary.
- The browse extension, paired once, for real mode. Managed mode pairs its own copy.

## Install the plugin

```sh
opencode plugin add github:we-the-rebel-alliance/browse-plugin#v0.0.12
```

The binary is downloaded and verified on first use at `access: "all"` (the default), or with `/browse-install` at any
access level. It is about 5 to 7 MB.

The plugin needs no account and no OAuth flow. Browse is local: there is no `/connect` entry and it never asks for the
browser profile's own logins.

## Pair the extension

In real mode, pair the browse extension once: run `browse pair` in a terminal and enter the code on the extension's
options page. `/browse-doctor`'s next step says whether the extension is connected. Managed mode pairs its own copy.

## Managed mode

Managed mode needs its own Chrome for Testing. `/browse-install-browser` downloads and verifies the pinned build, about
195 to 210 MB. A person who already has a Chromium build can set `chromiumPath` instead; a branded Google Chrome is
refused.

## Next

Continue with the [quick start](quick-start.md), or read the options in [configuration](../configuration.md).
