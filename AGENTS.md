# AGENTS.md

Instructions for an agent that works in this repository. [README.md](README.md) is the guide for people.

## What this repository is

Four npm workspaces for the Clockify API: the SDK (`wrapper/`), the CLI (`cli/`), the MCP server (`mcp/`) and the testkit (`testkit/`). The testkit holds the twin, an emulator that answers like Clockify with no network. The behaviour model in `spec/model/` states what Clockify does. Each of its claims cites a recording in `spec/evidence/`.

The project is unofficial. It is not affiliated with Clockify or CAKE.com.

## Hard limits

- **Secrets.** Never commit `CLOCKIFY_API_KEY`, `CLOCKIFY_WORKSPACE_ID`, an add-on token or any other secret, and never print one. `make secret-hygiene` scans the tree.
- **Live calls.** Every check in the table below runs offline, without credentials. `make perfect-live`, `make live-evidence-campaign`, `make mcp-remote-live-proof`, `npm run drift:live` and the probes in `scripts/live/` call Clockify, and they create and delete records. Run one only when your task says so, and only against a workspace that can be thrown away.
- **Generated files.** Never edit one by hand. Change its source and run its generator ("Generated files").
- **History.** No force-push. No rewrite of `main`. Commit only when you are asked to. Push only when you are asked to.
- **Ask first** before you change a package version, a release or publish workflow, CI, or the security policy.

## Commands

Run them from the repository root. Use Node 22.13 or later.

| Command | Purpose |
| --- | --- |
| `npm ci` | Install the locked dependencies. |
| `make sdk-codegen` | Generate the SDK core into `wrapper/src/`. Git ignores that folder, so run this after a clone and after a change to the spec or the generator. |
| `npm run build` | Build the four packages. The CLI and the MCP server import the SDK's `dist/`, so build before you test them against a changed SDK. |
| `npm run verify:quick` | The edit loop. It runs only the tests, type checks and gates that the changed files can affect. `-- --dry-run` prints the plan. `-- --base <ref>` compares with a branch. `-- --deep` also follows imports through widely imported files such as `wrapper/index.ts`. |
| `cd wrapper && npx vitest run tests/<file>.test.ts` | Run one Vitest file. The same form works in `cli/` and `mcp/`. |
| `node --test testkit/test/<file>.test.mjs` | Run one testkit test file. `node --test scripts/<file>.test.mjs` runs one script test. |
| `npm run lint -w <package>` and `npm run type-check -w <package>` | Lint or type-check one package, for example `-w @apet97/clockify115-testkit`. |
| `npm run model:check` | Check the links and the evidence rules of the behaviour model. |
| `npm run model:explain -- <claim or action>` | Show a claim with its evidence, for example `updateProject.omit.billable`. |
| `make docs-quality llms-drift readme-tables-drift error-docs-drift troubleshooting-drift` | Check the links and counts in the documents, and the generated documents. |
| `make changelog-drift package-contract` | Check the changelog rule and the four package manifests. |
| `npm run verify:full` | The complete suite before a push: codegen, builds, every test, the contract gates and the formal models. It needs much memory and time. CI runs the same checks. |
| `npm run proofs` | List every check with its purpose. `make help` lists the Makefile targets. |

`npm test -w @apet97/clockify115-sdk -- <file>` does not select one file: the script runs the whole suite first. On a busy machine, `VERIFY_MAX_WORKERS=2 npm run verify:quick -- --serial` caps the test workers and runs one step at a time.

## Layout

| Path | Contents |
| --- | --- |
| `wrapper/` | The SDK. `wrapper/src/` is the generated core. The hand-written modules are the `.ts` files next to it. |
| `cli/`, `mcp/` | The CLI and the MCP server. Both use the built SDK. |
| `testkit/` | The twin (`emulator*.mjs`), the older mock server (`mock-clockify-server.mjs`), fixtures and cassette replay. |
| `spec/official/`, `spec/corrected/` | Clockify's OpenAPI document, and the corrected copy that the SDK is generated from. |
| `spec/model/`, `spec/evidence/` | The behaviour model and the recordings that its claims cite. |
| `scripts/` | Generators, gates and their tests. `scripts/live/` holds the probes that call Clockify. |
| `formal/` | TLA+ models of the write, retry, batch and confirmation paths, and their runner. |
| `docs/` | Guides. [docs/README.md](docs/README.md) is the index. |
| `examples/` | One script for each common job. They run against the twin. |

## Rules that the code does not show

