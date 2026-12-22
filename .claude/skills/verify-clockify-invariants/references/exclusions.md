# Limits of the safety claims

## Method

- The Git comparison, the ordered fragments and the generated runtime check identify the reviewed source. A person must still review the map from source behaviour to TLA+ actions. Symbol checks use declaration patterns and cannot establish control flow.
- TLC checks the finite bounds of the configurations. Only the bulk stream (under A18) and `AmbiguousWrite` (under weak fairness of its next-state relation) have liveness checks.
- No search establishes a wall-clock completion time, unbounded concurrency or the real behaviour of Clockify. A drain wait can last until the hard deadline.

## Requests and writes

- Outside the request model: URL, host, header and media-type parsing, redirect diagnostics, error-class branding, jitter and metrics. `wrapper/tests/authenticated-host-equality.test.ts` checks the allowlist equality, also in cases that the three host classes hide. The source and tests establish URL extraction and the rejection of a query or fragment at construction.
- The classification of connect-phase codes is an input. The implementation checks the cause and one nested cause against an explicit list. Outside A2: platform-specific classification, a proxy that imitates the exact refusal of Clockify and inconsistent server responses.
- A 429 with no usable proof stays uncertain. A raw passthrough `Response` goes to the caller. For a failed raw write, the model has the clone inspection of `runWrite`, not the caller's reads of the original error body.
- The body model tells complete, interrupted, oversized and malformed results apart. Byte streams, chunk boundaries, decompression, UTF-8 decoding, JSON structure and body tee belong to the runtime tests. Status classes stand for status codes.
- The general body limit is the 32 MiB default. The 429 inspection has its own 64 KiB limit. A typed read that fails during composed read-ahead can enter the I/O branch. Binary and passthrough streams can fail later in caller code.
- The generated timer spans one attempt and its body consumption by the SDK. Standalone composed calls have their own timeout action. The model checks that a timeout is possible at each wait, not that the timer fires.
- `boundedFetch` can also set a deadline on a returned stream. Its body cancellation and header checks have source anchors, and TLC shows them as timeout or body failure. Outside the model: two independent timers, HTTP date calculations, pacing intervals, cooldowns, timer precision, hook side effects and each choice of a custom read status list.
- The pacer can set `NOT_SENT` only while it holds the original writable request. A retry policy gives the pacer a copy, and a frozen request can also prevent the mark. A transport that sends the same Request by another route is outside A1. The model permits a marked and an unmarked timeout before a dispatch on the single path.
- `PolicyRefuses` lets the write policy refuse any write before its first attempt. Which writes the guard refuses, how old its facts may be and that it sends only reads are outside the model: `wrapper/tests/write-guard.test.ts` and `wrapper/tests/plan-guard.test.ts` cover them. A policy can throw an object that the caller also uses to abort another call. `withdrawNotSent` and the mark of `runAttempts` keep such an object from calling a sent write unsent (`wrapper/tests/write-policy.test.ts`).
- `WriteOutcomeSound`, `AtMostOneApplication` and `UncertainStopsWrites` cover the write repeat class only. For a harmless-write PUT or DELETE that repeats by opt-in, a later attempt can fail to connect after an earlier attempt applied: TLC finds that trace without this scope. Some PUT and DELETE operations have observed harmless-write evidence, so the trace is reachable. `AmbiguousWrite` checks that class instead: `runAttempts` remembers an attempt that was sent and not refused, and it marks whatever ends the call (`@apet97/clockify115-sdk.ambiguousWrite`), an answered last failure included, so `classifyWriteOutcome` reads such a call as possibly committed.
- `AmbiguousWrite` reduces each client to its decision points. The add-on client is in `addon-ts-sdk` and has no source anchor here. The model checks one call: independent calls, other callers and manual retries are outside it.
- The marker model covers the built-in settle and confirmation order and assumes callbacks that satisfy A16. It cannot establish marker uniqueness, a complete search, eventual consistency, the elapsed lag or that an absence proves a failed write. The separate 404, membership and rate rechecks of `lag.ts` are outside it. A consumer can always send an independent call.
- Passthrough is one pending body read. Outside the late-response guarantee: cancellation of single chunks by the caller, a response that resolves just before abandonment and the effects of arbitrary hooks.
- `RequestLinks` covers only Requests that the SDK creates or receives. A collection can still cut a signal that the caller reaches through its own `request.clone()`, or that a custom fetch rebuilds. The fetch of Node 22.13.0 drops an abort after a collection when `redirect` is `error`.

