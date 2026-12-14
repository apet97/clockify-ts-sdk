import { isDeepStrictEqual } from "node:util";
import { matchRoute, predictClockifyRequest, emulatorEvidence, emulatorProfile } from "./emulator-admission.mjs";
import { changedEntries, rememberEntryReceipt } from "./emulator-entry-controls.mjs";
import { expenseForm } from "./emulator-expenses.mjs";
import { prepareRequest } from "./emulator-records.mjs";
import { rosterAssignment } from "./emulator-controls.mjs";
import { createClock, limiter, replica } from "./emulator-time.mjs";
import { webhookQueue } from "./emulator-webhooks.mjs";
import { lockProfile } from "./fixtures.mjs";
import { seedWorkspace } from "./scenarios.mjs";

export { emulatorEvidence, emulatorSettings, predictClockifyRequest, predictClockifyResponse } from "./emulator-admission.mjs";
export { parseReadAfterWrite } from "./emulator-timing.mjs";
export { parseTotalVisibility } from "./emulator-totals.mjs";

const origin = "https://api.clockify.me";
const marker = "X-Clockify-Emulator";
const notVisible = Symbol("not visible yet");

function json(status, data, headers, kind) {
    return new Response(data == null || status === 204 ? null : JSON.stringify(data), {
        status, headers: { ...headers, "Content-Type": "application/json", [marker]: kind },
    });
}

function unknown(reason) {
    return json(501, { code: "emulator_unknown", message: reason ?? "No measured response for this request." }, {}, "unknown");
}

function queryObject(params) {
    return Object.fromEntries([...new Set(params.keys())].map((key) => {
        const list = params.getAll(key);
        return [key, list.length === 1 ? list[0] : list];
    }));
}

// Both transports share this dispatch path. Never follow a URL or forward HTTP
// headers to another computer. The 1 MiB limit includes multipart framing.
function listener(dispatch) {
    return async (req, res) => {
        let response;
        try {
            const chunks = [];
            let size = 0;
            for await (const chunk of req) {
                size += chunk.length;
                if (size <= 1048576) chunks.push(chunk);
            }
            response = size > 1048576 ? unknown("Body too large.") :
                await dispatch(req.method, new URL(req.url, origin), Buffer.concat(chunks), req.headers["content-type"]);
        } catch {
            response = unknown("The request could not be processed.");
        }
        res.writeHead(response.status, Object.fromEntries(response.headers));
        res.end(Buffer.from(await response.arrayBuffer()));
    };
}

function dataTables(mock, seed, scenarios) {
    const { state, tasks, expenses, fixtures, workspaceId } = mock;
    state.tasks = tasks;
    state.memberProfiles = [];
    state.expenses = expenses;
    // A single optional custom field changes the evidence shape. Do not turn
    // the legacy placeholder into an implicit field in a clean workspace.
    if (!scenarios.includes("required-custom-fields")) {
        state.customFields = state.customFields.filter((f) => f.id !== fixtures.customField.id);
    }
    // The seeder anchors its original entries to 'now' and appends custom
    // rows separately. Apply the final workspace cutoff to both populations.
    const cutoff = Date.parse(mock.workspace.workspaceSettings.lockTimeEntries);
    for (const entry of state.entries) {
        if (Number.isFinite(cutoff) || scenarios.includes("locked")) {
            entry.isLocked = Date.parse(entry.timeInterval.start) < cutoff;
        }
        if ([fixtures.entries.own.id, fixtures.entries.other.id].includes(entry.id)) {
            entry.taskId = null;
            entry.projectId = null;
        }
    }
    if (scenarios.includes("approved")) {
        // capabilities-approved-entry exercised an unchanged replacement
        // of a different user's approved, billable entry on a project task.
        const target = state.entries.find((entry) => entry.id === fixtures.entries.other.id);
        target.projectId = fixtures.projects.public.id;
        target.taskId = fixtures.tasks.public.id;
        target.billable = true;
        const approval = state.approvals.find((row) => row.status?.state === "APPROVED");
        approval.owner.userId = target.userId;
        approval.owner.userName = state.users.find((user) => user.id === target.userId)?.name;
    }
    for (const [key, list] of Object.entries(seed)) {
        if (key === "templates" && Array.isArray(list) && list.length === 0) {
            state.templates = [];
            continue;
        }
        if (!["users", "approvals", "assignments", "expenses", "expenseCategories", "invoices", "webhooks", "groups", "sharedReports", "memberProfiles", "holidays", "policies"].includes(key) ||
            !Array.isArray(list)) {
            throw new TypeError("Unknown or invalid emulator seed " + key);
        }
        const ids = new Set();
        for (const row of structuredClone(list)) {
            if (typeof row.id !== "string" || !row.id || ids.has(row.id) ||
                (row.workspaceId !== undefined && row.workspaceId !== workspaceId)) {
                throw new TypeError("Invalid local " + key + " record.");
            }
            ids.add(row.id);
            const index = state[key].findIndex((item) => item.id === row.id);
            if (index < 0) state[key].push(row);
            else state[key][index] = row;
        }
    }
    return state;
}

