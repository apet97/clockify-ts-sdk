// The operator selects the workspace switch in the UI. This probe only edits and
// deletes its own four projectless, completed entries and never changes a rate.
import { pathToFileURL } from "node:url";
import { setTimeout as wait } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";

import { clockifyErrorDetail } from "@apet97/clockify115-sdk/errors";
import { operations } from "@apet97/clockify115-sdk/operations";

import { confirmSettings, failRun, roleNames, runElevation } from "./elevation.mjs";

const id = (value) => typeof value === "string" && /^[a-f0-9]{24}$/.test(value);
const assigned = { owner: "WORKSPACE_OWN", team_manager: "TEAM_MANAGER", project_manager: "PROJECT_MANAGER" };
const interval = { start: "2026-11-17T10:00:00Z", end: "2026-11-17T10:01:00Z" };
// Match the canonical timestamps written by work.log for the billable case.
const logInterval = { start: new Date(interval.start).toISOString(), end: new Date(interval.end).toISOString() };
const action = "timeEntries.update";
const allowed = new Set(["workspaces.get", "users.list", "webhooks.list", "customFields.listForWorkspace",
    "timeEntries.listForUser", "timeEntries.create", "timeEntries.get", action, "timeEntries.delete"]);

// One generated operation, one exact URL, body and actor. No replay of ambiguous writes.
export function createBillableProbe({ adminsOnly, managersEnabled = false, verify = false, initial = false }) {
    if (typeof adminsOnly !== "boolean" || typeof managersEnabled !== "boolean" ||
        typeof initial !== "boolean" || (initial && adminsOnly) ||
        (managersEnabled && !adminsOnly) || typeof verify !== "boolean") throw new Error("invalid_billable_options");
    let pending, started = false;
    function beforeRequest({ role, op, url, dataSent }) {
        if (!started && role === "owner" && op.name === "workspaces.get" && op.method === "GET" &&
            !url.search && dataSent === undefined) return;
        const expected = pending;
        pending = undefined;
        url.searchParams.sort();
        if (!expected || expected.name !== op.name || expected.method !== op.method || expected.role !== role ||
            expected.url !== url.href || !isDeepStrictEqual(expected.body, dataSent)) throw new Error("unexpected_billable_request");
    }
    async function execute(ctx, { supplement = false, createOnly = false } = {}) {
        if (supplement && ctx.observations?.().feature !== "capabilities-validation") throw new Error("expected_held_out_capture");
        if (createOnly && (initial || verify || !["capabilities", "capabilities-validation"].includes(ctx.observations?.().feature))) {
            throw new Error("unexpected_billable_sweep");
        }
        if (started) throw new Error("billable_probe_reused");
        started = true;
        async function send(role, name, input = {}) {
            if (pending || !allowed.has(name) || !roleNames.includes(role) || (createOnly && name === action) ||
                (role !== "owner" && !["timeEntries.create", action].includes(name))) throw new Error("invalid_billable_scope");
            const op = operations().get(name);
            const fields = { ...input, workspaceId: ctx.workspaceId };
            const path = op.path.replace(/\{(\w+)\}/g, (_, key) => {
                const value = fields[key];
                if (!id(value)) throw new Error("invalid_billable_target");
                delete fields[key];
                return value;
            });
            const url = new URL(op.server + path);
            const query = op.method === "GET" || op.method === "DELETE";
            if (query) {
                for (const [key, field] of Object.entries(fields)) {
                    for (const value of [field].flat()) url.searchParams.append(key, String(value));
                }
                url.searchParams.sort();
            }
            pending = { role, name, method: op.method, url: url.href, body: query ? undefined : structuredClone(fields) };
            const [resource, method] = name.split(".");
            const before = ctx.calls();
            try {
                const result = await ctx.clients[role].workspace(ctx.workspaceId)[resource][method](input);
                if (pending || ctx.calls() !== before + 1 || ctx.last().role !== role || ctx.last().operationId !== op.operationId) {
                    throw new Error("unconfirmed_billable_request");
                }
                return result;
            } finally { pending = undefined; }
        }
        return await measure(ctx, send, adminsOnly, verify, managersEnabled, initial, supplement || createOnly, createOnly);
    }
    return { beforeRequest, execute };
}

