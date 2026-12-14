// Normal mode edits only newly created self-assigned drafts. --publish is a
// separate control on an empty range, never the range containing those drafts.
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { operations } from "@apet97/clockify115-sdk/operations";

import { failRun, roleNames, runElevation } from "./elevation.mjs";
import { identify } from "./elevation-entities.mjs";

const valid = (id) => typeof id === "string" && /^[a-f0-9]{24}$/.test(id);
const draft = { start: "2099-06-15T00:00:00Z", end: "2099-06-17T00:00:00Z" };
const empty = { start: "2099-07-13T00:00:00Z", end: "2099-07-15T00:00:00Z" };
const one = { seriesUpdateOption: "THIS_ONE" };

// Consume exactly one grant at the transport boundary, including the unfiltered
// owner scans. Neither an omitted notifyUsers nor an SDK retry can pass.
export function createAssignmentProbe({ publish = false, verify = false } = {}) {
    let pending;
    function beforeRequest({ role, op, url, dataSent }) {
        const expected = pending;
        pending = undefined;
        if (!expected && !op.name.startsWith("scheduling.")) return;
        if (!expected || role !== expected.role || op.name !== expected.action ||
            url.href !== expected.url || !isDeepStrictEqual(dataSent, expected.body) ||
            (op.name === "scheduling.publish" && (!publish || dataSent?.notifyUsers !== false))) {
            throw new Error("unverified_assignment_request");
        }
    }
    async function dispatch({ clients, workspaceId }, role, method, request) {
        const action = "scheduling." + method;
        const op = operations().get(action);
        const { assignmentId, ...fields } = request;
        if (pending || !roleNames.includes(role) || !op || (op.path.includes("{assignmentId}") && !valid(assignmentId))) {
            throw new Error("invalid_assignment_target");
        }
        const url = new URL(op.server + op.path.replace("{workspaceId}", workspaceId).replace("{assignmentId}", assignmentId));
        const query = op.method === "GET" || op.method === "DELETE";
        if (query) for (const [key, value] of Object.entries(fields)) url.searchParams.set(key, String(value));
        pending = { role, action, url: url.href, body: query ? undefined : structuredClone(fields) };
        try {
            const data = await clients[role].workspace(workspaceId).scheduling[method](request);
            if (pending) throw new Error("missing_assignment_wire_check");
            return data;
        } finally {
            pending = undefined;
        }
    }
    return { beforeRequest, execute: (ctx, actors) => probe(ctx, dispatch, publish, verify, actors) };
}

function checkProject(record, { workspaceId, projectId, name, ownerId }, archived = false) {
    if (record?.id !== projectId || record.workspaceId !== workspaceId || record.name !== name ||
        record.archived !== archived || record.public !== true || !Array.isArray(record.memberships) ||
        record.memberships.some((m) => m.userId !== ownerId || m.membershipStatus !== "ACTIVE" ||
            (m.targetId && m.targetId !== projectId)) || record.userGroupIds?.length) {
        throw new Error("unexpected_assignment_project");
    }
}

// The list DTO need not repeat published/recurring. Confirm them on the draft
// itself and reject any conflicting state, extra task or changed owner on reads.
function checkAssignment(item, fixture, listed = false) {
    const start = Date.parse(item?.period?.start);
    const end = Date.parse(item?.period?.end);
    if (!valid(item?.id) || item.workspaceId !== fixture.workspaceId || item.projectId !== fixture.projectId ||
        item.userId !== fixture.userId || item.taskId || (item.note && item.note !== fixture.name) ||
        item.projectArchived === true || ((!listed || "published" in item) && item.published !== false) ||
        ((!listed || "recurring" in item) && item.recurring !== null && item.recurring?.repeat !== false) ||
        !(start >= Date.parse(draft.start) - 86400000 && start < end && end <= Date.parse(draft.end) + 172800000)) {
        throw new Error("unconfirmed_assignment_draft");
    }
}

