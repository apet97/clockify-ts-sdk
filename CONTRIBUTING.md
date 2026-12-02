# Contributing to clockify-ts-sdk

This guide says how the packages fit together, which paths are generated, which checks to
run for a change, and which rules keep users and releases safe.

The project is independent and community-built. It is **not affiliated with, endorsed by,
or sponsored by CAKE.com or Clockify**. [`NOTICE.md`](./NOTICE.md) explains the `-115` names.

## Set up

You need Node 22.13 or later. Nothing here needs Docker or Clockify credentials. Tests of a
shell completion are skipped when zsh or fish is not installed.

```bash
git clone https://github.com/apet97/clockify-ts-sdk.git
cd clockify-ts-sdk
node scripts/repo-doctor.mjs   # checks the shape of the checkout, without network
npm ci
make sdk-codegen               # generates output/ts-sdk and wrapper/src
npm run build
npm test
```

### Try a package from this checkout

To use a version that is not on npm yet, install its tarball:

1. In a set-up checkout, run `cd wrapper && npm run build && npm pack`. Pack `cli` or `mcp`
   from its own folder the same way.
2. In the consuming project, run `npm install /path/to/the-generated.tgz`.
3. `make pack-smoke` installs the packed packages in a new project and imports their public
   surface. `make pack-snapshot-check` compares the packed files with each package's
   `.packsnapshot`.

## The packages

Three npm workspaces share one lockfile. Run a script as `npm run <script> -w <package>`
from the root, or from the directory of the package.

| Directory | Package | Content |
|---|---|---|
| `wrapper/` | `clockify-sdk-ts-115` | The SDK. Generated core in `src/`, hand-written modules at the root and in `internal/`. |
| `cli/` | `@apet97/clockify-cli-115` | The `clockify115` and `clk115` commands on top of the SDK. |
| `mcp/` | `@apet97/clockify-mcp-115` | The MCP server over stdio and authenticated HTTP. Every tool has a risk class in `mcp/src/tool-risk.ts`. |

`docs/product-surface.json` and the READMEs hold the number of tools, commands and names.
`make product-surface` and `make readme-tables` write them. Never type a count. The corrected
spec marks 161/175 operations `x-clockify-live-status: live-success`. `make docs-counts`
derives that number from the spec.

## The build chain

```text
a live probe in a sandbox workspace   what the live API does
        │   edit the spec and say what was observed in the commit message
        ▼
spec/corrected/clockify.corrected.openapi.yaml     the source of the API shape
        │   make sdk-codegen         generate and sync
        │   make sdk-codegen-drift   the result is reproducible
        ▼
output/ts-sdk/**   wrapper/src/**     generated, ignored by git, wiped by every run
        │   npm run build -w clockify-sdk-ts-115
        ▼
wrapper/dist/**                       what the package ships, in ESM and CommonJS
```

