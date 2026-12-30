# Testing

The plugin has several local suites and one conformance gate. `npm run check` is the gate a person runs before a pull
request, and the reusable CI runs the same steps.

| Command | Covers |
|---|---|
| `npm run lint` | Biome over the source, tests and scripts. The extension's built files and the vendor licence are out of scope. |
| `npm run typecheck` | TypeScript, with no emit. |
| `npm run bundle` | esbuild writes the committed `dist/index.js` and `dist/tui.js`. |
| `npm run test` | Unit tests on Node through Vitest: handlers, options, manifest, the two status declarations, the trusted synthetic conformance fixture and the provider's pure parts. |
| `npm run test:pack` | The packed tarball and its files. |
| `npm run test:skills` | Every `skills/*/SKILL.md` registers on the supported 2.6.7 host. |
| `npm run test:parity` | The browser tool names the fixture records, both skills, five commands, status and report, every agent's rules and the local identity. |
| `npm run test:host` | The plugin in an OpenCode 2.6.7 host, including a fresh start from a packed install of both status transports against a synthetic relay. It is slow and needs the pinned binary. |
| `npm run test:managed` | Managed mode's download and pairing checks. It uses the network and is slow. |
| `npm run drift` | Compares the manifest's pass-through tools with the pinned fixture. |
| `npm run bin:ensure` | Fetches and verifies the pinned binary into `.cache/bin`. |
| `npx plugin-kit check` | Conformance T0 and T1, docs drift, forbidden patterns and no bundled kit. |

## The checks in order

```sh
npm ci --ignore-scripts
npm run check
npm run test:host
```

`npm run check` starts with the lint and `bin:ensure`, so the pinned binary is present for the pack and host checks. It
then runs the typecheck, the bundle, the unit suite on Vitest, the pack test, the skills and parity host tests,
`plugin-kit check` and `npm run docs:check`.

`npm run bundle` writes the committed `dist/`. A source change without a fresh bundle fails CI at
`npm run bundle && git diff --exit-code -- dist`.

## What the unit suite holds

- `test/unit/codes.test.ts` keeps one code table in both directions: every code the source raises is declared, and every
  declared code is documented.
- `test/unit/status-methods.test.ts` keeps the plugin's `status` RPC method and the browse server's `mcp:status` tool
  distinct through exact lookup, forward and reverse enumeration and refusal of unknown or prefix-stripped names.
- `test/unit/conformance-fixture.test.ts` runs T1 with the trusted synthetic fixture and proves both
  `T1.mcp-mutations` and `T1.synthetic-fixture`, leaving no unproven check.
- `test/unit/repository-style.test.ts` keeps the README's sections, the MkDocs site and the reusable CI and docs
  workflows that `ci` needs.
- `test/unit/v2-browse.test.ts` uses safe in-memory doubles for the v2 manifest and consent hash, refusal of direct
  writes and exports, approved and denied lease-bound reads and handoff, target/outcome disclosure and uncertainty,
  mid-call pre-emption, concurrency and lease release failures, separate managed and personal relay/profile modes,
  relay ownership verification, code pins and truthful skills.
- The other unit tests cover the manifest, the options, the report builder and the provider's pure parts.

## A new browser tool

The browse server adds tools, not this repository. When a new release lists one, add it to `capabilities.methods`, run
`npm run drift` and refresh `test/fixtures/live-tools.json` from the release's `tools/list`, then run `npm run docs` and
`npm run check`.