async function probe(ctx, dispatch, publish, verify, batchActors) {
    const { clients, workspaceId, workspace, prefix, mark, last, calls } = ctx;
    const settings = workspace.workspaceSettings;
    const range = publish ? empty : draft;
    if (!valid(workspaceId) || workspace.id !== workspaceId || !/^zz-sdk-test-\d{17}-$/.test(prefix) ||
        Date.now() >= Date.parse(range.start)) throw new Error("assignment_baseline_required");
    // Standalone identity probes log completed entries. The settings batch
    // supplies verified actors and still requires an empty owner window below.
    if (!batchActors && (settings.schedulingEnabled !== true || settings.lockTimeEntries !== null ||
        settings.automaticLock !== null || ["forceProjects", "forceTasks", "forceTags", "forceDescription"]
            .some((key) => settings[key] !== false))) throw new Error("assignment_baseline_required");

    const owner = clients.owner.workspace(workspaceId);
    const counts = { supported: 0, restricted: 0, unknown: 0, mismatches: 0 };
    const issued = new Set([workspaceId]);
    // Pad both ends to include any boundary or timezone normalization. A short
    // page without a positive Last-Page header is insufficient for publishing.
    const scan = publish
        ? { start: "2099-07-10T00:00:00Z", end: "2099-07-19T00:00:00Z" }
        : { start: "2099-06-12T00:00:00Z", end: "2099-06-21T00:00:00Z" };
    async function checkWindow(fixture, ids = [], created) {
        // A successful creation can precede visibility to the owner. Retry
        // only a complete page missing exactly that one new draft. Never
        // accept an extra assignment or retry a pre-publication check.
        for (const delay of [0, 750, 2000]) {
            if (delay) await new Promise(resolve => setTimeout(resolve, delay));
            mark("assignment-window");
            const rows = await dispatch(ctx, "owner", "list", { ...scan, page: 1, "page-size": 50 });
            if (!Array.isArray(rows) || last().lastPage !== true ||
                new Set(rows.map((row) => row.id)).size !== rows.length || rows.some((row) => !ids.includes(row.id))) {
                throw new Error("assignment_window_unconfirmed");
            }
            for (const row of rows) checkAssignment(row, fixture, true);
            if (rows.length === ids.length) return;
            if (publish || !created || rows.length !== ids.length - 1 || rows.some(row => row.id === created)) break;
        }
        throw new Error("assignment_window_unconfirmed");
    }

    await checkWindow();
    const actors = batchActors ?? await identify(ctx, owner);
    let canSeed = false;
    for (const actor of actors.values()) issued.add(actor);

    for (const role of roleNames) {
        const observations = [];
        async function attempt(method, request, entity) {
            const action = "scheduling." + method;
            const expected = verify && clients[role].workspace(workspaceId).can(action, {
                role, plan: workspace.featureSubscriptionType, settings, entity,
            });
            const before = calls();
            mark("assignment-attempt", { entity });
            let data, error;
            try {
                data = await dispatch(ctx, role, method, request);
            } catch (cause) {
                if (![400, 403, 404, 409, 422].includes(cause?.statusCode)) throw cause;
                error = cause;
            }
            const row = last();
            if (calls() !== before + 1 || row.role !== role || row.operationId !== operations().get(action).operationId ||
                (error ? row.status !== error.statusCode : !(row.status >= 200 && row.status < 300))) {
                throw new Error("assignment_operation_mismatch");
            }
            observations.push({ row, expected });
            return { data, status: row.status, ok: !error };
        }

        if (publish) {
            await checkWindow();
            try {
                await attempt("publish", { ...empty, notifyUsers: false }, { empty: true, notifyUsers: false });
            } finally {
                await checkWindow();
            }
        } else {
            const name = prefix + "assignment-" + role.replace("_", "-");
            mark("assignment-project");
            const project = await owner.projects.create({ name, isPublic: true });
            const projectId = project?.id;
            if (last().status !== 201 || !valid(projectId) || issued.has(projectId) ||
                project.workspaceId !== workspaceId || project.name !== name) throw new Error("unverified_assignment_project");
            issued.add(projectId);
            const fixture = { workspaceId, projectId, name, ownerId: actors.get("owner"), userId: actors.get(role) };
            const ref = { projectId };
            checkProject(await owner.projects.get(ref), fixture);
            await checkWindow();

            const entity = { subject: "self", visibility: "public", archived: false,
                managed: role === "owner", published: false, recurring: false };
            const create = { ...draft, userId: fixture.userId, projectId, hoursPerDay: 1, note: name,
                recurringAssignment: { repeat: false, weeks: 1 } };
            const made = await attempt("createRecurring", create, entity);
            if (!made.ok) await checkWindow();
            // Only a definite refusal permits the owner to seed the actor's own draft.
            if (role === "owner") canSeed = made.ok;
            const seed = role !== "owner" && made.status === 403 && canSeed;
            if (made.ok || seed) {
                if (seed) mark("assignment-seed");
                const data = seed ? await dispatch(ctx, "owner", "createRecurring", create) : made.data;
                function created(records) {
                    if (!Array.isArray(records) || records.length !== 1) throw new Error("ambiguous_assignment_creation");
                    const item = records[0];
                    checkAssignment(item, fixture);
                    if (issued.has(item.id)) throw new Error("duplicate_assignment_id");
                    issued.add(item.id);
                    return item.id;
                }
                const assignmentId = created(data);
                const confirm = () => checkWindow(fixture, [assignmentId]);
                const remove = async (id) => {
                    mark("assignment-cleanup");
                    await dispatch(ctx, "owner", "deleteRecurring", { assignmentId: id, ...one });
                };
                await checkWindow(fixture, [assignmentId], assignmentId);
                const update = await attempt("updateRecurring", { assignmentId, ...draft, ...one, hoursPerDay: 2, note: name }, entity);
                if (update.ok) checkEdit(update.data);
                await confirm();
                const copy = await attempt("copy", { assignmentId, ...one, userId: fixture.userId }, entity);
                if (copy.ok) {
                    const copiedId = created(copy.data);
                    await checkWindow(fixture, [assignmentId, copiedId], copiedId);
                    await remove(copiedId);
                }
                await confirm();
                const period = await attempt("changeRecurringPeriod", { assignmentId, repeat: false, weeks: 1 }, entity);
                if (period.ok) checkEdit(period.data);
                await confirm();
                const deleted = await attempt("deleteRecurring", { assignmentId, ...one }, entity);
                if (!deleted.ok) {
                    await confirm();
                    await remove(assignmentId);
                }
                await checkWindow();

                function checkEdit(items) {
                    if (!Array.isArray(items) || items.length > 1) throw new Error("ambiguous_assignment_edit");
                    for (const item of items) {
                        checkAssignment(item, fixture);
                        if (item.id !== assignmentId) throw new Error("changed_assignment_id");
                    }
                }
            }
            mark("assignment-project-cleanup");
            checkProject(await owner.projects.get(ref), fixture);
            const closed = await owner.projects.update({ ...ref, name, isPublic: true, archived: true });
            if (closed?.id !== projectId || closed.workspaceId !== workspaceId || closed.archived !== true) {
                throw new Error("assignment_archive_unconfirmed");
            }
            checkProject(Array.isArray(closed.memberships) ? closed : await owner.projects.get(ref), fixture, true);
            await owner.projects.delete(ref);
        }
        // Do not publish partial rows as evidence if any isolation or cleanup check failed.
        for (const { row, expected } of observations) {
            row.case = "probe";
            const status = row.status === 403 ? "restricted" : row.status < 300 ? "supported" : "unknown";
            counts[status]++;
            if (verify && expected.status !== status) counts.mismatches++;
        }
    }
    if (counts.mismatches) throw new Error("assignment_predictions_changed");
    return counts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const flags = process.argv.slice(2);
    if (flags.some((flag) => !["--publish", "--verify"].includes(flag))) failRun(new Error("invalid_assignment_flag"));
    else {
        const publish = flags.includes("--publish"), verify = flags.includes("--verify");
        const { execute, beforeRequest } = createAssignmentProbe({ publish, verify });
        await runElevation(verify ? "capabilities-validation" : "capabilities", publish ? "assignments-publish" : "assignments",
            async (ctx) => { console.info("Assignment observations", await execute(ctx)); }, { beforeRequest }).catch(failRun);
    }
}
