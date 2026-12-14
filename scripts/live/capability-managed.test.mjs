import assert from "node:assert/strict";
import test from "node:test";

import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";

import { probeManagedWrites } from "./capability-managed.mjs";
import { createProbe } from "./capability-sweep.mjs";
import { elevationRoute, projectEvidence, roleNames } from "./elevation.mjs";
import { scopedRequestBody, workspaceOnlyFetch } from "./orchestrator.mjs";

// The generated SDK sends real JSON and multipart requests through both
// guards. Only the in-memory sandbox below can receive them.
function sandbox(mode, changes = {}) {
    let serial = 0, guard, pending, checks = 0, memberReads = 0;
    const id = () => (++serial).toString(16).padStart(24, "f");
    const workspaceId = id();
    const ids = Object.fromEntries(roleNames.map((role) => [role, id()]));
    const users = roleNames.map((role) => ({ id: ids[role], status: "ACTIVE", name: "private",
        roles: role === "member" ? [] : [{ role: role === "owner" ? "WORKSPACE_OWN" : role.toUpperCase() }] }));
    const regular = id(), assigned = id(), otherManager = id();
    const allManaged = mode.startsWith("extra-");
    const paired = mode.startsWith("extra-pair");
    if (allManaged || mode === "with-credentialed" || mode === "none-with-extra") {
        users.push(
            { id: regular, status: "ACTIVE", name: "private", roles: mode === "extra-incomplete" ? undefined : [] },
            { id: assigned, status: "ACTIVE", name: "private", roles: [] },
            { id: otherManager, status: "ACTIVE", name: "private", roles: [{ role: "TEAM_MANAGER" }] },
            { id: id(), status: "INACTIVE", name: "private", roles: [] },
        );
    }
    const settings = { canManagerEditUsersTime: true, timeTrackingMode: "DEFAULT", expensesEnabled: true,
        forceDescription: false, forceProjects: false, forceTags: false, forceTasks: false,
        lockTimeEntries: null, automaticLock: null, onlyAdminsCanChangeBillableStatus: false,
        onlyAdminsSeeAllTimeEntries: false, ...changes };
    const workspace = { workspaceSettings: settings, id: workspaceId, featureSubscriptionType: "TRIAL" };
    const rows = [];
    const project = projectEvidence(workspaceId, { reports: true });
    const prefix = "zz-sdk-test-20261214004254000-";
    const fixture = { projects: new Map(), tags: new Map(), expenseCategories: new Map() };
    const entries = new Map(), expenses = new Map();
    const unrelated = { id: id(), workspaceId, userId: ids.owner, categoryId: id(), notes: "private" };
    const managed = (key) => allManaged ? Object.values(ids).includes(key) :
        !mode.startsWith("none") && key === (mode === "owner-target" ? ids.owner : ids.member);
    const fetch = (role) => workspaceOnlyFetch(workspaceId, async (request) => {
        const { op, url, path } = elevationRoute(request, project.path);
        const body = await scopedRequestBody(request, workspaceId, true);
        const wire = { role, op, url, dataSent: structuredClone(body) };
        if (mode === "swap" && op.name === "timeEntries.createForUser") wire.url.pathname += "/other";
        if (mode === "wrong-form" && op.name === "expenses.update") wire.dataSent.userId = ids.team_manager;
        guard(wire);
        assert.equal(request.redirect, "error");
        const row = { ...pending, role, action: op.name, operationId: op.operationId, method: request.method,
            request: { path, query: project.query(url.searchParams), body: project.clean(body) } };
        rows.push(row);
        function reply(data, status = 200) {
            row.status = status;
            row.response = project.clean(data);
            if (status >= 400) row.code = data.code;
            return status === 204 ? new Response(null, { status }) : Response.json(data, { status });
        }
        const parts = url.pathname.split("/");
        const [resource, method] = op.name.split(".");
        const target = parts.at(-1);
        if (op.method === "GET") {
            assert.equal(role, "owner");
            row.lastPage = true;
        }
        if (op.name === "webhooks.list") {
            const hooks = mode === "hook" ? [{ id: id(), workspaceId, webhookEvent: "NEW_TAG" }] : [];
            return reply({ webhooks: hooks, workspaceWebhookCount: hooks.length });
        }
        if (op.name === "users.list") return reply(paired && memberReads === 1 ? [...users].reverse() : users);
        if (op.name === "users.findUserTeamManagers") {
            assert.equal(url.searchParams.get("page-size"), "200");
            const userId = parts.at(-2);
            if (userId === regular || userId === assigned) {
                assert.ok(allManaged);
                if (userId === regular) memberReads++;
                if (mode === "extra-short" && userId === assigned) row.lastPage = false;
                const hasOther = (userId === assigned && mode !== "extra-ambiguous" && !paired) || mode === "extra-absent" ||
                    (mode === "extra-changed" && memberReads > 1) ||
                    (mode === "extra-pair-changed" && memberReads > 1) ||
                    (mode === "extra-pair-final" && memberReads > 2);
                return reply(hasOther ? [users.find((u) => u.id === otherManager)] : []);
            }
            assert.ok([ids.member, ids.owner, ids.project_manager].includes(userId));
            if (mode === "short") row.lastPage = false;
            if (mode === "unknown-manager") return reply([{ id: id() }]);
            if (++checks > 3 && mode === "drift") return reply([]);
            return reply(managed(userId) ? [users.find((u) => u.id === ids.team_manager)] : []);
        }
        if (op.name === "tasks.create") {
            assert.equal(role, "owner");
            assert.ok(fixture.projects.has(parts.at(-2)));
            return reply({ ...body, projectId: parts.at(-2), id: id(), status: "ACTIVE" }, 201);
        }
        if (Object.hasOwn(fixture, resource)) {
            assert.equal(role, "owner");
            const items = fixture[resource];
            if (method === "list") {
                const data = [...items.values()];
                return reply(resource === "expenseCategories" ? { categories: data, count: data.length } : data);
            }
            if (method === "create") {
                assert.ok(body.name.startsWith(prefix));
                const item = { id: id(), workspaceId, name: body.name, archived: false,
                    ...(resource === "projects" && { public: true, memberships: [{ userId: ids.owner, membershipStatus: "ACTIVE" }] }) };
                items.set(item.id, item);
                return reply(item, 201);
            }
            const item = items.get(method === "archive" ? parts.at(-2) : target);
            assert.ok(item);
            if (method === "get") return reply(item);
            if (method === "update" || method === "archive") {
                assert.equal(body.archived, true);
                return reply(Object.assign(item, { archived: true }));
            }
            assert.equal(method, "delete");
            assert.equal(item.archived, resource !== "tags");
            assert.equal(resource === "expenseCategories" ? expenses.size : entries.size, 0);
            items.delete(item.id);
            return reply(null, 204);
        }
        const time = resource === "timeEntries";
        assert.ok(time || resource === "expenses");
        const items = time ? entries : expenses;
        if (method === "listForUser") {
            return reply([...entries.values()].filter((e) => e.userId === parts.at(-2) &&
                (url.searchParams.has("project") ? e.projectId === url.searchParams.get("project") :
                    e.description.includes(url.searchParams.get("description")))));
        }
        if (method === "list") {
            const data = [unrelated, ...expenses.values()].filter((e) => e.userId === url.searchParams.get("user-id"))
                .map((e) => ({ id: e.id, workspaceId, userId: e.userId, category: { id: e.categoryId } }));
            return reply({ expenses: { count: data.length, expenses: data } });
        }
        if (method === "get") {
            assert.ok(expenses.has(target));
            return reply(expenses.get(target));
        }
        const current = items.get(target);
        const userId = current?.userId ?? (time ? method === "create" ? ids[role] : parts.at(-2) : body.userId);
        if (!Object.values(ids).includes(userId)) {
            assert.equal(userId, regular);
            assert.equal(role, pending.case === "probe" ? "team_manager" : "owner");
            if (time && method.startsWith("create")) assert.equal(method, "createForUser");
        }
        if (pending.case === "probe") {
            assert.notEqual(ids[role], userId);
            assert.equal(pending.entity.managedUser, role === "team_manager" ? managed(userId) : undefined);
            if (mode === "opaque" && role === "team_manager" && method === "update") return reply({ code: 501 }, 400);
            const allowed = managed(userId) || (mode === "extra-accepted" && userId === regular);
            if (role !== "owner" && !(role === "team_manager" && allowed && settings.canManagerEditUsersTime)) {
                return reply({ code: 501 }, 403);
            }
        } else if (time && method === "create") assert.equal(userId, ids[role]);
        else assert.equal(role, "owner");
        if (method.startsWith("create")) {
            if (!time) assert.ok(fixture.expenseCategories.has(body.categoryId));
            if (time && body.projectId) assert.ok(fixture.projects.has(body.projectId) && fixture.tags.has(body.tagIds[0]));
            const item = { id: id(), userId, workspaceId, billable: false, ...body,
                ...(time ? { isLocked: false, type: "REGULAR", timeInterval: { start: body.start, end: body.end } } :
                    { locked: false }) };
            items.set(item.id, item);
            return reply(item, 201);
        }
        assert.ok(current);
        if (method === "update") {
            if (!time) assert.equal(body.changeFields, "NOTES");
            if (mode === "unchanged" && time) return reply({ ...current, ...body });
            return reply(Object.assign(current, body));
        }
        assert.equal(method, "delete");
        items.delete(current.id);
        return reply(null, time ? 204 : 200);
    }, { allowExpenseForms: true });
    const clients = Object.fromEntries(roleNames.map((role) => [role, createClockifyClient({
        apiKey: "synthetic", fetch: fetch(role), retryPolicy: false, maxRetries: 0,
    })]));
    const ctx = { clients, workspaceId, workspace, users, ids, prefix, project: project.clean,
        managerBillableEdit: false, managerEntryVisibility: "all",
        observations: () => ({ feature: mode === "validation" || paired ? "capabilities-validation" : "capabilities", rows }),
        mark(name, extra) { pending = { case: name, ...extra }; }, calls: () => rows.length, last: () => rows.at(-1),
        setGuard(fn) { guard = fn; } };
    ctx.probe = createProbe(ctx);
    return { run: (options) => probeManagedWrites(ctx, options), rows, clean() {
        assert.equal(guard, undefined);
        assert.equal(entries.size + expenses.size + [...Object.values(fixture)].reduce((n, map) => n + map.size, 0), 0);
        assert.doesNotMatch(JSON.stringify(rows), /f{16}|private/);
    } };
}