function checkProfile(ctx, workspace, adminsOnly, supplement) {
    const settings = workspace.workspaceSettings;
    if (!id(ctx.workspaceId) || workspace.id !== ctx.workspaceId || workspace.featureSubscriptionType !== "TRIAL" ||
        !/^zz-sdk-test-\d{17}-$/.test(ctx.prefix) || settings?.onlyAdminsCanChangeBillableStatus !== adminsOnly ||
        ctx.project(settings)?.onlyAdminsCanChangeBillableStatus !== adminsOnly || settings.lockTimeEntries !== null ||
        settings.automaticLock !== null || (!supplement && settings.forceDescription !== false) ||
        ["forceProjects", "forceTasks", "forceTags"]
            .some((key) => settings[key] !== false)) throw new Error("unexpected_billable_profile");
}

function checkEntry(entry, target) {
    if (!id(entry?.id) || entry.id !== target.id || entry.workspaceId !== target.workspaceId || entry.userId !== target.userId ||
        !target.names.includes(entry.description) || typeof entry.billable !== "boolean" || entry.projectId || entry.taskId ||
        entry.tagIds?.length || entry.isLocked !== false || entry.approvalRequestId || entry.invoiced || entry.type !== "REGULAR" ||
        Date.parse(entry.timeInterval?.start) !== Date.parse(interval.start) ||
        Date.parse(entry.timeInterval?.end) !== Date.parse(interval.end)) throw new Error("unverified_billable_entry");
}

