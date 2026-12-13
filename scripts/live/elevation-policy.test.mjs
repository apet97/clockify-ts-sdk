import assert from "node:assert/strict";
import test from "node:test";

import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";

import { elevationRoute, projectEvidence, roleNames } from "./elevation.mjs";
import { probePolicy } from "./elevation-policy.mjs";
import { workspaceOnlyFetch } from "./orchestrator.mjs";

function simulator(mode = "accepted") {
    const workspaceId = "a".repeat(24);
    const owner = "b".repeat(24);
    const approval = "c".repeat(24);
    const entry = "d".repeat(24);
    const project = projectEvidence(workspaceId);
    const interval = { start: "2026-01-13T10:00:00Z", end: "2026-01-13T11:00:00Z" };
    const policies = new Map();
    const actors = { owner, team_manager: "1".repeat(24), project_manager: "2".repeat(24), member: "3".repeat(24) };
    const entries = new Set();
    let group;
    const rows = [];
    let sequence = 1;
    let mark;
    const send = (role) => workspaceOnlyFetch(workspaceId, async (request) => {
        const { op, url } = elevationRoute(request, project.path);
        const input = request.body && await request.json();
        const row = { ...mark, role, name: op.name, operationId: op.operationId, method: request.method };
        rows.push(row);
        function respond(body, status = 200) {
            row.status = status;
            row.response = project.clean(body);
            return Response.json(body, { status });
        }
        if (op.name === "users.list") return respond([
            { id: owner, roles: [{ role: "WORKSPACE_OWN" }] },
            // A second user sharing the same role cannot be selected by roster position.
            { id: "7".repeat(24), roles: [] },
            { id: "8".repeat(24), roles: [{ role: "TEAM_MANAGER" }] },
            { id: actors.team_manager, roles: [{ role: "TEAM_MANAGER" }] },
            { id: actors.project_manager, roles: [{ role: "PROJECT_MANAGER" }] },
            { id: actors.member, roles: [] },
        ]);
        if (op.name === "timeEntries.create") {
            const id = String(sequence++).padStart(24, "0");
            assert.match(input.description, /^zz-sdk-test-\d{17}-identity-/);
            entries.add(id);
            return respond({ id, workspaceId, userId: mode === "wrong-actor" ? actors.member : actors[role],
                description: input.description }, 201);
        }
        if (op.name === "timeEntries.delete") {
            assert.equal(role, "owner");
            assert.ok(entries.delete(url.pathname.split("/").at(-1)));
            return respond({});
        }
        if (op.name === "userGroups.list") return respond(group ? [group] : []);
        if (op.name === "userGroups.create") {
            group = { id: "f".repeat(24), workspaceId, name: input.name, userIds: mode === "occupied" ? [owner] : [] };
            return respond(group, 201);
        }
        if (op.name === "userGroups.delete") {
            assert.ok(url.pathname.endsWith("/" + group.id));
            assert.equal(policies.size, 0);
            assert.deepEqual(group.userIds, []);
            group = undefined;
            return respond({});
        }
        if (op.name === "approvals.list") {
            if (url.searchParams.get("status") === "WITHDRAWN_APPROVAL") {
                assert.equal(row.entity.approvalState, "WITHDRAWN_APPROVAL");
                return role === "owner" ? respond([]) : respond({}, 403);
            }
            assert.equal(url.searchParams.get("status"), "APPROVED");
            if (role !== "owner") return respond({}, 403);
            return respond([{
                approvalRequest: {
                    workspaceId, id: approval, status: { state: mode === "pending" ? "PENDING" : "APPROVED" },
                    owner: { userId: owner, userName: "private" }, type: mode === "expense" ? "EXPENSE" : "TIMESHEET",
                },
                entries: [{ id: entry, approvalRequestId: mode === "mismatched" ? "e".repeat(24) : approval,
                    ...(!["accepted", "changed"].includes(mode) && { timeInterval: interval }) }],
            }]);
        }
        if (op.name === "timeEntries.get") {
            assert.equal(role, "owner");
            assert.ok(url.pathname.endsWith("/" + entry));
            return respond({ id: entry, userId: owner, workspaceId, description: "private",
                ...(mode === "omitted" && { timeInterval: interval }),
                ...(mode === "disagree" && { timeInterval: { ...interval, start: "2026-01-13T10:30:00Z" } }),
                ...(["omitted", "disagree", "unconfirmed"].includes(mode) ? {} : {
                    approvalRequestId: mode === "changed" ? null : approval,
                }) });
        }
        if (op.name === "balances.getForUser" || op.name === "balances.listForPolicy" ||
            op.name === "balanceAssignment.getBalanceAssignmentsForUserAndPolicy") {
            assert.equal(request.method, "GET");
            if (row.entity.subject && row.entity.subject !== (role === "owner" ? "self" : "other")) {
                const userId = role === "owner" ? actors.member : actors[role];
                assert.ok(url.pathname.includes("/user/" + userId));
                if (op.name.startsWith("balanceAssignment.")) {
                    assert.ok(policies.has(url.pathname.split("/").at(-1)));
                    if (mode === "nonempty-grants") return respond([{ userId }]);
                    if (mode === "grant-outage") return respond({}, 503);
                    if (role === "member") return respond({}, 403);
                }
            }
            return respond([]);
        }
        assert.ok(op.name.startsWith("timeOffPolicies."));
        if (op.name === "timeOffPolicies.list") {
            assert.equal(url.searchParams.get("status"), "ALL");
            assert.match(url.searchParams.get("name"), /-counterparts$/);
            if (mode === "collision" || (mode === "stale-deletion" && rows.some((r) => r.name === "timeOffPolicies.delete"))) {
                return respond([{ id: owner }]);
            }
            return respond([...policies.values()]);
        }
        if (op.name === "timeOffPolicies.create" || op.name === "timeOffPolicies.update") {
            assert.equal(input.everyoneIncludingNew, false);
            assert.equal(input.automaticAccrual, undefined);
            assert.equal(input.automaticTimeEntryCreation, undefined);
            assert.deepEqual(input.approve, { requiresApproval: false, teamManagers: false, specificMembers: false, userIds: [] });
            for (const key of ["users", "userGroups"]) {
                const ids = group && key === "userGroups" ? [group.id] : [];
                assert.deepEqual(input[key], { ids, contains: "CONTAINS", status: "ACTIVE" });
            }
            if (request.method === "PUT") assert.equal(input.toilSyncMethod, "IGNORE_NEW_USERS");
        }
        if (role !== "owner" && request.method !== "GET") return respond({}, 403);
        if (op.name === "timeOffPolicies.create") {
            if (mode === "rejected") return respond({}, 400);
            const rec = {
                id: String(sequence++).padStart(24, "0"), name: input.name, workspaceId, archived: false,
                userIds: mode === "assigned" ? [owner] : [], userGroupIds: input.userGroups.ids, everyoneIncludingNew: false,
            };
            policies.set(rec.id, rec);
            return respond(rec, 201);
        }
        const policyId = url.pathname.split("/").at(-1);
        const policy = policies.get(policyId);
        assert.ok(policy);
        if (op.name === "timeOffPolicies.update") {
            if (mode === "outage") return respond({}, 503);
            policy.name = input.name;
        } else if (op.name === "timeOffPolicies.updateStatus") {
            assert.equal(input.status, "ARCHIVED");
            policy.archived = true;
        } else if (op.name === "timeOffPolicies.delete") {
            assert.equal(policy.archived, true);
            policies.delete(policyId);
        } else assert.equal(op.name, "timeOffPolicies.get");
        return respond(policy);
    });
    const clients = Object.fromEntries(roleNames.map((role) => [role,
        createClockifyClient({ apiKey: "mock", fetch: send(role), retryPolicy: false })]));
    const context = {
        clients, workspaceId, project: project.clean, prefix: "zz-sdk-test-20261213000000000-",
        workspace: { id: workspaceId, workspaceSettings: { lockTimeEntries: mode === "locked" ? "2026-12-10" : null,
            automaticLock: null, forceDescription: false, forceProjects: false, forceTasks: false, forceTags: false } },
        mark(name, extra) { mark = { case: name, ...extra }; }, calls: () => rows.length, last: () => rows.at(-1),
    };
    return { rows, policies, entries, run: (lane) => probePolicy(context, lane) };
}

