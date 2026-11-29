# Formal verification (TLA+ / TLC)

Five TLA+ models of the code where an interleaving bug does the most damage
and unit tests reach the least:

| Model | Code it describes | Properties |
| --- | --- | --- |
| `sdk/SdkRequestLifecycle.tla` | `wrapper/src/core/request.ts` (generated retry loop, emitted by `scripts/sdk-codegen/emitter.mjs`, and the caller's body read after `client.fetch()` returns), `wrapper/composed-fetch.ts`, `wrapper/internal/authenticated-boundary-fetch.ts`, `wrapper/create-client.ts` wiring, `classifyWriteOutcome` in `wrapper/errors.ts` | P1–P6, P3b, P5b |
| `sdk/WorkPackageComposition.tla` | `runComposition` / `leftBehindNote` in `wrapper/compose.ts`, driven by `create_work_package` in `mcp/src/tools/workflows/resolve.ts` | P7, P7b, P7c, P8 |
| `mcp/RemoteConfirmation.tla` | `PostgresConfirmationStore` in `mcp/src/remote/confirmations.ts`, `defineGuardedTool` in `mcp/src/result.ts`, credential admin in `mcp/src/remote/credentials.ts` | P9–P14 |
| `mcp/ApiKeyConfirmation.tla` | `probeKey`, `keyVerifier` and `apiKeyStrategy` in `http-auth.ts`; `issueBound`, `makeRoom`, `transitionConsume` and `pruneExpired` in `orchestration/confirmation.ts` | Verified keys, bounded stale admission, definitive denial, per-key and global entry/byte quotas, fair refusal and eviction, binding isolation, expiry and single use |
| `mcp/HttpDrain.tla` | `shutdown` / `closeServer` in `mcp/src/http-main.ts`, `currentReadiness` / `dispatchHttpRequest` in `mcp/src/http.ts`, `mcp/src/http-mcp-post.ts` | P15–P19 |

Run everything that describes the current code (under 30 seconds):

```sh
node formal/verify.mjs            # exit 0 at the sync commit: every property holds, no open finding
node formal/verify.mjs --mutants  # exit 0: every property fails on a broken variant, and on every reverted SDK and MCP fix
node formal/verify.mjs --deep     # larger bounds, about a minute
```

Requirements: Java 11+ and `tla2tools.jar` v1.7.4 (TLC 2.19) at
`~/.cache/tla2tools/v1.7.4/tla2tools.jar`, or `TLA2TOOLS_JAR=/path/to/tla2tools.jar`.
The runner pins the jar's sha256 and prints the install command if it is missing.

The procedure for agents and maintainers (what each property promises, the
bounds and assumptions, the fixed findings F1–F5 and their regression runs, how to tell a real bug from
model drift, and how to move the sync commit) lives in the project skill
`.claude/skills/verify-clockify-invariants/SKILL.md`.

The SDK model checks write classification after add-on restriction mapping
(`revert-sdk-1`, P5) and preservation of the final HTTP status class when
reading an error body fails (`revert-sdk-9`, P5b). The HTTP tests check
the concrete status, headers, cause, retry count, and cancellation reason.
