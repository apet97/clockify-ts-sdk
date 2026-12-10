// Workload definitions shared by run.mjs (server scenario per case) and child.mjs (the run).
// server(size) returns the fault-server scenario; run(ctx, params) drives the SDK in the child
// and returns the workload-specific "extra" counters. size is "tiny" (smoke, tests) or "full".
const pick = (size, tiny, full) => (size === "full" ? full : tiny);
const ws = "ws";
const latency = { latencyMs: 50, jitterMs: 20 };

async function failureOf(promise) {
    try {
        await promise;
        return undefined;
    } catch (error) {
        return error;
    }
}

function describeError(sdk, error) {
    if (error === undefined) {
        return { errorClass: null, errorName: null, statusCode: null, promotedClass: null, code: null, writeOutcome: null };
    }
    return {
        errorClass: error?.constructor?.name ?? typeof error,
        errorName: error?.name,
        statusCode: error?.statusCode ?? null,
        // The class classifyClockifyError reads, after promoteApiError (an SDK without it reports null).
        promotedClass: sdk.promoteApiError?.(error)?.constructor?.name ?? null,
        code: sdk.classifyClockifyError(error)?.code,
        writeOutcome: sdk.classifyWriteOutcome(error),
    };
}

// W1: walk a large list with iterAll, streamed (count and drop) or collected (Array.fromAsync).
function walkCase(mode) {
    return {
        // Tiny rows are 4 KiB so the collected payload (20 MiB) dwarfs the ~1 MiB of code and
        // fetch internals a first walk leaves on the heap; full rows are 1 KiB (50 MiB collected).
        params: (size) => ({ total: pick(size, 5_000, 50_000), pageSize: 200, itemBytes: pick(size, 4096, 1024) }),
        server: (p) => ({ total: p.total, itemBytes: p.itemBytes }),
        async run(ctx, p) {
            const client = ctx.client();
            // The request starts inside ctx.timed, so its attempts count against that page.
            const fetcher = (request) => ({
                then: (resolve, reject) => ctx.timed(() => client.clients.list(request)).then(resolve, reject),
                withRawResponse: () => ctx.timed(() => client.clients.list(request).withRawResponse()),
            });
            const walk = () => ctx.sdk.iterAll(fetcher, { workspaceId: ws }, { pageSize: p.pageSize });
            // One untimed page first, so the heap baseline already holds fetch's lazily loaded
            // internals and the walk's compiled code; retained then means rows still referenced.
            await ctx.op(async () => {
                for await (const _ of ctx.sdk.iterAll((request) => client.clients.list(request), { workspaceId: ws }, { pageSize: p.pageSize, maxPages: 1 }));
            });
            const before = ctx.settledHeap();
            let rows = 0;
            let held;
            if (mode === "streamed") {
                for await (const item of walk()) rows += item.note.length === p.itemBytes ? 1 : 0;
            } else {
                held = await Array.fromAsync(walk());
                rows = held.filter((item) => item.note.length === p.itemBytes).length;
            }
            const retainedHeapBytes = ctx.settledHeap() - before;
            return { rows, expectedRows: p.total, payloadBytes: p.total * p.itemBytes, retainedHeapBytes, held: held?.length ?? 0 };
        },
    };
}

// W2: bulk creates through mapBounded at a fixed concurrency.
function bulkCreateCase(concurrency, server = latency) {
    return {
        params: (size) => ({ count: pick(size, 32, 400), concurrency }),
        server: () => server,
        async run(ctx, p) {
            const client = ctx.client();
            const items = Array.from({ length: p.count }, (_, i) => i);
            const result = await ctx.sdk.mapBounded(items, (i) => ctx.timed(() => client.clients.create({ workspaceId: ws, name: `bulk-${i}` })), { concurrency: p.concurrency });
            return { ok: result.ok.length, failures: result.failures.length, concurrency: p.concurrency };
        },
    };
}

// W3, W4: reads (by-id GET of seeded clients) or creates through mapBounded under a server fault.
// pace: requests per second of a createRequestPacer around the counting fetch (none by default).
function faultedCase(kind, concurrency, server, counts, pace) {
    return {
        params: (size) => ({ count: pick(size, ...counts), concurrency, kind, pace }),
        server: () => ({ total: 200, ...server }),
        async run(ctx, p) {
            const pacer = p.pace === undefined ? undefined : ctx.sdk.createRequestPacer({ requestsPerSecond: p.pace, fetch: ctx.fetch });
            const client = ctx.client(pacer ? { fetch: pacer.fetch } : {});
            const items = Array.from({ length: p.count }, (_, i) => i);
            const call = kind === "reads"
                ? (i) => client.clients.get({ workspaceId: ws, clientId: ctx.idFor(i % 200) })
                : (i) => client.clients.create({ workspaceId: ws, name: `${kind}-${i}` });
            const result = await ctx.sdk.mapBounded(items, (i) => ctx.timed(() => call(i)), { concurrency: p.concurrency });
            const errors = {};
            for (const failure of result.failures) {
                const { code, errorClass } = describeError(ctx.sdk, failure.error);
                const key = code ?? errorClass;
                errors[key] = (errors[key] ?? 0) + 1;
            }
            return { ok: result.ok.length, failures: result.failures.length, errors, kind, concurrency, ...(pacer ? { pacer: pacer.stats() } : {}) };
        },
    };
}