async function measure(ctx, send, adminsOnly, verify, managersEnabled, initial, supplement, createOnly) {
    const { workspaceId, workspace, prefix, clients, mark, last, calls } = ctx;
    checkProfile(ctx, workspace, adminsOnly, supplement);
    const owner = (name, input) => send("owner", name, input);
    mark("billable-listeners");
    const listeners = await owner("webhooks.list");
    if (listeners?.workspaceWebhookCount !== 0 || !Array.isArray(listeners.webhooks) || listeners.webhooks.length) {
        throw new Error("unexpected_billable_listener");
    }
    mark("billable-fields");
    const fields = await owner("customFields.listForWorkspace", { "entity-type": ["TIMEENTRY"], page: 1, "page-size": 200 });
    if (!Array.isArray(fields) || fields.length >= 200 || last().lastPage === false ||
        fields.some((field) => field.workspaceId !== workspaceId || field.required !== false)) throw new Error("unexpected_billable_fields");
    mark("billable-roster");
    const users = await owner("users.list", { "include-roles": true, "page-size": 200 });
    if (!Array.isArray(users) || last().lastPage !== true || users.some((user) => !id(user?.id)) ||
        new Set(users.map((user) => user.id)).size !== users.length) throw new Error("incomplete_billable_roster");
    const actors = new Set();
    const issued = new Set([workspaceId, ...users.map((user) => user.id)]);
    const observations = [];
    const label = prefix + "billable-";
    async function search(userId, description) {
        const entries = await owner("timeEntries.listForUser", { userId, description, "page-size": 2 });
        if (!Array.isArray(entries) || last().lastPage !== true || entries.length > 1) throw new Error("ambiguous_billable_entry");
        return entries;
    }
    // The roster can contain multiple members with the same role. Establish
    // authorship from the POST and never select a person by role alone.
    const active = users.filter((user) => user.status === "ACTIVE");
    if (active.length < roleNames.length || active.some((user) => !Array.isArray(user.roles))) {
        throw new Error("incomplete_billable_roster");
    }
    mark("billable-absence");
    for (const user of active) {
        if ((await search(user.id, label)).length) throw new Error("billable_fixture_present");
    }

    const controls = new Map();
    async function sample(role, billable = initial) {
        const name = label + role.replace("_", "-");
        const names = [name + "-start", name + "-control", name + "-change"];
        let target, absent = false;
        function claim(entry) {
            const ref = { workspaceId, id: entry?.id, userId: entry?.userId, names };
            checkEntry(entry, ref);
            if (issued.has(entry.id) || !active.some((user) => user.id === entry.userId) || entry.description !== names[0]) {
                throw new Error("unexpected_billable_fixture");
            }
            issued.add(entry.id);
            target = ref;
        }
        async function current() {
            mark("billable-readback");
            const entry = await owner("timeEntries.get", { timeEntryId: target.id });
            checkEntry(entry, target);
            return entry;
        }
        async function edit(before, changesBillable) {
            if (before.billable !== initial) throw new Error("unexpected_initial_billable");
            const billable = changesBillable ? !initial : initial;
            // The member switch alone set onlyAdminsCanChangeBillableStatus in
            // billable-member-off-20261213081113153. Bind the observed manager switch.
            const entity = { subject: "self", project: false, approved: false, locked: false, billable: initial, changesBillable,
                ...(adminsOnly && role.endsWith("_manager") && { managerBillableEdit: managersEnabled }) };
            const predicted = verify && clients[role].workspace(workspaceId).can(action, {
                role, entity, settings: workspace.workspaceSettings, plan: workspace.featureSubscriptionType,
            });
            const description = names[changesBillable ? 2 : 1];
            // Held-out comparisons exercise the complete replacement shape used
            // by ws.apply. Never clear a populated custom field on the fixture.
            if (verify && before.customFieldValues?.length) throw new Error("unexpected_billable_values");
            const input = { timeEntryId: target.id, ...interval, description, billable,
                ...(verify && { type: "REGULAR", customFields: [], ...(Array.isArray(before.tagIds) && { tagIds: [] }) }) };
            mark("billable-attempt", { entity });
            const start = calls();
            let result, failure, named;
            try {
                result = await send(role, action, input);
            } catch (error) {
                if (![400, 403, 404, 409, 422].includes(error?.statusCode)) throw error;
                failure = error.statusCode;
                named = /\bbillable\b/i.test(clockifyErrorDetail(error));
            }
            const row = last();
            if (calls() !== start + 1 || row.role !== role || row.operationId !== operations().get(action).operationId ||
                row.status !== (failure ?? 200)) throw new Error("billable_operation_mismatch");
            const saved = await current();
            let status = "unknown";
            if (failure) {
                if (saved.description !== before.description || saved.billable !== before.billable) {
                    throw new Error("billable_changed_on_refusal");
                }
                row.observed = named && failure === 400 && row.code === 501 ?
                    "billable-refused-unchanged" : "refused-unchanged";
                if (failure === 403) status = "restricted";
                // On a held-out run compare the exact refusal against a confirmed
                // preceding description-only edit. The training lane independently
                // requires successful peer and alternate-settings controls.
                const previous = observations.at(-1)?.row;
                if (verify && changesBillable && failure === 400 && row.code === 501 &&
                    previous?.role === role && previous.observed === "description-only-confirmed" &&
                    previous.request.path === row.request.path && saved.description === names[1]) status = "restricted";
            } else {
                checkEntry(result, target);
                if (saved.description !== result.description || saved.billable !== result.billable) {
                    throw new Error("billable_response_mismatch");
                }
                if (saved.description === description && saved.billable === billable) {
                    row.observed = changesBillable ? initial ? "true-to-false-confirmed" : "false-to-true-confirmed" :
                        "description-only-confirmed";
                    status = "supported";
                } else row.observed = "accepted-edit-unconfirmed";
            }
            observations.push({ row, predicted, status });
            return saved;
        }
        try {
            const entity = { subject: "self", project: false, approved: false, locked: false, mode: "manual", billable: true };
            const predicted = verify && initial && clients[role].workspace(workspaceId).can("timeEntries.create", {
                role, entity, settings: workspace.workspaceSettings, plan: workspace.featureSubscriptionType,
            });
            mark("billable-fixture", billable ? { entity } : {});
            const start = calls();
            let created;
            try {
                created = await send(role, "timeEntries.create", {
                    ...(createOnly || initial ? logInterval : interval), description: names[0], billable,
                });
            } catch (error) {
                const row = last();
                if (!createOnly || !billable || !controls.has(role) || ![400, 403, 404, 409, 422].includes(error?.statusCode) ||
                    calls() !== start + 1 || row.status !== error.statusCode || row.role !== role ||
                    row.operationId !== operations().get("timeEntries.create").operationId) throw error;
                // A failed reply is not sufficient. Check that this actor has
                // no matching record after the accepted control was removed.
                mark("billable-refusal-check");
                if ((await search(controls.get(role), names[0])).length) throw new Error("billable_refusal_created_entry");
                absent = true;
                const named = row.status === 400 && row.code === 501 && /\bbillable\b/i.test(clockifyErrorDetail(error));
                const restricted = row.status === 403 || named;
                row.observed = restricted ? "billable-create-refused" : "billable-create-unconfirmed";
                observations.push({ row, predicted, status: restricted ? "restricted" : "unknown" });
                return;
            }
            const row = last();
            claim(created);
            const user = active.find((item) => item.id === target.userId);
            const paired = createOnly && billable;
            if (row.status !== 201 || (!paired && created.billable !== billable) ||
                (paired ? controls.get(role) !== user.id : actors.has(user.id)) ||
                (role === "member" ? user.roles.length : !user.roles.some((item) => item.role === assigned[role]))) {
                throw new Error("unexpected_billable_actor");
            }
            actors.add(user.id);
            const original = await current();
            if (original.description !== names[0] || original.billable !== created.billable) throw new Error("changed_billable_fixture");
            if (createOnly && !billable) {
                controls.set(role, user.id);
                row.observed = "billable-control-confirmed";
                return;
            }
            if (billable) {
                if (!original.billable) {
                    row.observed = "billable-create-unconfirmed";
                    observations.push({ row, predicted, status: "unknown" });
                    return;
                }
                row.observed = "billable-create-confirmed";
                observations.push({ row, predicted, status: "supported" });
            }
            if (createOnly) return;
            const control = await edit(original, false);
            await edit(control, true);
        } finally {
            if (!target && !absent) {
                // A lost POST reply never authorizes a second POST. Recover only
                // a single exact fixture absent from every actor's baseline.
                mark("billable-recovery");
                const candidates = [];
                for (const user of active) {
                    const [item] = await search(user.id, names[0]);
                    if (item && item.userId !== user.id) throw new Error("ambiguous_billable_entry");
                    if (item) candidates.push(item);
                }
                if (candidates.length > 1) throw new Error("ambiguous_billable_entry");
                if (candidates.length) claim(candidates[0]);
            }
            if (target) {
                await current();
                mark("billable-cleanup");
                await owner("timeEntries.delete", { timeEntryId: target.id });
                if (last().status !== 204) throw new Error("billable_cleanup_failed");
                let [remaining] = await search(target.userId, name);
                for (const delay of [500, 1500, 3000]) {
                    if (!remaining) break;
                    // Only recheck the single confirmed identity after its 204.
                    checkEntry(remaining, target);
                    await wait(delay);
                    [remaining] = await search(target.userId, name);
                }
                if (remaining) throw new Error("billable_cleanup_failed");
            }
        }
    }
    for (const role of roleNames) {
        await sample(role);
        if (createOnly) await sample(role, true);
    }
    mark("billable-settings");
    const final = await owner("workspaces.get");
    checkProfile(ctx, final, adminsOnly, supplement);
    confirmSettings(ctx, final);
    if (observations.length !== roleNames.length * (createOnly ? 1 : initial ? 3 : 2)) {
        throw new Error("incomplete_billable_observations");
    }
    const counts = { supported: 0, restricted: 0, unknown: 0, mismatches: 0 };
    for (const { predicted, status } of observations) {
        counts[status]++;
        if (verify && predicted.status !== status) counts.mismatches++;
    }
    if (counts.mismatches) throw new Error("billable_predictions_changed");
    for (const { row, status } of observations) {
        if (status !== "unknown") row.case = verify ? "billable-verified" : "probe";
        // The sweep compares every prediction separately against the wire
        // controls. Never promote a successful but unconfirmed edit.
        else if (supplement) row.case = row.status >= 200 && row.status < 300 ? "core-unconfirmed" : "probe";
    }
    return counts;
}