test("managed and unmanaged actors exercise independent entry and expense writes with both switch states", async () => {
    for (const enabled of [false, true]) {
        const { run, rows, clean } = sandbox(enabled ? "validation" : "baseline", { canManagerEditUsersTime: enabled });
        const result = await run();
        assert.deepEqual(result, { probes: 40, unconfirmed: 0, managedByRole: { member: true, owner: false, project_manager: false } });
        clean();
        const probes = rows.filter((r) => r.case === "probe");
        assert.equal(probes.length, 40);
        for (const role of roleNames) {
            const measured = probes.filter((r) => r.role === role);
            assert.equal(measured.length, role === "team_manager" ? 16 : 8);
            assert.deepEqual(new Set(measured.map((r) => r.action)), new Set([
                "timeEntries.createForUser", "timeEntries.update", "timeEntries.delete",
                "expenses.create", "expenses.update", "expenses.delete",
            ]));
            for (const row of measured) {
                assert.equal(row.entity.subject, "other");
                assert.equal(row.status < 300, role === "owner" || Boolean(enabled && row.entity.managedUser));
            }
        }
    }
});

test("a managed owner is discovered, scope switches are explicit and required projects exclude projectless entries", async () => {
    const { run, rows, clean } = sandbox("owner-target", {
        forceProjects: true, onlyAdminsSeeAllTimeEntries: true, onlyAdminsCanChangeBillableStatus: true,
    });
    const result = await run();
    clean();
    assert.equal(result.managedByRole.owner, true);
    assert.equal(result.probes, 25);
    for (const row of rows.filter((r) => r.case === "probe" && r.role.endsWith("_manager"))) {
        assert.equal(row.entity.managerEntryVisibility, "all");
        assert.equal(row.entity.managerBillableEdit, row.action === "timeEntries.update" ? false : undefined);
        if (row.action.startsWith("timeEntries.")) assert.equal(row.entity.taskStatus, "ACTIVE");
    }
});

