# CI

Every job runs on the organisation's public self-hosted runner, `boxd-public`. The actions belong to the reusable
workflows in `we-the-rebel-alliance/.github`, each pinned to the commit this repository reviewed
(`494b0603415be54b4028b4c33e4f64b1a3d98266`).

## The `ci` workflow

`.github/workflows/ci.yml` runs on a pull request, on a push to `master`, in a merge queue and by hand. It has three
jobs:

- `plugin` calls `reusable-plugin-ci.yml` with `runner: boxd-public` and `install: true`. The called workflow runs the
  `check` job (lint, typecheck, the committed `dist/`, the unit suite on Node, `plugin-kit check` and the generated
  docs check), the `docs` job (`mkdocs build --strict`), `actionlint`, the OpenCode install smoke test, and its own
  aggregate. A called workflow's checks report as `<caller> / <callee>`, so they appear as `plugin / check`,
  `plugin / docs`, `plugin / actionlint` and `plugin / install`.
- `suite` installs Node 24 and Bun 1.4.4, restores the MCP wrapper's executable bit, fetches the pinned browse binary
  with `npm run bin:ensure`, and runs the suites the reusable does not: `npm run test:pack`, `npm run test:skills` and
  `npm run test:parity`. They need Bun and the binary, which the reusable's code gate does not install.
- `ci` is the one check the branch rule requires. It runs always, needs `plugin` and `suite`, and fails unless each
  one succeeded. It is never the name of a calling job, because a called workflow would report `ci / ci` and the
  ruleset requires exactly `ci`.

The concurrency group is `ci-${{ github.workflow }}-${{ github.ref }}`, and a run on any ref but `master` cancels the
one before it.

## The `docs` workflow

`.github/workflows/docs.yml` calls `reusable-docs-publish.yml` with `runner: boxd-public`, and grants `pages: write` and
`id-token: write` on the calling job. The reusable builds the site with the pinned `docs/requirements.txt` and deploys
it to GitHub Pages only on a push to `master`. A manual run builds the site and stops.

## The `release` workflow

`.github/workflows/release.yml` runs on a `v*` tag. Its `release` job calls `reusable-plugin-release.yml` with
`contents: write`; its `native` job builds and verifies the four platform files before any Release exists, and its
`attach` job adds them to the Release. See [release](release.md).

## Locally

Run the same checks before a pull request:

```sh
npm ci --ignore-scripts
npm run check
npm run test:host
```

`npm run check` runs the lint, fetches the pinned binary, and runs every gate the reusable CI runs locally. For the
site, install `docs/requirements.txt` in a virtual environment and run `mkdocs build --strict`.