- **A behaviour claim needs evidence.** Do not write what Clockify does from memory or from its documentation alone. A claim is `observed` only when it cites a recorded row. [docs/behavior-model.md](docs/behavior-model.md) explains the labels. `npm run model:check` enforces the links.
- **The twin does not guess.** It answers a request that the recordings cover. For any other request it answers HTTP 501 and names what is missing. When you add an answer, add the recording that supports it. `make testkit-check` and `node scripts/emulator-agreement.mjs --check` compare the twin with the recordings. While you work on some operations, `--only timeEntries.,tags.` instead of `--check` replays only their recordings and prints where the twin disagrees.
- **A changed package needs a changelog line.** Add it under `[Unreleased]` in that package's `CHANGELOG.md`. `make changelog-drift` fails without it.
- **Entry sizes are a contract.** `scripts/contracts/entry-sizes.json` holds the accepted bytes of each public SDK entry. When your change moves a size, run `make size-run` and record the new bytes with their cause, as the earlier entries do.
- **Formal pins.** `formal/reviewed-source.pins` pins the source that the TLA+ models cover. `node formal/verify.mjs --pins` reports a changed declaration. Review the change against its model before you re-pin with `--pin`. CI fails on drift. The [verification skill](.claude/skills/verify-clockify-invariants/SKILL.md) has the procedure.
- **Nobody reads a sealed set.** A sealed set is a recording of a generated walk on the developer workspace that no person and no agent has seen; it scores the twin on requests that no fix was written for. `scripts/sealed/record.mjs` writes it outside the repositories and `scripts/sealed/score.mjs` prints counts only. Fixes come from the public recordings, never from a sealed set. `spec/evidence/sealed-scores.json` keeps each set's SHA-256 and its first-contact score, and marks a later score as a repeat. After a score has steered a fix, set `retired` to `true` there and record a new set. To debug the recorder or the scorer, record a small walk with `--seed` into a scratch folder. When a run ends without a complete cleanup, `scripts/sealed/clean.mjs <walk.json>` deletes the records that it left. The first half of a walk is the walk that recorded set 1, so compare a new set with set 1 on the line "families of set 1" only. `scripts/live/differential.mjs` is not a sealed set: it runs a small walk from a fresh seed and writes each difference to `spec/evidence/differential-findings.jsonl`, which everybody reads.
- **Read the reason before you change an odd line.** `DECISIONS.md` at the root, in each package and in `scripts/live/` records each choice whose reason is outside the code. Add a row when you make such a choice.
- **A test comes first.** It must fail without your change. Take its expected value from a recording or the requirement, not from the code under test.

## Generated files

| File | Source | Regenerate | Check |
| --- | --- | --- | --- |
| `wrapper/src/**` | `spec/corrected/`, `scripts/generate-sdk-from-openapi.mjs` | `make sdk-codegen` | `make generated-edit-check` |
| `docs/api-behavior.md`, `spec/model/derived/**`, `spec/model/behavior-model.json`, `wrapper/generated/behavior-*.ts`, `testkit/emulator-behavior.generated.mjs` | `spec/model/`, `spec/evidence/`, `scripts/generate/` | `npm run model:generate` | `npm run model:drift` |
| `spec/model/roles.json`, `docs/roles-and-permissions.md`, `testkit/emulator-roles.generated.mjs`, `wrapper/internal/role-matrix.generated.ts` | The measured rows, `scripts/model/role-matrix.mjs` | `npm run model:roles` | `npm run model:roles:check` |
| `testkit/emulator-measured-refusals.generated.mjs` | The measured rows, `scripts/model/measured-refusals.mjs` | `npm run model:refusals` | `npm run model:refusals:check` |
| `docs/twin-coverage.md`, `spec/evidence/twin-coverage.json` | The recordings, the twin, `spec/evidence/twin-coverage-reasons.json` | `node scripts/twin/coverage.mjs --write` | `node scripts/twin/coverage.mjs --check` |
| `llms.txt` | `scripts/generate-llms.mjs` | `make llms` | `make llms-drift` |
| `docs/error-codes.md` | `scripts/generate-error-docs.mjs` | `make error-docs` | `make error-docs-drift` |
| `docs/troubleshooting.md` | `scripts/generate-troubleshooting.mjs` | `make troubleshooting` | `make troubleshooting-drift` |
| Tables between markers in the README files | `scripts/update-readme-tables.mjs` | `make readme-tables` | `make readme-tables-drift` |

`make help` names the other generated files under "Regenerate committed truth surfaces".

## Delivery

- One change for each commit. The title names the area and the effect, in the style of `git log`. The body says what was wrong, what changed and how the test proves it.
- Update the documents that describe the behaviour you changed.
- The maintainer pushes with `scripts/ship.sh`. It pushes `HEAD` to `main` and to the current branch without force, and only when `origin/main` is an ancestor. Then it waits for every CI run of the commit and prints the jobs and steps that failed. Run it again on the same commit to follow a rerun.
- A change is done when CI on `main` is green for its commit.
