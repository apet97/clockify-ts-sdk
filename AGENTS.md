# AGENTS.md

Instructions for an agent that works in this repository. [README.md](README.md) is the guide for people.

This is unofficial tooling for the Clockify API, not affiliated with Clockify or CAKE.com.

## Hard limits

- **Secrets.** Never commit `CLOCKIFY_API_KEY`, `CLOCKIFY_WORKSPACE_ID`, an add-on token or any other secret, and never print one. `make secret-hygiene` scans the tree.
- **Live calls.** The checks under "Commands" run offline, without credentials. `make perfect-live`, `make mcp-remote-live-proof`, `npm run drift:live` and the probes in `scripts/live/` call Clockify, and they create and delete records. Run one only when your task says so, and only against a disposable workspace.
- **Generated files.** Never edit one by hand. Change its source and run its generator ("Generated files").
- **History.** Do not force-push. Do not rewrite `main`. Commit only when you are asked to. Push only when you are asked to.
- **Ask first** before you change a package version, a release or publish workflow, CI or the security policy.

## Commands

Run them from the repository root. Use Node 22.13 or later.

| Command | Purpose |
| --- | --- |
| `npm ci` | Install the locked dependencies. |
| `make sdk-codegen` | Generate the SDK core into `wrapper/src/` (ignored by Git). Run it after a clone and after a spec or generator change. |
| `npm run build` | Build the four packages. The CLI and the MCP server import the SDK's `dist/`: build before you test them against a changed SDK. |
| `npm run verify:quick` | The edit loop: only the tests, type checks and gates that the changed files can affect. `-- --dry-run` prints the plan. `-- --base <ref>` compares with a branch. `-- --deep` also follows imports through widely imported files. |
| `cd wrapper && npx vitest run tests/<file>.test.ts` | Run one Vitest file. The same form works in `cli/` and `mcp/`. |
| `node --test testkit/test/<file>.test.mjs` | Run one testkit test file. The same form works in `scripts/`. |
| `npm run lint -w <package>` and `npm run type-check -w <package>` | Lint or type-check one package, for example `-w @apet97/clockify115-testkit`. |
| `npm run model:check` | Check the links and the evidence rules of the behaviour model. |
| `npm run model:explain -- <claim or action>` | Show a claim with its evidence, for example `updateProject.omit.billable`. |
| `make docs-quality llms-drift readme-tables-drift error-docs-drift troubleshooting-drift` | Check the links and counts in the documents, and the generated documents. |
| `make changelog-drift package-contract` | Check the changelog rule and the four package manifests. |
| `npm run verify:full` | Before a push: codegen, builds, lint, every test, the contract gates, the packed file lists and the formal models. It needs much memory and time, Java 11 or newer and the TLC jar (`node formal/verify.mjs` prints the command that installs it). Only CI runs these checks: the coverage floor (`make coverage`), the smoke test of the SDK build and the build of its reference (`npm run build:smoke` and `npm run docs` in `wrapper/`), the generator tests and the determinism of codegen and builds (`make sdk-codegen-test codegen-determinism build-determinism`), the install of the packed packages (`make pack-smoke`), the mutation score checker (`make mutation-ci`), the npm audit, the lint of the workflow files, the secret scan, the MCP container image, macOS and the other Node versions. |
| `npm run proofs` | List every check with its purpose. `make help` lists the Makefile targets. |

`npm test -w @apet97/clockify115-sdk -- <file>` runs the whole suite first: it does not select one file. On a busy machine, run `VERIFY_MAX_WORKERS=2 npm run verify:quick -- --serial`: two test workers, one step at a time.

## Layout

| Path | Contents |
| --- | --- |
| `wrapper/` | The SDK. `wrapper/src/` is the generated core. The `.ts` files next to it are written by hand. |
| `cli/`, `mcp/` | The CLI and the MCP server. Both use the built SDK. |
| `testkit/` | The twin (`emulator*.mjs`), an emulator that answers like Clockify with no network. Also the older mock server (`mock-clockify-server.mjs`), fixtures and cassette replay. |
| `spec/official/`, `spec/corrected/` | Clockify's OpenAPI document, and the corrected copy that the SDK is generated from. |
| `spec/model/`, `spec/evidence/` | The behaviour model (what Clockify does) and the recordings that its claims cite. |
| `scripts/` | Generators, gates and their tests. `scripts/live/` holds the probes that call Clockify. |
| `formal/` | TLA+ models of the write, retry, batch and confirmation paths, and their runner. |
| `docs/` | Guides. [docs/README.md](docs/README.md) is the index. |
| `examples/` | One script for each common job. They run against the twin. |

## Rules that the code does not show