function uniqueIds(state) {
    const taken = new Set(Object.values(state).filter(Array.isArray).flatMap((list) => list.map((r) => r.id)));
    let counter = 0;
    return () => {
        let id;
        do id = "e9" + (++counter).toString(16).padStart(22, "0");
        while (taken.has(id));
        taken.add(id);
        return id;
    };
}

/** Offline transport and optional loopback server backed by one isolated workspace. */
export function createClockifyEmulator(options = {}) {
    const { role = "owner", plan = "TRIAL", region = "global", tokenType = "apiKey",
        now = "2026-12-16T12:00:00Z", seed = {}, scenarios = [], lockSchedule, customFieldType } = options;
    if (!Array.isArray(scenarios) || scenarios.some((item) => !["locked", "approved", "archived", "required-custom-fields"].includes(item))) {
        throw new TypeError("Choose an emulator scenario or use seedWorkspace for historical fixtures.");
    }
    const { clients, tags, projects, tasks, entries, customFields, ...extra } = seed;
    const base = Object.fromEntries(Object.entries({ clients, tags, projects, tasks, entries, customFields })
        .filter(([, list]) => list !== undefined));
    const mock = seedWorkspace({
        role, now, workspaceId: options.workspaceId, userId: options.userId, seed: base,
        scenarios, lockSchedule, customFieldType,
    }, listener(dispatch));
    const { workspaceId, userId, workspace, requests } = mock;
    // The unscheduled mock has extra synthetic fields. Use the exact fixed
    // lock receipt instead, just as the named schedule fixtures do.
    const lock = scenarios.includes("locked") ? (lockSchedule ? workspace.workspaceSettings : lockProfile) : undefined;
    const { settings, recordedSettings } = emulatorProfile(options, lock);
    if (!settings || typeof settings !== "object" || Array.isArray(settings)) throw new TypeError("Expected workspace settings.");
    workspace.workspaceSettings = settings;
    workspace.featureSubscriptionType = plan;
    const state = dataTables(mock, extra, scenarios);
    // The generic seeder defaults an absent description to "". Preserve a
    // recorded null on an explicit input so an exact target check stays exact.
    const blank = new Set(entries?.filter(entry => entry.id && entry.description === null).map(entry => entry.id));
    for (const entry of state.entries) if (blank.has(entry.id)) entry.description = null;
    const entryReceipts = new Map();
    if (options.entryReceipt?.entry?.id) {
        entryReceipts.set(options.entryReceipt.entry.id, structuredClone(options.entryReceipt));
    }
    const nextId = uniqueIds(state);
    const clock = createClock(now);
    const budget = limiter(clock, plan, tokenType, options.rateLimit);
    const actors = options.readAfterWrite === "actor-upper-bound";
    const measured = actors || options.readAfterWrite === "upper-bound";
    const samples = measured ? emulatorEvidence().timing.flatMap((capture) => capture.samples).filter(sample =>
        sample.resource !== "timeEntries" || Boolean(sample.writer) === actors) : [];
    if (options.readAfterWrite !== undefined && (!measured || !samples.length ||
        (actors && !samples.some(sample => sample.writer)))) {
        throw new TypeError("Use upper-bound or actor-upper-bound with a testkit that includes the requested completed visibility measurement.");
    }
    const totals = options.totalVisibility === "upper-bound" ?
        emulatorEvidence().totals.flatMap(capture => capture.samples) : [];
    if (options.totalVisibility !== undefined && (!totals.length || options.visibilityDelayMs?.timeEntries !== undefined)) {
        throw new TypeError("Total visibility needs upper-bound, completed samples and no explicit timeEntries delay.");
    }
    const view = replica(clock, state, options.visibilityDelayMs, samples, totals);
    const hooks = webhookQueue({ clock, state, workspaceId, userId, nextId,
        onWebhook: options.onWebhook, webhookRetryMs: options.webhookRetryMs });
    const local = { state, view, workspace, workspaceId, userId, role, hooks, nextId, notVisible, recordedSettings };
    const scope = { kiosk: false, ...options.scope };
    const identity = { role, userId, workspaceId, plan, tokenType, region, settings, recordedSettings, scope };
    const assignment = id => rosterAssignment(state.users, id, workspaceId);
    const original = assignment(userId);
    if (original?.role !== role) throw new TypeError("The primary caller conflicts with the local roster.");
    const primary = { identity, local, budget, entryReceipts, roles: structuredClone(original.roles),
        receiptSettings: entryReceipts.size ? structuredClone(settings) : undefined };
    const users = new Map([[userId, primary]]);

    function valid(actor, current) {
        return current?.role === actor.identity.role && (actor === primary || current.named) &&
            isDeepStrictEqual(current.roles, actor.roles);
    }

    // The caller comes from the local roster, never request headers. Bind
    // the caller's settings separately and keep a single quota per user.
    function asUser(id, options) {
        const current = assignment(id);
        if (!current?.named || (current.role === "owner" && identity.role === "owner" && id !== identity.userId)) {
            throw new TypeError("Expected an active local user with one known workspace role.");
        }
        const { role } = current;
        if (!options?.settings || typeof options.settings !== "object" || Array.isArray(options.settings)) {
            throw new TypeError("Supply the workspace settings visible to the local user.");
        }
        // A caller's recording format belongs to that caller's settings.
        // Never opt a partial workspace into the primary user's compact replay.
        const { settings, recordedSettings } = emulatorProfile(options);
        const scope = { kiosk: false, ...options.scope };
        const previous = users.get(id);
        if (id === identity.userId) {
            if (!valid(primary, current) || recordedSettings !== identity.recordedSettings || !isDeepStrictEqual(settings, identity.settings) ||
                !isDeepStrictEqual(scope, identity.scope)) throw new TypeError("Conflicting primary caller.");
            return { role, userId: id, fetch: (input, init) => localFetch(input, init) };
        }
        if (previous && valid(previous, current) && previous.identity.recordedSettings === recordedSettings &&
            isDeepStrictEqual(previous.identity.settings, settings) &&
            isDeepStrictEqual(previous.identity.scope, scope)) {
            return { role, userId: id, fetch: (input, init) => localFetch(input, init, previous) };
        }
        const context = { ...identity, settings, recordedSettings, scope: structuredClone(scope), userId: id, role };
        const actor = {
            identity: context, roles: structuredClone(current.roles), entryReceipts: new Map(),
            budget: previous?.budget ?? limiter(clock, plan, tokenType, budget.policy),
            local: { ...local, userId: id, role, recordedSettings, workspace: { ...workspace, workspaceSettings: settings } },
        };
        users.set(id, actor);
        return { role, userId: id, fetch: (input, init) => localFetch(input, init, actor) };
    }

    async function dispatch(method, url, bytes, contentType, actor = primary, signal) {
        const request = { method, path: url.pathname, query: queryObject(url.searchParams) };
        const route = matchRoute(request);
        const self = route?.action === "users.getCurrentUser" && method === "GET" &&
            !bytes.length && !Object.keys(request.query).length;
        if (!route || (!self && route.params.workspaceId !== workspaceId)) return unknown("Unknown operation or workspace.");
        try {
            if (route.action === "expenses.create" || route.action === "expenses.update") {
                request.body = await expenseForm(bytes, contentType);
                if (!request.body) return unknown("Expected a measured multipart expense form.");
            } else if (bytes.length) {
                if (/^multipart\//i.test(contentType)) return unknown("Multipart input is unavailable here.");
                request.body = JSON.parse(new TextDecoder().decode(bytes));
            }
        } catch {
            return unknown("The request body could not be decoded.");
        }
        signal?.throwIfAborted();
        const { identity, local, budget, entryReceipts } = actor;
        const { role, userId, settings } = identity;
        if (users.get(userId) !== actor || !valid(actor, assignment(userId))) {
            return unknown("The local actor or role changed. Bind the caller again.");
        }
        const finish = (reply, evidence) => {
            if (requests.length >= 10000) requests.shift();
            requests.push({ method, role, userId, path: request.path, status: reply.status, action: route.action,
                at: clock.now(), kind: reply.headers.get(marker), ...(evidence?.source && { source: evidence.source }),
                ...(evidence?.entryReceiptSource && { entryReceiptSource: evidence.entryReceiptSource }) });
            return reply;
        };
        const quota = () => json(429, { code: 429, message: "Too many requests!" }, {}, "synthetic");
        if (self) {
            // A local identity lets clients bind a caller before their first
            // workspace read. It is not evidence of any workspace permission.
            const { id, name, email } = state.users.find(row => row.id === userId);
            return finish(budget.allow() ? json(200, { id, name, email }, {}, "synthetic") : quota());
        }
        const seed = { ...state };
        // A delayed delete can still be visible. Use the last readable entity
        // for access checks, or the current record for a not-yet-visible create.
        if (method === "GET") {
            for (const table of ["clients", "tags", "projects", "tasks", "entries"]) {
                const visible = view.read(table);
                if (visible === state[table]) continue;
                const ids = new Set(visible.map((r) => r.id));
                seed[table] = visible.concat(state[table].filter((r) => !ids.has(r.id)));
            }
        }
        if (actor.receiptSettings && !isDeepStrictEqual(actor.receiptSettings, settings)) {
            entryReceipts.clear();
            actor.receiptSettings = undefined;
        }
        const entryReceipt = entryReceipts.get(route.params.timeEntryId);
        const prediction = predictClockifyRequest(request, { ...identity, seed, entryReceipt, now: new Date(clock.now()).toISOString() });
        let result;
        const { http, status, reason, code } = prediction;
        // Unsupported projections abstain even when the quota is exhausted.
        // Only commit a prepared mutation after charging its modeled reply.
        const headers = {};
        const prepared = http !== null && status === "supported" ?
            prepareRequest(route, request, prediction, local, headers) : undefined;
        if (http === null) result = unknown(reason);
        else if (status !== "restricted" && prepared === undefined) {
            result = unknown("No modeled response body or state transition for this request.");
        }
        else if (!budget.allow()) result = quota();
        else if (status === "restricted") result = json(http, { code, message: reason }, {}, "observed");
        else {
            const response = typeof prepared === "function" ? prepared() : prepared;
            if (response === notVisible) result = json(400, { code: 501, message: "Record doesn't belong to Workspace" }, {}, "synthetic");
            else {
                result = json(http, response, headers, "observed");
                if (method !== "GET" && route.action.startsWith("timeEntries.")) {
                    // One caller's edit can invalidate someone else's confirmed target.
                    const touched = changedEntries(route.action, route.params, request, response);
                    for (const other of users.values()) {
                        for (const id of touched) if (id) other.entryReceipts.delete(id);
                    }
                }
                rememberEntryReceipt(entryReceipts, route.action, method, http, response, route.params);
                if (entryReceipts.size && !actor.receiptSettings) actor.receiptSettings = structuredClone(settings);
            }
        }
        return finish(result, prediction);
    }

    async function localFetch(input, init, actor = primary) {
        const request = new Request(typeof input === "string" ? new URL(input, origin) : input, init);
        request.signal.throwIfAborted();
        const bytes = Buffer.from(await request.arrayBuffer());
        request.signal.throwIfAborted();
        if (bytes.length > 1048576) return unknown("Body too large.");
        return dispatch(request.method, new URL(request.url), bytes, request.headers.get("content-type"), actor, request.signal);
    }

    return {
        ...mock, role, settings, ...(recordedSettings && { recordedSettings }), scope, events: hooks.events, rateLimit: budget.policy,
        now: clock.now, advance: clock.advance, fetch: (input, init) => localFetch(input, init), asUser,
    };
}
