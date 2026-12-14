import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";
import { isExactWeeklyRange } from "@apet97/clockify115-sdk/dates";
import { operations } from "@apet97/clockify115-sdk/operations";

import { compileCapabilities } from "../generate-capabilities.mjs";
import { requiredControl } from "../lib/required-control.mjs";
import { probeCore } from "./capability-core.mjs";
import { measureOnChange, moduleOptions } from "./capability-disabled.mjs";
import { probeRequiredDuplicates } from "./capability-required-duplicates.mjs";
import { createProbe, measureHoldoutPart } from "./capability-sweep.mjs";
import { probeTimerMode, probeTimerStarts } from "./capability-timer-mode.mjs";
import { isMeasurement, measurementContext, validateSweep } from "./capability-validation.mjs";
import { elevationRoute, projectEvidence, roleNames } from "./elevation.mjs";
import { scopedRequestBody, workspaceOnlyFetch } from "./orchestrator.mjs";

// Real SDK serializers, wire guards and cassette projection. This transport
// never connects to Clockify and its responses never enter the ledger.
function sandbox(mode, switchKey, testClock) {
    let seq = 10, marker, guard;
    let pendingRead = mode === "delayed-pair";
    let pendingTimer = mode === "delayed-timer";
    let stalePair;
    const id = () => (++seq).toString(16).padStart(24, "f");
    const workspaceId = id();
    const ids = Object.fromEntries(roleNames.map((role) => [role, id()]));
    const users = roleNames.map((role) => ({ id: ids[role], name: role, status: "ACTIVE", roles: role === "member" ? [] :
        [{ role: role === "owner" ? "WORKSPACE_OWN" : role.toUpperCase() }] }));
    if (mode === "actor") users.at(-1).roles = [{ role: "WORKSPACE_OWN" }];
    let workspaceSettings = { forceDescription: mode === "description", forceProjects: mode === "project" || mode === "task",
        forceTags: mode === "tag" || mode === "conflict", forceTasks: mode === "task",
        onlyAdminsCreateProject: mode !== "member-creation",
        onlyAdminsSeeAllTimeEntries: true, lockTimeEntries: "2026-12-02T09:00:00Z",
        timeTrackingMode: mode === "stopwatch" ? "STOPWATCH_ONLY" : "DEFAULT" };
    if (switchKey) Object.assign(workspaceSettings, {
        forceDescription: false, forceProjects: switchKey === "forceTasks", forceTasks: false, forceTags: false,
        lockTimeEntries: null, automaticLock: null, kioskEnabled: false,
        onlyAdminsCreateProject: false, onlyAdminsSeeAllTimeEntries: false,
    });
    const timerMode = switchKey === "timeTrackingMode";
    const recordedAt = "2026-12-14T10:00:00Z";
    let now = Date.parse(recordedAt);
    if (timerMode) {
        const file = "../../spec/evidence/cassettes/elevation/capabilities-sweep-reference-start-20261214001644316.json";
        workspaceSettings = JSON.parse(readFileSync(new URL(file, import.meta.url))).rows[0].response.workspaceSettings;
        testClock.mock.method(Date, "now", () => now);
    }
    const profiles = { baseline: workspaceSettings, enabled: { ...workspaceSettings,
        ...(switchKey && { [switchKey]: timerMode ? "STOPWATCH_ONLY" : true }) } };
    let stage = "baseline";
    const prompts = [];
    const acknowledge = (message) => {
        const enabled = stage === "baseline";
        assert.equal(message, switchKey + "=" + (timerMode ? (enabled ? "STOPWATCH_ONLY" : "DEFAULT") : enabled));
        prompts.push(message);
        stage = enabled ? "enabled" : "baseline";
        if (mode === "clock-drift") profiles.enabled.forceProjects = true;
        return message;
    };
    const workspace = { id: workspaceId, workspaceSettings, featureSubscriptionType: "TRIAL" };
    const projection = projectEvidence(workspaceId, { reports: true });
    const all = new Map();
    const rows = [];
    let delayedTemplate, staleTemplateReads = 0;
    const foreign = id();
    function send(role) {
        return workspaceOnlyFetch(workspaceId, async (request) => {
            const { op, url, path } = elevationRoute(request, projection.path);
            const body = await scopedRequestBody(request, workspaceId);
            const wire = { role, op, url: new URL(url), dataSent: structuredClone(body) };
            if (mode === "bulk" && op.name === "timeEntries.deleteMany") wire.url.search = "";
            if (mode === "members" && op.name === "projects.setMembers") wire.dataSent.userIds.push(ids.owner);
            guard?.(wire);
            const required = !switchKey || stage === "enabled" ?
                { project: "projectId", tag: "tagIds", task: "taskId", description: "description" }[mode] : undefined;
            const row = { ...marker, role, action: op.name, operationId: op.operationId, method: op.method,
                settings: stage, plan: "TRIAL", tokenType: "apiKey", region: "global", path: op.path, lastPage: true,
                request: { path, ...(body !== undefined && { body: projection.clean(body) }), query: projection.query(url.searchParams) } };
            rows.push(row);
            const reply = (value, status = 200) => {
                row.status = status;
                if (status >= 400) row.code = value.code;
                row.response = status >= 400 ? { code: row.code } : projection.clean(value);
                // The sweep recorder retains the expanded workspace projection.
                if (switchKey && op.name === "workspaces.get") {
                    row.response.workspaceSettings = ctx.project(value.workspaceSettings);
                }
                return status === 204 ? new Response(null, { status }) : Response.json(value, { status });
            };
            const parts = url.pathname.split("/");
            const [resource, method] = op.name.split(".");
            const list = [...all.values()].filter((v) => v.resource === resource);
            const target = all.get(parts.at(-1));
            const project = all.get(parts[6]);
            const add = (state) => {
                const value = { ...state, workspaceId, id: id(), resource };
                all.set(value.id, value);
                return value;
            };
            const refuse = () => reply({ code: 101 }, 403);
            if (resource === "webhooks") return reply({ webhooks: [], workspaceWebhookCount: 0 });
            if (resource === "workspaces") {
                const stale = mode === "caller-drift" && role === "team_manager";
                return reply({ ...workspace, workspaceSettings: stale ? profiles.baseline : profiles[stage] });
            }
            if (resource === "users") return reply(users);
            if (resource === "memberProfiles") {
                const user = users.find((u) => u.id === parts.at(-1));
                return reply({ userId: user.id, name: user.name });
            }
            if (resource === "reports" && method !== "attendance") {
                const record = [...all.values()].find((e) => e.description === body.description);
                assert.ok(record && record.userId === body.users.ids[0]);
                if (record.projectId == null) {
                    assert.ok(!("projects" in body));
                    if (method === "summary") assert.deepEqual(body.summaryFilter.groups, ["PROJECT", "TASK"]);
                    if (mode === "no-project-hidden" && record.userId !== ids[role]) return reply({ totals: [] });
                } else assert.equal(body.projects?.ids[0], record.projectId);
                if (mode === "hidden" && record.userId !== ids[role]) return reply({ totals: [] });
                const user = record.userId, project = record.projectId ?? null;
                const entry = { ...record, _id: record.id, projectId: project };
                const weekly = method === "weekly";
                if (weekly) assert.ok(isExactWeeklyRange(body.dateRangeStart, body.dateRangeEnd));
                assert.ok(Date.parse(body.dateRangeStart) <= Date.parse(record.timeInterval.start));
                assert.ok(Date.parse(body.dateRangeEnd) >= Date.parse(record.timeInterval.end));
                return reply({ totals: [{ totalTime: 60, entriesCount: 1 }], timeentries: [entry], groupOne: [{
                    _id: weekly ? user : project, duration: 60, children: [{ _id: weekly || !project ? project : user, duration: 60 }],
                }] });
            }
            if (resource === "timeEntries") {
                if (method === "listInProgress") return reply(timerMode ? list.filter((r) => !r.timeInterval.end) : []);
                if (timerMode && stage === "enabled" && op.effect !== "read" &&
                    !(method === "create" && !body.end && mode === "clock-current" && Date.parse(body.start) === now) &&
                    !(method === "updateForUser" && mode === "clock-current")) return reply({ code: 4030 }, 403);
                if (timerMode && method === "create") now += 2000;
                if (method === "listForUser") {
                    const who = parts.at(-2);
                    const timer = url.searchParams.has("in-progress");
                    const match = url.searchParams.get("description");
                    const projectId = url.searchParams.get("project");
                    const found = list.filter((r) => r.userId === who && (!timerMode || !match || r.description.startsWith(match)) && (timer
                        ? r.timeInterval.end === null : projectId ? r.projectId === projectId : r.description?.startsWith(match)));
                    if (pendingRead && match?.includes("-pair-")) {
                        pendingRead = false;
                        return reply([]);
                    }
                    if (stalePair && match?.includes("-pair-")) {
                        const previous = stalePair;
                        stalePair = undefined;
                        return reply(previous);
                    }
                    if (mode === "partial" && match?.includes("-pair-")) return reply(found.slice(0, 1));
                    if (timer && found.length && pendingTimer) {
                        pendingTimer = false;
                        return reply([]);
                    }
                    if (timer && mode === "timer" && found.length) return reply([{ ...found[0], id: foreign }]);
                    return reply(found);
                }
                if (method === "getMultipleTimeEntries") return reply(body.timeEntryIds.map((v) => all.get(v)));
                if (method === "markInvoiced") {
                    assert.ok(body.timeEntryIds.every((v) => all.get(v)?.userId === ids[role]));
                    assert.equal(body.invoiced, false);
                    return role === "owner" ? reply(null) : refuse();
                }
                if (method === "deleteMany") {
                    const keys = url.searchParams.getAll("time-entry-ids");
                    assert.equal(new Set(keys).size, 2);
                    const entries = keys.map((k) => all.get(k));
                    if (mode === "delayed-removal" && role === "team_manager") stalePair = entries;
                    for (const value of entries) {
                        assert.equal(value.userId, ids[role]);
                        all.delete(value.id);
                    }
                    return reply(entries);
                }
                if (method === "updateForUser") {
                    const active = list.find((e) => e.userId === ids[role] && e.timeInterval.end === null);
                    assert.equal(parts.at(-2), active.userId);
                    if (required && !active[required]) return reply({ code: 501, message: mode + " is required" }, 400);
                    active.timeInterval.end = body.end;
                    return reply(active);
                }
                if (method === "duplicate") {
                    const source = all.get(parts.at(-2));
                    if (switchKey && required && !source[required]) return reply({ code: 501, message: mode + " is required" }, 400);
                    return reply(add(source), 201);
                }
                if (["create", "createForUser", "update", "startTimer"].includes(method)) {
                    const record = body[0] ?? body;
                    if (mode === "stopwatch" && record.end && method.startsWith("create")) return refuse();
                    if (mode === "conflict" && method === "update" && record.tagIds) {
                        return reply({ code: 501, message: "Tag is required" }, 400);
                    }
                    if (required === "taskId" && !record.projectId && record.end) {
                        // The live orphan task returned 400/501 without a named missing field.
                        return reply({ code: 501, ...(record.taskId ? {} : { message: "Project is required" }) }, 400);
                    }
                    if (required && !record[required] && record.end) return reply({ code: 501, message: mode + " is required" }, 400);
                    const fields = { ...(switchKey && { projectId: null, taskId: null, tagIds: null, description: null,
                        type: "REGULAR", billable: false }),
                        ...record, timeInterval: { start: record.start, end: record.end ?? null },
                        isLocked: false, userId: method === "createForUser" ? parts.at(-2) : ids[role] };
                    if (mode === "drift" && method === "create") fields.tagIds = null;
                    if (method === "create" || method === "createForUser") return reply(add(fields), 201);
                    if (method === "startTimer") return reply([Object.assign(all.get(record.id), fields)]);
                    if (target.userId !== ids[role]) return refuse();
                    return reply(Object.assign(target, fields));
                }
            }
            if (mode === "late-project" && op.name === "projects.get" && row.case === "core-setup") {
                const attempt = rows.filter(r => r.case === row.case && r.action === op.name).length;
                if (attempt === 1) return reply({ code: 501 }, 400);
                if (attempt === 2) return reply({}, 404);
            }
            if (method === "get" && delayedTemplate && target?.id === delayedTemplate && staleTemplateReads > 0) {
                staleTemplateReads--;
                return reply({ ...target, template: !mode.endsWith("-enable") });
            }
            if (timerMode && op.name === "invoiceSettings.get") return reply({});
            if (op.name === "tags.get" && row.case === "core-tag-confirm") {
                if (mode === "stale-tag" && rows.filter(r => r.case === row.case).length === 1) return reply({}, 404);
                if (mode === "changed-tag") return reply({ ...target, name: "Changed" });
            }
            if (method === "get") return reply(target);
            if (timerMode && op.name === "scheduling.getUserCapacity") return reply(null);
            if (op.effect === "read") return reply(list);
            const namedCreate = mode === "member-creation" && method === "create" && ["clients", "tags"].includes(resource);
            if (role !== "owner" && resource !== "timeEntries" && !namedCreate) return refuse();
            if (method === "create" || method === "createFromTemplate") {
                return reply(add({ ...body, archived: false, memberships: [], template: false, userIds: [], duration: "PT0S",
                    public: body.isPublic ?? (resource === "projects" ? true : undefined),
                    ...(resource === "tasks" && { projectId: project.id, status: "ACTIVE" }) }), 201);
            }
            if (op.method === "DELETE") {
                assert.ok(target && target.resource === resource);
                if (resource === "projects") {
                    assert.equal(target.archived, true);
                    for (const item of all.values()) if (item.projectId === target.id) {
                        assert.equal(item.resource, "tasks");
                        all.delete(item.id);
                    }
                }
                all.delete(target.id);
                return reply(null, 204);
            }
            if (method === "updateTemplate") {
                if (body.isTemplate && !delayedTemplate && ["late-enable", "missing-enable"].includes(mode)) {
                    delayedTemplate = project.id;
                    staleTemplateReads = mode === "late-enable" ? 2 : 3;
                }
                if (!body.isTemplate && !delayedTemplate && ["stale-template", "unchanged-template"].includes(mode)) {
                    delayedTemplate = project.id;
                    staleTemplateReads = mode === "stale-template" ? 1 : 2;
                }
                return reply(Object.assign(project, { template: body.isTemplate }));
            }
            if (method === "update") return reply(Object.assign(target, body));
            if (method === "updateMemberships" || method === "setMembers") {
                assert.deepEqual(body.userIds ?? body.memberships, []);
                assert.deepEqual(all.get(body.userGroups.ids[0]).userIds, []);
            }
            if (resource === "tasks") return reply(all.get(parts.at(-2)));
            return reply(project);
        });
    }
    const clients = Object.fromEntries(roleNames.map((r) => [r, createClockifyClient({
        apiKey: "synthetic", fetch: send(r), retryPolicy: false, maxRetries: 0,
    })]));
    const ctx = { clients, workspace, workspaceId, ids, users, prefix: "zz-sdk-test-20261213090909000-",
        teamManagerCreation: false, managerEntryVisibility: "public", kiosk: false,
        project: (value) => value?.forceProjects !== undefined ? structuredClone(value) : projection.clean(value),
        observations: () => structuredClone({ rows, recordedAt, feature: mode === "clock-verify" ? "capabilities-validation" : "capabilities",
            settings: profiles }),
        setGuard(value) { guard = value; }, mark(name, data) { marker = { case: name, ...data }; },
        calls: () => rows.length, last: () => rows.at(-1) };
    ctx.probe = createProbe(ctx);
    const switched = () => probeRequiredDuplicates(ctx, switchKey,
        measureOnChange(ctx, switchKey, acknowledge, "--entry-writes"));
    return { ctx, rows, switched, prompts, acknowledge, run: (options) => probeCore(ctx, options), clean() {
        assert.equal(all.size, 0);
        assert.equal(guard, undefined);
        assert.doesNotMatch(JSON.stringify(rows), /f{18}/);
    } };
}