## Pages and streams

- `IterPages` starts after the positive safe-integer validation. It uses abstract digests. It cannot detect hash collisions, anonymous duplicates, partial overlaps or changes of the collection between requests. Missing page metadata cannot prove a skip. Partial markers and extra rows can call `onPartialPage` without a rejection. Callback exceptions, unsafe-integer overflow, fetch failures and other page helpers are outside this walk.
- `BoundedStream` covers `mapBoundedStream`. The `return()` of the input iterator, its errors and other bulk helpers are outside the model.

## Testkit

- Outside the models: token bytes, signatures, key discovery, subscription payloads, automatic webhook retries, handler side effects, disposal of late response bodies, listener changes and more than two installation identities. A timeout ends the modelled call, but it cannot force the handler to stop.
- `AddonLifecycle` says when the emulator accepts the token of the current installation. Outside it: the tokens of older installations, what the emulator answers while the token is closed, user tokens, the bodies of lifecycle calls and deliveries, and whether Clockify behaves the same. `testkit/test/addon-tokens.test.mjs` replays the recorded lifecycle events (`addon-installation-token.json`), and `testkit/test/addon-deliveries.test.mjs` the recorded deliveries.
- Open in the add-on emulator: four cases that no recording shows. The emulator answers them instead of returning 501.
  1. The token of a failed installation works again after the next successful one. It also works while its own `INSTALLED` is still open, when a newer installation was answered.
  2. With two open `INSTALLED` calls for one installation, the token works after the first answer.
  3. The answer to `INSTALLED` makes the add-on active, also when `INACTIVE` was sent during that call.
  4. A user token from before the removal gets 401 with code 4017, like the installation token.
- The fault model starts after admission. Outside it: competition between queued controls, resource routing, rate amounts, replica timing, immediate refusals, disconnects, before-write and after-write failures and page fault payloads. The add-on tests exercise those paths.

## MCP and CLI

- Local stdio uses the unbound single-process store. The bound API-key path has its own model. Outside the models: entropy, hashing, canonical serialization, AES-GCM sealing, integrity-check failures, PostgreSQL byte quotas, failed transactions and poisoned connections.
- Outside these checks: webhook payload verification, OAuth and JWT issuer verification, authorization, request caps per caller and ingress, subscription limits, redaction and capability advertisement (list changes and cache hints). API-key admission is per replica, and Clockify authorizes each later data operation.
- HTTP drain starts in the ready state. Outside its guarantee: startup validation, interrupted-stage and failure labels, shutdown checks after an await and work detached from the tracked HTTP promise.
- SDK error-code selection is separate from write-outcome classification, for example plan restrictions on 401/403, manual-tracking and entry-lock errors, the quota body codes of rates, export and plan (4000, 4033, 40999) and archive-first deletes.
- The receipt models leave out message wording, the order of rollback warnings, changed-entity details, the status and `serverCode` projection (beyond the acknowledged-write stage) and the advice of ordinary recovery.
- The model assumes that guarded tools wrap the real mutations and execute the stored preview. It does not inspect each registration, prove that tool arguments reach the intended API operation or establish idempotency upstream.
- The batch model takes validated row effects and SDK classifications as inputs. It leaves out row parsing and checks, the order in which concurrent rows reach Clockify, the length of a wait and a third interrupt, which ends the process without the results of the rows in flight.
