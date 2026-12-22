import { assertNever } from "./entry-shapes.mjs";

const defaultFaultStatus = 503;
const minServerStatus = 500;
const maxServerStatus = 599;
const maxFaults = 100;
const maxOccurrences = 10_000;
const maxRetrySeconds = 86_400;
const maxPage = 2_147_483_647;
const resources = ["clients", "projects", "tags", "tasks", "timeEntries"];
const callers = ["any", "addon", "user"];
const none = { kind: "none" };

function bounded(value, min, max, name) {
    if (!Number.isSafeInteger(value) || value < min || value > max) {
        throw new RangeError(`${name} must be an integer from ${min} to ${max}.`);
    }
    return value;
}

function control({ kind, remaining, operation, status, resource, retryAfter, page, rows, caller = "any" }) {
    bounded(remaining, 1, maxOccurrences, "remaining");
    if (!callers.includes(caller)) throw new TypeError("Use any, addon or user as the fault caller.");
    const count = { kind, remaining, caller };
    if (operation !== undefined && (typeof operation !== "string" || !operation.trim())) {
        throw new TypeError("Specify an operation name.");
    }
    switch (kind) {
        case "not-visible":
            if (!resources.includes(resource)) throw new TypeError("Specify a resource for read lag.");
            if (status !== undefined && status !== 400 && status !== 404) throw new TypeError("Use 400 or 404 for read lag.");
            return { ...count, resource, status: status ?? 404, target: { kind: "next" } };
        case "stale-rates":
            return { ...count, resource: "projects", target: { kind: "next" } };
        case "clockify-429":
            if (retryAfter !== undefined) bounded(retryAfter, 0, maxRetrySeconds, "retryAfter");
            return { ...count, operation, retryAfter };
        case "proxy-429":
        case "disconnect-after-write":
        case "timeout-after-write":
        case "expired-token":
            return { ...count, operation };
        case "server-error":
            return { ...count, operation, status: bounded(status ?? 500, minServerStatus, maxServerStatus, "status") };
        case "partial-page":
            if (page !== undefined) bounded(page, 1, maxPage, "page");
            if (rows !== undefined) bounded(rows, 0, maxPage, "rows");
            return { ...count, operation, page, rows };
        case "before-write":
        case "after-write":
            return { ...count, operation, status: bounded(status ?? defaultFaultStatus, minServerStatus, maxServerStatus, "status") };
        case "repeat-page":
        case "skip-page":
            if (page !== undefined) bounded(page, kind === "repeat-page" ? 2 : 1, maxPage, "page");
            return { ...count, operation, page };
        default: return assertNever(kind);
    }
}

/** A request is the add-on's when it sends X-Addon-Token, otherwise a person's (an API key). */
const aimed = (fault, caller) => fault.caller === "any" || fault.caller === caller;

function matches(fault, action, prepared, page, role, caller) {
    if (fault.operation && fault.operation !== action) return false;
    if (!aimed(fault, caller)) return false;
    switch (fault.kind) {
        case "not-visible":
        case "stale-rates":
            return (fault.kind !== "stale-rates" || role === "owner") && fault.target.kind === "written" &&
                action === fault.resource + ".get" && prepared?.id === fault.target.id;
        case "clockify-429":
        case "proxy-429":
        case "server-error": return true;
        case "expired-token": return false;
        case "before-write":
        case "after-write":
        case "disconnect-after-write":
        case "timeout-after-write": return typeof prepared === "function";
        case "partial-page": return page > 0 && (fault.page === undefined || page === fault.page);
        case "repeat-page":
        case "skip-page": return fault.page === undefined ? page > 1 : page === fault.page;
        default: return assertNever(fault.kind);
    }
}

