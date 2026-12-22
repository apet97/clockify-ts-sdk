# Operational qualification harness

This harness measures how the SDK behaves under a slow or broken transport and under load. It makes loopback measurements:
they show how many requests the SDK sends, how it classifies a failure, how much memory a walk holds and how fast an abort
settles. They do not predict latency or throughput against api.clockify.me.

Every request goes to a fault server on `127.0.0.1`. The child refuses any other destination at its `fetch` before it sends
anything, and it never lets `fetch` follow a redirect. Nothing here calls Clockify, and `scripts/` is in no package
tarball.

## Commands

Run these from the repository root, with a built SDK in `wrapper/dist`.

```sh
# Deterministic checks, no timing asserted, a few seconds:
make operational-qualification

# Measurement matrix (default QUALIFICATION_ARGS: --size full --runs 5 --variants default,heap128):
make operational-benchmark

# Baseline and candidate, alternating, 7 rounds, saved for later:
CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' node scripts/qualification/run.mjs \
  --sdk baseline=/path/to/baseline/dist --sdk candidate=wrapper/dist \
  --size full --runs 7 --variants default,heap128 --out /tmp/qualification.json

# One workload or case, smoke size:
CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' node scripts/qualification/run.mjs --workload W4 --case reads-c8
node scripts/qualification/run.mjs --list
```

| Flag of `run.mjs` | Meaning |
| --- | --- |
| `--sdk label=dir` | An SDK build: a `dist` directory with `esm/` and `cjs/`. Repeat it to compare. Default `current=wrapper/dist`. |
| `--workload W1,W4`, `--case a,b` | The workloads and cases. Default: all. |
| `--size tiny\|full` | `tiny` (default) proves the harness in seconds. `full` is the measurement size. |
| `--runs k` | Rounds. Each round runs every case once per SDK, back to back, and the SDK order flips each round. |
| `--variants default,heap128` | `heap128` runs the child with `--max-old-space-size=128`. |
| `--docker W2` | Also runs the workload in `docker run --rm --memory=256m --cpus=1` with the repository read-only, if a local `node:22+` image exists. It never pulls. With no image, it records why. |
| `--out file.json`, `--json` | Save the full report, or print it as JSON instead of the table. |

A `dist` directory must be under the SDK's own `package.json`, or the runner refuses it: copy `wrapper/package.json` next
to a copied `dist`. Without it, the same bytes measure differently: Node parses each file again outside a `"type": "module"`
scope, and a manifest without the `exports` map gave about 9 MiB less RSS after import (measured, Node 26).

## Parts

| File | Purpose |
| --- | --- |
| `fault-server.mjs` | `node:http` on 127.0.0.1 with `.../user`, `GET`/`POST .../workspaces/:ws/clients` and `GET .../clients/:id`. It counts requests (also per route), statuses, 429s, connections opened, the in-flight peak, open sockets and created records. |
| `workloads.mjs` | W1 to W9. Each case names its server scenario and its run. |
| `child.mjs` | One process per case run. It counts every dispatch at the `fetch` option against its SDK operation and reports over IPC. |
| `loopback-fetch.mjs` | The `fetch` boundary of the child: it refuses a URL that is not on `127.0.0.1`, and a redirect answer. |
| `run.mjs` | Starts the server, forks the child and merges both counts into median, min and max per metric. A child that still runs 10 minutes after the fork (`deadlineMs` of `runCase`) is killed and the case fails. So is a child that reports and then must be killed or exits abnormally; its metrics are kept. |
| `qualification.test.mjs` | The deterministic checks. |

## Fault scenarios

A field can be at the top of a scenario (every route) or under `routes.user|list|create|get`.

