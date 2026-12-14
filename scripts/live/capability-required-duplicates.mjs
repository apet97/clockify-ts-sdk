// Duplicate has no body. Reuse the exact same source under both settings,
// removing the baseline copy before the UI transition. The owner only cleans
// IDs returned by verified 201s from this run, never IDs discovered in a list.
import { isDeepStrictEqual as equal } from "node:util";
import { setTimeout as wait } from "node:timers/promises";

import { operations } from "@apet97/clockify115-sdk/operations";
import { entryLacks, refusedEntryFields, requiredEntryFields } from "@apet97/clockify115-sdk/timer";

import { verifiedActors } from "./capability-domains.mjs";
import { referenceSection } from "./capability-reference.mjs";
import { checkedHookInventory } from "./elevation-hook-inventory.mjs";
import { confirmSettings, roleNames } from "./elevation.mjs";

const id = (v) => typeof v === "string" && /^[a-f0-9]{24}$/.test(v);
const switches = ["forceProjects", "forceTasks", "forceTags", "forceDescription"];
const legacy = { subject: "self", approved: false, locked: false, project: false };
const interval = { start: "2026-11-17T10:00:00Z", end: "2026-11-17T10:01:00Z" };
const linked = { start: "2026-12-01T10:00:00Z", end: "2026-12-01T10:01:00Z" };
const getWorkspace = operations().get("workspaces.get").operationId;

// The pinned sweep handles credentials, scope and pacing. Bind one exact
// serialized SDK request to each receipt or controlled actor in the panel.
async function dispatch(ctx, role, action, input, marker, entity) {
    const op = operations().get(action);
    const fields = { ...input, workspaceId: ctx.workspaceId };
    const route = op.path.replace(/\{(\w+)\}/g, (_, key) => {
        const value = fields[key];
        if (!id(value)) throw new Error("invalid_duplicate_target");
        delete fields[key];
        return value;
    });
    const url = new URL(op.server + route);
    if (op.method === "GET") {
        for (const [key, value] of Object.entries(fields)) url.searchParams.set(key, String(value));
        url.searchParams.sort();
    }
    const body = op.media === "application/json" ? fields : undefined;
    const before = ctx.calls();
    let pending = true;
    ctx.mark(marker, entity && { entity });
    ctx.setGuard((wire) => {
        wire.url.searchParams.sort();
        if (!pending || wire.role !== role || wire.op.name !== action || wire.op.method !== op.method ||
            wire.url.href !== url.href || !equal(wire.dataSent, body)) throw new Error("unexpected_duplicate_request");
        pending = false;
    });
    try {
        const [resource, method] = action.split(".");
        let data, failure;
        try {
            data = await ctx.clients[role].workspace(ctx.workspaceId)[resource][method](input);
        } catch (error) {
            if (action !== "timeEntries.duplicate" || ![400, 403].includes(error?.statusCode)) throw error;
            failure = error;
        }
        const row = ctx.last();
        if (pending || ctx.calls() !== before + 1 || row.operationId !== op.operationId || row.role !== role ||
            row.plan !== "TRIAL" || (failure ? row.status !== failure.statusCode : !(row.status >= 200 && row.status < 300))) {
            throw new Error("unconfirmed_duplicate_dispatch");
        }
        return entity ? { data, row, failure } : data;
    } finally {
        ctx.setGuard(undefined);
    }
}

export async function probeRequiredDuplicates(ctx, key, change) {
    if (!switches.includes(key) || typeof change !== "function") throw new Error("unexpected_duplicate_profile");
    return runPanel(ctx, key, change);
}

// Exercise the additional source shapes without changing any settings. The
// projectless, fully linked and approved cases have their own independent probes.
export async function validateDuplicates(ctx) {
    if (referenceSection(ctx) !== "duplicates" && ctx.observations().feature !== "capabilities-validation") {
        throw new Error("expected_held_out_capture");
    }
    const settings = ctx.workspace.workspaceSettings;
    if (switches.some((key) => settings[key]) || settings.lockTimeEntries || settings.automaticLock) return;
    await runPanel(ctx, "forceDescription");
    await runPanel(ctx, "forceTasks");
}

