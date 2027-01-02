# CI

Every job runs on the organisation's public self-hosted runner, `boxd-public`, and every action is pinned to a full
commit. The reusable workflows come from `we-the-rebel-alliance/.github`, each pinned to the commit this repository
reviewed: `reusable-plugin-ci.yml` at `b05dc2ef3d171ecce412b4bae157f82f879744ac`, and `reusable-plugin-release.yml` at
`676c58ee37ae4d3661ffca68150f37bfe84adabc`, the commit that adds its `extra-artifact` input.

## The `ci` workflow

`.github/workflows/ci.yml` runs on a pull request, on a push to `master`, in a merge queue and by hand. It has six
jobs:

- `plugin` calls `reusable-plugin-ci.yml` with `runner: boxd-public`, `install: true` and `opencode-version: "2.6.7"`.
  The called workflow runs the
  `check` job (lint, typecheck, the committed `dist/`, the unit suite on Node, `plugin-kit check` and the generated
  docs check), the `docs` job (`mkdocs build --strict`), `actionlint`, the OpenCode install smoke test, and its own
  aggregate. A called workflow's checks report as `<caller> / <callee>`, so they appear as `plugin / check`,
  `plugin / docs`, `plugin / actionlint` and `plugin / install`.
- `suite` installs Node 24, takes Bun from the runner (see below), restores the MCP wrapper's executable bit, fetches
  the pinned browse binary
  with `npm run bin:ensure`, and runs the suites the reusable does not: `npm run test:pack` and `npm run test:host`.
  They need Bun and the binary, which the reusable's code gate does not install.
- `brand` runs `node scripts/brand-guard.mjs`, which reads the repository's own text and its paths and fails on a
  platform product name (principle 4.5). Generated and vendored output is out of its scope, as it is for the
  organisation's own brand rule.
- `docs` builds the site with the pinned `docs/requirements.txt` and `mkdocs build --strict`, then proves the built site
  carries its self-hosted OpenMono and Inter faces and asks no font host (decision 0040).
- `repo-check` calls `reusable-repository-check-v2.yml` pinned at
  `1d5cdcc4ce63e6419b3a53ed2f0ce13aa1f173d1` with `runner: boxd-public`, `kind: plugin`,
  `scripts_ref: 1d5cdcc4ce63e6419b3a53ed2f0ce13aa1f173d1`, `check_site_assets: true` and `check_llms: true` to enforce
  the organisation's repository standards (`repo-check --local`).
- `ci` is the one check the branch rule requires. It runs always, needs `plugin`, `suite`, `brand`, `docs` and
  `repo-check`, and fails unless each one succeeded. It is never the name of a calling job, because a called workflow
  would report `ci / ci` and the ruleset requires exactly `ci`.

The concurrency group is `ci-${{ github.workflow }}-${{ github.ref }}`, and a run on any ref but `master` cancels the
one before it.

The workflow sets `NODE_EXTRA_CA_CERTS` to `/etc/ssl/certs/ca-certificates.crt`, so `actions/setup-node`, `npm ci` and
the download in `npm run bin:ensure` trust the certificate of the `boxd-public` runner's egress proxy. The called
workflow sets its own.

### Bun on the runner

Every `boxd-public` runner brings Bun already, first on `JOB_PATH` at `/opt/bun/bin/bun`, at 1.4.5 or newer. The
`suite` job uses that copy, because the setup action downloads the release through GitHub Actions' Node HTTP client,
which refuses the runner's proxy certificate and stops with `self-signed certificate in certificate chain`.

The job reads `bun --version` and compares it with the pin, 1.4.5. A runner with no `bun` on `PATH`, or with one older
than the pin, gets the pin from `https://bun.sh/install` instead, and `GITHUB_PATH` carries it to the later steps. The
last line prints the version in use, so the log names the Bun that ran the suites.

## The `docs` workflow

`.github/workflows/docs.yml` builds the site with the pinned `docs/requirements.txt` and publishes it to GitHub Pages
with `actions/configure-pages`, `actions/upload-pages-artifact` and `actions/deploy-pages`, each pinned to a full
commit. The deploy job carries the condition itself, so the site is deployed only from a push to `master`; a manual run
builds it and stops. The build job also proves the same two things the `docs` job in `ci.yml` does: the site carries
its self-hosted OpenMono and Inter faces, and no page asks a font host. The workflow sets `NODE_EXTRA_CA_CERTS` to
`/etc/ssl/certs/ca-certificates.crt`, so the three Pages actions trust the runner's proxy certificate.

## The `release` workflow

`.github/workflows/release.yml` runs on a `v*` tag. Its `release` job calls `reusable-plugin-release.yml` with
`contents: write` and `extra-artifact: native-files`; its `native` job builds and verifies the four platform files
before any Release exists and uploads them as that artefact, so the Release carries one sums over every asset, and its
`verify` job downloads the published assets and checks them against `SHA256SUMS`. It sets the same
`NODE_EXTRA_CA_CERTS`, so the native build's downloads trust the runner's proxy certificate; `verify`'s `gh` reads the
system bundle. See [release](release.md).

## Locally

Run the same checks before a pull request:

```sh
npm ci --ignore-scripts
npm run check
npm run test:host
```

`npm run check` runs the lint, fetches the pinned binary, and runs every gate the reusable CI runs locally. For the
site, install `docs/requirements.txt` in a virtual environment and run `mkdocs build --strict`.