- **A behaviour claim needs evidence.** Do not state what Clockify does from memory or from its documentation alone. A claim is `observed` only if it cites a recorded row. [docs/behavior-model.md](docs/behavior-model.md) explains the labels.
- **The twin does not guess.** It answers requests that the recordings cover. For any other request it answers HTTP 501 and names what is missing. When you add an answer, add the recording that supports it. `make testkit-check` and `node scripts/emulator-agreement.mjs --check` compare the twin with the recordings. `--only timeEntries.,tags.` instead of `--check` replays only the recordings of these operations.
- **A changed package needs a changelog line.** Add it under `[Unreleased]` in that package's `CHANGELOG.md`. `make changelog-drift` fails without it while the change is not committed. After the commit, run `CHANGELOG_BASE_REF=origin/main make changelog-drift`.
- **Entry sizes are a contract.** `scripts/contracts/entry-sizes.json` holds the accepted bytes of each public SDK entry. If your change moves a size, run `make size-run` and record the new bytes with their cause, as the earlier entries do.
- **Formal pins.** `formal/reviewed-source.pins` pins the source that the TLA+ models cover. `node formal/verify.mjs --pins` reports a changed declaration. Review the change against its model before you pin again with `--pin`. CI fails on drift. The [verification skill](.claude/skills/verify-clockify-invariants/SKILL.md) has the procedure.
- **Nobody reads a sealed set.** A sealed set is a recording of a generated walk on the developer workspace that no person and no agent has seen. It scores the twin on requests that no fix was written for.
  - `scripts/sealed/record.mjs` writes it outside the repositories. `scripts/sealed/score.mjs` prints counts only. Their headers say the rest.
  - Fixes come from the public recordings, never from a sealed set.
  - `spec/evidence/sealed-scores.json` keeps the SHA-256 and the first-contact score of each set, and marks a later score as a repeat.
  - After a score has steered a fix, set `retired` to `true` there and record a new set.
  - `scripts/live/differential.mjs` is not a sealed set. It runs a small walk from a new seed and writes each difference to `spec/evidence/differential-findings.jsonl`, which everybody reads.
- **Read the reason before you change an odd line.** `DECISIONS.md` (root, each package and `scripts/live/`) records each choice whose reason is outside the code. Add a row when you make such a choice.
- **A test comes first.** It must fail without your change. Take its expected value from a recording or the requirement, not from the code under test.

## Generated files

| File | Source | Regenerate | Check |
| --- | --- | --- | --- |
| `wrapper/src/**` | `spec/corrected/`, `scripts/generate-sdk-from-openapi.mjs` | `make sdk-codegen` | `make generated-edit-check` |
| `spec/corrected/clockify.corrected.openapi.yaml` | `corrections.json`, `sdk-names.json` and `sdk-refinements.json` in `spec/model/`. To change a type: edit a copy, then `node scripts/spec/refinements.mjs --from <copy>` | `npm run model:generate` | `npm run model:drift` |
| `docs/api-behavior.md`, `spec/model/derived/**`, `spec/model/behavior-model.json`, `wrapper/generated/behavior-*.ts`, `testkit/emulator-behavior.generated.mjs` | `spec/model/`, `spec/evidence/`, `scripts/generate/` | `npm run model:generate` | `npm run model:drift` |
| `spec/model/roles.json`, `docs/roles-and-permissions.md`, `testkit/emulator-role*.generated.mjs`, `wrapper/internal/role-matrix.generated.ts` | The measured rows, `scripts/model/role-matrix.mjs`, `wrapper/internal/role-lookup.ts` | `npm run model:roles` | `npm run model:roles:check` |
| `testkit/emulator-measured-refusals.generated.mjs` | The measured rows, `scripts/model/measured-refusals.mjs` | `npm run model:refusals` | `npm run model:refusals:check` |
| `docs/twin-coverage.md`, `spec/evidence/twin-coverage.json` | The recordings, the twin, `spec/evidence/twin-coverage-reasons.json` | `node scripts/twin/coverage.mjs --write` | `node scripts/twin/coverage.mjs --check` |
| `spec/evidence/live-agreement.json`, except the reasons in it | The live recordings, the twin | `node scripts/twin/live-agreement.mjs --write` | `node scripts/twin/live-agreement.mjs --check` |
| `llms.txt` | `scripts/generate-llms.mjs` | `make llms` | `make llms-drift` |
| `docs/error-codes.md` | `scripts/generate-error-docs.mjs` | `make error-docs` | `make error-docs-drift` |
| `docs/troubleshooting.md` | `scripts/generate-troubleshooting.mjs` | `make troubleshooting` | `make troubleshooting-drift` |
| `wrapper/docs/resources/**` | The synced SDK, `wrapper/scripts/gen-resource-docs.ts` | `make sdk-codegen` | none |
| Tables between markers in the README files | `scripts/update-readme-tables.mjs` | `make readme-tables` | `make readme-tables-drift` |

`npm run regenerate` runs the generators in their order until nothing changes. Run it after a change of a recording, the model, the corrected spec, an MCP tool, a CLI command or an SDK helper. It writes the files of this table, and also the lists of operations, MCP tools and helpers, the capability data and `spec/handover/`. After a new, changed or deleted recording, run `npm run evidence:register` first. [How to make a recording](docs/maintainers/twin-and-spec.md#make-a-recording).

## Delivery

- One change for each commit. The title names the area and the effect, in the style of `git log`. The body says what was wrong, what changed and how the test proves it.
- Update the documents that describe the behaviour you changed.
- The maintainer pushes with `scripts/ship.sh`. Only if `origin/main` is an ancestor, it pushes `HEAD` to `main` and to the current branch, without force. Then it waits for every CI run of the commit and prints the failed jobs and steps. Run it again to follow a rerun.
- A change is done when CI on `main` is green for its commit.
- When a release is published, remove the line about the older npm versions under each install command. `git grep -n '^Until 1.0.0 is released'` finds them all.