async function timerSandbox(t, mode) {
    const result = sandbox(mode, "timeTrackingMode", t);
    const { ctx } = result;
    ctx.mark("workspace");
    await ctx.clients.owner.workspace(ctx.workspaceId).workspaces.get();
    return result;
}

test("Force timer still measures all roles on pre-switch targets when every entry write is refused", async (t) => {
    const { ctx, rows, prompts, acknowledge, clean } = await timerSandbox(t, "clock-refused");
    const summary = await probeTimerMode(ctx, acknowledge);
    clean();
    assert.deepEqual(prompts, ["timeTrackingMode=STOPWATCH_ONLY", "timeTrackingMode=DEFAULT"]);
    assert.equal(rows.at(-1).case, "timer-final");
    assert.ok(rows.filter((r) => r.case === "timer-cleanup").every((r) => r.settings === "baseline"));
    const first = rows.findIndex((r) => r.case === "timer-enabled");
    assert.deepEqual(rows.slice(0, first).filter((r) => r.case === "identity-entry").map((r) => r.role), roleNames);
    const active = rows.filter((r) => r.case === "probe" && r.settings === "enabled");
    for (const role of roleNames) {
        const results = active.filter((r) => r.role === role);
        const starts = results.filter((r) => r.entity.timerStart);
        assert.deepEqual(starts.map((r) => [r.entity.timerStart, r.observed.startOffsetMs, r.status]),
            [["backdated", 65000, 403], ["current", 0, 403]]);
        for (const action of ["timeEntries.create", "timeEntries.createForUser", "timeEntries.update",
            "timeEntries.startTimer", "timeEntries.deleteMany", "timeEntries.duplicate", "timeEntries.delete"]) {
            assert.ok(results.some((r) => r.action === action && r.status === 403), action);
        }
        assert.ok(!results.some((r) => r.action === "timeEntries.updateForUser"));
        for (const action of ["timeEntries.get", "timeEntries.getMultipleTimeEntries", "timeEntries.listForUser",
            "reports.weekly", "projects.get", "clients.list", "tags.list", "tasks.list", "expenses.list"]) {
            assert.ok(results.some((r) => r.action === action && r.status === 200), action);
        }
    }
    const compiled = compileCapabilities({
        operations: [...operations()].map(([name, op]) => ({
            sdk: "client." + name, operationId: op.operationId, method: op.method, path: op.path,
        })),
        matrix: { plan: "TRIAL", rows: [] },
        captures: [{ cassette: "synthetic/capabilities-sweep-timer-mode.json", run: ctx.observations() }],
    });
    for (const action of ["timeEntries.create", "timeEntries.duplicate", "timeEntries.update", "timeEntries.delete"]) {
        assert.ok(compiled.settings.actions[action].relevant.timeTrackingMode, action);
    }
    for (const action of ["timeEntries.get", "timeEntries.getMultipleTimeEntries", "timeEntries.listForUser", "reports.summary"]) {
        assert.ok(compiled.settings.actions[action].irrelevant.timeTrackingMode, action);
    }
    t.diagnostic(summary.tested + " timer controls over " + rows.length + " total requests including companion probes");
});

