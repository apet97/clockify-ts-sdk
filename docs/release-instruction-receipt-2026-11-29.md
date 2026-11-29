# Release instruction verification, 2026-11-29

The candidate uses SDK 6.0.0, CLI 6.0.0 and MCP 7.0.0. Checks started from the built checkout at `a33c4987`. Shell commands cleared both Clockify credential variables. Requests used loopback fixtures with process-local example credentials. No command in this run accessed a live Clockify account.

| Instructions | Executed here | Boundary |
|---|---|---|
| [Root README](../README.md) | SDK quick start, CLI status, start, project list and help, stdio config, status tool, doctor and which-tool guide resources. Ran repo doctor, code generation, build, help and offline contract gates. | Used the existing checkout and compiled entries. Registry installs, clone, full acceptance and publication are outside this run. |
| [SDK README](../wrapper/README.md) | Evaluated the JS and TS examples with fixture bindings and loopback request routing. Parsed 45 code fences, checked the SDK request and fetch types, built both module systems, ran tests, dual-build smoke, size, OpenAPI and codegen checks, and packed the package. | Illustrative functions were defined with their surrounding bindings. The proxy was constructed locally. No corporate proxy, live webhook sender, telemetry collector, browser, Workers runtime or external vault was exercised. The deliberate dual-auth type error was preserved. |
| [CLI README](../cli/README.md) | Ran the rc sample through the config loader. Ran status, project list, start, stop, duration logs, entries filtering, raw GET/POST, pagination and header output. Ran the documented JSON-to-jq pipeline, all three completion generators, the source dev command, tests and build. Parsed Bash and Zsh scripts and sourced the Bash registration. | Substituted seeded project names. Fish output was generated; the Fish shell was unavailable. Used temporary completion destinations. |
| [MCP README](../mcp/README.md) | Parsed stdio config, loaded the embedded server and HTTP exports, built/tested the package and ran both remote binaries’ help. Listed tools from the compiled stdio entry and ran the illustrated work-package, timer, review, correction, invoice, expense, leave, scheduling, webhook and demo calls (16 frames, including cleanup preview and confirmation). | Substituted fixture identifiers and the returned token in memory. Descriptive JSON envelopes are output examples. Desktop installation, an actual MCPB file and hosted model tasks were not exercised. |
| [Install personas](./install-personas.md) | Ran the SDK tag read, CLI status and tag listing, completion generation, MCP config and diagnostics, support bundle, package/dependency contracts, and pack-list checks. Packed all three workspaces and loaded the extracted artifacts. | Existing dependencies supplied module resolution. This did not exercise dependency installation into a fresh prefix, registry authentication, provenance verification or npm linking. |
| [Quickstart](./quickstart-receipt.md) | Executed the no-network SDK and CLI doctors and the MCP doctor resource. Started the interactive mock target on an ephemeral port. The one-shot example target ran six examples including the health probe and stopped its fixture. | A blank environment reported incomplete setup. No live first probe. The final receipt block is a template. |
| [Troubleshooting](./troubleshooting.md) | Compared the generated page with its source through the drift gate and ran the package error-classification tests. | The page contains recovery advice and no executable code fences. Account policy changes and real operational incidents were not simulated on Clockify. |
| [Remote operations](./mcp-remote-operations.md) | Rendered primary and optional Compose configurations, ran the config-only startup and API-key remote proofs, probed health and readiness with curl, exercised SIGTERM, and checked admin help and private-file permissions with empty fixtures. Claude Code completed both handshakes. Codex parsed the stdio and HTTP configs. | Used an ephemeral loopback port because 3000 was occupied. Public TLS, per-IP proxy enforcement, system mounts, issuer configuration, PostgreSQL DDL, grants, credential provisioning, backups, rotation and production rollback require deployment infrastructure. |
| [Deployment README](../deploy/mcp-remote/README.md) | Checked the rendered one-service configuration and ran its environment and readiness probe against the compiled listener. | No matching service image was available locally. Starting Compose would build an image. The reviewer’s supplied container proofs are separate evidence. |
| [Cookbook](./cookbook.md) | Ran the helper cookbook, read/archive/delete adapter (including preservation of ccEmails) and mock invoice example. Checked all tagged excerpts against the compiled example sources. | Entity changes were confined to memory or a loopback fixture. |

## Reproducing the SDK README failures

From the built repository root, compare the starting README with the candidate:

```sh
git show a33c4987:wrapper/README.md | CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' node scripts/check-sdk-readme-samples.mjs --stdin
CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' node scripts/check-sdk-readme-samples.mjs
```

