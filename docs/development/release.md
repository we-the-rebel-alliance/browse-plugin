# Release

`v0.0.0-beta.1` is a beta release for OpenCode 2.6.7. An annotated tag `v<version>` on a green commit of `master` starts
`.github/workflows/release.yml` and publishes a GitHub Release.

## The tag

The tag names the package's version: `v0.0.0-beta.1` matches `"version": "0.0.0-beta.1"` in `package.json`, and the tag
must point at a commit on `master` whose `dist/` is current. The organisation's reusable release workflow checks the tag
and the version before it publishes anything; the committed `dist/` is what CI checked on that commit.

## What the workflow publishes

`.github/workflows/release.yml` has three jobs:

- `native` builds the four `browse-<platform>.gz` files with `scripts/build-native.mjs` at the tag, checks every asset
  against `manifest/native.json` with `scripts/verify-native.mjs`, attests the gzips and licence, and uploads them as
  the `native-files` artefact. It runs before the Release exists, so a build that does not match the committed pin
  publishes nothing.
- `release` calls `reusable-plugin-release.yml`, which creates a non-draft GitHub Release from the committed `dist/`
  with the packed tarball, `plugin-kit`'s conformance report, the four native files, `LICENSE.browse`, the tag-time
  `native.json` and `SHA256SUMS`. It names `native-files` as the reusable's `extra-artifact`, so those files join the
  release folder before `SHA256SUMS` is written: each sum names its file by bare name, the sums cover every asset the
  Release carries, and `sha256sum -c SHA256SUMS` passes in the folder a person downloads. The Release is created once,
  and no published asset is ever replaced. The reusable holds the only contents write token.
- `verify` reads the Release back the way a host reads it: it downloads every asset, proves them with
  `sha256sum -c SHA256SUMS`, and fails when the Release carries a file its sums do not name. It holds a read token and
  writes nothing.

Nothing is published to npm. Releases are unsigned by default (decision 0034): no signing key is needed, and a person
checks the files against `SHA256SUMS`. Every asset the release carries is named there, by bare name, including the
four `browse-<platform>.gz` files, `LICENSE.browse` and `native.json`.

## After the release

A person installs the tag:

```sh
opencode plugin add github:we-the-rebel-alliance/browse-plugin#v0.0.0-beta.1
```

The plugin downloads and verifies the native file for the platform on first use.