test("an explicitly current SDK timer can be started and stopped even if the older start is refused", async (t) => {
    const { ctx, rows, acknowledge, clean } = await timerSandbox(t, "clock-current");
    await probeTimerMode(ctx, acknowledge, { entriesOnly: true });
    clean();
    for (const role of roleNames) {
        const active = rows.filter((r) => r.role === role && r.case === "probe" && r.settings === "enabled");
        assert.equal(active.find((r) => r.entity.timerStart === "current").status, 201);
        assert.equal(active.find((r) => r.entity.timerStart === "backdated").status, 403);
        assert.equal(active.filter((r) => r.action === "timeEntries.updateForUser" && r.status === 200).length, 1);
    }
});

test("profile drift restores the original switch before cleanup and leaves attempts ineligible", async (t) => {
    const { ctx, rows, prompts, acknowledge, clean } = await timerSandbox(t, "clock-drift");
    await assert.rejects(probeTimerMode(ctx, acknowledge), /settings_changed/);
    clean();
    assert.deepEqual(prompts, ["timeTrackingMode=STOPWATCH_ONLY", "timeTrackingMode=DEFAULT"]);
    assert.ok(!rows.some((r) => r.case === "probe"));
    assert.ok(rows.some((r) => r.case === "timer-mode-attempt"));
    assert.ok(rows.every((r) => r.settings !== "enabled" || r.action === "workspaces.get"));
});

test("the held-out timer supplement never changes the profile or repeats manual controls", async (t) => {
    const { ctx, rows, clean } = await timerSandbox(t, "clock-verify");
    await probeTimerStarts(ctx);
    clean();
    const probes = rows.filter((r) => r.case === "probe");
    assert.equal(probes.length, 16);
    assert.equal(probes.filter((r) => r.entity.timerStart === "current").length, 4);
    assert.equal(probes.filter((r) => r.entity.timerStart === "backdated").length, 4);
    assert.ok(rows.every((r) => r.settings === "baseline"));
});