test("an absent relationship never produces a managed observation or fixture", async () => {
    const { run, rows, clean } = sandbox("none");
    assert.equal((await run()).probes, 0);
    assert.ok(rows.every((row) => ["users.list", "users.findUserTeamManagers", "webhooks.list"].includes(row.action)));
    clean();
});

test("a listener, foreign manager, partial page or unsuitable profile aborts before a write", async () => {
    for (const mode of ["hook", "unknown-manager", "short", "lock"]) {
        const { run, rows, clean } = sandbox(mode, mode === "lock" ? { lockTimeEntries: "2026-12-01T08:00:00Z" } : {});
        await assert.rejects(run(), /nonempty_hook_inventory|incomplete_managed_relationship|unexpected_managed_profile/);
        assert.ok(rows.every((r) => r.action.startsWith("users.") || r.action === "webhooks.list"));
        clean();
    }
});

test("non-specific errors do not count as measured restrictions", async () => {
    const { run, rows, clean } = sandbox("opaque");
    assert.equal((await run()).unconfirmed, 6);
    assert.ok(rows.filter((r) => r.status === 400).every((r) => r.case === "core-unconfirmed"));
    clean();
});

test("substituted requests and relationship drift cannot produce evidence", async () => {
    for (const mode of ["swap", "wrong-form", "drift"]) {
        const { run, rows, clean } = sandbox(mode);
        await assert.rejects(run(), /unexpected_managed_request|changed_managed_relationship/);
        assert.equal(rows.some((r) => r.case === "probe"), false);
        clean();
    }
});

