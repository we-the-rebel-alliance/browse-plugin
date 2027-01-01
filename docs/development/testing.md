# Testing

The plugin has several local suites and one conformance gate. `npm run check` is the gate a person runs before a pull
request, and the reusable CI runs the same steps.

| Command | Covers |
|---|---|
| `npm run lint` | Biome over the source, tests and scripts. The extension's built files and the vendor licence are out of scope. |
| `npm run typecheck` | TypeScript, with no emit. |
| `npm run bundle` | esbuild writes the committed `dist/index.js` and `dist/tui.js`. |
| `npm run test` | Unit tests on Node through Vitest: handlers, options, manifest, the two status declarations, the trusted synthetic fixture and its independent reference, and the provider's pure parts. |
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
- `test/unit/synthetic-fixture.test.ts` proves the programmatic fixture in `test/conformance/synthetic-fixture.ts`: the
  immutable reference in `test/conformance/synthetic-fixture-reference.ts`, distinct valid form controls for fill and
  select, the frozen independent pre-factory expectation and exact public data descriptors, dense frozen array
  descriptors and falsy state rejection, the injected public factory and a genuinely separate public factory graph with
  an instrumented originating kit observing hidden adapters and tool declarations, the truthful 22-mutation
  classification against the manifest and recorded live-tool schemas, exact positive responses, complete state and
  sibling isolation, ordered requests recorded at the boundary before validation, refused attempts before and after an
  applied write, explicit nulls, additional valid arguments that leave state unchanged, console start on a new tab with
  one effect, rejected foreign servers, aliases, extra arguments, targetless clicks and hovers, missing fill or select
  targets, invalid navigate URLs and actions, unknown WebMCP tools, stale screenshot or wait refs, stale or disconnected
  controls and distinct disconnected states.
- `test/host/synthetic-fixture.test.ts` proves the byte-checked packed entry on the model-free OpenCode 2.6.7 SDK host:
  both plugin methods over RPC and through their registered executors, all 26 server tools over the real host and raw MCP
  transport, exact `status` versus `mcp:status` separation, exact complete RPC, approved read, mutation and refusal
  payloads, full exact forbidden RPC answers including structured fields with unchanged state, attempts, effects and
  binary trace before each reset, real permission decline and once approval with fresh prompts and exact action and
  resource, unchanged state and exact pre-reply attempts on every decision, traced binary invocations compared with each
  permission evaluation, complete synthetic state and attempts, refused attempts after an applied write, stale handles
  and disconnected controls. It queues activation with `resume: false`, propagates activation errors, checks that no
  model turn started and closes every host and temporary fixture file.
- `test/unit/repository-style.test.ts` keeps the README's sections, the MkDocs site and the reusable CI and docs
  workflows that `ci` needs.
- `test/unit/v2-browse.test.ts` uses safe in-memory doubles for the v2 manifest and consent hash, refusal of direct
  writes and exports, approved and denied lease-bound reads and handoff, target/outcome disclosure and uncertainty,
  mid-call pre-emption, concurrency and lease release failures, separate managed and personal relay/profile modes,
  relay ownership verification, code pins and truthful skills.
- The other unit tests cover the manifest, the options, the report builder and the provider's pure parts.

## The programmatic synthetic fixture

`test/conformance/synthetic-fixture.ts` exports `createFixture(factory = syntheticProviderFixture)` and the trusted
`browseSyntheticFixture`. It keeps a separate immutable reference in `test/conformance/synthetic-fixture-reference.ts`
for the plugin identity, the 26 tool arguments and responses, the complete in-memory browser state and one
target-bearing before/after transition for all 22 positive mutations. `tabs` opening a URL, `screenshot` saving to a
path and `recording` starting are truthfully marked mutating in the fixture even though their static manifest class is
`read` and `classifyBrowseMcpCall` decides their dynamic class from the arguments. The adapter validates the server, the
no-account rule, the tool and the full input schema before dispatch, rejects targetless clicks and hovers, missing fill
or select targets, fill and select refs that are not valid form controls, invalid navigate URLs and actions, unknown
WebMCP tools, undeclared keys such as `constructor`, nameless WebMCP calls, stale screenshot or wait refs and stale or
disconnected controls without mutation, preserves explicit nulls before validation, mutates only the addressed
destination, records every request at the boundary before validation and records one effect only when the state
changed. Console start on a tab with no console buffer records its created buffer as one effect instead of throwing
after mutation. Disconnected status is derived from the controlled state, and distinct disconnected states produce
distinct answers. The fixture never reads the expected tables. Newer-kit `options` and `mcpStatus` controls are opt-in
and authority or provider-path options are refused.

`createFixture` clones and deeply freezes its complete independent pre-factory expectation and the spec handed to the
injected factory, passed as the sole argument once. It checks the returned public fixture for exact own enumerable
frozen data descriptors, exact public fields, recursively frozen contents with dense array descriptors and no array
decoration, falsy or malformed state, absent `uncertain` and only the expected `options` and `mcpStatus` values, with an
absent property allowed for the pinned factory and the newer-kit default `{}` allowed only when no controls were
supplied. The fixture module does not copy a trust marker or claim inaccessible state: the caller checks trust with the
matching public verifier, and a separately loaded instrumented copy of the exact distribution observes the hidden
adapters and MCP tool declarations through its own kit. The direct tests cover both
sides, prove callback and tool identity against the original references, exercise those callbacks, and show that hidden
callback or tool substitution fails the combined fixture plus originating-kit check while the original spec stays
intact, uncertainty substitution is rejected as an unexpected public field, and ownership substitution fails the
matching trust verifier.

Browse declares no accounts, sources, actions or plans, so the fixture has no account aliases, cursors or plan replay.
The two synthetic browser identities in the state are browser profiles, not plugin accounts. Account addition and
removal, plan replay and cursor persistence are therefore not applicable to Browse. The WebMCP question wrapper reads
the live tabs list to put the page URL in its permission question; that read can reach the server before the ask, while
the WebMCP mutation itself runs only after approval.

These direct tests and the packed host test do not run the pinned plugin-contract v0.8.3 `runConformance`, `t1`,
`plugin-kit check`, `plugin-kit conformance` or generic worker. Generic integration runs separately. Pinned v0.8.3's
generic MCP mutation check reads only static manifest classes, so it cannot prove the three dynamic read-class
mutations above without shared host support; the direct classifier tests and the packed host proof cover them. Every
result is synthetic: no real browser, extension, relay, credential, account, network or provider is touched, and these
proofs establish neither real provider behaviour nor release qualification.

## A new browser tool

The browse server adds tools, not this repository. When a new release lists one, add it to `capabilities.methods`, run
`npm run drift` and refresh `test/fixtures/live-tools.json` from the release's `tools/list`, then run `npm run docs` and
`npm run check`.