The first command exits 1. The starting pagination example omits the required `include-roles` field (TS2345). The proxy example mixes incompatible fetch types (TS2322 and TS2345). The error-handling and hook samples have empty expressions, and the combined ESM/CJS fence redeclares `createClockifyClient`. The candidate command exits 0.

## Release checks and limits

The three package suites passed with their existing skips. Workspace lint and type-check, the aggregate offline contracts, the MCP package gate, SDK size and dual-build smoke, and documentation and release metadata checks passed. All three pack snapshots matched (SDK 3,004 paths, CLI 42, MCP 217). The extracted SDK imported through ESM and CommonJS, the CLI reported 6.0.0, and the MCP returned 25, 165 and 30 tools for lean, full and the desktop preset.

Two checks were red. SDK Prettier reported 75 files, including the SDK README and manifest, both already unformatted at the starting revision. Live-evidence currentness reported changed governed inputs. The approval and fingerprint records were left intact.

The full installation, MCPB build/smoke, image build/pull, formal model checking and registry audit/baseline paths exceed the offline or machine constraints of this run. Hosted CI, new mutation scores, non-owner live behavior and host model-task results remain unverified. No tags, commits or publications were made.

## Command results

Run from the repository root in a bootstrapped checkout. The local cache below was used for packing and removed after verification.

| Command | Exit | Key output |
|---|---:|---|
| `CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' npm run build` | 0 | Built input listings for 165 tools |
| `CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' npm run lint -ws --if-present` | 0 | ESLint completed for all three workspaces |
| `CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' npm run type-check -ws --if-present` | 0 | All three `tsc` runs completed |
| `CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' VITEST_MAX_WORKERS=1 npm test -w clockify-sdk-ts-115` | 0 | 1,506 runtime and 30 type tests passed |
| `CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' VITEST_MAX_WORKERS=1 npm test -w @apet97/clockify-cli-115` | 0 | 658 passed |
| `CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' VITEST_MAX_WORKERS=1 npm test -w @apet97/clockify-mcp-115` | 0 | 1,798 passed |
| `CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' VITEST_MAX_WORKERS=1 npm_config_offline=true npm_config_cache="$PWD/.release-check/cache" make mcp-gates` | 0 | Packed list contained 217 files |
| `CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' make product-surface` | 0 | Regenerated the JSON and Markdown package versions and peers |
| `CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' make docs-quality changelog-drift docs-counts product-surface-drift readme-tables mcpb-validate env-contract tag-hygiene` | 0 | Changelogs current, 55 environment variables and four rc keys, 63 local tags |
| `CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' make doc-integrity snippet-compile` | 0 | No link findings; 10 include-tagged fences matched |
| `CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' VITEST_MAX_WORKERS=1 npm_config_cache="$PWD/.release-check/cache" npm_config_offline=true make contract-gates` | 0 | Offline suite reached its final documentation checks |
| `CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' make examples-run` | 0 | Six mock examples passed |
| `CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' make mcp-remote-proof MCP_REMOTE_PROOF_ARGS=--api-key-only` | 0 | Isolation, discovery, two callers, one-use confirmation, concurrency, secrets and drain passed |
| `CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' node scripts/smoke-mcp-container.mjs --compose-config-only` | 0 | Rendered service reached readiness and drained on loopback |
| `CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' npm run build:smoke -w clockify-sdk-ts-115` | 0 | CJS and ESM imports resolved; type assertions passed |
| `CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' npm_config_offline=true make size sdk-codegen-drift` | 0 | Size ceilings passed; 175 generated operations matched |
| `CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' npm run format:check -w clockify-sdk-ts-115` | 1 | Code style issues found in 75 files |
| `CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' make live-evidence-currentness` | 2 | Live-evidence currentness check failed |
| `git diff --check` | 0 | No whitespace errors |

Pack list replay:

```sh
CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' npm_config_cache="$PWD/.release-check/cache" npm_config_offline=true node scripts/pack-snapshot.mjs --pkg=wrapper --check
CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' npm_config_cache="$PWD/.release-check/cache" npm_config_offline=true node scripts/pack-snapshot.mjs --pkg=cli --check
CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' npm_config_cache="$PWD/.release-check/cache" npm_config_offline=true node scripts/pack-snapshot.mjs --pkg=mcp --check
```

Each command exited 0. To reproduce the packed outputs after creating the destination, run:

```sh
mkdir -p .release-check/packs
for pkg in wrapper cli mcp; do
  CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' npm_config_cache="$PWD/.release-check/cache" npm_config_offline=true npm pack --workspace="$pkg" --pack-destination=.release-check/packs --silent
done
```