// W5: one by-id read against a slow server, bounded by timeoutInSeconds.
function slowCase(server, timeouts, clientOptions = {}) {
    return {
        params: (size) => ({ timeoutInSeconds: pick(size, ...timeouts) }),
        server: () => ({ total: 10, ...server }),
        async run(ctx, p) {
            const client = ctx.client(clientOptions);
            const error = await failureOf(ctx.timed(() => client.clients.get({ workspaceId: ws, clientId: ctx.idFor(1) }, { timeoutInSeconds: p.timeoutInSeconds })));
            return { timeoutInSeconds: p.timeoutInSeconds, retryPolicy: clientOptions.retryPolicy !== undefined, ...describeError(ctx.sdk, error) };
        },
    };
}

// W6: abort a mapBounded of creates part-way through.
//   fail-fast  continueOnError:false, each call gets the signal (the stop the current API offers)
//   continue   the default continueOnError:true, each call gets the signal
//   no-signal  control: the caller aborts but never passes the signal on
function abortCase(mode) {
    return {
        params: (size) => ({ count: pick(size, 60, 400), concurrency: 8, abortAfterMs: pick(size, 300, 1000) }),
        server: () => ({ latencyMs: 200, jitterMs: 20 }),
        async run(ctx, p) {
            const client = ctx.client();
            const controller = new AbortController();
            const calls = [];
            let abortAt = Number.POSITIVE_INFINITY;
            let inFlightAtAbort = 0;
            const timer = setTimeout(() => {
                abortAt = performance.now();
                inFlightAtAbort = calls.filter((call) => call.settledAt === undefined).length;
                controller.abort();
            }, p.abortAfterMs);
            const requestOptions = mode === "no-signal" ? {} : { abortSignal: controller.signal };
            const items = Array.from({ length: p.count }, (_, i) => i);
            let outcome;
            try {
                await ctx.sdk.mapBounded(items, async (i) => {
                    const call = { startedAt: performance.now() };
                    calls.push(call);
                    try {
                        return await ctx.timed(() => client.clients.create({ workspaceId: ws, name: `abort-${i}` }, requestOptions));
                    } finally {
                        call.settledAt = performance.now();
                    }
                }, { concurrency: p.concurrency, continueOnError: mode !== "fail-fast" });
                outcome = "resolved";
            } catch (error) {
                outcome = `rejected ${error?.name}`;
            }
            const settledAt = performance.now();
            clearTimeout(timer);
            return {
                aborted: Number.isFinite(abortAt),
                outcome,
                inFlightAtAbort,
                fnCallsAfterAbort: calls.filter((call) => call.startedAt >= abortAt).length,
                unstarted: p.count - calls.length,
                dispatchesAfterAbort: ctx.dispatchTimes.filter((t) => t >= abortAt).length,
                settleLatencyMs: Number.isFinite(abortAt) ? settledAt - abortAt : null,
                slowestCallSettleAfterAbortMs: Number.isFinite(abortAt)
                    ? Math.max(0, ...calls.filter((c) => c.startedAt < abortAt).map((c) => c.settledAt - abortAt))
                    : null,
            };
        },
    };
}

// W6 retry-and-cancel: one read that a 503 makes the SDK send twice (maxRetries 1), then one create
// whose signal is aborted before the call, so it never reaches fetch. It checks the counters: one retry
// and one call not dispatched, where dispatches minus calls would say zero retries.
const retryAndCancelCase = {
    params: () => ({}),
    server: () => ({ routes: { get: { errorRate: 1 } } }),
    async run(ctx) {
        const client = ctx.client({ maxRetries: 1 });
        const read = await failureOf(ctx.timed(() => client.clients.get({ workspaceId: ws, clientId: ctx.idFor(1) })));
        const create = await failureOf(ctx.timed(() => client.clients.create({ workspaceId: ws, name: "cancelled" }, { abortSignal: AbortSignal.abort() })));
        return { read: describeError(ctx.sdk, read), create: describeError(ctx.sdk, create) };
    },
};

// W7: one call that meets a broken transport; records how the SDK classifies it.
function brokenCase(method, server, refused = false) {
    return {
        refused,
        params: () => ({ method }),
        server: () => ({ total: 10, ...server }),
        async run(ctx) {
            const client = ctx.client();
            const call = method === "GET"
                ? () => client.clients.get({ workspaceId: ws, clientId: ctx.idFor(1) })
                : () => client.clients.create({ workspaceId: ws, name: "broken" });
            let resolved;
            const error = await failureOf(ctx.timed(async () => { resolved = await call(); }));
            return { method, resolvedType: error === undefined ? typeof resolved : null, ...describeError(ctx.sdk, error) };
        },
    };
}