test("the linked-entry part finishes both timer start controls for every role without a settings change", async (t) => {
    const { ctx, rows, clean, prompts } = await timerSandbox(t, "clock-verify");
    Object.assign(ctx, { managersSeeAll: true, managerBillableEdit: true, managerEntryVisibility: "all" });
    await measureHoldoutPart(ctx, "core-entries");
    clean();
    assert.deepEqual(prompts, []);
    for (const role of roleNames) {
        const probes = rows.filter(row => row.role === role && isMeasurement(row));
        assert.ok(probes.some(row => row.action === "timeEntries.startTimer"));
        assert.deepEqual(probes.filter(row => row.entity.timerStart).map(row => row.entity.timerStart), ["backdated", "current"]);
    }
    assert.equal(rows.at(-1).case, "timer-final");
});

test("the entry-only switch is mutually exclusive with a full relay and requires the sandbox confirmations", () => {
    const args = ["forceDescription", "--kiosk-off", "--managers-unchanged"];
    assert.equal(moduleOptions(args, true).relay, undefined);
    assert.equal(moduleOptions([...args, "--quick-relay"], true).relay, "--quick-relay");
    for (const key of ["forceDescription", "forceProjects", "forceTags", "forceTasks"]) {
        assert.equal(moduleOptions([key, ...args.slice(1), "--entry-writes"], true).relay, "--entry-writes");
    }
    for (const key of ["expenses", "invoicing", "scheduling", "timeOff", "forceOther"]) {
        assert.throws(() => moduleOptions([key, ...args.slice(1), "--entry-writes"], true), /confirm_module_profile/);
    }
    for (const invalid of [[...args, "--entry-writes", "--quick-relay"], [...args, "--quick-relay", "--entry-writes"],
        [args[0], args[1], "--entry-writes"], [args[0], args[2], "--entry-writes"]]) {
        assert.throws(() => moduleOptions(invalid, true), /confirm_module_profile/);
    }
    assert.throws(() => moduleOptions([...args, "--entry-writes"], false), /confirm_module_profile/);
});

test("the switched training panel retains all four roles, manual and timer omissions, bulk edits and the older copies", async (t) => {
    for (const [mode, key] of [["description", "forceDescription"], ["project", "forceProjects"],
        ["task", "forceTasks"], ["tag", "forceTags"]]) {
        const { ctx, switched, prompts, rows, clean } = sandbox(mode, key);
        await switched();
        ctx.mark("module-final");
        await ctx.clients.owner.workspace(ctx.workspaceId).workspaces.get();
        clean();
        assert.deepEqual(prompts, [key + "=true", key + "=false"]);
        const active = rows.findIndex((r) => r.case === "requirement-enabled");
        const measured = rows.findIndex((r) => r.case === "module-measured");
        const restored = rows.findIndex((r) => r.case === "module-restored");
        assert.ok(active > 0 && measured > active && restored > measured);
        assert.equal(rows[measured].action, "workspaces.get");
        assert.equal(rows[measured].role, "owner");
        assert.equal(rows[measured].status, 200);
        assert.ok(rows.slice(active, restored).every((r) => r.settings === "enabled"));
        assert.ok(rows.slice(restored).every((r) => r.settings === "baseline"));
        const middle = rows.slice(active + 1, measured);
        assert.ok(middle.every((r) => /^(projects|users|workspaces|tags|tasks|timeEntries|webhooks)\./.test(r.action)));
        assert.deepEqual([...new Set(middle.filter((r) => r.action.startsWith("webhooks.")).map((r) => r.action))],
            ["webhooks.list"]);
        const controls = middle.filter((r) => r.case === "probe" || r.case === "settings-probe");
        const refusal = mode === "project" ? "required-field" : "required-" + mode;
        for (const role of roleNames) {
            const actor = controls.filter((r) => r.role === role);
            assert.deepEqual(new Set(actor.map((r) => r.action)), new Set(["workspaces.get", "timeEntries.create",
                "timeEntries.createForUser", "timeEntries.update", "timeEntries.updateForUser", "timeEntries.startTimer",
                "timeEntries.duplicate", "timeEntries.delete", "timeEntries.markInvoiced", "timeEntries.deleteMany"]));
            const manual = actor.filter((r) => r.case === "settings-probe");
            assert.ok(manual.some((r) => r.status === 201));
            assert.ok(manual.some((r) => r.observed === refusal && r.entity[mode] === false));
            if (mode === "task") assert.ok(manual.some((r) => r.entity.task && !r.entity.project &&
                r.status === 400 && r.observed === undefined));
            assert.ok(actor.some((r) => r.action === "timeEntries.create" && r.entity.mode === "timer" &&
                r.entity[mode] === false && r.status === 201));
            assert.ok(actor.some((r) => r.action === "timeEntries.updateForUser" && r.entity[mode] === false &&
                r.observed === refusal && r.status === 400));
            assert.ok(actor.some((r) => r.action === "timeEntries.duplicate" && r.entity.task && r.status === 201));
            for (const action of ["timeEntries.createForUser", "timeEntries.update"]) {
                assert.ok(actor.some((r) => r.action === action && r.entity.subject === "other"));
                assert.ok(actor.some((r) => r.action === action && r.entity.subject === "self" && r.observed === refusal));
            }
            const old = rows.filter((r) => r.role === role && r.action === "timeEntries.duplicate");
            assert.ok(old.some((r) => r.settings === "baseline" && r.status === 201 &&
                old.some((other) => other.settings === "enabled" && other.request.path === r.request.path && other.status === 400)));
        }
        const capture = ctx.observations();
        for (const [index, row] of capture.rows.entries()) {
            if (isMeasurement(row) || row.case === "settings-probe") {
                assert.doesNotThrow(() => measurementContext(capture, row, index), key + " " + row.action + " #" + index);
            }
        }
        const result = validateSweep(capture, false);
        assert.equal(result.probes, rows.filter((r) => r.case === "probe").length);
        // An opaque 400 on the older source must still have its identical
        // baseline copy, disposal and final restoration around this panel.
        const compiled = compileCapabilities({
            operations: [...operations()].map(([name, op]) => ({
                sdk: "client." + name, operationId: op.operationId, method: op.method, path: op.path,
            })),
            matrix: { plan: "TRIAL", rows: [] },
            captures: [{ cassette: "synthetic/capabilities-sweep-targets.json", run: capture }],
        });
        for (const role of roleNames) {
            const controlled = compiled.rows.filter(([, actor, profile]) =>
                actor === role && compiled.profiles[profile].settings[key]);
            assert.ok(controlled.some(([action, , , , status]) => action === "timeEntries.duplicate" &&
                status === "restricted"), key + " copy " + role);
            for (const action of ["timeEntries.create", "timeEntries.createForUser", "timeEntries.update",
                "timeEntries.startTimer", "timeEntries.updateForUser"]) {
                assert.ok(controlled.some(([name, , , entity, status, , , reason]) => name === action &&
                    entity[mode] === false && status === "restricted" && reason === refusal), key + " " + action + " " + role);
            }
        }
        t.diagnostic(key + " retained " + controls.length + " nested probes over " + rows.length + " calls");
    }
});