This repository is the source of the corrected spec
([ADR 0007](./docs/decisions/0007-corrected-spec-source.md)). Nothing is generated from
[apet97/go-clockify](https://github.com/apet97/go-clockify), a separate Go MCP server that
the parity matrix compares with. A fresh clone needs `make sdk-codegen` before any SDK check.

## Rules

1. **Change the spec only with evidence.** The commit message says what the live API did
   and how it was observed. The commit carries the edit and the new `sha256` and `bytes` in
   `spec/corrected/local-spec-provenance.json`. A behavior that callers hit goes into
   [`docs/api-behavior.md`](./docs/api-behavior.md). Then regenerate every derived file with
   `make openapi-operations sdk-codegen operation-parity mcp-tool-schemas official-openapi-report`.
   A spec change makes the source lock and the live evidence stale. Only a maintainer can
   approve new ones.
2. **Never edit `output/ts-sdk/**` or `wrapper/src/**`.** Fix the spec, or the generator in
   `scripts/generate-sdk-from-openapi.mjs`.
3. **Find the schema that an operation really uses.** Follow the `$ref` chain from its `200`
   response. `getWorkspaceExpenses` resolves to `ExpenseHydratedDtoV1`, not `ExpenseDtoV1`.
   A schema whose body is a bare `allOf: [Other]` is a stub that shadows the other one.
4. **Never commit raw probes** (`spec/evidence/probes/*.{json,hdr}`). Describe the finding
   in the commit message and refer to the probe by its path.
5. **Never publish from a laptop.** CI publishes when a version tag is pushed. See
   [releasing](./docs/releasing.md).
6. **Ask a maintainer first** to change CI, workflow triggers, release authentication or
   provenance, to rename a package, to bring back a hosted SDK generator, to force-push, to
   delete a branch, to reset `main`, or to post to a production webhook.
7. **Never run live tests against a customer workspace.** They create and delete real
   records. [Live test safety](./docs/live-tests.md) has the rules.
8. **Never run Stryker locally.** The GitHub **Mutation** workflow measures the score.
9. **No `it.skip`, `test.skip`, `xit` or `xdescribe` in `wrapper/tests/`.** Live suites use
   the environment check of `tests/sandbox.test.ts`.
10. **MCP arguments that take an id also take a name**, and the tool resolves it before it
    writes. An id of 24 hex digits passes through. A name that is unknown or ambiguous stops
    the tool. `mcp/src/arg-shapes.ts` coerces arguments without changing the JSON Schema that
    the model sees. Change the tool, its test and the discrepancy ledger together.
11. **Request casts of the CLI and the MCP server stay at zero.** `make consumer-cast-budget`
    rejects every way to let an untyped value reach a generated request. Build request unions
    directly and use `ClockifyRequestBody<T>` for bodies. The exception arrays in
    `docs/consumer-cast-budget-contract.json` are empty and stay empty without a maintainer
    decision.
12. **Keep secrets in your shell.** Never commit, echo or paste `CLOCKIFY_API_KEY` or
    `CLOCKIFY_WORKSPACE_ID`. `make secret-hygiene` looks for them, and gitleaks looks deeper.

## Checks

`make contract-gates` is the offline suite that CI runs. `make perfect-fast` builds, lints and
tests every package and ends with the performance budgets. [Quality gates](./docs/quality-gates.md)
lists all of them, and `make help` prints every target. Run them alone, without `-j` and with
blank credentials:

```bash
CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' make perfect-fast
```

| You changed | Run |
|---|---|
| The corrected spec | `make openapi-lint openapi-operations sdk-codegen sdk-codegen-drift sdk-codegen-test generator-comparison operation-parity official-openapi-report` and `make release-proof`. `make sync-locked-openapi` puts the approved bytes back. |
| `scripts/generate-sdk-from-openapi.mjs`, `scripts/sdk-codegen/**` | `make sdk-codegen sdk-codegen-drift sdk-codegen-test generator-comparison`, then `make wrapper-gates` |
| `wrapper/*.ts`, `wrapper/internal/*.ts` | `make wrapper-gates sdk-public-api examples-contract snippet-compile changelog-drift` |
| `wrapper/scripts/sync-sdk.mjs` | `npm run sync -w clockify-sdk-ts-115`, and check that the number of synced files is plausible |
| `cli/**` | `make cli-gates cli-contract cli-write-safety changelog-drift` and `npm run lint -w @apet97/clockify-cli-115` |
| `mcp/**` | `make mcp-gates mcp-contract mcp-write-safety mcp-tool-schemas mcp-schema-parity changelog-drift` and `npm run lint -w @apet97/clockify-mcp-115`. For a change in behavior also call `tools/list`, one success and one recovery. |
| The remote MCP service | `make mcp-gates mcp-remote-proof mcp-container-smoke mcp-container-service-proof env-contract secret-hygiene` |
| Retry, redirect, abort, composition, confirmation or drain code | `make formal-verify` |
| `docs/**`, READMEs | `make docs-quality`, and the target that regenerates a generated file |
| `.github/workflows/**` | `make ci-contract release-scripts` and `actionlint .github/workflows/*.yml` |
| Dependencies or the runtime floor | `make repo-doctor package-contract dependency-boundary performance-budgets` and `node scripts/check-npm-audit.mjs` |
| `scripts/live/**` | `make live-harness-tests live-evidence-currentness` |

`type-check` and `test` of a package do not lint. Run `npm run lint -w <package>` too.

## Runtime behavior that is public contract

A change here is a breaking change. It needs a changelog entry, a migration note and a major
version.

### HEADER-001: request headers preserve caller values

`composedFetch` adds the SDK `User-Agent` and a UUID `X-Request-Id` only when the caller did
not set them. A value from the caller always wins. `userAgent: false` and `requestId: false`
switch the defaults off, and both accept a custom value or generator.

### PAGE-001: `Last-Page` controls pagination

`iterAll` and `iterPages` trust a parseable `Last-Page` response header. `true` stops the
walk. `false` continues after a page that is not empty, even when it is shorter than the
requested size. Without the header they use the page length. An empty page always stops the
walk. `maxPages` caps it, and a guard stops a page that repeats exactly.

### ROUTE-002: service routing has two layers

1. **Per operation.** The spec carries a `servers` override and the generator emits
   `OperationSpec.baseUrl`. Reports reach `reports.api.clockify.me/v1` and the audit log
   reaches `auditlog-api.api.clockify.me/v1` without configuration.
2. **Per client.** `routing` on `createClockifyClient` selects a profile: a `ClockifyRegion`,
   a `subdomain` profile (a region and a workspace subdomain, which changes only `reports`),
   or `custom` (one URL per service, with `allowCustomHttpsHosts: true`).

The precedence is `suppliedBaseUrl > suppliedEnvironment > serviceBaseUrl > operationBaseUrl >
default`. A `custom` profile that names only `regular` does not erase another operation's
route. `routing` excludes `environment` and `baseUrl`. `validateRoutingOptions` throws a
`TypeError` at construction, so plain JavaScript callers are protected too.

**Only `global` is confirmed live.** Every other profile needs
`acknowledgeUnconfirmedRegion: true`. Do not remove that check.
`docs/service-routing-matrix.json` records that there is no regional workspace to prove the
others against. `pto.api.clockify.me` backs no operation and is not allowed.

`wrapper/internal/routing.ts` repeats the approved rows of `docs/service-routing-matrix.json`,
because runtime code does not import the JSON. `routing-matrix-equality.test.ts` fails when
they differ. `CLOCKIFY_PROD_HOSTS` in `authenticated-boundary-fetch.ts` is kept in step in the
same way.

The CLI has `--region` and `--subdomain`. The CLI and MCP over stdio read `CLOCKIFY_REGION`
and `CLOCKIFY_SUBDOMAIN`, and the CLI reads its rc file. A flag wins over the environment,
which wins over the rc file. All exclude `--base-url` and `CLOCKIFY_BASE_URL`. Remote MCP with
API keys pins the workspace per request and uses global routing. Remote MCP with OAuth loads
the encrypted credential, the workspace and the routing profile of each principal from
PostgreSQL, fails at startup when local Clockify credentials are set, and never falls back to
a key of the process.

### RETRY-001: retries are read-only by default

The generated runtime and `composedFetch` retry only `GET`, `HEAD` and `OPTIONS`. After a
mutation a network failure or a retryable 5xx is ambiguous, because the server may have
applied it. `PUT` and `DELETE` can opt in with `retryMutationMethods: true`, or with
`retryPolicy.retryableMethods` for `composedFetch`. **`POST` and `PATCH` cannot opt in.**

With a `retryPolicy`, `createClockifyClient` passes `maxRetries: 0` to the generated client.
`retryPolicy: false` switches the wrapper layer off too. A positive `maxRetries` on a request
switches generated retries on again, so do not combine it with `retryPolicy`. Without
`retryPolicy`, `maxRetries` controls the generated layer.

## Recipes

### Adding a hand-written SDK module

1. Put the `.ts` file at the root of `wrapper/`, with a test in `wrapper/tests/`.
2. Add it to `include` in `tsconfig.json`, `tsconfig.esm.json` and `tsconfig.cjs.json`.
3. Add a subpath to `exports` in `package.json` with `import` and `require`, each with
   `types` and `default`.
4. Re-export it from `wrapper/index.ts`, and add the names to `docs/sdk-public-api.json`.
   `npm run build:smoke -w clockify-sdk-ts-115` compares both builds with that list.

### Deprecating a public symbol

Warn in one version and remove the symbol in the next major.

1. Tag the declaration with `@deprecated since vX.Y.Z — use <replacement> instead.`
2. Warn at run time. The first argument identifies the warning, which is printed once per
   process and never under `NODE_ENV === "test"`.

   ```ts
   import { warnOnce } from "clockify-sdk-ts-115/deprecation";

   /** @deprecated since v0.7.0 — use `newName` instead. */
   export function oldName(...args: A): R {
       warnOnce("oldName", "`oldName` is deprecated; use `newName` instead (since v0.7.0)");
       return newName(...args);
   }
   ```

3. Add the rename and an entry under **Deprecated** in the same commit. The removal goes
   under **Removed**.

### Debugging

- Every request carries an `X-Request-Id`. `getRequestIdFromError(err)` returns it, and
  Clockify support can find the request with it.
- `npm run size -w clockify-sdk-ts-115` shows the size of each entry point. Comments ship in
  `dist`, so they count.
- `npm pack --dry-run` shows what would ship. `make pack-snapshot-check` compares it with
  `.packsnapshot`.
- To find a generated change, check out the earlier spec or generator and run
  `make sdk-codegen` again.

## Commits and pull requests

- Use [Conventional Commits](https://www.conventionalcommits.org/) with one logical change per
  commit. Subjects have at most 72 characters. Generated code is not in git, so describe the
  change to the generator.
- Open a pull request and wait for CI. Do not amend published commits, skip hooks or bypass
  signing. Direct pushes to `main` are for hotfixes that you can defend in writing.
- A change to `wrapper/**`, `cli/**` or `mcp/**` has a line in the changelog of that package,
  in the same commit. `make changelog-drift` checks it.
- TypeScript is strict, and `.editorconfig` has the format. Shipped code has no `console.log`.
  `console.warn` is for best-effort failures, `console.error` for scripts and examples.

## Bugs, features, security and conduct

Use the issue templates. For **security** issues follow [SECURITY.md](./SECURITY.md), not a
public issue. Be kind, disagree with code and not with people, and assume good faith. Report
incidents to `petkovic.aleksandar037@gmail.com`.