test("cross-checks the exact approved request and persists only anonymous IDs, with no writes", async () => {
    const sim = simulator();
    const result = await sim.run("--reads");
    assert.equal(result.confirmed, 1);
    assert.ok(sim.rows.every((row) => row.method === "GET"));
    const list = sim.rows.find((r) => r.name === "approvals.list").response[0];
    const actual = sim.rows.find((r) => r.name === "timeEntries.get").response;
    assert.equal(actual.id, list.entries[0].id);
    assert.equal(actual.approvalRequestId, list.approvalRequest.id);
    assert.equal(list.approvalRequest.status.state, "APPROVED");
    assert.doesNotMatch(JSON.stringify(sim.rows), /private|[a-d]{24}|userName|description/);
});

test("when the standalone GET omits the approval ID, the nested link and both interval endpoints must agree", async () => {
    const sim = simulator("omitted");
    assert.equal((await sim.run("--reads")).confirmed, 1);
    const list = sim.rows.find((r) => r.name === "approvals.list").response[0];
    const actual = sim.rows.find((r) => r.name === "timeEntries.get").response;
    assert.equal(actual.id, list.entries[0].id);
    assert.equal("approvalRequestId" in actual, false);
    assert.equal(list.entries[0].approvalRequestId, list.approvalRequest.id);
    assert.deepEqual(actual.timeInterval, list.entries[0].timeInterval);
    assert.doesNotMatch(JSON.stringify(sim.rows), /private|[a-d]{24}|userName|description/);
});

for (const mode of ["pending", "mismatched", "changed", "expense", "disagree", "unconfirmed"]) {
    test("does not attribute approved status on " + mode + " data", async () => {
        const sim = simulator(mode);
        assert.equal((await sim.run("--reads")).confirmed, 0);
        assert.ok(sim.rows.every((r) => r.method === "GET"));
        assert.equal(sim.rows.some((r) => r.name === "timeEntries.get"), ["changed", "disagree", "unconfirmed"].includes(mode));
    });
}