test("a 200 response without a persisted edit fails, then cleans the original verified entry", async () => {
    const { run, rows, clean } = sandbox("unchanged");
    await assert.rejects(run(), /unexpected_managed_entry/);
    assert.equal(rows.filter((r) => r.action === "timeEntries.update").length, 1);
    assert.ok(rows.every((r) => r.case !== "probe"));
    clean();
});

test("an opt-in comparison can measure only the eight negative controls on one proven unmanaged member", async () => {
    const { run, rows, clean } = sandbox("extra-negative");
    assert.deepEqual(await run({ unmanagedOnly: true }), { probes: 8, unconfirmed: 0,
        managedByRole: { owner: true, member: true, project_manager: true } });
    clean();
    const attempts = rows.filter((r) => r.case === "probe");
    assert.ok(attempts.every((r) => r.role === "team_manager" && r.entity.managedUser === false &&
        r.entity.subject === "other" && r.status === 403));
    assert.deepEqual(attempts.map((r) => r.action), [
        "timeEntries.createForUser", "timeEntries.update", "timeEntries.createForUser", "timeEntries.update",
        "timeEntries.delete", "expenses.create", "expenses.update", "expenses.delete",
    ]);
    const proofs = rows.filter((r) => r.case === "managed-relationship" && r.response.length === 0);
    assert.equal(proofs.length, 2);
    const target = proofs[0].request.path.split("/")[4];
    assert.ok(proofs.every((r) => r.role === "owner" && r.lastPage && r.request.path.split("/")[4] === target));
    assert.ok(rows.indexOf(proofs[0]) < rows.indexOf(attempts[0]));
    assert.ok(rows.indexOf(proofs[1]) > rows.indexOf(attempts.at(-1)));
    const rosters = rows.filter((r) => r.case === "managed-roster");
    assert.equal(rosters.length, 2);
    for (const roster of rosters) {
        assert.equal(roster.lastPage, true);
        assert.deepEqual(roster.response.find((u) => u.id === target), { id: target, status: "ACTIVE", roles: [] });
        assert.ok(roster.response.every((u) => !Object.hasOwn(u, "name")));
    }
    const seeds = rows.filter((row) => row.case === "managed-seed");
    assert.equal(seeds.length, 3);
    assert.ok(seeds.every((row) => row.role === "owner" && row.response.userId === target));
    assert.equal(seeds.filter((row) => row.action === "timeEntries.createForUser" &&
        row.request.path.endsWith("/user/" + target + "/time-entries")).length, 2);
    assert.equal(seeds.find((r) => r.action === "expenses.create").request.body.userId, target);
});

