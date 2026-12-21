# Contract

What Browse is for, what its releases carry, what it takes from elsewhere and who runs it. The README carries the
same five lines in short.

## For

Browse gives an OpenCode agent the person's own Chromium browser through the browse extension: their tabs, their
logins and their 2FA. The plugin pins the `browse` MCP server and verifies its binary. When the person wants isolation,
it runs a separate Chromium with its own profile, signed out of every site, and stops it when the plugin unloads. The
plugin has no account and holds no credential of its own.

## Not for

- **Reading a page fetched over HTTP.** [`tavily-plugin`](https://github.com/we-the-rebel-alliance/tavily-plugin) does
  web search, page reading, site maps and cited research, with no browser and no profile.
- **Publishing the browse CLI's tarballs.** [`browse-binaries`](https://github.com/we-the-rebel-alliance/browse-binaries)
  mirrors the vendor's four tarballs byte for byte. This repository consumes the pinned executable and publishes the
  gzipped binaries it runs.
- **Running a service.** There is no server or database of ours. The plugin, the `browse` MCP server and any managed
  Chromium run on the person's machine, and the extension runs in the browser the plugin drives.

## Publishes

A `v*` tag publishes one GitHub Release, with these files:

| Artefact | What it is | Schema or API version |
|---|---|---|
| `we-the-rebel-alliance-browse-plugin-<version>.tgz` | the packed package: `dist/`, `skills/`, `assets/`, `bin/`, `manifest/`, `managed-extension/`, `vendor/LICENSE.browse`, `NOTICE`, `README.md`, `LICENSE` and `CHANGELOG.md`. The package is private, so the tarball is attached to the release and is not published to npm. | the plugin declaration at `capabilities.version` 1, checked by plugin-contract v0.0.0-beta |
| `conformance.json` | plugin-kit's conformance report for the tag: T0, and T1 on the tested host | plugin-contract v0.0.0-beta |
| `SHA256SUMS` | every asset the Release carries, each by bare name: the tarball, the report, the four native files, `LICENSE.browse` and `native.json` | `sha256sum` format |
| `browse-darwin-arm64.gz`, `browse-darwin-x64.gz`, `browse-linux-arm64-gnu.gz`, `browse-linux-x64-gnu.gz` | the gzipped browse executable for each target, built from the pin and attested | `native.json` schema 1, browse 0.4.0 |
| `LICENSE.browse` | the browse executable's licence | the vendor's MIT text |
| `native.json` | the tag's native inventory: each module's file, URL, size and SHA-256, and its executable's size and SHA-256 | schema 1 |

The tarball's `dist/` is committed; CI fails when it is not the bundle the sources make, and the reusable release publishes it as it is.

## Consumes

| Consumed | Version | Pin |
|---|---|---|
| `plugin-contract` | v0.0.0-beta | commit `06404083bb6a9f201e05c95410afefcbee0ca570` in `package-lock.json`; its access, accounts, manifest and register modules are built into `dist/` |
| the browse MCP server | 0.4.0 | `manifest/browse.json`: URL, size and SHA-256 for each of the four targets, mirrored by `we-the-rebel-alliance/browse-binaries` v0.4.0 |
| the browse extension | 0.1.1 | `manifest/extension.json`: `we-the-rebel-alliance/browser-extension` v0.1.1 (`extensionId` and each shipped file's size and SHA-256) |
| Chrome for Testing, for managed mode | 157.0.8103.38 | `manifest/chromium.json`: URL, size and SHA-256 for each of the four platforms |
| OpenCode's public plugin API | 2.6.4 | `@opencode/plugin` 2.6.4 in `package.json`, with the host range `>=2.5.1 <2.7.0` in the manifest |

A downloaded file is checked against its pinned size and SHA-256 before it is used, and the pinned binary is checked
again at every use when `verifyBinary` is on.

## Run by

- a person's own OpenCode, which installs a release tag with
  `opencode plugin add github:we-the-rebel-alliance/browse-plugin#v<version>`;
- the managed host, at the release `deploy` pins: v0.0.5 in `envs/prod.yaml` and `envs/staging.yaml`, in the `plugins:`
  block its snapshot is built from. That hosted pin moves to this repository's 0.0.11 line in its own change.

The `browse` MCP server, the relay and any managed Chromium run on the person's machine, and the extension runs in the
browser the plugin drives.