// W8: create a client, then read it straight back, while the server lags new ids.
function lagCase(lagMs, lagResponse) {
    return {
        params: (size) => ({ count: pick(size, 12, 200), concurrency: 4, lagMs, lagResponse }),
        server: () => ({ latencyMs: 10, jitterMs: 5, readAfterCreateLagMs: lagMs, lagResponse }),
        async run(ctx, p) {
            const client = ctx.client();
            const failedSteps = { create: 0, read: 0 };
            const codes = {};
            const items = Array.from({ length: p.count }, (_, i) => i);
            const result = await ctx.sdk.mapBounded(items, (i) => ctx.timed(async () => {
                let step = "create";
                try {
                    const made = await ctx.op(() => client.clients.create({ workspaceId: ws, name: `lag-${i}` }));
                    step = "read";
                    return await ctx.op(() => client.clients.get({ workspaceId: ws, clientId: made.id }));
                } catch (error) {
                    failedSteps[step] += 1;
                    const key = describeError(ctx.sdk, error).code ?? "unclassified";
                    codes[key] = (codes[key] ?? 0) + 1;
                    throw error;
                }
            }, 0), { concurrency: p.concurrency });
            return { workflows: p.count, failedWorkflows: result.failures.length, failedSteps, codes, lagMs, lagResponse };
        },
    };
}

export const WORKLOADS = {
    W1: { title: "large pagination, streamed vs collected", cases: { streamed: walkCase("streamed"), collected: walkCase("collected") } },
    W2: {
        title: "bulk creates with mapBounded",
        cases: {
            c1: bulkCreateCase(1), c4: bulkCreateCase(4), c8: bulkCreateCase(8), c16: bulkCreateCase(16),
            "c8-ramp": bulkCreateCase(8, { latencyMs: 20, jitterMs: 5, rampMsPerRequest: 0.5 }),
        },
    },
    W3: {
        title: "intermittent 5xx at 5%",
        cases: {
            "reads-c8": faultedCase("reads", 8, { latencyMs: 20, jitterMs: 10, errorRate: 0.05 }, [60, 1000]),
            "creates-c8": faultedCase("creates", 8, { latencyMs: 20, jitterMs: 10, errorRate: 0.05 }, [60, 1000]),
        },
    },
    W4: {
        title: "Trial-like limiter, 20 req/s, 429 without headers",
        cases: Object.fromEntries([
            ...["reads", "creates"].flatMap((kind) => [4, 8, 16].flatMap((c) => [undefined, 15, 18].map((pace) => [
                `${kind}-c${c}${pace ? `-pace${pace}` : ""}`, faultedCase(kind, c, { latencyMs: 30, jitterMs: 10, rateLimit: { rps: 20 } }, [60, 600], pace),
            ]))),
            ["reads-c8-retry-after", faultedCase("reads", 8, { latencyMs: 30, jitterMs: 10, rateLimit: { rps: 20, retryAfter: 1 } }, [60, 600])],
        ]),
    },
    W5: {
        title: "slow headers and slow body vs timeoutInSeconds",
        cases: {
            "slow-headers": slowCase({ latencyMs: 1000 }, [0.3, 1]),
            "slow-body": slowCase({ body: "dribble", dribble: { chunkBytes: 8, intervalMs: 100 } }, [0.3, 1]),
            "slow-body-within-timeout": slowCase({ body: "dribble", dribble: { chunkBytes: 64, intervalMs: 20 } }, [2, 5]),
            "slow-body-retry-policy": slowCase({ body: "dribble", dribble: { chunkBytes: 8, intervalMs: 100 } }, [0.3, 1], { retryPolicy: {} }),
        },
    },
    W6: {
        title: "cancellation mid-workload",
        cases: { "fail-fast": abortCase("fail-fast"), continue: abortCase("continue"), "no-signal": abortCase("no-signal"), "retry-and-cancel": retryAndCancelCase },
    },
    W7: {
        title: "broken transport: mid-body reset, malformed JSON, connection refused",
        cases: {
            "reset-get": brokenCase("GET", { routes: { get: { body: "reset" } } }),
            "reset-post": brokenCase("POST", { routes: { create: { body: "reset" } } }),
            "malformed-get": brokenCase("GET", { routes: { get: { body: "malformed" } } }),
            "refused-get": brokenCase("GET", {}, true),
            "refused-post": brokenCase("POST", {}, true),
        },
    },
    W8: {
        title: "read-after-create lag",
        cases: {
            lag0: lagCase(0, 404),
            "lag300-404": lagCase(300, 404),
            "lag300-400": lagCase(300, 400),
            "lag1000-400": lagCase(1000, 400),
        },
    },
    W9: {
        title: "cold start: SDK root import and client construction",
        cases: { "cold-start": { params: () => ({}), server: () => ({}), run: async (ctx) => { ctx.client(); return {}; } } },
    },
};