test("unexpectedly successful unmanaged writes are verified and removed before recording access", async () => {
    const { run, rows, clean } = sandbox("extra-accepted");
    assert.equal((await run({ unmanagedOnly: true })).probes, 8);
    const attempts = rows.filter((r) => r.case === "probe");
    assert.equal(attempts.length, 8);
    assert.ok(attempts.every((r) => r.status >= 200 && r.status < 300 && r.entity.managedUser === false));
    for (const receipt of attempts.filter((r) => r.method === "POST")) {
        const cleanup = rows.find((r) => r.method === "DELETE" && r.request.path.endsWith("/" + receipt.response.id));
        assert.equal(cleanup?.role, "owner");
        assert.equal(cleanup.case, "managed-cleanup");
    }
    clean();
});

test("the additional member is opt-in and extends the full panel without replacing credentialed targets", async () => {
    const original = sandbox("extra-baseline");
    assert.equal((await original.run()).probes, 32);
    assert.equal(original.rows.filter((r) => r.case === "managed-relationship").length, 6);
    original.clean();
    const { run, rows, clean } = sandbox("extra-full");
    assert.equal((await run({ includeUnmanaged: true })).probes, 40);
    const team = rows.filter((r) => r.case === "probe" && r.role === "team_manager");
    assert.equal(team.filter((r) => r.entity.managedUser && r.status < 300).length, 8);
    assert.equal(team.filter((r) => r.entity.managedUser === false && r.status === 403).length, 8);
    clean();
});

test("a credentialed negative or no managed relationship skips further member discovery", async () => {
    for (const mode of ["with-credentialed", "none-with-extra"]) {
        const { run, rows, clean } = sandbox(mode);
        assert.equal((await run({ unmanagedOnly: true })).probes, 0);
        assert.equal(rows.filter((r) => r.case === "managed-relationship").length, 3);
        assert.ok(rows.every((r) => r.method === "GET"));
        clean();
    }
});

test("ambiguous, missing or incompletely verified unmanaged members cannot become write targets", async () => {
    for (const mode of ["extra-ambiguous", "extra-absent", "extra-short", "extra-incomplete"]) {
        const { run, rows, clean } = sandbox(mode);
        await assert.rejects(run({ includeUnmanaged: true }), /expected_unique_unmanaged_member|incomplete_managed/);
        assert.ok(rows.every((r) => r.method === "GET"));
        clean();
    }
});

test("a new manager on the final check invalidates the comparison after cleanup", async () => {
    const { run, rows, clean } = sandbox("extra-changed");
    await assert.rejects(run({ unmanagedOnly: true }), /expected_unique_unmanaged_member/);
    assert.ok(rows.every((r) => r.case !== "probe"));
    clean();
});

test("the two-member holdout pins a single unassigned target across reordered rosters", async () => {
    const { run, rows, clean } = sandbox("extra-pair");
    const result = await run({ includeUnmanaged: true, twoUnmanaged: true });
    assert.equal(result.probes, 40);
    const comparisons = rows.filter(r => r.role === "team_manager" && r.entity?.managedUser === false && r.case === "probe");
    assert.equal(comparisons.length, 8);
    assert.ok(comparisons.every(row => row.status === 403));
    assert.equal(rows.filter(r => r.case === "managed-select-roster").length, 1);
    assert.equal(rows.filter(r => r.case === "managed-roster").length, 2);
    const firstWrite = rows.findIndex(row => row.method !== "GET");
    const verified = rows.slice(0, firstWrite).filter(row => row.case?.endsWith("-relationship") && !row.response.length);
    assert.equal(verified.length, 4);
    const path = comparisons.find(row => row.action === "timeEntries.createForUser").request.path;
    const target = path.split("/").at(-2);
    assert.equal(verified.filter(row => row.request.path.endsWith("/" + target + "/managers")).length, 2);
    clean();
});

test("a second member cannot be silently substituted and training never uses the validation option", async () => {
    for (const mode of ["extra-ambiguous", "extra-pair-changed", "extra-pair-final"]) {
        const { run, rows, clean } = sandbox(mode);
        await assert.rejects(run({ includeUnmanaged: true, twoUnmanaged: true }),
            mode === "extra-ambiguous" ? /invalid_two_member_validation/ : /expected_two_unmanaged_members/);
        if (mode !== "extra-pair-final") assert.ok(rows.every(row => row.method === "GET"));
        assert.ok(rows.every(row => row.case !== "probe"));
        clean();
    }
});