test("task-only refusals need a verified project-only baseline around the controlled switch", async () => {
    const { ctx, switched, clean } = sandbox("task", "forceTasks");
    const owner = ctx.clients.owner.workspace(ctx.workspaceId);
    ctx.mark("workspace");
    await owner.workspaces.get();
    await switched();
    ctx.mark("module-final");
    await owner.workspaces.get();
    clean();
    const run = ctx.observations();
    const orphans = run.rows.filter(r => r.case === "settings-probe" && r.entity.task && !r.entity.project);
    assert.equal(orphans.length, 4);
    const control = row => requiredControl(row, { ...row.entity, mode: "manual" }, run);
    for (const row of orphans) assert.ok(control(row)?.project);
    for (const label of ["requirement-enabled", "module-measured", "module-restored", "module-final"]) {
        const marker = run.rows.find(r => r.case === label);
        marker.response.workspaceSettings.forceTasks = !marker.response.workspaceSettings.forceTasks;
        assert.equal(control(orphans[0]), undefined, label);
        marker.response.workspaceSettings.forceTasks = !marker.response.workspaceSettings.forceTasks;
    }
    const start = run.rows.findIndex(r => r.case === "field-roster") - 1;
    run.rows[start].role = "member";
    assert.equal(control(orphans[0]), undefined);
});

test("a wire mismatch restores the switch and cleans the inner and outer entry fixtures", async () => {
    const { switched, prompts, rows, clean } = sandbox("bulk", "forceDescription");
    await assert.rejects(switched());
    assert.deepEqual(prompts, ["forceDescription=true", "forceDescription=false"]);
    assert.ok(rows.some((r) => r.case === "core-pair-check"));
    assert.ok(!rows.some((r) => r.action === "timeEntries.deleteMany" || r.case === "module-measured"));
    assert.ok(rows.some((r) => r.case === "module-restored" && r.settings === "baseline"));
    assert.ok(rows.some((r) => r.case === "duplicate-cleanup" && r.settings === "baseline"));
    clean();
});

test("a changed caller profile stops the nested panel before provisioning new fixtures", async () => {
    const { switched, prompts, rows, clean } = sandbox("caller-drift", "forceDescription");
    await assert.rejects(switched(), /settings_changed/);
    assert.deepEqual(prompts, ["forceDescription=true", "forceDescription=false"]);
    assert.ok(rows.filter((r) => r.settings === "enabled").every((r) => r.method === "GET"));
    clean();
});

test("the targeted inner panel cannot substitute for a held-out sweep", async () => {
    const { ctx, switched, prompts, rows, clean } = sandbox("project", "forceProjects");
    const observations = ctx.observations;
    ctx.observations = () => ({ ...observations(), feature: "capabilities-validation" });
    await assert.rejects(switched(), /unexpected_entry_write_control/);
    assert.deepEqual(prompts, ["forceProjects=true", "forceProjects=false"]);
    assert.ok(!rows.some((r) => r.case === "field-roster" || r.case === "core-listeners"));
    clean();
});

test("a name-only project and an explicitly private project use different wires and retain visibility through disposal", async () => {
    const { rows, run, clean } = sandbox("member-creation");
    await run({ projectDefaults: "only" });
    for (const role of roleNames) {
        const probes = rows.filter((row) => row.action === "projects.create" && row.role === role);
        assert.equal(probes.length, 2);
        const [ordinary, hidden] = probes;
        assert.deepEqual(Object.keys(ordinary.request.body), ["name"]);
        assert.deepEqual(ordinary.entity, { usesProjectDefault: true });
        assert.equal(hidden.request.body.isPublic, false);
        assert.deepEqual(hidden.entity, { visibility: "private" });
        assert.deepEqual(probes.map((p) => p.status), role === "owner" ? [201, 201] : [403, 403]);
    }
    const archived = rows.filter((r) => r.action === "projects.update").map((r) => r.request.body);
    assert.deepEqual(archived.map((body) => [body.archived, body.isPublic]), [[true, true], [true, false]]);
    clean();
});

test("the two held-out core runs retain every question, role, control and outcome of the complete sweep", async (t) => {
    const whole = sandbox("clock-verify");
    const primary = sandbox("clock-verify");
    const entries = sandbox("clock-verify");
    for (const { ctx } of [whole, primary, entries]) {
        Object.assign(ctx, { managersSeeAll: true, managerBillableEdit: true, managerEntryVisibility: "all" });
        Object.assign(ctx.workspace.workspaceSettings, { onlyAdminsSeeAllTimeEntries: false,
            onlyAdminsCanChangeBillableStatus: false });
    }
    await whole.run({ projectDefaults: "include" });
    await primary.run({ holdout: "primary", projectDefaults: "include" });
    await entries.run({ holdout: "core-entries" });
    for (const fixture of [whole, primary, entries]) fixture.clean();
    const decisions = rows => rows.filter(isMeasurement).map(({ action, role, entity, status, observed, case: label }) =>
        JSON.stringify([label, action, role, entity, status, observed])).sort();
    assert.deepEqual(decisions([...primary.rows, ...entries.rows]), decisions(whole.rows));
    for (const role of roleNames) {
        const actions = primary.rows.filter(r => r.role === role && isMeasurement(r));
        assert.ok(actions.some(r => r.action === "workspaces.get"));
        assert.ok(actions.some(r => r.action === "projects.create" && r.request.body.isPublic === true));
        assert.ok(actions.some(r => r.action === "tasks.create"));
        assert.equal(actions.filter(r => r.entity.changes === "PROJECTS").length, 3);
        assert.ok(entries.rows.some(r => r.role === role && r.action === "timeEntries.startTimer" && isMeasurement(r)));
    }
    assert.ok(entries.rows.some(r => r.role === "project_manager" && r.action === "timeEntries.update" &&
        r.entity?.subject === "other" && r.entity.managerBillableEdit === true));
    t.diagnostic("core " + primary.rows.length + " calls, linked entries " + entries.rows.length + " calls");
});

test("an interrupted manager section retains the confirmed choice before the project creation request", async () => {
    const { ctx, rows, run, clean } = sandbox("clock-verify");
    const submit = ctx.probe;
    ctx.probe = async (role, action, ...args) => {
        if (action === "projects.create") throw new Error("interrupted_before_project_control");
        return submit(role, action, ...args);
    };
    await assert.rejects(run({ linkedCreation: "projects" }), /interrupted_before_project_control/);
    clean();
    const target = action => rows.find(r => isMeasurement(r) && r.role === "team_manager" && r.action === action);
    assert.equal(target("projects.create"), undefined);
    assert.equal(target("clients.get").entity.teamManagerCreation, false);
    assert.equal(target("projects.updateTemplate").entity.teamManagerCreation, false);
    assert.equal(target("clients.update").entity.teamManagerCreation, undefined);
});

test("held-out linked requests use the correct project or task choice without changing the wire", async () => {
    const { ctx, rows, run, clean } = sandbox("clock-verify");
    ctx.workspace.workspaceSettings.onlyAdminsCreateTask = true;
    ctx.teamManagerCreation = { "projects.create": true, "clients.create": true, "tasks.create": false };
    await run({ holdout: "primary", projectDefaults: "include" });
    clean();
    for (const [action, value] of [["clients.get", true], ["projects.updateTemplate", true], ["tasks.update", false]]) {
        for (const role of roleNames) {
            const row = rows.find(r => isMeasurement(r) && r.role === role && r.action === action);
            assert.equal(row.entity.teamManagerCreation, role === "team_manager" ? value : undefined);
            assert.doesNotMatch(JSON.stringify(row.request), /teamManagerCreation/);
        }
    }
});

