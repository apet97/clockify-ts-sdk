import { RATES } from "./emulator-behavior.generated.mjs";

const isDelay = (value) => Number.isSafeInteger(value) && value >= 0;

/** A retry scheduled during an advance also runs in that advance if it is already due. */
export function createClock(initial) {
    let current = Date.parse(initial);
    const queue = [];
    let advancing = false;
    function schedule(after, job) {
        if (!isDelay(after)) throw new TypeError("Use a nonnegative integer delay in milliseconds.");
        queue.push({ due: current + after, job });
        queue.sort((a, b) => a.due - b.due);
    }
    async function advance(ms) {
        if (!isDelay(ms) || !Number.isFinite(new Date(current + ms).getTime())) throw new RangeError("Invalid clock advance.");
        if (advancing) throw new Error("Wait for the current advance to finish.");
        const target = current + ms;
        advancing = true;
        try {
            while (queue[0]?.due <= target) {
                const { due, job } = queue.shift();
                current = due;
                await job();
            }
            current = target;
        } finally {
            advancing = false;
        }
    }
    return { now: () => current, advance, schedule };
}

/** The documented quota for one caller, from the behaviour model. Unmodeled plans use the TRIAL row. */
export function modeledQuota(plan, tokenType) {
    const { limit, windowMs } = tokenType === "addonToken" ? RATES.addonToken : RATES.apiKey[plan] ?? RATES.apiKey.TRIAL;
    return { limit, windowMs };
}

/** The refusal text for an exhausted quota, from the behaviour model. */
export const quotaMessage = tokenType => (tokenType === "addonToken" ? RATES.messages.addonToken : RATES.messages.apiKey).text;

/**
 * Clockify's own rate-limit answer in the shape app.clockify.me sent it to an API key on a Trial plan (the
 * owner's production measurement, 2026-11-18): {"message":"Too many requests!","code":429,"rateLimitCode":null,
 * "customMessage":"You have reached limit of 20 requests per second allowed on Trial plan."}. The add-on token's
 * answer is not measured: it keeps the documented message and the numeric code only.
 */
export function quotaBody(plan, tokenType) {
    if (tokenType === "addonToken") return { message: quotaMessage(tokenType), code: 429 };
    const { limit, windowMs } = modeledQuota(plan, tokenType);
    const per = windowMs === 3_600_000 ? "hour" : windowMs === 1_000 ? "second" : `${windowMs} ms`;
    const name = String(plan).charAt(0) + String(plan).slice(1).toLowerCase();
    return {
        message: quotaMessage(tokenType), code: 429, rateLimitCode: null,
        customMessage: `You have reached limit of ${limit} requests per ${per} allowed on ${name} plan.`,
    };
}

export function limiter(clock, plan, tokenType, option) {
    const defaults = modeledQuota(plan, tokenType);
    if (option === false) return { policy: false, allow: () => true, reset() {} };
    const policy = option === undefined || option === true ? defaults : option;
    if (!policy || !isDelay(policy.limit) || !policy.limit || !isDelay(policy.windowMs) || !policy.windowMs) {
        throw new TypeError("Specify a positive integer limit and windowMs.");
    }
    let { limit, windowMs } = policy;
    let frozen = Object.freeze({ limit, windowMs });
    const timestamps = [];
    return {
        get policy() { return frozen; },
        /** Apply a new quota to later requests. Requests already counted stay in the window. */
        reset(next) {
            ({ limit, windowMs } = next);
            frozen = Object.freeze({ limit, windowMs });
        },
        allow() {
            const now = clock.now();
            while (timestamps.length && timestamps[0] <= now - windowMs) timestamps.shift();
            if (timestamps.length >= limit) return false;
            timestamps.push(now);
            return true;
        },
    };
}

function totalProjection(clock, entries, resource, samples, apply) {
    const rows = structuredClone(entries);
    const series = new Map();
    for (const sample of samples) {
        if (sample.resource !== resource) continue;
        const key = sample.operation + "/" + sample.linked;
        if (!series.has(key)) series.set(key, { cursor: 0, delays: [] });
        series.get(key).delays.push(sample.upperBoundMs);
    }
    const pending = new Map();
    function write(id, next, operation) {
        const entry = next ?? entries.find(row => row.id === id);
        const interval = entry?.timeInterval;
        const minute = entry?.projectId && entry.type === "REGULAR" &&
            Date.parse(interval?.end) - Date.parse(interval?.start) === 60000;
        const cycle = minute && series.get(operation + "/" + Boolean(entry.taskId));
        const delay = cycle ? cycle.delays[cycle.cursor++ % cycle.delays.length] : 0;
        const due = Math.max(pending.get(id) ?? clock.now(), clock.now() + delay);
        const copy = structuredClone(next);
        if (due <= clock.now()) return apply(rows, id, copy);
        pending.set(id, due);
        clock.schedule(due - clock.now(), () => {
            apply(rows, id, copy);
            if (pending.get(id) === due) pending.delete(id);
        });
    }
    return { rows, write };
}

/**
 * The twin's default read lag per resource: the slowest read-after-write
 * visibility measured live for an owner API key (observed `*.lag.*` claims in
 * spec/model/operations, recorded by scripts/live/lag-probe.mjs). Every
 * create, update and delete of these resources showed on the first single,
 * list and filtered read, so the default is no lag. A test keeps these values
 * equal to the claims.
 */