test("a fresh empty policy exercises seven operations per role and is promptly deleted", async () => {
    const sim = simulator();
    await sim.run("--policies");
    for (const role of roleNames) {
        const measured = sim.rows.filter((r) => r.case === "probe" && r.role === role);
        assert.equal(new Set(measured.map((r) => r.name)).size, 7);
        assert.ok(measured.every((r) => r.entity.policyScope === "none"));
        assert.equal(measured.find((r) => r.name === "timeOffPolicies.delete").entity.archived, true);
    }
    assert.equal(sim.policies.size, 0);
});

test("a refusal never leads to widening policy membership", async () => {
    const sim = simulator("rejected");
    const result = await sim.run("--policies");
    assert.equal(result.unknown, 1);
    assert.equal(sim.policies.size, 0);
    assert.ok(sim.rows.every((r) => ["users.list", "timeOffPolicies.create"].includes(r.name)));
});

test("a single empty group is verified before every policy and removed after the final policy", async () => {
    const sim = simulator();
    const result = await sim.run("--group-policy");
    assert.equal(result.supported + result.restricted, 28);
    assert.ok(sim.rows.filter((r) => r.case === "probe").every((r) => r.entity.policyScope === "emptyGroup"));
    assert.equal(sim.rows.at(-2).name, "userGroups.delete");
    const occupied = simulator("occupied");
    await assert.rejects(occupied.run("--group-policy"), /unconfirmed_empty_group/);
    assert.ok(!occupied.rows.some((r) => r.name === "userGroups.delete" || r.name === "timeOffPolicies.create"));
});

test("unexpected membership is cleaned up and the create is excluded from empty-scope observations", async () => {
    const sim = simulator("assigned");
    await assert.rejects(sim.run("--policies"), /unconfirmed_empty_policy/);
    assert.ok(sim.rows.every((r) => r.case !== "probe"));
    assert.equal(sim.policies.size, 0);
});

test("a failed rename still archives and deletes the fixture", async () => {
    const sim = simulator("outage");
    await assert.rejects(sim.run("--policies"), (err) => err.statusCode === 503);
    assert.equal(sim.policies.size, 0);
});

test("counterpart reads use verified identities and one empty-group policy, with no balance or approval writes", async () => {
    const sim = simulator();
    const counts = await sim.run("--counterparts");
    assert.deepEqual(counts, { supported: 8, restricted: 4, unknown: 0, confirmed: 0, mismatches: 0 });
    assert.equal(sim.policies.size + sim.entries.size, 0);
    const probes = sim.rows.filter((row) => row.case === "probe");
    assert.equal(probes.length, 12);
    assert.ok(probes.every((row) => row.method === "GET"));
    assert.equal(sim.rows.filter((row) => row.name === "timeOffPolicies.create").length, 1);
    for (const role of roleNames) {
        const own = probes.filter((row) => row.role === role);
        const subject = role === "owner" ? "other" : "self";
        assert.deepEqual(own.map((row) => row.name), [
            "approvals.list", "balances.getForUser", "balanceAssignment.getBalanceAssignmentsForUserAndPolicy",
        ]);
        assert.deepEqual(own.map((row) => row.entity), [
            { approvalState: "WITHDRAWN_APPROVAL" }, { subject }, { subject, archived: false, policyScope: "emptyGroup" },
        ]);
    }
    assert.equal(sim.rows.at(-2).name, "userGroups.delete");
});

test("counterpart reads stop before creating a policy for unsafe baselines, actors or targets", async () => {
    for (const mode of ["locked", "wrong-actor", "occupied", "collision"]) {
        const sim = simulator(mode);
        await assert.rejects(sim.run("--counterparts"), /unlocked_policy|incorrect_role|unconfirmed_empty_group|policy_absence/);
        assert.ok(sim.rows.every((row) => row.name !== "timeOffPolicies.create"));
        assert.equal(sim.entries.size, 0);
    }
});

test("a failed or inconsistent balance read cleans up without promoting grant observations", async () => {
    for (const mode of ["nonempty-grants", "grant-outage"]) {
        const sim = simulator(mode);
        await assert.rejects(sim.run("--counterparts"), (e) => e.message === "unexpected_policy_assignment" || e.statusCode === 503);
        assert.equal(sim.policies.size + sim.entries.size, 0);
        assert.ok(sim.rows.every((row) => row.case !== "probe" || !row.name.startsWith("balanceAssignment.")));
        assert.equal(sim.rows.at(-2).name, "userGroups.delete");
    }
});

test("an unconfirmed policy deletion leaves the grant results out of the capability table", async () => {
    const sim = simulator("stale-deletion");
    await assert.rejects(sim.run("--counterparts"), /policy_absence_unconfirmed/);
    const grants = sim.rows.filter((r) => r.name.startsWith("balanceAssignment."));
    assert.equal(grants.length, 4);
    assert.ok(grants.every((r) => r.case !== "probe"));
});