| Field | Effect |
| --- | --- |
| `latencyMs`, `jitterMs` | Delay before headers, uniform `+-jitterMs` (seeded, reproducible). A large value is a slow-headers server. |
| `rampMsPerRequest` | Adds `n * ramp` ms to the n-th request: latency that grows during the run. |
| `errorRate`, `errorStatus` | Answers that share of requests with `errorStatus` (default 503) before the route runs, so a refused create does not land. |
| `body: "dribble"`, `dribble` | Headers at once, then `chunkBytes` every `intervalMs`. |
| `body: "stall"` | Headers, then nothing. |
| `body: "reset"` | A 2xx promising 1000 more bytes than it sends; 7 bytes, then the socket is destroyed. |
| `body: "malformed"` | A 2xx whose JSON is cut in half (a complete HTTP response). |
| `total`, `itemBytes` | The list holds `total` clients, each padded with `itemBytes`; `page`/`page-size` paging with a `Last-Page: true|false` header. |
| `rateLimit: {rps, burst, retryAfter}` | One token bucket for every route (Clockify shares reads and writes). A refusal is Clockify's Trial 429 body with no `Retry-After` or `X-RateLimit-*` header; `retryAfter` adds the header. `burst` defaults to `rps`. A refused create never lands. |
| `readAfterCreateLagMs`, `lagResponse` | A GET of a just-created id answers 404, or 400 "Client doesn't belong to Workspace" with `lagResponse: 400`, for that long. |
| refused | A case with `refused: true` points the SDK at a port that was just closed. |

The rate limiter is a model, not a calibration: Clockify's probe (20 req/s on Trial, 4-11% refused at a steady 20/s,
accepted again within about a second) does not fix a bucket size.

## Workloads

| Id | Cases | What it shows |
| --- | --- | --- |
| W1 | `streamed`, `collected` | `iterAll` over a large list at page size 200: streamed (count and drop) vs collected (`Array.fromAsync`). `extra.retainedHeapBytes` is the heap after two forced GCs minus the baseline, with the rows still referenced. One untimed page is walked first so fetch internals and compiled code are already in the baseline. Tiny: 5,000 rows of 4 KiB; full: 50,000 rows of 1 KiB. |
| W2 | `c1`, `c4`, `c8`, `c16`, `c8-ramp` | Creates through `mapBounded` against 50 +-20 ms latency; the ramp case adds 0.5 ms per request. |
| W3 | `reads-c8`, `creates-c8` | 5% of requests answer 503. Reads are retried by the SDK, creates are not. |
| W4 | `reads-c4/8/16`, `creates-c4/8/16`, each also with `-pace15` and `-pace18`, and `reads-c8-retry-after` | The Trial-like limiter at 20 req/s with headerless 429s; `extra.errors` counts failures by `classifyClockifyError` code. A `-paceN` case puts `createRequestPacer({ requestsPerSecond: N })` around the counting fetch, so `dispatches` still counts what reached the network, and reports its `stats()` in `extra.pacer` (local queue time in `waitedMs`). |
| W5 | `slow-headers`, `slow-body`, `slow-body-within-timeout`, `slow-body-retry-policy` | One read against a slow server under `timeoutInSeconds`; the last case uses `retryPolicy: {}`. |
| W6 | `fail-fast`, `continue`, `no-signal`, `retry-and-cancel` | Creates through `mapBounded` (concurrency 8, 200 ms latency), aborted part-way. `extra` holds calls in flight at the abort, `fnCallsAfterAbort`, `dispatchesAfterAbort`, `unstarted`, and `settleLatencyMs` (abort to `mapBounded` settled). `no-signal` is the control: it never passes the signal on. `retry-and-cancel` checks the counters: one read that a 503 makes the SDK send twice (`maxRetries: 1`), then one create whose signal is aborted before the call. |
| W7 | `reset-get`, `reset-post`, `malformed-get`, `refused-get`, `refused-post` | One call against a broken transport; `extra` holds the error class, its `statusCode`, the class after `promoteApiError`, the `classifyClockifyError` code, `classifyWriteOutcome`, or the type a call resolved to. |
| W8 | `lag0`, `lag300-404`, `lag300-400`, `lag1000-400` | Create, then read the new id straight back, while the server lags new ids. Counts failed workflows and the codes. |
| W9 | `cold-start` | `importMs` (SDK root) and `constructMs` (`createClockifyClient`), which every child also records, plus `npm pack --dry-run --json` sizes of the three packages (the call `pack-snapshot.mjs` makes). Bundle sizes per entry point stay with `make size`. |

## Metrics

Each run (`results[]`) reports these from the child, unless marked server.