export const measuredVisibilityMs = Object.freeze({ tags: 0, clients: 0, projects: 0, tasks: 0, timeEntries: 0 });

/**
 * Writes update primary state immediately. Keep a separate view for delayed
 * reads so two writes to the same ID become visible in commit order.
 */
export function replica(clock, state, visibilityDelayMs = {}, samples = [], totals = []) {
    const delayed = new Map();
    const measured = new Map();
    if (!visibilityDelayMs || typeof visibilityDelayMs !== "object" || Array.isArray(visibilityDelayMs)) {
        throw new TypeError("Specify visibilityDelayMs per resource.");
    }
    for (const [key, delay] of Object.entries(visibilityDelayMs)) {
        if (!["tags", "clients", "projects", "tasks", "timeEntries"].includes(key) || !isDelay(delay)) {
            throw new TypeError("Unknown resource or invalid visibility delay.");
        }
        if (delay) {
            const table = key === "timeEntries" ? "entries" : key;
            delayed.set(table, { delay, rows: structuredClone(state[table]), due: new Map() });
        }
    }
    for (const { resource, upperBoundMs, writer } of samples) {
        if (Object.hasOwn(visibilityDelayMs, resource)) continue;
        const table = resource === "timeEntries" ? "entries" : resource;
        if (!measured.has(table)) measured.set(table, { series: new Map(), hidden: new Set() });
        const { series } = measured.get(table);
        if (!series.has(writer)) series.set(writer, { delays: [], cursor: 0 });
        series.get(writer).delays.push(upperBoundMs);
    }
    /** Change the synthetic read lag for one resource. Zero shows the authoritative rows again. */
    function delay(resource, ms) {
        const table = resource === "timeEntries" ? "entries" : resource;
        if (!ms) return void delayed.delete(table);
        const current = delayed.get(table);
        if (current) current.delay = ms;
        else delayed.set(table, { delay: ms, rows: structuredClone(state[table]), due: new Map() });
    }
    function read(table) {
        const trace = measured.get(table);
        if (trace?.hidden.size) return state[table].filter((row) => !trace.hidden.has(row.id));
        return delayed.get(table)?.rows ?? state[table];
    }
    function apply(rows, id, next) {
        const index = rows.findIndex((row) => row.id === id);
        if (index < 0) {
            if (next) rows.push(next);
        } else if (next) rows[index] = next;
        else rows.splice(index, 1);
    }
    const projections = new Map();
    if (totals.length) {
        for (const resource of ["projects", "tasks"]) {
            projections.set(resource, totalProjection(clock, state.entries, resource, totals, apply));
        }
    }
    // The tasks that a finished entry was ever on, each with "recorded" or "inferred".
    const timed = new Map(), finished = entry => entry?.taskId && entry.timeInterval?.end;
    for (const entry of state.entries ?? []) if (finished(entry)) timed.set(entry.taskId, "recorded");
    /** Whether the task had finished entries and has none now. A list shows PT0S for it, and null for a task that never had one (`countAnew`). */
    const emptied = id => state.entries.some(entry => entry.taskId === id && finished(entry)) ? undefined : timed.get(id);
    /**
     * An update of a project can count its tasks anew: a list then shows null again for a task without entries. In developer-walk-001-20261221210901542.json
     * an update with another hourly rate and another visibility did so (rows 379, 389 and 402), and one with another visibility alone (rows 744, 747 and 812).
     * One that sent neither changed nothing (rows 2216, 2261 and 2268). One with another hourly rate alone corrected the total of its project (rows 954 and
     * 955), but no task without entries is recorded there. For that one and the others `known` is false, and the lists say that they are inferred.
     */
    function countAnew(projectId, known) {
        for (const { id } of state.tasks.filter(task => task.projectId === projectId && emptied(task.id))) if (known) timed.delete(id); else timed.set(id, "inferred");
    }
    function write(table, id, next, writer, totalOperation) {
        if (table === "entries" && finished(next)) timed.set(next.taskId, "recorded");
        const trace = measured.get(table);
        const sample = trace?.series.get(writer) ?? trace?.series.get(undefined);
        if (sample && next && !state[table].some((row) => row.id === id)) {
            const delay = sample.delays[sample.cursor++ % sample.delays.length];
            if (delay) {
                trace.hidden.add(id);
                clock.schedule(delay, () => trace.hidden.delete(id));
            }
        }
        if (table === "entries") for (const projection of projections.values()) projection.write(id, next, totalOperation);
        apply(state[table], id, next);
        const snapshot = delayed.get(table);
        if (snapshot) {
            const copy = structuredClone(next);
            // After a shorter lag was set, an earlier write to this record can still wait. It stays the earlier one.
            const due = Math.max(snapshot.due.get(id) ?? 0, clock.now() + snapshot.delay);
            snapshot.due.set(id, due);
            clock.schedule(due - clock.now(), () => apply(snapshot.rows, id, copy));
        }
    }
    return { read, write, delay, emptied, countAnew, totals: resource => projections.get(resource)?.rows ?? read("entries") };
}
