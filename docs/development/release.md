# Release

A release is a GitHub Release on a `v*` tag. The lead cuts the tag with `npx plugin-kit release <version>` on a
master commit that CI passed.

## The tag

The tag names the package's version. A `v0.0.7` tag must match `"version": "0.0.7"` in `package.json`, and the tag must
point at a commit on `master` whose `dist/` is current. The organisation's reusable release workflow checks the tag and
the version before it publishes anything; the committed `dist/` is what CI checked on that commit.

## What the workflow publishes

`.github/workflows/release.yml` has three jobs:

- `native` builds the four `browse-<platform>.gz` files with `scripts/build-native.mjs` at the tag, checks every asset
  against `manifest/native.json` with `scripts/verify-native.mjs`, attests the gzips and licence, and uploads them as an
  artifact. It runs before the Release exists, so a build that does not match the committed pin publishes nothing.
- `release` calls `reusable-plugin-release.yml`, which creates a non-draft GitHub Release from the committed `dist/`
  with the packed tarball, `plugin-kit`'s conformance report and `SHA256SUMS`. Each sum names its file by bare name, so
  `sha256sum -c SHA256SUMS` passes in the folder a person downloads. The reusable holds the only contents write token
  for the release files.
- `attach` adds the four native files, `LICENSE.browse` and the tag-time `native.json` to the Release that `release`
  created, then rewrites `SHA256SUMS` over every asset the Release carries and uploads it with `--clobber`. The reusable
  writes its sums before the native files exist, so they name only the tarball and `conformance.json`; a host refuses a
  release with a file its sums do not name, and `attach` makes the final release 1:1 before anyone downloads it.

Nothing is published to npm. Releases are unsigned by default (decision 0034): no signing key is needed, and a person
checks the files against `SHA256SUMS`. Every asset the release carries is named there, by bare name, including the
four `browse-<platform>.gz` files, `LICENSE.browse` and `native.json`.

## After the release

A person installs the tag:

```sh
opencode plugin add github:we-the-rebel-alliance/browse-plugin#v<version>
```

The plugin downloads and verifies the native file for the platform on first use.
