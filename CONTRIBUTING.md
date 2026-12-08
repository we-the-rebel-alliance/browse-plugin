# Contributing

Browse is one of the `we-the-rebel-alliance` plugins and follows
[the plugin standard](https://github.com/we-the-rebel-alliance/plugin-contract/blob/master/docs/reference/plugin-standard.md).
Read [AGENTS.md](AGENTS.md) first; it says how the repository is laid out and what the rules are.

## Before a pull request

You need Node 24. The contract is a public repository; the committed `package-lock.json` records it over HTTPS, so a
fresh `npm ci` needs no SSH key.

```sh
npm ci --ignore-scripts
npm run check          # lint, fetches the pinned binary, then typecheck, bundle, unit (Vitest), pack, skills/parity host, kit checks
npm run test:host      # the plugin in a real OpenCode 2.4.5 host (slow)
```

`npm run check` must pass with no findings. `npm run bundle` writes the committed `dist/`; CI fails when it is stale (`npm run bundle && git diff --exit-code dist/`), so commit the built files with a source change. The kit's T0 and T1 are hard gates: the namespace line, the skill
descriptions, the manifest, the generated docs, the real host, the access levels and the forbidden patterns. The host
suite needs the pinned binary, which `npm run check` fetches, and fails without it rather than skipping a test.

## Changing a tool

The browser tools belong to the browse server. To classify a new one, add it to `capabilities.methods` in
`package.json`, refresh `test/fixtures/live-tools.json` from the release's `tools/list`, then run `npm run drift` and
`npm run docs`. The fixture is captured with `OPENCODE_BROWSER_TOOLS=plain`, the surface the plugin registers.

## Releasing and native assets

A `native` job builds the four `browse-<platform>.gz` files with `scripts/build-native.mjs` at the tag before any Release
exists, and `scripts/verify-native.mjs` checks every asset against `manifest/native.json`: the committed size and
SHA-256, and the decompressed executable's size and SHA-256. It attests the gzips and licence, and uploads them as the
`native-files` artifact. The organisation's reusable release workflow then creates the Release from the committed
`dist/` with the package tarball, `conformance.json`, the native files and bare-name `SHA256SUMS` over all of them; the
workflow names them as its `extra-artifact`, so there is no owner upload and no asset is ever replaced.

## A pull request

- One change per pull request, with the manifest's declaration and its code and tests.
- Conventional commits.
- The body says what changed, why, and the exact checks you ran.