| Metric | Meaning |
| --- | --- |
| `wallMs` | Workload time, after import and client construction. |
| `logicalCalls`, `completionRate`, `throughputPerS` | Timed units (one SDK call; one create-then-read workflow in W8; one page in W1), the share that succeeded, and units per second of `wallMs`. |
| `latencyMs.p50/p95/p99/max` | Per logical call, retries and backoff included. |
| `sdkCalls`, `dispatches` | SDK operations started and requests handed to `fetch`. |
| `retries` | Attempts after the first, summed over the operations: an operation that reached `fetch` n times adds n - 1. |
| `notDispatched` | Operations that settled without reaching `fetch`, such as a call whose signal aborted before dispatch. So `dispatches` = `sdkCalls` - `notDispatched` + `retries` + `unattributedDispatches`. |
| `unattributedDispatches`, `refusedRequests` | Requests made outside any counted operation (0 unless a workload calls the SDK outside `ctx.timed`/`ctx.op`), and requests the loopback boundary refused. |
| `server.requests`, `server.rateLimited`, `server.statuses` | What arrived at the server. A refused connection never arrives. |
| `server.connectionsOpened`, `server.inFlightPeak` | TCP connections accepted and the peak of concurrent requests. |
| `maxRssMb` | `process.resourceUsage().maxRSS` of the child (import included). |
| `heapPeakMb` | Peak `heapUsed`, sampled every 10 ms during the workload. Garbage counts; see W1's retained figure for live data. |
| `cpuUserMs`, `cpuSystemMs` | `process.cpuUsage()` over the workload. |
| `eventLoopDelayP99Ms` | `monitorEventLoopDelay` at 10 ms resolution, p99. |
| `socketsOpenAfter`, `server.openSockets` | TCP handles the child still holds when the workload ends (idle keep-alive sockets count), and the server's view at that moment. |
| `exitDelayMs` | Report to child exit. Ten seconds means something kept the process alive and it was killed. |
| `importMs`, `constructMs` | Root import and one `createClockifyClient`. |

## Reading the numbers

- One run is a smoke test. To compare, use at least 5 rounds (`--runs 5`) with both SDKs in one command, so that they share
  the drift of the machine. Read the median and the `[min..max]` range.
- A difference smaller than the range of either side is no measurable difference.
- Check the load average (`uptime`) before and after. On a busy machine, timings, RSS and the event-loop figure differ by
  tens of percent between equal runs. Counts do not.
- Counts (requests, retries, 429s, failures, dispatches after an abort, classifications) are deterministic for a scenario,
  except where the limiter or the 5% error rate meets scheduling jitter. Timing figures are not.
- Before you trust a figure, check that the work happened: `server.requests`, `extra.rows` and `completionRate`.

## Deterministic checks (`make operational-qualification`)

`qualification.test.mjs` asserts only counts and classifications:

- W7: a 2xx cut in the middle of the body is a `ClockifyApiError` with its status (200 for the GET, 201 for the POST). It
  promotes to `ClockifyConnectionError`: `connection_error`, `"possibly-committed"`. With the default budget, the GET is
  sent three times and the POST once. A POST to a refused port is `connection_error`, `"definitely-failed"`, sent once and
  never seen by the server. The `W7_EXPECTED` table in the test holds the rows.
- W6 `retry-and-cancel`: one retry and one call that never reached `fetch` show as `retries` 1 and `notDispatched` 1, with
  2 dispatches for 2 calls.
- W6: `mapBounded` with `continueOnError: false` and the signal on every call dispatches nothing after the abort. The
  `no-signal` control does dispatch, so the counter works.
- W1: a streamed walk keeps less than a quarter of the heap of a collected walk, and the collected walk keeps at least half
  of its payload.
- The loopback boundary refuses a URL off `127.0.0.1` (string, `URL` or `Request`) before the network `fetch`, and refuses a
  redirect.
- A child that stays alive and does not report is killed at the deadline, and the case fails.
- A child that reports and then does not exit, or exits with a nonzero code or a signal, fails its case. Its metrics are
  kept.

`QUALIFICATION_SDK=<dist dir>` runs the same checks against another build (a `dist` under the SDK's `package.json`).

## Workers and other runtimes

The harness needs Node: it forks processes, reads `process.resourceUsage`, `monitorEventLoopDelay` and active handles, and
runs a `node:http` server. `workers-compat/` runs the SDK in workerd (vitest pool): client construction and its request,
`ClockifyApiError` on an upstream error, webhook token verification, a composed-retry 429, the caller's abort reason and the
dot-segment refusal. These are the portable paths of W4 (retry on 429) and W6 (abort). W1-W3, W5 and W7-W9 measure Node's
fetch (undici), sockets and process memory, and have no workerd equivalent here.
