# Source review at the entrypoint’s sync commit

Use the runner’s `--coverage` table for the exact source functions and TLA+ actions. These are the decisions behind the current mapping.

- **SDK request lifecycle.** The generated and composed retry loops can nest through a per-request override. The generated loop abandons an aborted attempt while its composed promise may continue. The timed request still carries both signals. Blocked redirects are latched before async error hooks and checked before retry. Error-body read failures preserve the final HTTP class and both error promotion and add-on restriction mapping preserve prior write ambiguity. Cross-module error branding, lazy header resolution, stricter base URLs, media-type parsing and multipart headers change input/error handling within the existing host, status and abort abstractions.
- **Composition.** The per-step tracker still distinguishes failed lookups from creates that were sent. Creates and undos now wrap SDK promises for recovery. A successful archive/DONE followed by a failed delete remains a failed undo with a potentially surviving entity. The failure wrapper carries the original cause, partial changes and rollback note. The success receipt forwards the best-effort warnings. Existing step and undo outcomes describe both paths.
- **Admission.** The upstream key probe is independent of workspace permissions. The verifier shares a pending promise per fingerprint. Separate bounded positive and negative caches retain definitive verdicts. Saturation and inconclusive responses consult bounded grace. The verifier model checks lookup/start/completion separately; the preview model consumes the resulting abstract verdict. Workspace selection and the caller concurrency gate can subsequently refuse a request.
- **Preview storage.** In API-key mode a replica shares one store across requests. The eviction owner is the key fingerprint across workspaces, while consumption requires the fingerprint/workspace binding. Pruning, quota checks, eviction and insertion run synchronously. Eligibility is decided before eviction, then the heaviest holder and its oldest token are selected again for each victim. PostgreSQL mode retains its principal lock, credential checks and owner-keyed atomic consume.
- **Write errors.** The recovery model connects SDK verdicts to the invocation-local flag and its error-envelope override. A handled best-effort failure can set the flag before a later error is reported.
- **Drain.** Both authentication strategies complete before the final readiness re-read. Preparing authentication and deferring an HTTP request body can delay the request before that point. The SQL-backed path still waits for tracked handlers and sockets before closing the service and pool. API-key legacy JSON can finish its HTTP handler on peer disconnect; the [assumptions](bounds.md) delimit the lifetime claim.

## Reviewing generated exact-operation writes

For each generated write, confirm registration uses `defineGuardedTool` and commit passes the consumed preview unchanged to execution. Preview and commit must select the same logical store across their separate request contexts: the same database for PostgreSQL or the issuing replica’s in-memory store for API keys. The binding must keep tool name, risk, canonical business arguments and workspace. PostgreSQL additionally binds principal, OAuth client and credential identity/revision. The API-key store binds fingerprint plus workspace.

Under those conditions `RemoteConfirmation` P9–P14 (including P10b) apply to the guarded execution by construction. `ApiKeyConfirmation` covers binding, scope, burn, expiry, single use and the memory-store quotas. One authorized execution may contain several SDK calls. The separate recovery guarantee requires those mutations to use `dispatchedWrite`. TLC assumes this registration and stored-preview handoff; inspect the new callers to establish it. After integration, rerun from the repository root:

```sh
CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' node formal/verify.mjs
CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' node formal/verify.mjs --mutants
```
