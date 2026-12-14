const isDelay = (value) => Number.isSafeInteger(value) && value >= 0;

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
            // A retry scheduled during this advance also runs if it is already due.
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

// Documented request counts. The rolling window, charging point and synthetic
// 429 body are local choices. There is no 429 in the sandbox recordings.
export function limiter(clock, plan, tokenType, option) {
    const defaults = tokenType === "addonToken" || plan === "ENTERPRISE" ? { limit: 50, windowMs: 1000 } :
        plan === "FREE" ? { limit: 30, windowMs: 3600000 } : { limit: 20, windowMs: 1000 };
    if (option === false) return { policy: false, allow: () => true };
    const policy = option === undefined || option === true ? defaults : option;
    if (!policy || !isDelay(policy.limit) || !policy.limit || !isDelay(policy.windowMs) || !policy.windowMs) {
        throw new TypeError("Specify a positive integer limit and windowMs.");
    }
    const { limit, windowMs } = policy;
    const timestamps = [];
    return {
        policy: Object.freeze({ limit, windowMs }),
        allow() {
            const now = clock.now();
            while (timestamps.length && timestamps[0] <= now - windowMs) timestamps.shift();
            if (timestamps.length >= limit) return false;
            timestamps.push(now);
            return true;
        },
    };
}

// Entry visibility and totals are separate reads. Keep the two total
// projections independent and never publish a delayed write after a later
// edit or deletion of the same entry.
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

// Writes update primary state immediately. Keep a separate view for delayed
// reads so two writes to the same ID become visible in commit order.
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
            delayed.set(table, { delay, rows: structuredClone(state[table]) });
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
    function write(table, id, next, writer, totalOperation) {
        // Only creation was timed. Subsequent changes to a pending record
        // cannot make it visible early or bring a deleted row back to life.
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
            clock.schedule(snapshot.delay, () => apply(snapshot.rows, id, copy));
        }
    }
    return { read, write, totals: resource => projections.get(resource)?.rows ?? read("entries") };
}