test("a partial core cannot supply training or silently omit the held-out project defaults", async () => {
    for (const [mode, options] of [
        ["default", { holdout: "primary", projectDefaults: "include" }],
        ["default", { holdout: "core-entries" }],
        ["clock-verify", { holdout: "primary" }],
        ["clock-verify", { holdout: "core-entries", repair: true }],
        ["clock-verify", { holdout: "core-entries", additionalOnly: true }],
        ["clock-verify", { holdout: "unknown" }],
    ]) {
        const { run, rows } = sandbox(mode);
        await assert.rejects(run(options), /invalid_holdout_core/);
        assert.equal(rows.length, 0);
    }
});

test("four actors probe independent tasks, named creation, reports and held field omissions with no fixtures left", async (t) => {
    const { run, rows, clean } = sandbox("description");
    await run();
    clean();
    const probes = rows.filter((row) => row.case === "probe");
    const actions = new Set(probes.map((r) => r.action));
    assert.ok(actions.size >= 55);
    t.diagnostic(actions.size + " actions, " + probes.length + " probes, " + rows.length + " calls");
    for (const role of roleNames) {
        const actor = probes.filter((r) => r.role === role);
        assert.deepEqual(new Set(actor.map((row) => row.action)), actions);
        for (const action of ["timeEntries.create", "timeEntries.createForUser", "timeEntries.update", "timeEntries.startTimer"]) {
            const records = actor.filter((row) => row.action === action);
            assert.ok(records.some((r) => r.status >= 200 && r.status < 300));
            assert.ok(records.some((r) => r.status === 400 && r.observed === "required-description" &&
                r.entity.kiosk === false && r.entity.description === false));
        }
        assert.equal(actor.find((r) => r.action === "projects.create").entity.teamManagerCreation, false);
        assert.equal(actor.find((r) => r.action === "projects.createFromTemplate").entity.teamManagerCreation, false);
        assert.equal(actor.find((r) => r.action === "clients.get").entity.teamManagerCreation, undefined);
        assert.equal(actor.find((r) => r.action === "projects.updateTemplate").entity.teamManagerCreation, undefined);
        assert.equal(actor.find((r) => r.action === "projects.create").status, role === "owner" ? 201 : 403);
        for (const resource of ["tags", "clients"]) {
            const create = actor.find((r) => r.action === resource + ".create");
            const get = actor.find((r) => r.action === resource + ".get");
            assert.equal(create.status, role === "owner" ? 201 : 403);
            assert.equal(get.observed, "owner-created-target");
            assert.equal(get.status, 200);
            assert.notEqual(get.response.id, create.response?.id);
        }
        const report = actor.find((r) => r.action === "reports.summary" && r.entity.subject === "other");
        assert.equal(report.entity.managerEntryVisibility, role.endsWith("_manager") ? "public" : undefined);
        assert.ok(actor.some((r) => r.action === "tasks.get" && r.entity.taskStatus === "ACTIVE"));
        assert.ok(actor.some((r) => r.action === "timeEntries.updateForUser" && r.entity.running === true &&
            r.entity.description === false && r.observed === "required-description"));
        assert.ok(actor.some((r) => r.action === "projects.updateMemberships" && r.entity.empty === true));
    }
});

test("Kiosk-on entry controls carry the observed switch, including on a timer stop", async () => {
    const { ctx, run, rows, clean } = sandbox("default");
    ctx.kiosk = true;
    await run();
    clean();
    for (const role of roleNames) {
        const controls = rows.filter((r) => r.role === role && r.entity?.description === false);
        assert.ok(controls.some((r) => r.action === "timeEntries.updateForUser" && r.entity.running));
        assert.ok(controls.every((r) => r.entity.kiosk === true));
    }
});

test("the explicit manager supplement uses fresh owner targets for entry and project rate edits", async () => {
    const { ctx, run, rows, clean } = sandbox("description");
    ctx.explicitManagers = true;
    ctx.managerEntryVisibility = "all";
    await run();
    clean();
    const edits = rows.filter((r) => r.case === "probe" && r.entity?.subject === "other");
    assert.deepEqual([...new Set(edits.map((r) => r.role))].sort(), ["project_manager", "team_manager"]);
    for (const role of ["team_manager", "project_manager"]) {
        assert.deepEqual(edits.filter((r) => r.role === role).map((r) => r.action),
            ["timeEntries.createForUser", "timeEntries.update", "projects.updateUserHourlyRate", "projects.updateUserCostRate"]);
    }
});

test("empty 200 reports do not establish visibility", async () => {
    const { run, rows, clean } = sandbox("hidden");
    await run();
    clean();
    const hidden = rows.filter((r) => r.action.startsWith("reports.") && r.entity?.subject === "other");
    assert.equal(hidden.filter((r) => r.entity.project).length, 48);
    assert.equal(hidden.filter((r) => !r.entity.project).length, 48);
    assert.ok(hidden.every((r) => r.status === 200 && r.case !== "probe" && r.observed === "fixture-not-visible"));
});

test("an initially invisible timer is read again without a second start or stop", async () => {
    const { run, rows, clean } = sandbox("delayed-timer");
    await run();
    clean();
    const i = rows.findIndex(row => row.case === "core-timer-pending");
    assert.ok(i > 0);
    assert.deepEqual(rows.slice(i - 1, i + 3).map(row => row.action), [
        "timeEntries.create", "timeEntries.listForUser", "timeEntries.listForUser", "timeEntries.updateForUser",
    ]);
    assert.equal(rows[i - 1].response.id, rows[i + 2].response.id);
    assert.equal(rows.filter(row => row.case === "core-timer-pending").length, 1);
});

test("a freshly created tag is checked before cleanup and never deleted after a rename", async () => {
    const { run, rows, clean } = sandbox("stale-tag");
    await run();
    clean();
    const i = rows.findIndex(r => r.case === "core-tag-confirm");
    assert.deepEqual(rows.slice(i - 1, i + 3).map(r => [r.action, r.status]),
        [["tags.create", 201], ["tags.get", 404], ["tags.get", 200], ["tags.delete", 204]]);
    assert.ok(rows.slice(i, i + 3).every(r => r.case !== "probe"));
    const changed = sandbox("changed-tag");
    await assert.rejects(changed.run(), /unexpected_core_fixture/);
    assert.equal(changed.rows.at(-1).case, "core-tag-confirm");
});

test("successful member creation leaves the owner-created lookup and mutation targets unchanged", async () => {
    const { run, rows, clean } = sandbox("member-creation");
    await run();
    clean();
    const member = rows.filter((r) => r.role === "member" && r.case === "probe");
    for (const resource of ["clients", "tags"]) {
        const created = member.find((r) => r.action === resource + ".create");
        assert.equal(created.status, 201);
        for (const method of ["get", "update", "delete"]) {
            const row = member.find((r) => r.action === resource + "." + method);
            const target = row.request.path.split("/").at(-1);
            assert.notEqual(target, created.response.id);
            assert.ok(rows.some((r) => r.role === "owner" && r.action === created.action && r.response.id === target));
        }
    }
    assert.ok(!("teamManagerCreation" in member.find((r) => r.action === "projects.createFromTemplate").entity));
});