/** Consume a control only after the request passes admission and quota checks. */
export function faultControls(initial = []) {
    if (!Array.isArray(initial)) throw new TypeError("Supply an array of faults.");
    const queue = [];
    let rateWrites = false;
    function inject(fault) {
        bounded(queue.length + 1, 1, maxFaults, "Queued faults");
        queue.push(control(fault));
        if (fault.kind === "stale-rates") rateWrites = true;
    }
    bounded(initial.length, 0, maxFaults, "Initial faults");
    for (const fault of initial) inject(fault);
    function take(action, prepared, page, role, caller) {
        const index = queue.findIndex(fault => matches(fault, action, prepared, page, role, caller));
        if (index < 0) return none;
        const fault = queue[index];
        if (--fault.remaining === 0) queue.splice(index, 1);
        return fault;
    }
    /** Credentials are checked before admission, quota and every other fault. */
    function expired(action, caller) {
        const index = queue.findIndex(fault => fault.kind === "expired-token" && aimed(fault, caller) &&
            (!fault.operation || fault.operation === action));
        if (index < 0) return false;
        if (--queue[index].remaining === 0) queue.splice(index, 1);
        return true;
    }
    function stored(action, row, previous) {
        if (!queue.length || !row?.id) return;
        const resource = action.split(".")[0];
        const waiting = kind => queue.find(f => f.kind === kind && f.resource === resource && f.target.kind === "next");
        const lag = waiting("not-visible");
        if (lag) lag.target = { kind: "written", id: row.id };
        const rates = previous && waiting("stale-rates");
        if (rates) rates.target = { kind: "written", id: row.id, previous };
    }
    /** Drop the queued faults that match, or all of them, and return how many were dropped. */
    function clear(match = () => true) {
        let dropped = 0;
        for (let index = queue.length - 1; index >= 0; index--) {
            if (!match({ ...queue[index] })) continue;
            queue.splice(index, 1);
            dropped++;
        }
        return dropped;
    }
    return { inject, clear, take, expired, stored, get rateWrites() { return rateWrites; } };
}

const rateFields = ["hourlyRate", "costRate"];
const memberRates = new Map([["projects.updateUserHourlyRate", "hourlyRate"], ["projects.updateUserCostRate", "costRate"]]);

function ratesOf(record) {
    return { hourlyRate: record.hourlyRate, costRate: record.costRate };
}

export function staleRates(project, previous) {
    const rates = new Map(previous.memberships?.map(member => [member.userId, ratesOf(member)]));
    return { ...project, ...ratesOf(previous),
        memberships: project.memberships?.map(member => ({ ...member, ...rates.get(member.userId) })) };
}

function validRate(rate) {
    return Number.isSafeInteger(rate?.amount) && rate.amount >= 0 &&
        Object.keys(rate).every(key => key === "amount" || key === "since") &&
        (rate.since === undefined || (typeof rate.since === "string" && Number.isFinite(Date.parse(rate.since))));
}

/** Prepare a synthetic owner rate edit. The replica publishes it with the other project writes. */
export function prepareRate({ action, params }, { body, query }, { role, state, view, workspace }) {
    const field = memberRates.get(action);
    if (role !== "owner" || !body || Object.keys(query).length ||
        (!field && (action !== "projects.update" || !rateFields.some(key => Object.hasOwn(body, key))))) return;
    const project = state.projects.find(row => row.id === params.projectId);
    if (project?.archived !== false) return;
    const updated = { ...project };
    const currency = workspace.currencies?.find(row => row.isDefault)?.code ?? "";
    const rate = ({ amount }) => ({ amount, currency });
    if (field) {
        const member = project.memberships?.find(row => row.userId === params.userId && row.membershipStatus === "ACTIVE");
        if (!member || !validRate(body)) return;
        updated.memberships = project.memberships.map(row => row === member ? { ...row, [field]: rate(body) } : row);
    } else {
        // An update without isPublic or billable sets them to false (developer walk, row 1747).
        Object.assign(updated, { public: body.isPublic ?? false, billable: body.billable ?? false });
        for (const [key, value] of Object.entries(body)) {
            if (rateFields.includes(key)) {
                if (!validRate(value)) return;
                updated[key] = rate(value);
            } else if (!["name", "isPublic", "billable", "archived"].includes(key) ||
                value !== project[key === "isPublic" ? "public" : key]) return;
        }
    }
    return {
        previous: project,
        commit() {
            view.write("projects", project.id, updated);
            return updated;
        },
    };
}