// The workspace switch is about edits. Test the initial value independently
// with two otherwise identical, separately confirmed POSTs and no PUTs.
export async function probeBillableStart(ctx) {
    const settings = ctx.workspace.workspaceSettings;
    if (settings.timeTrackingMode !== "DEFAULT" || typeof settings.forceDescription !== "boolean" ||
        (settings.forceDescription && ctx.kiosk !== false)) throw new Error("unexpected_billable_profile");
    const guard = createBillableProbe({ adminsOnly: settings.onlyAdminsCanChangeBillableStatus });
    ctx.setGuard(guard.beforeRequest);
    try {
        return await guard.execute(ctx, { createOnly: true });
    } finally {
        ctx.setGuard(undefined);
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const [mode, flag, ...other] = process.argv.slice(2);
    if (!["--admins-only", "--managers", "--everyone", "--from-true"].includes(mode) ||
        (flag !== undefined && flag !== "--verify") || other.length) {
        failRun(new Error("invalid_billable_options"));
    } else {
        const verify = flag === "--verify";
        const { execute, beforeRequest } = createBillableProbe({
            adminsOnly: mode === "--admins-only" || mode === "--managers", managersEnabled: mode === "--managers",
            initial: mode === "--from-true", verify,
        });
        const label = "billable-" + mode.slice(2);
        await runElevation(verify ? "capabilities-validation" : "capabilities", label, async (ctx) => {
            console.info("Billable observations", await execute(ctx));
        }, { beforeRequest }).catch(failRun);
    }
}