test("changed timer, missing bulk IDs and member injection block dispatch, with cleanup limited to the fixtures", async () => {
    for (const [mode, action] of [["timer", "timeEntries.updateForUser"], ["bulk", "timeEntries.deleteMany"],
        ["members", "projects.setMembers"]]) {
        const { run, rows, clean } = sandbox(mode);
        await assert.rejects(run());
        assert.ok(!rows.some((r) => r.action === action));
        clean();
    }
});

test("supplement measures missing controls only, with a full week for the weekly route", async () => {
    const { run, rows, clean } = sandbox();
    await run({ repair: true });
    clean();
    const probes = rows.filter((r) => r.case === "probe");
    for (const role of roleNames) {
        const actor = probes.filter((r) => r.role === role);
        const weekly = actor.filter((r) => r.action === "reports.weekly");
        assert.equal(weekly.length, 8);
        assert.ok(weekly.every((r) => r.status === 200));
        assert.ok(actor.filter((r) => r.action.startsWith("reports.") && r.action !== "reports.weekly")
            .every((r) => r.entity.measure !== "HIDE_AMOUNT"));
        for (const subject of ["self", "other"]) {
            assert.deepEqual(weekly.filter((r) => r.entity.subject === subject).map((r) => r.entity.measure),
                ["HIDE_AMOUNT", "EARNED", "COST", "PROFIT"]);
        }
        assert.equal(actor.filter((r) => r.action === "timeEntries.updateForUser").length, 4);
        assert.ok(!actor.some((r) => r.action === "projects.create"));
    }
});

test("additional controls cover projectless visibility, approval states and other users without repeating actor creates", async () => {
    const { run, rows, clean } = sandbox("tag");
    await run({ additionalOnly: true });
    clean();
    const probes = rows.filter((r) => r.case === "probe");
    assert.ok(!probes.some((r) => r.action.endsWith(".create") || r.action.startsWith("projects.")));
    for (const role of roleNames) {
        const actor = probes.filter((r) => r.role === role);
        const states = actor.filter((r) => r.action === "approvals.list");
        assert.deepEqual(states.map((r) => r.request.query.status), ["APPROVED", "WITHDRAWN_APPROVAL"]);
        for (const state of states) assert.equal(state.entity.approvalState, state.request.query.status);
        const self = rows.find((r) => r.role === role && r.action === "timeEntries.create").response.userId;
        for (const action of ["users.findUserTeamManagers", "memberProfiles.get"]) {
            const row = actor.find((r) => r.action === action);
            assert.equal(row.entity.subject, "other");
            assert.ok(!row.request.path.includes(self));
            assert.equal(row.response, null);
        }
        for (const subject of ["self", "other"]) {
            const entries = actor.filter((r) => r.action.startsWith("timeEntries.") && r.entity.subject === subject);
            assert.equal(entries.length, 3);
            assert.equal(entries.find((r) => r.action === "timeEntries.get").entity.project, false);
            assert.ok(!("project" in entries.find((r) => r.action === "timeEntries.listForUser").request.query));
            const reports = actor.filter((r) => r.action.startsWith("reports.") && r.entity.subject === subject);
            assert.equal(reports.length, 12);
            assert.ok(reports.every((r) => !("projects" in r.request.body) && r.status === 200));
            const visibility = subject === "other" && role.endsWith("_manager") ? "public" : undefined;
            assert.ok([...entries, ...reports].every((r) => r.entity.managerEntryVisibility === visibility));
        }
        const controlled = actor.filter((r) => r.observed === "owner-created-target");
        assert.equal(controlled.length, 6);
        for (const r of controlled) {
            assert.ok(rows.some((seed) => seed.role === "owner" && seed.case !== "probe" &&
                seed.action.endsWith(".create") && seed.response.id === r.request.path.split("/").at(-1)));
        }
    }
});

test("projectless controls respect project requirements and withhold empty reports", async () => {
    for (const mode of ["task", "project", "no-project-hidden"]) {
        const { run, rows, clean } = sandbox(mode);
        await run({ additionalOnly: true });
        clean();
        if (mode !== "no-project-hidden") {
            assert.ok(!rows.some((r) => r.action.startsWith("timeEntries.") || r.action.startsWith("reports.")));
            assert.ok(rows.some((r) => r.action === "approvals.list"));
        } else {
            const hidden = rows.filter((r) => r.action.startsWith("reports.") && r.entity?.subject === "other");
            assert.equal(hidden.length, 48);
            assert.ok(hidden.every((r) => r.status === 200 && r.case === "core-unconfirmed" && r.observed === "fixture-not-visible"));
        }
    }
});

test("a refused manual POST stays a refusal when timer fixtures are needed for independent reads and edits", async () => {
    const { run, rows, clean } = sandbox("stopwatch");
    await run();
    clean();
    const seeds = rows.filter((r) => r.case === "core-timer-seed");
    assert.ok(seeds.length > 0 && seeds.every((r) => !r.entity));
    for (const role of roleNames) {
        const actor = rows.filter((r) => r.role === role && r.case === "probe");
        assert.ok(actor.some((r) => r.action === "timeEntries.create" && r.entity.mode === "manual" && r.status === 403));
        assert.ok(actor.some((r) => r.action === "timeEntries.get" && r.status === 200));
        assert.ok(actor.some((r) => r.action === "timeEntries.update" && r.status === 200));
    }
});

test("a Timesheet repeat verifies the owner entries before the public and projectless bulk replacements", async () => {
    const { ctx, run, rows, clean } = sandbox("project");
    await assert.rejects(run({ bulkProject: true }), /unexpected_bulk_project_control/);
    assert.equal(rows.length, 0);
    ctx.workspace.workspaceSettings.canSeeTimeSheet = true;
    await run({ bulkProject: true });
    const attempts = rows.filter((r) => r.case === "probe");
    assert.equal(attempts.length, 2);
    for (const attempt of attempts) {
        assert.equal(attempt.action, "timeEntries.startTimer");
        assert.equal(attempt.role, "owner");
        const previous = rows[rows.indexOf(attempt) - 1];
        assert.equal(previous.action, "timeEntries.get");
        assert.equal(previous.response.id, attempt.request.body[0].id);
    }
    assert.equal(attempts[0].status, 200);
    assert.equal(attempts[1].status, 400);
    assert.equal(attempts[1].observed, "required-field");
    clean();
});

test("a timer comparison repeats all four omissions and roles on new entries only", async () => {
    const { ctx, rows, run, clean } = sandbox();
    const flags = { repair: true, timersOnly: true };
    ctx.workspace.workspaceSettings.kioskEnabled = true;
    await assert.rejects(run(flags), /unexpected_timer_comparison/);
    assert.equal(rows.length, 0);
    ctx.kiosk = true;
    await run(flags);
    const measured = rows.filter(r => r.case === "probe");
    assert.equal(measured.length, 32);
    for (const role of roleNames) {
        const stops = measured.filter(r => r.role === role && r.action === "timeEntries.updateForUser");
        assert.equal(stops.length, 4);
        assert.ok(stops.every(r => r.entity.kiosk === true && r.entity.running === true));
        const starts = measured.filter(r => r.role === role && r.action === "timeEntries.create");
        assert.equal(starts.length, 4);
        assert.equal(starts.filter(r => !r.request.body.projectId).length, 1);
        assert.equal(starts.filter(r => !r.request.body.tagIds).length, 1);
        assert.equal(starts.filter(r => !r.request.body.description).length, 1);
        assert.equal(starts.filter(r => r.request.body.projectId && !r.request.body.taskId).length, 1);
    }
    clean();
});