async function runPanel(ctx, key, change) {
    const { workspaceId, workspace, prefix, last } = ctx;
    const actors = verifiedActors(ctx);
    const pause = ctx.pause ?? wait;
    const settings = workspace.workspaceSettings;
    const tasks = key === "forceTasks", description = key === "forceDescription";
    if (ctx.kiosk !== false ||
        workspace.featureSubscriptionType !== "TRIAL" || settings.timeTrackingMode !== "DEFAULT" ||
        settings.lockTimeEntries !== null || settings.automaticLock !== null ||
        switches.some((k) => settings[k] !== (Boolean(change) && tasks && k === "forceProjects"))) {
        throw new Error("unexpected_duplicate_profile");
    }

    const owner = (name, input, marker) => dispatch(ctx, "owner", name, input, marker);
    confirmSettings(ctx, await owner("workspaces.get", {}, "duplicate-settings"));
    const baseline = ctx.observations().settings[last().settings];
    if (!baseline || switches.some((k) => baseline[k] !== settings[k])) throw new Error("unknown_duplicate_profile");
    let profile = last().settings, restored = true;
    const fixtures = [], probes = [];
    const issued = new Set([workspaceId, ...ctx.users.map((user) => user.id)]);
    const name = prefix + (change ? "duplicate-project" : "duplicate-" + key.toLowerCase());
    let projectId;

    async function transition(value) {
        const before = ctx.calls();
        await change(key, value);
        const row = last();
        if (ctx.calls() <= before || row.role !== "owner" || row.operationId !== getWorkspace ||
            row.status !== 200 || row.plan !== "TRIAL" ||
            !equal(ctx.observations().settings[row.settings], { ...baseline, [key]: value })) {
            throw new Error("unconfirmed_duplicate_settings");
        }
        profile = row.settings;
        restored = !value;
    }

    async function noHooks() {
        const data = await owner("webhooks.list", {}, "duplicate-hook-inventory");
        last().response = null;
        if (checkedHookInventory(data, workspaceId).length) throw new Error("nonempty_hook_inventory");
    }

    function claim(record) {
        if (last().status !== 201 || !id(record?.id) || issued.has(record.id) ||
            record.workspaceId !== workspaceId) throw new Error("invalid_duplicate_receipt");
        issued.add(record.id);
        return record.id;
    }

    async function readProject(archived, marker) {
        const p = await owner("projects.get", { projectId }, marker);
        if (p?.id !== projectId || p.workspaceId !== workspaceId || p.name !== name || p.archived !== archived ||
            p.public !== true || p.billable !== false || p.clientId || p.template || p.tasks?.length || p.userGroupIds?.length ||
            !Array.isArray(p.memberships) || p.memberships.some((m) =>
                m.userId !== actors.get("owner") || m.membershipStatus !== "ACTIVE" || (m.targetId && m.targetId !== projectId))) {
            throw new Error("changed_duplicate_project");
        }
        return p.duration;
    }

    async function checkProject(archived = false) {
        if (await readProject(archived, "duplicate-project-check") !== "PT0S") throw new Error("changed_duplicate_project");
    }

    // When the project aggregate is stale, require a complete, independently
    // totaled report and reconcile every ID with the owner lists. A successful
    // POST or an empty query by itself cannot confirm the expected count.
    async function confirmReport(linkedFixtures, count) {
        const expected = new Map();
        for (const target of linkedFixtures) {
            await inventory(target);
            for (const entryId of target.pending) expected.set(entryId, target);
        }
        if (!count || count !== expected.size || count >= 50) throw new Error("ambiguous_duplicate_sources");
        const report = await owner("reports.detailed", {
            dateRangeStart: "2026-12-01T00:00:00Z", dateRangeEnd: "2026-12-01T23:59:59.999Z",
            timeZone: "UTC", exportType: "JSON", rounding: false, amountShown: "HIDE_AMOUNT",
            projects: { ids: [projectId], contains: "CONTAINS" }, detailedFilter: { page: 1, pageSize: 50 },
        }, "duplicate-report-check");
        const entries = report?.timeentries ?? report?.timeEntries;
        const totals = report?.totals;
        if (last().status !== 200 || last().lastPage === false || !Array.isArray(entries) ||
            entries.length !== count || !Array.isArray(totals) || totals.length !== 1 ||
            totals[0]?.entriesCount !== count || totals[0].totalTime !== count * 60 ||
            totals[0].totalBillableTime !== 0) throw new Error("unconfirmed_duplicate_report");
        for (const entry of entries) {
            const target = expected.get(entry?._id);
            if (!target || entry.projectId !== projectId || entry.userId !== target.userId ||
                entry.type !== "REGULAR" || entry.isLocked !== false || entry.billable !== false ||
                entry.approvalRequestId || entry.taskId || entry.tags?.length ||
                (entry.description ?? "") !== (target.body.description ?? "") ||
                Date.parse(entry.timeInterval?.start) !== Date.parse(target.body.start) ||
                Date.parse(entry.timeInterval?.end) !== Date.parse(target.body.end) ||
                entry.timeInterval.duration !== 60) throw new Error("changed_duplicate_report");
            expected.delete(entry._id);
        }
        if (expected.size) throw new Error("incomplete_duplicate_report");
    }

    // A list can already reflect a deletion while the project still includes
    // the deleted minute. During validation, finish each linked write before
    // making another one. All sources and copies last exactly one minute.
    // Only repeat reads, and never interpret a duration as permission evidence.
    async function awaitTotal(fixture) {
        if (change || !fixture.body.projectId) return;
        const count = fixtures.reduce((n, f) => n + (f.body.projectId === projectId ? f.pending.size : 0), 0);
        const expected = count ? "PT" + count + "M" : "PT0S";
        // In C even the fifth read was a minute behind the final deletion.
        // The later inventory saw PT0S. On D even a single billed hour
        // could stay invisible for more than 30 seconds. Only repeat GETs.
        // A new project's first minute was still absent after 150 seconds.
        for (const delay of [0, 1000, 2000, 4000, 8000, 15000, 15000, 30000, 30000, 45000, 60000, 90000]) {
            if (delay) await pause(delay);
            const duration = await readProject(false, "duplicate-total");
            if (duration === expected) return;
            // The owner could list the first saved minute while ten project
            // GETs over 150 seconds still showed zero. Check the actual
            // entries and total twice. Never bypass the final zero checks.
            if (count > 0 && delay >= 4000 && /^PT(?:0S|[1-8]M)$/.test(duration)) {
                const linkedFixtures = fixtures.filter(f => f.body.projectId === projectId);
                await confirmReport(linkedFixtures, count);
                await pause(1500);
                await confirmReport(linkedFixtures, count);
                return;
            }
        }
        throw new Error("unconfirmed_duplicate_total");
    }

    async function noProjects() {
        for (const archived of [false, true]) {
            const list = await owner("projects.list", { name, archived, "page-size": 5 }, "duplicate-project-inventory");
            last().response = null;
            if (!Array.isArray(list) || last().lastPage !== true || list.length) throw new Error("unexpected_duplicate_projects");
            last().response = [];
        }
    }

    function checkEntry(fixture, entry, entryId) {
        const { userId, body } = fixture;
        if (!id(entryId) || entry?.id !== entryId || entry.workspaceId !== workspaceId || entry.userId !== userId ||
            (entry.description ?? "") !== (body.description ?? "") || (entry.projectId ?? undefined) !== body.projectId ||
            entry.taskId || entry.tagIds?.length || entry.customFieldValues?.length || entry.billable !== false ||
            entry.type !== "REGULAR" || entry.isLocked !== false || entry.approvalRequestId || entry.invoiced ||
            Date.parse(entry.timeInterval?.start) !== Date.parse(body.start) ||
            Date.parse(entry.timeInterval?.end) !== Date.parse(body.end)) throw new Error("changed_duplicate_entry");
    }

    // A complete owner read checks both the source and any new copy, including
    // absence of an extra row on refusals. Blank descriptions are isolated by
    // a new project with one source per user.
    async function inventory(fixture, { created, removed = [] } = {}) {
        const { userId, body, pending } = fixture;
        const filter = body.projectId ? { project: body.projectId } : { description: body.description };
        // A list can lag the returned copy or an acknowledged deletion.
        // Every other ID must already be present, unchanged and unique.
        for (const delay of [0, 500, 1500, 3000]) {
            if (delay) await wait(delay);
            const list = await owner("timeEntries.listForUser", { userId, ...filter, "page-size": 5 }, "duplicate-inventory");
            last().response = null;
            if (!Array.isArray(list) || last().lastPage !== true) break;
            const seen = new Set(list.map(item => item?.id));
            if (seen.size !== list.length || list.some(item => !pending.has(item?.id) && !removed.includes(item?.id))) break;
            for (const item of list) checkEntry(fixture, item, item.id);
            if ([...pending].some(key => !seen.has(key) && key !== created)) break;
            last().response = ctx.project(list);
            if (list.length === pending.size && [...pending].every(key => seen.has(key))) return;
        }
        throw new Error("unexpected_duplicate_inventory");
    }

    async function remove(fixture, timeEntryId) {
        if (!fixture.pending.has(timeEntryId)) throw new Error("unknown_duplicate_receipt");
        await owner("timeEntries.delete", { timeEntryId }, "duplicate-cleanup");
        if (last().status !== 204) throw new Error("unknown_duplicate_cleanup");
        fixture.pending.delete(timeEntryId);
    }

    function record(fixture, data) {
        const rows = Array.isArray(data) ? data : [data];
        if (rows.length !== 1) throw new Error("unexpected_duplicate_count");
        const entryId = claim(rows[0]);
        checkEntry(fixture, rows[0], entryId);
        fixture.pending.add(entryId);
        return entryId;
    }

    async function seed(role, project) {
        const label = prefix + "duplicate-" + role.replace("_", "-");
        const body = project ? { ...linked, projectId, ...(!description && { description: label + "-linked" }) }
            : { ...interval, description: label };
        const entity = project ? { ...legacy, project: true, archived: false, visibility: "public",
            task: false, tag: false, description: !description } : { ...legacy };
        const fixture = { role, userId: actors.get(role), body, entity, pending: new Set() };
        await inventory(fixture);
        fixtures.push(fixture);
        const source = await dispatch(ctx, role, "timeEntries.create", body, "duplicate-source");
        fixture.timeEntryId = record(fixture, source);
        if (!change && project) await inventory(fixture, { created: fixture.timeEntryId });
        await awaitTotal(fixture);
    }

    async function measure(fixture, active) {
        const { timeEntryId, userId, role, entity, body } = fixture;
        const source = await owner("timeEntries.get", { timeEntryId }, "duplicate-source-check");
        checkEntry(fixture, source, timeEntryId);
        const { row, data, failure } = await dispatch(ctx, role, "timeEntries.duplicate", { timeEntryId, userId },
            "duplicate-attempt", entity);
        // Keep a verified creation receipt for cleanup even if projection
        // changes and the two recorded requests cannot be compared.
        const copy = failure ? undefined : record(fixture, data);
        const path = "/workspaces/" + ctx.project(workspaceId) + "/user/" + ctx.project(userId) +
            "/time-entries/" + ctx.project(timeEntryId) + "/duplicate";
        if (row.settings !== profile || !equal(row.request, { path, query: {} }) ||
            (active && !equal(row.request, fixture.control))) throw new Error("unmatched_duplicate_request");

        if (failure) {
            if (!active) throw new Error("missing_duplicate_control");
            const [field, ...rest] = refusedEntryFields(failure);
            const required = requiredEntryFields({ ...baseline, [key]: true });
            if (row.code === 501 && field && !rest.length && entryLacks(required, body).includes(field)) {
                row.observed = field === "project" ? "required-field" : "required-" + field;
            }
        }
        await inventory(fixture, { created: copy });
        if (copy) await awaitTotal(fixture);
        if (!active) {
            fixture.control = row.request;
            await remove(fixture, copy);
            await inventory(fixture, { removed: [copy] });
            await awaitTotal(fixture);
        }
        probes.push(row);
    }

    async function cleanup() {
        await noHooks();
        let unsafe = false;
        for (const fixture of fixtures) {
            // Never adopt an unexpected listing result. A missing or changed
            // target cannot authorize disposal, even after the UI is restored.
            // Independent receipts can still be checked and cleaned.
            const removed = [...fixture.pending];
            for (const timeEntryId of fixture.pending) {
                try {
                    const current = await owner("timeEntries.get", { timeEntryId }, "duplicate-cleanup-check");
                    checkEntry(fixture, current, timeEntryId);
                } catch (error) {
                    if (error.statusCode !== 404 && error.message !== "changed_duplicate_entry") throw error;
                    unsafe = true;
                    continue;
                }
                await remove(fixture, timeEntryId);
                try {
                    await awaitTotal(fixture);
                } catch (error) {
                    // A stale counter must not strand the other originals.
                    // Recheck each known ID independently and still require
                    // a confirmed zero before archiving the project below.
                    if (error.message !== "unconfirmed_duplicate_total") throw error;
                }
            }
            if (fixture.pending.size) continue;
            try {
                await inventory(fixture, { removed });
            } catch (error) {
                if (error.message !== "unexpected_duplicate_inventory") throw error;
                unsafe = true;
            }
        }
        if (unsafe) throw new Error("unconfirmed_duplicate_cleanup");
        if (projectId) {
            await checkProject();
            await owner("projects.update", { projectId, name, isPublic: true, archived: true }, "duplicate-project-archive");
            await checkProject(true);
            await owner("projects.delete", { projectId }, "duplicate-project-cleanup");
            await noProjects();
        }
    }

    await noHooks();
    try {
        if (tasks || description) {
            await noProjects();
            const project = await owner("projects.create", { name, isPublic: true, billable: false }, "duplicate-project");
            if (project?.name !== name) throw new Error("invalid_duplicate_project");
            projectId = claim(project);
            await checkProject();
            if (!change) {
                // Confirm a stable empty project before the first minute.
                await pause(15000);
                await checkProject();
            }
        }
        for (const role of roleNames) {
            if (!tasks) await seed(role, false);
            if (projectId) await seed(role, true);
        }
        for (const fixture of fixtures) await measure(fixture, false);
        if (change) {
            try {
                restored = false;
                await transition(true);
                await noHooks();
                for (const fixture of fixtures) await measure(fixture, true);
            } finally {
                await transition(false);
            }
        }
    } finally {
        if (restored && (fixtures.length || projectId)) await cleanup();
    }
    // Nothing partial or unverified can become permission evidence.
    for (const row of probes) row.case = "probe";
    const supported = probes.filter((row) => row.status === 201).length;
    const restricted = probes.filter((row) => row.status === 403 || row.observed).length;
    return { probes: probes.length, supported, restricted, unconfirmed: probes.length - supported - restricted };
}
