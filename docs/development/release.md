# Release

A release is a GitHub Release on a `v*` tag. The lead cuts the tag with `npx plugin-kit release <version>` on a
master commit that CI passed.

## The tag

The tag names the package's version. A `v0.0.0` tag must match `"version": "0.0.0"` in `package.json`, and the tag
must point at a commit whose `dist/` is current.

## What the workflow publishes

`.github/workflows/release.yml` has three jobs:

- `check` re-runs `npm run check` on the tag with a read-only token, then packs the tarball, writes the conformance
  report and `SHA256SUMS`, and checks the files against the sums. Each sum names its file by bare name, so
  `sha256sum -c SHA256SUMS` passes in the folder a person downloads.
- `native` runs `scripts/build-native.mjs` at the tag and checks every asset against `manifest/native.json` with
  `scripts/verify-native.mjs`. It attests the gzips and `LICENSE.browse`.
- `publish` holds the only contents write token. It creates the GitHub Release with the packed tarball,
  `conformance.json`, `SHA256SUMS`, the four `browse-<platform>.gz` files, `LICENSE.browse` and the tag-time
  `native.json`.

There is no owner upload. The release carries exactly the files the workflow built and verified.

## After the release

A person installs the tag:

```sh
opencode plugin add github:we-the-rebel-alliance/browse-plugin#v<version>
```

The plugin downloads and verifies the native file for the platform on first use.