test("held-out other-user controls exercise distinct edits and remove even an unexpected successful creation", async () => {
    const { ctx, run, rows, clean } = sandbox("clock-verify");
    Object.assign(ctx, { managersSeeAll: true, managerBillableEdit: true, managerEntryVisibility: "all" });
    Object.assign(ctx.workspace.workspaceSettings, { onlyAdminsSeeAllTimeEntries: false,
        onlyAdminsCanChangeBillableStatus: false });
    await run();
    for (const role of ["member", "project_manager"]) {
        const other = rows.filter(r => r.role === role && r.entity?.subject === "other");
        const creates = other.filter(r => r.action === "timeEntries.createForUser" && r.entity.description === true);
        assert.equal(creates.length, 1);
        assert.ok(creates[0].request.body.description);
        const edits = other.filter(r => r.action === "timeEntries.update" && r.entity.project === true);
        assert.equal(edits.filter(r => r.entity.description === true).length, 1);
        assert.equal(edits.filter(r => r.entity.managerBillableEdit === true).length, Number(role === "project_manager"));
        assert.equal(new Set(edits.map(r => r.request.path)).size, edits.length);
    }
    clean();
});

test("owner setup waits for the same new project after missing reads", async () => {
    const { run, rows, clean } = sandbox("late-project");
    await run();
    const first = rows.findIndex(r => r.action === "projects.get" && r.status === 400);
    assert.ok(first > 0);
    const reads = rows.slice(first, first + 3);
    assert.deepEqual(reads.map(r => r.status), [400, 404, 200]);
    assert.ok(reads.every(r => r.role === "owner" && r.action === "projects.get" &&
        r.request.path.endsWith("/" + rows[first - 1].response.id)));
    clean();
});

test("a template source must become visible before cloning and never needs a repeated enabling write", async () => {
    for (const mode of ["late-enable", "missing-enable"]) {
        const { run, rows, clean } = sandbox(mode);
        if (mode === "late-enable") await run();
        else await assert.rejects(run(), /unexpected_core_fixture/);
        const enable = rows.findIndex(r => r.action === "projects.updateTemplate" && r.response?.template);
        assert.ok(enable > 0);
        const id = rows[enable].response.id;
        const reads = rows.slice(enable + 1, enable + 4);
        assert.ok(reads.every(r => r.action === "projects.get" && r.role === "owner" && r.response.id === id));
        assert.deepEqual(reads.map(r => r.response.template), [false, false, mode === "late-enable"]);
        assert.equal(rows.filter(r => r.action === "projects.updateTemplate" && r.response.id === id && r.response.template).length, 1);
        assert.equal(rows.some(r => r.action === "projects.createFromTemplate"), mode === "late-enable");
        clean();
    }
});

test("a template flag can lag its clear without a second update or an unverified membership probe", async () => {
    for (const mode of ["stale-template", "unchanged-template"]) {
        const { run, rows, clean } = sandbox(mode);
        if (mode === "stale-template") await run();
        else await assert.rejects(run(), /unexpected_core_fixture/);
        const clear = rows.findIndex((r) => r.action === "projects.updateTemplate" && r.response?.template === false);
        assert.ok(clear > 0);
        const confirmation = rows.slice(clear + 1, clear + 3);
        assert.ok(confirmation.every((r) => r.role === "owner" && r.action === "projects.get"));
        assert.deepEqual(confirmation.map((r) => r.response.template), [true, mode === "unchanged-template"]);
        const target = rows[clear].response.id;
        assert.equal(rows.filter((r) => r.action === "projects.updateTemplate" &&
            r.response?.id === target && r.response.template === false).length, 1);
        assert.equal(rows.some((r) => r.action === "projects.setMembers"), mode === "stale-template");
        clean();
    }
});

test("a delayed setup read does not repeat a bulk mutation or change its targets", async () => {
    const { run, rows, clean } = sandbox("delayed-pair");
    await run();
    const pair = rows.filter((r) => r.case === "core-pair-check");
    assert.deepEqual(pair.slice(0, 2).map((r) => r.response.length), [0, 2]);
    assert.equal(rows.filter((r) => r.case === "core-pair" && r.action === "timeEntries.create").length, 8);
    assert.equal(rows.filter((r) => r.action === "timeEntries.markInvoiced").length, 4);
    assert.equal(rows.filter((r) => r.action === "timeEntries.deleteMany").length, 4);
    clean();
});

test("a stale list after a successful bulk delete requires another read and no extra deletes", async () => {
    const { run, rows, clean } = sandbox("delayed-removal");
    await run();
    const index = rows.findIndex((r) => r.action === "timeEntries.deleteMany" && r.role === "team_manager");
    assert.ok(index > 0);
    assert.equal(rows[index].observed, "both-entries-absent");
    assert.deepEqual(rows.slice(index + 1, index + 3).map((r) => [r.case, r.response.length]),
        [["core-pair-check", 2], ["core-pair-check", 0]]);
    assert.equal(rows.filter((r) => r.action === "timeEntries.deleteMany").length, 4);
    clean();
});

test("an incomplete group of entries or an altered tag blocks the comparison without stranding verified IDs", async () => {
    for (const mode of ["partial", "drift"]) {
        const { run, rows, clean } = sandbox(mode);
        await assert.rejects(run(), /incomplete_core_pair|unconfirmed_core_entry/);
        assert.ok(!rows.some((r) => r.action === "timeEntries.deleteMany" || r.action === "timeEntries.markInvoiced"));
        clean();
    }
});

test("wrong roster roles halt the sweep before any request", async () => {
    const { run, rows, clean } = sandbox("actor");
    await assert.rejects(run(), /incorrect_core_role/);
    assert.equal(rows.length, 0);
    clean();
});

test("a named missing field must agree with the sent values, including the active timer on a stop", async () => {
    for (const key of ["project", "task", "tag"]) {
        const { run, rows, clean } = sandbox(key);
        await run();
        clean();
        const name = key === "project" ? "required-field" : "required-" + key;
        const omissions = rows.filter((r) => r.observed === name);
        assert.ok(omissions.every((r) => r.entity[key] === false && r.status === 400));
        const stops = omissions.filter((r) => r.action === "timeEntries.updateForUser");
        assert.deepEqual(new Set(stops.map((r) => r.role)), new Set(roleNames));
        assert.ok(omissions.some((r) => r.action === "timeEntries.createForUser"));
        assert.ok(omissions.some((r) => r.action === "timeEntries.update"));
    }
    const { run, rows, clean } = sandbox("conflict");
    await run();
    clean();
    const responses = rows.filter((r) => r.action === "timeEntries.update" && r.status === 400);
    assert.ok(responses.length);
    assert.ok(responses.every((r) => r.observed === undefined));
});
