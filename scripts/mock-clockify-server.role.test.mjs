import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { createMockClockifyServer, MOCK_ROLE_FIXTURES as FX, mockWorkspaceSettings } from "./mock-clockify-server.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const matrix = path.join(root, "spec/evidence/role-access-matrix.json");

async function withMock(roleProfile, run) {
    const mock = createMockClockifyServer(roleProfile ? { roleProfile: { matrix, ...roleProfile } } : {});
    const baseUrl = await mock.listen(0);
    const workspace = baseUrl + "/workspaces/" + mock.workspaceId;
    const call = async (method, url, body) => {
        const response = await fetch(url, { method, headers: body ? { "content-type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
        const text = await response.text();
        return { status: response.status, body: text ? JSON.parse(text) : null };
    };
    try {
        return await run({ mock, baseUrl, workspace, call });
    } finally {
        await mock.close();
    }
}

const DENIED = { message: "Access Denied", code: 501 };
const TASK_REQUIRED = { message: "Time entry couldn't be created. Task is either required field or given task is completed", code: 501 };
const PROJECT_REQUIRED = { message: "Time entry couldn't be created. Project is either required field or given project is archived", code: 501 };

test("member in profile b: the task list is refused, the hydrated project list embeds the tasks", async () => {
    await withMock({ role: "member", profile: "b" }, async ({ mock, workspace, call }) => {
        const tasks = await call("GET", workspace + "/projects/" + FX.projects.joined.id + "/tasks");
        assert.equal(tasks.status, 403);
        assert.deepEqual(tasks.body, DENIED);
        assert.equal((await call("GET", workspace + "/projects/" + FX.projects.public.id + "/tasks")).status, 403);

        const hydrated = await call("GET", workspace + "/projects?hydrated=true");
        assert.equal(hydrated.status, 200);
        assert.deepEqual(hydrated.body.map((project) => project.name), [FX.projects.joined.name, FX.projects.public.name]);
        assert.deepEqual(hydrated.body.map((project) => project.tasks.map((task) => task.name)), [[FX.tasks.joined.name], [FX.tasks.public.name]]);

        const one = await call("GET", workspace + "/projects/" + FX.projects.joined.id + "/tasks/" + FX.tasks.joined.id);
        assert.equal(one.status, 200);
        assert.equal(one.body.name, FX.tasks.joined.name);

        assert.deepEqual(mock.requests.map((request) => [request.method, request.status, request.case]), [
            ["GET", 403, "tasks.list_joined"],
            ["GET", 403, "tasks.list_public"],
            ["GET", 200, "projects.list_hydrated"],
            ["GET", 200, "task.get_joined"],
        ]);
        assert.equal(mock.requests[0].path, "/workspaces/" + mock.workspaceId + "/projects/" + FX.projects.joined.id + "/tasks");
    });
});

test("member in profile b: Task required refuses a finished entry and the stop of a timer, not the start", async () => {
    await withMock({ role: "member", profile: "b" }, async ({ mock, workspace, call }) => {
        const entry = { start: "2026-12-01T09:00:00Z", end: "2026-12-01T10:00:00Z", projectId: FX.projects.joined.id };
        const withoutTask = await call("POST", workspace + "/time-entries", entry);
        assert.equal(withoutTask.status, 400);
        assert.deepEqual(withoutTask.body, TASK_REQUIRED);
        assert.equal((await call("POST", workspace + "/time-entries", { ...entry, taskId: FX.tasks.joined.id, description: "done" })).status, 201);
        const withoutProject = await call("POST", workspace + "/time-entries", { start: entry.start, end: entry.end });
        assert.deepEqual([withoutProject.status, withoutProject.body], [400, PROJECT_REQUIRED]);
        const hidden = await call("POST", workspace + "/time-entries", { ...entry, projectId: FX.projects.hidden.id, taskId: FX.tasks.hidden.id });
        assert.deepEqual([hidden.status, hidden.body], [400, { message: "You dont have a permission for that project.", code: 501 }]);

        const timer = await call("POST", workspace + "/time-entries", { start: new Date().toISOString(), projectId: FX.projects.joined.id });
        assert.equal(timer.status, 201);
        const stop = await call("PATCH", workspace + "/user/" + mock.userId + "/time-entries", { end: new Date().toISOString() });
        assert.deepEqual([stop.status, stop.body], [400, TASK_REQUIRED]);
        assert.equal((await call("PUT", workspace + "/time-entries/" + timer.body.id, { start: timer.body.timeInterval.start, projectId: FX.projects.joined.id, taskId: FX.tasks.joined.id })).status, 200);
        assert.equal((await call("PATCH", workspace + "/user/" + mock.userId + "/time-entries", { end: new Date().toISOString() })).status, 200);

        const own = await call("GET", workspace + "/user/" + mock.userId + "/time-entries?hydrated=true");
        assert.equal(own.status, 200);
        const fixture = own.body.find((row) => row.id === FX.entries.own.id);
        assert.equal(fixture.project.name, FX.projects.joined.name);
        assert.equal(fixture.task.name, FX.tasks.joined.name);
    });
});

test("member in profile f: Tag and Description required refuse a finished entry and the stop of a timer, not the start", async () => {
    await withMock({ role: "member", profile: "f" }, async ({ mock, baseUrl, workspace, call }) => {
        const settings = (await call("GET", baseUrl + "/workspaces")).body[0].workspaceSettings;
        assert.deepEqual([settings.forceTags, settings.forceDescription, settings.forceTasks], [true, true, false]);
        const entry = { start: "2024-01-09T09:00:00Z", end: "2024-01-09T10:00:00Z", projectId: FX.projects.joined.id, taskId: FX.tasks.joined.id };
        const tagId = (await call("GET", workspace + "/tags")).body[0].id;

        const noTag = await call("POST", workspace + "/time-entries", { ...entry, description: "written up" });
        assert.equal(noTag.status, 400);
        assert.match(noTag.body.message, /Tags are either required/);
        const noDescription = await call("POST", workspace + "/time-entries", { ...entry, tagIds: [tagId] });
        assert.equal(noDescription.status, 400);
        assert.match(noDescription.body.message, /Description is required field/);
        assert.equal((await call("POST", workspace + "/time-entries", { ...entry, description: "written up", tagIds: [tagId] })).status, 201);

        assert.equal((await call("POST", workspace + "/time-entries", { start: new Date().toISOString(), projectId: FX.projects.joined.id })).status, 201);
        const stop = await call("PATCH", workspace + "/user/" + mock.userId + "/time-entries", { end: new Date().toISOString() });
        assert.equal(stop.status, 400);
        assert.match(stop.body.message, /Description is required field/);
        assert.deepEqual(mock.requests.slice(-5).map((entry) => entry.case), [
            "entry.create_past_without_tag",
            "entry.create_past_without_description",
            "entry.create_past_with_tag_and_description",
            "timer.start_without_tag_or_description",
            "timer.stop_without_tag_or_description",
        ]);
    });
});

test("routes measured once per role: a member is refused the invoice numbers, a project's schedule and the change feed", async () => {
    await withMock({ role: "member", profile: "a" }, async ({ mock, workspace, call }) => {
        assert.equal((await call("POST", workspace + "/invoices/info", { page: 1, pageSize: 50 })).status, 403);
        assert.equal((await call("GET", workspace + "/scheduling/assignments/projects/totals/" + FX.projects.joined.id + "?start=2024-01-01T00:00:00Z&end=2024-01-31T00:00:00Z")).status, 403);
        assert.equal((await call("GET", workspace + "/entities/updated?type=PROJECTS")).status, 403);
        assert.equal((await call("POST", workspace + "/reports/weekly", { weeklyFilter: { group: "USER", subgroup: "TIME" } })).status, 200);
        assert.equal((await call("POST", workspace + "/reports/attendance", {})).status, 200);
        assert.equal((await call("POST", workspace + "/users/info", { page: 1, pageSize: 50 })).status, 200);
        assert.equal((await call("GET", workspace + "/projects/" + FX.projects.joined.id + "/custom-fields")).status, 200);
        assert.deepEqual(mock.requests.slice(0, 3).map((entry) => entry.case), ["invoices.info", "scheduling.project_totals_joined", "entities.updated"]);
    });
    await withMock({ role: "project_manager", profile: "a" }, async ({ workspace, call }) => {
        assert.equal((await call("GET", workspace + "/scheduling/assignments/projects/totals/" + FX.projects.joined.id)).status, 200);
    });
});

test("member in profile c: creating a task, a tag, a client and a project is refused", async () => {
    await withMock({ role: "member", profile: "c" }, async ({ workspace, call }) => {
        const task = await call("POST", workspace + "/projects/" + FX.projects.joined.id + "/tasks", { name: "New task" });
        assert.deepEqual([task.status, task.body], [403, DENIED]);
        for (const route of ["/tags", "/clients", "/projects"]) assert.equal((await call("POST", workspace + route, { name: "New" })).status, 403);
        assert.equal((await call("GET", workspace + "/projects/" + FX.projects.joined.id + "/tasks")).status, 200);
    });
    await withMock({ role: "member", profile: "a" }, async ({ workspace, call }) => {
        const created = await call("POST", workspace + "/projects/" + FX.projects.joined.id + "/tasks", { name: "New task" });
        assert.equal(created.status, 201);
        const duplicate = await call("POST", workspace + "/projects/" + FX.projects.joined.id + "/tasks", { name: "New task" });
        assert.deepEqual([duplicate.status, duplicate.body], [400, { message: "Task with name 'New task' already exists", code: 501 }]);
    });
});

test("approvals list: a team manager reads it, a member is refused", async () => {
    await withMock({ role: "team_manager", profile: "a" }, async ({ workspace, call }) => {
        const listed = await call("GET", workspace + "/approval-requests?status=PENDING");
        assert.equal(listed.status, 200);
        assert.equal(listed.body[0].approvalRequest.id, FX.otherApprovalRequestId);
        assert.equal((await call("PATCH", workspace + "/approval-requests/" + FX.otherApprovalRequestId, { state: "APPROVED" })).status, 200);
    });
    await withMock({ role: "member", profile: "a" }, async ({ workspace, call }) => {
        const listed = await call("GET", workspace + "/approval-requests?status=PENDING");
        assert.deepEqual([listed.status, listed.body], [403, DENIED]);
        assert.equal((await call("PATCH", workspace + "/approval-requests/" + FX.otherApprovalRequestId, { state: "APPROVED" })).status, 403);
        assert.equal((await call("POST", workspace + "/approval-requests", { period: "WEEKLY", periodStart: "2026-11-30T00:00:00Z" })).status, 201);
    });
});

test("visibility: the owner sees three projects, the other roles two; a profile inherits profile a", async () => {
    await withMock({ role: "owner", profile: "a" }, async ({ workspace, call }) => {
        assert.deepEqual((await call("GET", workspace + "/projects")).body.map((project) => project.name), [FX.projects.joined.name, FX.projects.hidden.name, FX.projects.public.name]);
        assert.equal((await call("GET", workspace + "/projects/" + FX.projects.hidden.id)).status, 200);
    });
    for (const role of ["member", "project_manager", "team_manager"]) {
        await withMock({ role, profile: "d" }, async ({ mock, workspace, call }) => {
            assert.deepEqual((await call("GET", workspace + "/projects")).body.map((project) => project.name), [FX.projects.joined.name, FX.projects.public.name]);
            assert.deepEqual((await call("GET", workspace + "/projects?users=" + mock.userId + "&contains-user=true")).body.map((project) => project.name), [FX.projects.joined.name]);
            assert.equal((await call("GET", workspace + "/projects/" + FX.projects.hidden.id)).status, 403);
            assert.equal((await call("GET", workspace + "/projects?name=Hidden")).body.length, 0);
        });
    }
    await withMock({ role: "project_manager", profile: "a" }, async ({ workspace, call }) => {
        assert.equal((await call("PUT", workspace + "/projects/" + FX.projects.joined.id, { name: FX.projects.joined.name, note: "edited" })).status, 200);
    });
    await withMock({ role: "member", profile: "a" }, async ({ workspace, call }) => {
        assert.equal((await call("PUT", workspace + "/projects/" + FX.projects.joined.id, { name: FX.projects.joined.name, note: "edited" })).status, 403);
    });
});

test("workspace settings follow the profile", async () => {
    assert.deepEqual(
        Object.fromEntries(["forceProjects", "forceTasks", "forceTags", "forceDescription", "onlyAdminsSeeBillableRates", "adminOnlyPages", "lockTimeEntries", "timeTrackingMode"].map((key) => [key, mockWorkspaceSettings("a")[key]])),
        { forceProjects: true, forceTasks: false, forceTags: false, forceDescription: false, onlyAdminsSeeBillableRates: true, adminOnlyPages: [], lockTimeEntries: null, timeTrackingMode: "DEFAULT" },
    );
    await withMock({ role: "member", profile: "b" }, async ({ mock, baseUrl, workspace, call }) => {
        const listed = await call("GET", baseUrl + "/workspaces");
        assert.equal(listed.body[0].workspaceSettings.forceTasks, true);
        assert.deepEqual(listed.body[0].workspaceSettings.adminOnlyPages, ["PROJECT"]);
        assert.equal((await call("GET", workspace)).body.workspaceSettings.forceTasks, true);
        assert.equal((await call("GET", baseUrl + "/user")).body.id, mock.userId);
    });
    const c = mockWorkspaceSettings("c");
    assert.deepEqual([c.onlyAdminsCreateProject, c.onlyAdminsCreateTag, c.onlyAdminsCreateTask], [true, true, true]);
    assert.deepEqual(c.entityCreationPermissions, { whoCanCreateProjectsAndClients: "ADMINS", whoCanCreateTags: "ADMINS", whoCanCreateTasks: "ADMINS" });
    const d = mockWorkspaceSettings("d");
    assert.deepEqual([d.onlyAdminsSeeAllTimeEntries, d.onlyAdminsSeePublicProjectsEntries, d.onlyAdminsSeeDashboard], [true, true, true]);
    const e = mockWorkspaceSettings("e");
    assert.deepEqual([e.adminOnlyPages, e.onlyAdminsSeeProjectStatus, e.onlyAdminsSeeDashboard], [["TEAM", "REPORTS"], true, true]);
});

test("profile g: the two switches open the assignment list and, for a team manager, another user's time", async () => {
    const range = "?start=2024-01-01T00:00:00Z&end=2024-01-31T00:00:00Z";
    const entry = { start: "2024-01-11T11:00:00Z", end: "2024-01-11T12:00:00Z", projectId: FX.projects.public.id, description: "for a teammate" };
    const answers = {};
    for (const [role, profile] of [["member", "a"], ["member", "g"], ["team_manager", "a"], ["team_manager", "g"]]) {
        await withMock({ role, profile }, async ({ mock, workspace, call }) => {
            const listed = await call("GET", workspace + "/scheduling/assignments/all" + range);
            const created = await call("POST", workspace + "/user/" + FX.otherUserId + "/time-entries", entry);
            answers[role + "/" + profile] = [listed.status, mock.requests.at(-2).case, created.status, mock.requests.at(-1).case];
        });
    }
    assert.deepEqual(answers, {
        "member/a": [403, "scheduling.assignments_list", 403, "entry.create_for_other"],
        "member/g": [200, "scheduling.assignments_list_switch_on", 403, "entry.create_for_other_switch_on"],
        "team_manager/a": [403, "scheduling.assignments_list", 403, "entry.create_for_other"],
        "team_manager/g": [200, "scheduling.assignments_list_switch_on", 201, "entry.create_for_other_switch_on"],
    });
    const g = mockWorkspaceSettings("g");
    assert.deepEqual([g.canManagerEditUsersTime, g.schedulingSettings.everyoneCanSeeAllAssignments], [true, true]);
    const a = mockWorkspaceSettings("a");
    assert.deepEqual([a.canManagerEditUsersTime, a.schedulingSettings.everyoneCanSeeAllAssignments], [false, false]);
});

test("sharing a report: the owner makes, reads and deletes one; the other roles are refused in Clockify's words", async () => {
    const report = { name: "Week 2", type: "SUMMARY", isPublic: false, filter: { exportType: "JSON_V1", dateRangeStart: "2099-06-01T00:00:00Z", dateRangeEnd: "2099-06-08T00:00:00Z", summaryFilter: { groups: ["USER"] } } };
    await withMock({ role: "owner", profile: "a" }, async ({ mock, baseUrl, workspace, call }) => {
        const made = await call("POST", workspace + "/shared-reports", report);
        assert.deepEqual([made.status, made.body.name, mock.requests.at(-1).case], [200, "Week 2", "shared_report.create_own"]);
        const read = await call("GET", baseUrl + "/shared-reports/" + made.body.id + "?exportType=JSON_V1");
        assert.deepEqual([read.status, read.body.filters.name, mock.requests.at(-1).case], [200, "Week 2", "shared_report.view_own"]);
        assert.equal((await call("GET", workspace + "/shared-reports")).body.count, 1);
        const gone = await call("DELETE", workspace + "/shared-reports/" + made.body.id);
        assert.deepEqual([gone.status, mock.requests.at(-1).case], [204, "shared_report.delete_own"]);
        assert.equal((await call("GET", workspace + "/shared-reports")).body.count, 0);
    });
    for (const role of ["member", "project_manager", "team_manager"]) {
        for (const profile of ["a", "d"]) {
            await withMock({ role, profile }, async ({ mock, workspace, call }) => {
                const refused = await call("POST", workspace + "/shared-reports", report);
                assert.deepEqual([refused.status, refused.body, mock.requests.at(-1).case], [403, { message: "You don't have a permission for that action", code: 403 }, "shared_report.create_own"], role + "/" + profile);
                assert.equal((await call("GET", workspace + "/shared-reports")).body.count, 0);
            });
        }
    }
});

test("the routes measured last: own entries in bulk, a rate on a project, assignments, single reads, the withdrawal of an approval", async () => {
    const RATES_OFF = { message: "Action not allowed. Enable rates in your workspace settings.", code: 501 };
    const UNKNOWN = "5f5f5f5f5f5f5f5f5f5f5f5f";
    const rate = (workspace) => workspace + "/projects/" + FX.projects.joined.id + "/users/" + FX.otherUserId + "/hourly-rate";
    const assignment = { userId: FX.otherUserId, projectId: FX.projects.joined.id, start: "2099-06-01T00:00:00Z", end: "2099-06-03T00:00:00Z", hoursPerDay: 1 };
    await withMock({ role: "owner", profile: "a" }, async ({ mock, workspace, call }) => {
        const entry = { id: FX.entries.own.id, start: "2099-06-05T09:00:00Z", end: "2099-06-05T11:00:00Z", description: "Edited in bulk" };
        const bulk = await call("PUT", workspace + "/user/" + mock.userId + "/time-entries", [entry]);
        assert.deepEqual([bulk.status, bulk.body.map((item) => item.description), mock.requests.at(-1).case], [200, ["Edited in bulk"], "entries.bulk_edit_own"]);
        const copy = await call("POST", workspace + "/user/" + mock.userId + "/time-entries/" + FX.entries.own.id + "/duplicate");
        assert.deepEqual([copy.status, copy.body.description, copy.body.id !== FX.entries.own.id, mock.requests.at(-1).case], [201, "Edited in bulk", true, "entry.duplicate_own"]);
        const rated = await call("PUT", rate(workspace), { amount: 100 });
        assert.deepEqual([rated.status, rated.body.id, mock.requests.at(-1).case], [200, FX.projects.joined.id, "project.user_rate_set"]);
        const made = await call("POST", workspace + "/scheduling/assignments/recurring", assignment);
        assert.deepEqual([made.status, made.body.length, made.body[0].hoursPerDay, mock.requests.at(-1).case], [201, 1, 1, "assignment.create"]);
        const changed = await call("PATCH", workspace + "/scheduling/assignments/recurring/" + made.body[0].id, { start: assignment.start, end: assignment.end, hoursPerDay: 2 });
        assert.deepEqual([changed.status, changed.body[0].hoursPerDay, mock.requests.at(-1).case], [200, 2, "assignment.update"]);
        const gone = await call("DELETE", workspace + "/scheduling/assignments/recurring/" + made.body[0].id);
        assert.deepEqual([gone.status, mock.state.assignments.length, mock.requests.at(-1).case], [200, 0, "assignment.delete"]);
        const client = await call("GET", workspace + "/clients/" + FX.client.id);
        assert.deepEqual([client.status, client.body.name, mock.requests.at(-1).case], [200, FX.client.name, "client.get"]);
        const invoice = await call("GET", workspace + "/invoices/" + UNKNOWN);
        assert.deepEqual([invoice.status, invoice.body, mock.requests.at(-1).case], [400, { message: "Invoice doesn't belong to Workspace", code: 501 }, "invoice.get_unknown"]);
        const webhook = await call("GET", workspace + "/webhooks/" + UNKNOWN);
        assert.deepEqual([webhook.status, webhook.body, mock.requests.at(-1).case], [400, { message: "Webhook doesn't belong to Workspace", code: 501 }, "webhook.get_unknown"]);
    });
    for (const role of ["member", "team_manager"]) {
        await withMock({ role, profile: "a" }, async ({ mock, workspace, call }) => {
            const refusedRate = await call("PUT", rate(workspace), { amount: 100 });
            assert.deepEqual([refusedRate.status, refusedRate.body, mock.requests.at(-1).case], [403, DENIED, "project.user_rate_set"], role);
            const refused = await call("POST", workspace + "/scheduling/assignments/recurring", assignment);
            assert.deepEqual([refused.status, refused.body, mock.requests.at(-1).case], [403, DENIED, "assignment.create"], role);
            assert.equal((await call("GET", workspace + "/clients/" + FX.client.id)).status, 200, role);
            for (const kind of ["invoices", "webhooks"]) {
                const single = await call("GET", workspace + "/" + kind + "/" + UNKNOWN);
                assert.deepEqual([single.status, single.body], [403, DENIED], role + " " + kind);
            }
        });
    }
    await withMock({ role: "project_manager", profile: "a" }, async ({ mock, workspace, call }) => {
        const refusedRate = await call("PUT", rate(workspace), { amount: 100 });
        assert.deepEqual([refusedRate.status, refusedRate.body, mock.requests.at(-1).case], [403, RATES_OFF, "project.user_rate_set"]);
        const made = await call("POST", workspace + "/scheduling/assignments/recurring", assignment);
        assert.deepEqual([made.status, mock.requests.at(-1).case], [201, "assignment.create"]);
        const withdrawn = await call("PATCH", workspace + "/approval-requests/" + FX.otherApprovalRequestId, { state: "WITHDRAWN_APPROVAL" });
        assert.deepEqual([withdrawn.status, withdrawn.body, mock.requests.at(-1).case], [403, DENIED, "approval.withdraw_approval_other"]);
    });
    await withMock({ role: "project_manager", profile: "h" }, async ({ mock, workspace, call }) => {
        const rated = await call("PUT", rate(workspace), { amount: 100 });
        assert.deepEqual([rated.status, mock.requests.at(-1).case], [200, "project.user_rate_set_switch_on"]);
    });
    await withMock({ role: "team_manager", profile: "a" }, async ({ mock, workspace, call }) => {
        const withdrawn = await call("PATCH", workspace + "/approval-requests/" + FX.otherApprovalRequestId, { state: "WITHDRAWN_APPROVAL" });
        assert.deepEqual([withdrawn.status, withdrawn.body.status.state, mock.requests.at(-1).case], [200, "WITHDRAWN_APPROVAL", "approval.withdraw_approval_other"]);
    });
});

test("profile g: a team manager edits and deletes another user's entry, and the totals of a project stay refused", async () => {
    const totals = (workspace) => workspace + "/scheduling/assignments/projects/totals/" + FX.projects.public.id + "?start=2099-06-01T00:00:00Z&end=2099-06-08T00:00:00Z";
    await withMock({ role: "team_manager", profile: "g" }, async ({ mock, workspace, call }) => {
        const edited = await call("PUT", workspace + "/time-entries/" + FX.entries.other.id, { start: "2099-06-05T09:00:00Z", end: "2099-06-05T10:00:00Z", description: "Edited by the manager", projectId: FX.projects.joined.id, taskId: FX.tasks.joined.id });
        assert.deepEqual([edited.status, edited.body.description, mock.requests.at(-1).case], [200, "Edited by the manager", "entry.update_other_switch_on"]);
        const refused = await call("GET", totals(workspace));
        assert.deepEqual([refused.status, refused.body, mock.requests.at(-1).case], [403, DENIED, "scheduling.project_totals_switch_on"]);
        const gone = await call("DELETE", workspace + "/time-entries/" + FX.entries.other.id);
        assert.deepEqual([gone.status, mock.state.entries.some((item) => item.id === FX.entries.other.id), mock.requests.at(-1).case], [204, false, "entry.delete_other_switch_on"]);
    });
    await withMock({ role: "member", profile: "g" }, async ({ mock, workspace, call }) => {
        const refused = await call("GET", totals(workspace));
        assert.deepEqual([refused.status, mock.requests.at(-1).case], [403, "scheduling.project_totals_switch_on"]);
        const edit = await call("PUT", workspace + "/time-entries/" + FX.entries.other.id, { start: "2099-06-05T09:00:00Z", end: "2099-06-05T10:00:00Z", description: "No", projectId: FX.projects.joined.id, taskId: FX.tasks.joined.id });
        assert.deepEqual([edit.status, mock.requests.at(-1).case], [403, "entry.update_other"]);
    });
});

test("a route without a matrix case is a 404 for a member and is logged with case null", async () => {
    await withMock({ role: "member", profile: "a" }, async ({ mock, workspace, call }) => {
        const answer = await call("DELETE", workspace + "/custom-fields/" + FX.customField.id);
        assert.deepEqual([answer.status, answer.body], [404, { code: "not_found", message: "Mock route not found" }]);
        assert.deepEqual(mock.requests.at(-1), { method: "DELETE", path: "/workspaces/" + mock.workspaceId + "/custom-fields/" + FX.customField.id, status: 404, case: null });
    });
    assert.throws(() => createMockClockifyServer({ roleProfile: { matrix, role: "admin", profile: "a" } }), /mock role must be one of/);
    assert.throws(() => createMockClockifyServer({ roleProfile: { matrix, role: "member", profile: "z" } }), /mock profile must be one of/);
});

test("default mode is unchanged", async () => {
    await withMock(null, async ({ mock, baseUrl, workspace, call }) => {
        assert.equal(mock.role, null);
        assert.equal(mock.fixtures, null);
        assert.deepEqual((await call("GET", baseUrl + "/user")).body, { id: mock.userId, email: "mock@example.com", name: "Mock User" });
        assert.deepEqual((await call("GET", baseUrl + "/workspaces")).body, [{ id: mock.workspaceId, name: "Mock Workspace" }]);
        assert.deepEqual((await call("GET", workspace + "/tags")).body, [
            { id: "000000000000000000000101", name: "Deep Work", archived: false },
            { id: "000000000000000000000102", name: "Review", archived: false },
        ]);
        assert.deepEqual((await call("GET", workspace + "/projects")).body, [{ id: "000000000000000000000301", name: "Website", archived: false, clientId: "000000000000000000000201" }]);
        assert.deepEqual((await call("GET", workspace + "/projects/000000000000000000000301/tasks")).body, []);
        assert.equal((await call("POST", workspace + "/projects/000000000000000000000301/tasks", { name: "Any" })).status, 201);
        const missing = await call("GET", workspace + "/approval-requests");
        assert.deepEqual([missing.status, missing.body], [404, { code: "not_found", message: "Mock route not found" }]);
        assert.deepEqual(mock.requests[0], { method: "GET", path: "/user", status: 200 });
    });
});

test("the routes behind the remaining web app actions answer as each role was measured", async () => {
    const RATES_OFF = { message: "Action not allowed. Enable rates in your workspace settings.", code: 501 };
    const TYPE_MISSING = { message: "type is null but nullable is false", code: 501 };
    const period = { period: "WEEKLY", periodStart: "2099-06-01T00:00:00Z" };
    const expenseFor = (workspace, userId) => {
        const form = new FormData();
        for (const [name, value] of Object.entries({ amount: "12.5", categoryId: FX.expenseCategory.id, date: "2099-06-03T00:00:00Z", userId, projectId: FX.projects.joined.id, notes: "For a team member" })) form.set(name, value);
        return fetch(workspace + "/expenses", { method: "POST", body: form });
    };
    for (const role of ["member", "team_manager", "project_manager"]) {
        await withMock({ role, profile: "a" }, async ({ mock, workspace, call }) => {
            const manager = role === "project_manager";
            const team = role === "team_manager";
            const joined = workspace + "/projects/" + FX.projects.joined.id;
            const check = async (method, url, body, status, caseId, errorBody = DENIED) => {
                const response = await call(method, url, body);
                assert.deepEqual([response.status, mock.requests.at(-1).case], [status, caseId], role + " " + caseId);
                if (status >= 400) assert.deepEqual(response.body, errorBody, role + " " + caseId);
                return response;
            };
            await check("PUT", workspace + "/tags/" + FX.tag.id, { name: "Edited" }, 403, "tag.update");
            await check("DELETE", workspace + "/tags/" + FX.tag.id, undefined, 403, "tag.delete");
            await check("PUT", workspace + "/clients/" + FX.client.id, { name: "Edited", archived: true }, 403, "client.update");
            await check("DELETE", workspace + "/clients/" + FX.client.id, undefined, 403, "client.delete");
            await check("POST", workspace + "/expenses/categories", { name: "Meals" }, 403, "expense_category.create");
            assert.deepEqual([mock.state.tags.length, mock.state.clients.length], [1, 1], role);

            const task = await call("POST", joined + "/tasks", { name: "To delete" });
            assert.equal(task.status, 201, role);
            await check("DELETE", joined + "/tasks/" + task.body.id, undefined, manager ? 200 : 403, "task.delete");
            const rateBody = manager ? RATES_OFF : DENIED;
            await check("PUT", joined + "/tasks/" + FX.tasks.joined.id + "/hourly-rate", { amount: 100 }, 403, "task.rate_set", rateBody);
            await check("PUT", joined + "/tasks/" + FX.tasks.joined.id + "/cost-rate", { amount: 100 }, 403, "task.cost_rate_set", rateBody);
            await check("PUT", joined + "/users/" + mock.userId + "/cost-rate", { amount: 100 }, 403, "project.user_cost_rate_set", rateBody);
            const template = await check("PATCH", joined + "/template", { isTemplate: true }, 200, "project.template_set");
            assert.equal(template.body.template, true, role);
            await check("PATCH", joined + "/memberships", { memberships: [{ userId: mock.userId }] }, manager ? 200 : 403, "project.memberships_replace");
            await check("DELETE", workspace + "/projects/" + FX.projects.public.id, undefined, 403, "project.delete_not_managed");

            const submitted = await call("POST", workspace + "/approval-requests", period);
            assert.equal(submitted.status, 201, role);
            await check("POST", workspace + "/approval-requests/resubmit-entries-for-approval", period, 400, "approval.resubmit_own_without_type", TYPE_MISSING);
            const added = await check("POST", workspace + "/approval-requests/resubmit-entries-for-approval", { ...period, type: "TIMESHEET" }, 200, "approval.resubmit_own");
            assert.equal(added.body.id, submitted.body.id, role);
            const expenses = await check("POST", workspace + "/approval-requests/EXPENSE", period, 201, "approval.submit_own_expense");
            assert.equal(expenses.body.type, "EXPENSE", role);

            await check("POST", workspace + "/approval-requests/users/" + FX.otherUserId, period, team ? 201 : 403, "approval.submit_for_other");
            const expense = await expenseFor(workspace, FX.otherUserId);
            assert.deepEqual([expense.status, mock.requests.at(-1).case], [403, "expense.create_for_other"], role);
            const dayOff = { note: "For a team member", timeOffPeriod: { period: { start: "2099-06-10", days: 1 } } };
            await check("POST", workspace + "/time-off/policies/" + FX.policy.id + "/users/" + FX.otherUserId + "/requests", dayOff, team ? 200 : 403, "time_off.request_for_other");
            await check("PATCH", workspace + "/time-off/balance/policy/" + FX.policy.id, { note: "More", userIds: [FX.otherUserId], value: 1 }, 403, "time_off.balance_change");
            await check("POST", workspace + "/time-off/policies", { name: "Another policy" }, 403, "time_off.policy_create");
            await check("POST", workspace + "/user-groups", { name: "Another group" }, 403, "group.create");
            await check("PUT", workspace + "/user-groups/" + FX.group.id, { name: FX.group.name }, 403, "group.update");
            await check("POST", workspace + "/user-groups/" + FX.group.id + "/users", { userId: FX.otherUserId }, 403, "group.add_user");
            await check("DELETE", workspace + "/user-groups/" + FX.group.id, undefined, 403, "group.delete");
            await check("PUT", workspace + "/users/5f5f5f5f5f5f5f5f5f5f5f5f/hourly-rate", { amount: 100 }, 403, "user.rate_set_unknown");

            if (manager) await check("DELETE", joined, undefined, 200, "project.delete_managed");
            assert.equal(mock.state.projects.some((item) => item.id === FX.projects.joined.id), !manager, role);
        });
    }
});

test("with their switches on: a team manager keeps a team member's expenses, a project manager sets every rate and approves", async () => {
    await withMock({ role: "team_manager", profile: "g" }, async ({ mock, workspace }) => {
        const form = (fields) => {
            const body = new FormData();
            for (const [name, value] of Object.entries(fields)) body.set(name, value);
            return body;
        };
        const fields = { amount: "12.5", categoryId: FX.expenseCategory.id, date: "2099-06-03T00:00:00Z", userId: FX.otherUserId, projectId: FX.projects.joined.id, notes: "For a team member" };
        const made = await fetch(workspace + "/expenses", { method: "POST", body: form(fields) });
        const expense = await made.json();
        assert.deepEqual([made.status, expense.userId, mock.requests.at(-1).case], [201, FX.otherUserId, "expense.create_for_other_switch_on"]);
        const changed = await fetch(workspace + "/expenses/" + expense.id, { method: "PUT", body: form({ ...fields, notes: "Edited", changeFields: "NOTES" }) });
        assert.deepEqual([changed.status, (await changed.json()).notes, mock.requests.at(-1).case], [200, "Edited", "expense.update_other_switch_on"]);
        const gone = await fetch(workspace + "/expenses/" + expense.id, { method: "DELETE" });
        assert.deepEqual([gone.status, mock.requests.at(-1).case], [200, "expense.delete_other_switch_on"]);
    });
    await withMock({ role: "project_manager", profile: "h" }, async ({ mock, workspace, call }) => {
        const joined = workspace + "/projects/" + FX.projects.joined.id;
        for (const [route, caseId] of [
            ["/tasks/" + FX.tasks.joined.id + "/hourly-rate", "task.rate_set_switch_on"],
            ["/tasks/" + FX.tasks.joined.id + "/cost-rate", "task.cost_rate_set_switch_on"],
            ["/users/" + mock.userId + "/cost-rate", "project.user_cost_rate_set_switch_on"],
        ]) {
            const rated = await call("PUT", joined + route, { amount: 100 });
            assert.deepEqual([rated.status, mock.requests.at(-1).case], [200, caseId]);
        }
    });
    await withMock({ role: "project_manager", profile: "i" }, async ({ mock, workspace, call }) => {
        const pending = await call("GET", workspace + "/approval-requests?status=PENDING");
        assert.deepEqual([pending.status, pending.body.length, mock.requests.at(-1).case], [200, 1, "approvals.list_pending_switch_on"]);
        const approved = await call("PATCH", workspace + "/approval-requests/" + FX.otherApprovalRequestId, { state: "APPROVED" });
        assert.deepEqual([approved.status, approved.body.status.state, mock.requests.at(-1).case], [200, "APPROVED", "approval.approve_other_switch_on"]);
        const withdrawn = await call("PATCH", workspace + "/approval-requests/" + FX.otherApprovalRequestId, { state: "WITHDRAWN_APPROVAL" });
        assert.deepEqual([withdrawn.status, mock.requests.at(-1).case], [200, "approval.withdraw_approval_other_switch_on"]);
    });
});

test("the owner adds a user to a group, with a body that two routes may read in turn", async () => {
    await withMock({ role: "owner", profile: "a" }, async ({ workspace }) => {
        const response = await fetch(workspace + "/user-groups/" + FX.group.id + "/users", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ userId: FX.otherUserId }),
            signal: AbortSignal.timeout(3000),
        });
        assert.equal(response.status, 200);
        assert.ok((await response.json()).userIds.includes(FX.otherUserId));
    });
});

test("a project of others, the rate of a project and another user's submitted week answer as each role was measured", async () => {
    const TYPE_MISSING = { message: "type is null but nullable is false", code: 501 };
    const NO_PERMISSION = { message: "You don't have permission to perform this action.", code: 403 };
    const period = { period: "WEEKLY", periodStart: "2099-06-01T00:00:00Z" };
    for (const role of ["member", "team_manager", "project_manager"]) {
        await withMock({ role, profile: "a" }, async ({ mock, workspace, call }) => {
            const joined = workspace + "/projects/" + FX.projects.joined.id;
            const others = await call("PUT", workspace + "/projects/" + FX.projects.public.id, { name: FX.projects.public.name, isPublic: true, note: "Edited" });
            assert.deepEqual([others.status, others.body, mock.requests.at(-1).case], [403, DENIED, "project.update_not_managed"], role);
            const rated = await call("PUT", joined, { name: FX.projects.joined.name, isPublic: false, hourlyRate: { amount: 4321 } });
            assert.deepEqual([rated.status, rated.body, mock.requests.at(-1).case], [403, role === "project_manager" ? NO_PERMISSION : DENIED, "project.rate_set"], role);
            if (role === "project_manager") {
                const plain = await call("PUT", joined, { name: FX.projects.joined.name, isPublic: false, note: "Edited" });
                assert.deepEqual([plain.status, mock.requests.at(-1).case], [200, "project.update_joined"]);
            }
            const week = workspace + "/approval-requests/users/" + FX.otherUserId + "/resubmit-entries-for-approval";
            const untyped = await call("POST", week, period);
            assert.deepEqual([untyped.status, untyped.body, mock.requests.at(-1).case], [400, TYPE_MISSING, "approval.resubmit_for_other_without_type"], role);
            const typed = await call("POST", week, { ...period, type: "TIMESHEET" });
            assert.deepEqual([typed.status, mock.requests.at(-1).case], [role === "team_manager" ? 200 : 403, "approval.resubmit_for_other"], role);
        });
    }
    await withMock({ role: "owner", profile: "a" }, async ({ workspace, call }) => {
        const group = workspace + "/user-groups/" + FX.group.id;
        const same = await call("PUT", group, { name: FX.group.name });
        assert.deepEqual([same.status, same.body], [400, { message: "User group with name '" + FX.group.name + "' already exists", code: 501 }]);
        const renamed = await call("PUT", group, { name: "Renamed" });
        assert.deepEqual([renamed.status, renamed.body.name], [200, "Renamed"]);
        const unknown = await call("PUT", workspace + "/users/5f5f5f5f5f5f5f5f5f5f5f5f/hourly-rate", { amount: 100 });
        assert.deepEqual([unknown.status, unknown.body], [400, { message: "User doesn't belong to Workspace", code: 501 }]);
    });
});

test("under the switches of another role, a role keeps its refusals", async () => {
    await withMock({ role: "team_manager", profile: "i" }, async ({ mock, workspace, call }) => {
        const pending = await call("GET", workspace + "/approval-requests?status=PENDING");
        assert.deepEqual([pending.status, pending.body, mock.requests.at(-1).case], [403, DENIED, "approvals.list_pending_switch_on"]);
        for (const state of ["APPROVED", "WITHDRAWN_APPROVAL"]) {
            const decided = await call("PATCH", workspace + "/approval-requests/" + FX.otherApprovalRequestId, { state });
            assert.deepEqual([decided.status, mock.requests.at(-1).case], [403, "approval.approve_other_switch_on"], state);
        }
    });
    await withMock({ role: "member", profile: "h" }, async ({ mock, workspace, call }) => {
        const rated = await call("PUT", workspace + "/projects/" + FX.projects.joined.id + "/tasks/" + FX.tasks.joined.id + "/hourly-rate", { amount: 100 });
        assert.deepEqual([rated.status, rated.body, mock.requests.at(-1).case], [403, DENIED, "task.rate_set_switch_on"]);
    });
    await withMock({ role: "project_manager", profile: "g" }, async ({ mock, workspace }) => {
        const body = new FormData();
        for (const [name, value] of Object.entries({ amount: "12.5", categoryId: FX.expenseCategory.id, date: "2099-06-03T00:00:00Z", userId: FX.otherUserId, projectId: FX.projects.joined.id, notes: "For another user" })) body.set(name, value);
        const made = await fetch(workspace + "/expenses", { method: "POST", body });
        assert.deepEqual([made.status, mock.requests.at(-1).case], [403, "expense.create_for_other_switch_on"]);
    });
});

test("a category, a policy, a balance grant and the rate of a user are the owner's and an admin's alone", async () => {
    const adminWrites = (workspace) => {
        const category = workspace + "/expenses/categories/" + FX.expenseCategory.id;
        const policy = workspace + "/time-off/policies/" + FX.policy.id;
        return [
            ["PUT", category, { name: "Edited" }, "expense_category.update"],
            ["PATCH", category + "/status", { archived: true }, "expense_category.archive"],
            ["DELETE", category, undefined, "expense_category.delete"],
            ["PUT", policy, { name: "Edited" }, "time_off.policy_update"],
            ["POST", workspace + "/time-off/balance/assignment", { policyId: FX.policy.id, userIds: [FX.otherUserId], balance: 1 }, "time_off.balance_assignment_create"],
            ["GET", workspace + "/time-off/balance/assignment/user/" + FX.otherUserId + "/policy/" + FX.policy.id, undefined, "time_off.balance_assignments_list"],
            ["PATCH", policy, { status: "ARCHIVED" }, "time_off.policy_archive"],
            ["DELETE", policy, undefined, "time_off.policy_delete"],
        ];
    };
    for (const role of ["member", "project_manager", "team_manager"]) {
        await withMock({ role, profile: "a" }, async ({ mock, workspace, call }) => {
            const before = [mock.state.expenseCategories.length, mock.state.policies.length];
            for (const [method, url, body, caseId] of [...adminWrites(workspace), ["PUT", workspace + "/users/" + FX.otherUserId + "/hourly-rate", { amount: 100 }, "user.rate_set"]]) {
                const response = await call(method, url, body);
                const reads = role === "team_manager" && caseId === "time_off.balance_assignments_list";
                assert.deepEqual([response.status, mock.requests.at(-1).case], [reads ? 200 : 403, caseId], role + " " + caseId);
                if (!reads) assert.deepEqual(response.body, DENIED, role + " " + caseId);
            }
            assert.deepEqual([mock.state.expenseCategories.length, mock.state.policies.length], before, role);
        });
    }
    await withMock({ role: "owner", profile: "a" }, async ({ mock, workspace, call }) => {
        const before = [mock.state.expenseCategories.length, mock.state.policies.length];
        const statuses = [];
        for (const [method, url, body, caseId] of adminWrites(workspace)) {
            const response = await call(method, url, body);
            statuses.push(response.status);
            assert.equal(mock.requests.at(-1).case, caseId);
            if (caseId === "expense_category.update" || caseId === "time_off.policy_update") assert.equal(response.body.name, "Edited");
            if (caseId === "expense_category.archive") assert.equal(response.body.archived, true);
            if (caseId === "time_off.balance_assignments_list") assert.deepEqual([response.body.length, response.body[0].balance, response.body[0].userId], [1, 1, FX.otherUserId]);
        }
        assert.deepEqual(statuses, [200, 200, 204, 200, 201, 200, 200, 200]);
        assert.deepEqual([mock.state.expenseCategories.length, mock.state.policies.length], [before[0] - 1, before[1] - 1]);
    });
});

test("a project manager on a project of others: the template mark and the edit of a task pass, every other write is refused", async () => {
    await withMock({ role: "project_manager", profile: "a" }, async ({ mock, workspace, call }) => {
        const others = workspace + "/projects/" + FX.projects.public.id;
        const task = others + "/tasks/" + FX.tasks.public.id;
        for (const [method, url, body, status, caseId] of [
            ["PATCH", others + "/estimate", { timeEstimate: { active: true, estimate: "PT10H", type: "MANUAL" } }, 403, "project.estimate_not_managed"],
            ["POST", others + "/memberships", { userIds: [FX.otherUserId] }, 403, "project.add_member_not_managed"],
            ["PATCH", others + "/memberships", { memberships: [{ userId: FX.otherUserId }] }, 403, "project.memberships_replace_not_managed"],
            ["PATCH", others + "/template", { isTemplate: true }, 200, "project.template_set_not_managed"],
            ["PUT", others + "/users/" + FX.otherUserId + "/hourly-rate", { amount: 100 }, 403, "project.user_rate_set_not_managed"],
            ["PUT", others + "/users/" + FX.otherUserId + "/cost-rate", { amount: 100 }, 403, "project.user_cost_rate_set_not_managed"],
            ["PUT", task + "/hourly-rate", { amount: 100 }, 403, "task.rate_set_not_managed"],
            ["PUT", task + "/cost-rate", { amount: 100 }, 403, "task.cost_rate_set_not_managed"],
            ["PUT", task, { name: "Edited" }, 200, "task.update_not_managed"],
            ["DELETE", task, undefined, 403, "task.delete_not_managed"],
        ]) {
            const response = await call(method, url, body);
            assert.deepEqual([response.status, mock.requests.at(-1).case], [status, caseId], caseId);
            if (status === 403) assert.deepEqual(response.body, DENIED, caseId);
        }
    });
});

test("with the rates switch on, the manager of a project changes its rate through the project update, and the others do not", async () => {
    const body = { name: FX.projects.joined.name, isPublic: false, hourlyRate: { amount: 4321 } };
    await withMock({ role: "project_manager", profile: "h" }, async ({ mock, workspace, call }) => {
        const rated = await call("PUT", workspace + "/projects/" + FX.projects.joined.id, body);
        assert.deepEqual([rated.status, rated.body.hourlyRate.amount, mock.requests.at(-1).case], [200, 4321, "project.rate_set_switch_on"]);
    });
    for (const role of ["member", "team_manager"]) {
        await withMock({ role, profile: "h" }, async ({ mock, workspace, call }) => {
            const rated = await call("PUT", workspace + "/projects/" + FX.projects.joined.id, body);
            assert.deepEqual([rated.status, rated.body, mock.requests.at(-1).case], [403, DENIED, "project.rate_set_switch_on"], role);
        });
    }
});

test("the routes of the last round answer as measured: entries deleted at once, a group member, the schedule, a shared report, manager rights, a template, profiles, a status, rates and an invoice", async () => {
    const SHARING = { message: "You don't have a permission for that action", code: 403 };
    const start = "2099-06-01T00:00:00Z";
    const end = "2099-06-03T00:00:00Z";
    const ASSIGNMENT = "0000000000000000000000c1";
    const REPORT = "0000000000000000000000c2";
    const seed = (mock) => {
        mock.state.assignments.push({ id: ASSIGNMENT, workspaceId: mock.workspaceId, userId: FX.otherUserId, projectId: FX.projects.joined.id, period: { start, end }, hoursPerDay: 1, published: false });
        mock.state.sharedReports.push({ id: REPORT, workspaceId: mock.workspaceId, name: "Report of the owner", type: "SUMMARY", isPublic: false, filter: {} });
        mock.state.groups.find((item) => item.id === FX.group.id).userIds = [FX.otherUserId];
    };
    const grant = { role: "PROJECT_MANAGER", entityId: FX.projects.joined.id };
    const routes = (workspace, self) => [
        ["DELETE", workspace + "/user/" + FX.otherUserId + "/time-entries?time-entry-ids=" + "0".repeat(24), undefined, "entries.delete_many_other"],
        ["POST", workspace + "/approval-requests/users/" + FX.otherUserId + "/EXPENSE", { period: "WEEKLY", periodStart: "2024-02-04T00:00:00Z" }, "approval.submit_for_other_expense"],
        ["DELETE", workspace + "/user-groups/" + FX.group.id + "/users/" + FX.otherUserId, undefined, "group.remove_user"],
        ["GET", workspace + "/scheduling/assignments/projects/totals?start=" + start + "&end=" + end, undefined, "scheduling.project_totals_all"],
        ["POST", workspace + "/scheduling/assignments/projects/totals", { start, end }, "scheduling.project_totals_search"],
        ["POST", workspace + "/scheduling/assignments/" + ASSIGNMENT + "/copy", { userId: self, seriesUpdateOption: "THIS_ONE" }, "assignment.copy"],
        ["PUT", workspace + "/scheduling/assignments/series/" + ASSIGNMENT, { repeat: false, weeks: 1 }, "assignment.series_change"],
        ["PUT", workspace + "/scheduling/assignments/publish", { start, end, notifyUsers: false }, "assignments.publish"],
        ["PUT", workspace + "/shared-reports/" + REPORT, { name: "Edited" }, "shared_report.update"],
        ["PATCH", workspace + "/member-profile/" + self, { workCapacity: "PT8H" }, "member_profile.update_own"],
        ["PATCH", workspace + "/member-profile/" + FX.otherUserId, { workCapacity: "PT8H" }, "member_profile.update_other"],
        ["PUT", workspace + "/users/" + FX.otherUserId, { status: "ACTIVE" }, "user.status_set"],
        ["PUT", workspace + "/users/" + FX.otherUserId + "/cost-rate", { amount: 100 }, "user.cost_rate_set"],
        ["PUT", workspace + "/hourly-rate", { amount: 0 }, "workspace.rate_set_same"],
        ["PUT", workspace + "/cost-rate", { amount: 0 }, "workspace.cost_rate_set_same"],
        ["POST", workspace + "/invoices", { clientId: FX.client.id, currency: "GBP", issuedDate: start, dueDate: end, number: "RP1" }, "invoice.create"],
        ["POST", workspace + "/users/" + FX.otherUserId + "/roles", grant, "user.role_grant"],
        ["DELETE", workspace + "/users/" + FX.otherUserId + "/roles", grant, "user.role_revoke"],
        ["POST", workspace + "/projects/from-template", { name: "From a template", templateProjectId: FX.projects.public.id, isPublic: false }, "project.create_from_template"],
    ];
    const allowed = {
        member: ["project.create_from_template"],
        project_manager: ["scheduling.project_totals_all", "scheduling.project_totals_search", "assignment.copy", "assignment.series_change", "assignments.publish", "project.create_from_template"],
        team_manager: ["approval.submit_for_other_expense", "project.create_from_template"],
    };
    for (const [role, passes] of Object.entries(allowed)) {
        await withMock({ role, profile: "a" }, async ({ mock, workspace, call }) => {
            seed(mock);
            const made = await call("POST", workspace + "/time-entries", { start: "2024-01-07T09:00:00Z", end: "2024-01-07T10:00:00Z", projectId: FX.projects.joined.id, description: "to delete" });
            assert.equal(made.status, 201, role);
            const gone = await call("DELETE", workspace + "/user/" + made.body.userId + "/time-entries?time-entry-ids=" + made.body.id);
            assert.deepEqual([gone.status, mock.requests.at(-1).case, mock.state.entries.some((item) => item.id === made.body.id)], [200, "entries.delete_many_own", false], role);
            for (const [method, url, body, caseId] of routes(workspace, made.body.userId)) {
                const response = await call(method, url, body);
                const passed = passes.includes(caseId);
                assert.deepEqual([response.status < 300, mock.requests.at(-1).case], [passed, caseId], role + " " + caseId);
                if (!passed) assert.deepEqual([response.status, response.body], [403, caseId === "shared_report.update" ? SHARING : DENIED], role + " " + caseId);
            }
            assert.deepEqual(mock.state.groups.find((item) => item.id === FX.group.id).userIds, [FX.otherUserId], role);
            assert.equal(mock.state.sharedReports.find((item) => item.id === REPORT).name, "Report of the owner", role);
            assert.equal(mock.state.projects.some((item) => item.name === "From a template"), true, role);
            assert.equal(mock.state.assignments.length, role === "project_manager" ? 2 : 1, role);
        });
    }
    await withMock({ role: "owner", profile: "a" }, async ({ mock, workspace, call }) => {
        seed(mock);
        const expected = {
            "entries.delete_many_other": 200,
            "approval.submit_for_other_expense": 201,
            "group.remove_user": 200,
            "scheduling.project_totals_all": 200,
            "scheduling.project_totals_search": 200,
            "assignment.copy": 200,
            "assignment.series_change": 200,
            "assignments.publish": 200,
            "shared_report.update": 200,
            "member_profile.update_other": 200,
            "user.role_grant": 201,
            "user.role_revoke": 204,
            "project.create_from_template": 200,
        };
        for (const [method, url, body, caseId] of routes(workspace, FX.otherUserId)) {
            if (!(caseId in expected)) continue;
            const response = await call(method, url, body);
            assert.deepEqual([response.status, mock.requests.at(-1).case], [expected[caseId], caseId], caseId);
        }
        assert.deepEqual(mock.state.groups.find((item) => item.id === FX.group.id).userIds, []);
        assert.deepEqual([mock.state.assignments.length, mock.state.assignments.every((item) => item.published === true)], [2, true]);
        assert.equal(mock.state.sharedReports.find((item) => item.id === REPORT).name, "Edited");
        assert.equal(mock.state.projects.some((item) => item.name === "From a template"), true);
    });
});

test("invoice items, a taxed update and a manual PAID answer as measured", async () => {
    await withMock(null, async ({ workspace, call }) => {
        const invoice = workspace + "/invoices/000000000000000000000401";
        const added = await call("POST", invoice + "/items", { description: "Service", itemType: "Service", quantity: 150, unitPrice: 123456, applyTaxes: "NONE" });
        assert.equal(added.status, 200);
        const { quantity, unitPrice, amount, applyTaxes } = added.body.items.at(-1);
        assert.deepEqual({ quantity, unitPrice, amount, applyTaxes }, { quantity: 150, unitPrice: 123456, amount: 185184, applyTaxes: "NONE" });
        assert.equal(added.body.subtotal, 185184);

        const { body: read } = await call("GET", invoice);
        const replacement = { currency: read.currency, number: read.number, issuedDate: read.issuedDate, dueDate: read.dueDate, discountPercent: 0, tax2Percent: 0, taxPercent: 10 };
        assert.equal((await call("PUT", invoice, replacement)).status, 200);
        const { body: taxed } = await call("GET", invoice);
        assert.deepEqual([taxed.items.map((item) => item.applyTaxes), taxed.tax, taxed.taxPercent], [["TAX1"], 1000, undefined]);

        const paid = await call("PATCH", invoice + "/status", { invoiceStatus: "PAID" });
        assert.deepEqual([paid.status, paid.body], [400, { message: "Not explicitly possible to change to this status. Add payments to invoice to change its status to paid or partially paid.", code: 501 }]);
        assert.equal((await call("PATCH", invoice + "/status", { invoiceStatus: "SENT" })).status, 200);
        assert.equal((await call("GET", invoice)).body.status, "SENT");
    });
    await withMock({ role: "member" }, async ({ mock, workspace, call }) => {
        const added = await call("POST", workspace + "/invoices/000000000000000000000401/items", { description: "Service", itemType: "Service", quantity: 100, unitPrice: 5000 });
        assert.deepEqual([added.status, added.body, mock.requests.at(-1).case], [403, DENIED, "invoice.item_add"]);
    });
});

const APPROVED_ENTRY = { message: "Can't edit approved time entry.", code: 4005 };

test("an entry in an approved period: every role is refused its edit and its delete, and a new entry in the period is created", async () => {
    for (const role of ["owner", "member", "project_manager", "team_manager"]) {
        await withMock({ role, profile: "a" }, async ({ mock, workspace, call }) => {
            const own = mock.state.entries.find((item) => item.id === FX.entries.own.id);
            const start = new Date(Date.parse(own.timeInterval.start) - 86_400_000).toISOString();
            const end = new Date(Date.parse(own.timeInterval.start) + 86_400_000).toISOString();
            mock.state.approvals.push({ id: "000000000000000000001302", owner: { userId: mock.userId }, dateRange: { start, end }, status: { state: "APPROVED" } });

            const read = await call("GET", workspace + "/time-entries/" + own.id);
            assert.deepEqual([read.status, read.body.isLocked], [200, false], role);
            const body = { start: own.timeInterval.start, end: own.timeInterval.end, projectId: FX.projects.joined.id, taskId: FX.tasks.joined.id, description: "Edited" };
            const edit = await call("PUT", workspace + "/time-entries/" + own.id, body);
            assert.deepEqual([edit.status, edit.body, mock.requests.at(-1).case], [403, APPROVED_ENTRY, "entry.update_in_approved_week"], role);
            const removal = await call("DELETE", workspace + "/time-entries/" + own.id);
            assert.deepEqual([removal.status, removal.body, mock.requests.at(-1).case], [403, APPROVED_ENTRY, "entry.delete_in_approved_week"], role);
            assert.equal(own.description, FX.entries.own.description, role);
            assert.ok(mock.state.entries.includes(own), role);

            if (role === "member") {
                const added = await call("POST", workspace + "/time-entries", { ...body, start: own.timeInterval.end, end: new Date(Date.parse(own.timeInterval.end) + 3_600_000).toISOString() });
                assert.equal(added.status, 201);
            }
        });
    }
});

test("a balance grant change adds to the grant, and only the owner changes or removes one", async () => {
    await withMock({ role: "owner", profile: "a" }, async ({ workspace, call }) => {
        const grants = workspace + "/time-off/balance/assignment/user/" + FX.otherUserId + "/policy/" + FX.policy.id;
        assert.equal((await call("POST", workspace + "/time-off/balance/assignment", { policyId: FX.policy.id, userIds: [FX.otherUserId], balance: 1, note: "grant" })).status, 201);
        const [grant] = (await call("GET", grants)).body;
        assert.equal(grant.balance, 1);
        const one = workspace + "/time-off/balance/assignment/" + grant.id + "/user/" + FX.otherUserId + "/policy/" + FX.policy.id;
        const change = await call("PUT", one, { balanceChange: 2, note: "change" });
        assert.deepEqual([change.status, change.body], [204, null]);
        assert.deepEqual((await call("GET", grants)).body.map((row) => row.balance), [3]);
        assert.equal((await call("DELETE", one, { note: "cleanup" })).status, 200);
        assert.deepEqual((await call("GET", grants)).body, []);
    });
    for (const role of ["member", "project_manager", "team_manager"]) {
        await withMock({ role, profile: "a" }, async ({ mock, workspace, call }) => {
            mock.state.balanceAssignments = [{ id: "000000000000000000001501", userId: FX.otherUserId, policyId: FX.policy.id, balance: 1, note: "" }];
            const one = workspace + "/time-off/balance/assignment/000000000000000000001501/user/" + FX.otherUserId + "/policy/" + FX.policy.id;
            for (const [method, body, caseId] of [["PUT", { balanceChange: 2 }, "time_off.balance_assignment_update"], ["DELETE", { note: "x" }, "time_off.balance_assignment_delete"]]) {
                const response = await call(method, one, body);
                assert.deepEqual([response.status, response.body, mock.requests.at(-1).case], [403, DENIED, caseId], role + " " + method);
            }
            assert.equal(mock.state.balanceAssignments[0].balance, 1, role);
        });
    }
});

// Three live lists from spec/evidence/drift/time-entry-list-caller-zone-2026-12-21.json and
// time-entry-list-bound-edges-2026-12-21.json. Each one refutes a rule that this server followed before.
for (const [rule, { callerZone, listedZone, other = false, starts, start, end, listed }] of Object.entries({
    "in the caller's time zone, not the listed user's": {
        callerZone: "Etc/UTC", listedZone: "Europe/Belgrade", other: true,
        starts: ["2032-01-13T23:30:00Z", "2032-01-14T12:00:00Z", "2032-01-14T22:30:00Z", "2032-01-14T23:30:00Z"],
        start: "2032-01-14T00:00:00Z", end: "2032-01-14T23:59:59Z",
        listed: ["2032-01-14T12:00:00Z", "2032-01-14T22:30:00Z", "2032-01-14T23:30:00Z"],
    },
    "after it converts a bound with an offset to UTC": {
        callerZone: "Europe/Belgrade", listedZone: "Europe/Belgrade",
        starts: ["2032-01-13T22:30:00Z", "2032-01-13T23:30:00Z", "2032-01-14T12:00:00Z", "2032-01-14T22:30:00Z"],
        start: "2032-01-13T19:00:00-05:00", end: "2032-01-14T18:59:59-05:00",
        listed: ["2032-01-13T23:30:00Z", "2032-01-14T12:00:00Z", "2032-01-14T22:30:00Z"],
    },
    "with an end that leaves out an entry that starts exactly on it": {
        callerZone: "Europe/Belgrade", listedZone: "Europe/Belgrade",
        starts: ["2032-07-14T00:45:00Z", "2032-07-14T01:15:00Z"],
        start: "2032-07-12T09:00:00Z", end: "2032-07-14T03:15:00Z",
        listed: ["2032-07-14T00:45:00Z"],
    },
})) {
    test("the entry list reads start and end as wall-clock time " + rule, async () => {
        await withMock({ role: "owner", profile: "a" }, async ({ mock, workspace, call }) => {
            const [caller, listedUser] = [mock.userId, other ? FX.otherUserId : mock.userId].map((id) => mock.state.users.find((user) => user.id === id));
            caller.settings.timeZone = callerZone;
            listedUser.settings.timeZone = listedZone;
            const own = mock.state.entries.find((item) => item.id === FX.entries.own.id);
            mock.state.entries = starts.map((at, index) => ({
                ...structuredClone(own), id: "0000000000000000000012" + (10 + index), userId: listedUser.id,
                timeInterval: { start: at, end: new Date(Date.parse(at) + 600_000).toISOString(), duration: "PT10M" },
            }));
            const rows = await call("GET", workspace + "/user/" + listedUser.id + "/time-entries?" + new URLSearchParams({ start, end }));
            assert.equal(rows.status, 200);
            assert.deepEqual(rows.body.map((row) => row.timeInterval.start).sort(), listed);
        });
    });
}

test("the entry list has no answer for a window when the caller has no time zone and an entry starts near a bound", async () => {
    await withMock({ role: "owner", profile: "a" }, async ({ mock, workspace, call }) => {
        const own = mock.state.entries.find((item) => item.id === FX.entries.own.id);
        delete mock.state.users.find((user) => user.id === mock.userId).settings.timeZone;
        const rows = await call("GET", workspace + "/user/" + mock.userId + "/time-entries?" + new URLSearchParams({ start: own.timeInterval.start }));
        assert.equal(rows.status, 500);
        assert.equal(rows.body.code, "mock_error");
        assert.match(rows.body.message, /settings\.timeZone/);
    });
});

test("a user read carries the workspace membership only when the request asks for it", async () => {
    await withMock({ role: "owner", profile: "a" }, async ({ mock, baseUrl, workspace, call }) => {
        // reads-role-member-nulls.json (nulls.getWorkspaceInfo): the membership of an active member, as a member read it.
        const held = { userId: mock.userId, hourlyRate: null, costRate: null, targetId: mock.workspaceId, membershipType: "WORKSPACE", membershipStatus: "ACTIVE" };
        assert.deepEqual(mock.state.users.map((user) => user.memberships.length), [1, 1]);
        // reads-role-owner-nulls.json (nulls.findWorkspaceUsers, nulls.filterWorkspaceUsers): each listed user has `memberships: []`.
        assert.deepEqual((await call("GET", baseUrl + "/user")).body.memberships, []);
        assert.deepEqual((await call("GET", baseUrl + "/user?include-memberships=true")).body.memberships, [held]);
        assert.deepEqual((await call("GET", workspace + "/users")).body.map((user) => user.memberships), [[], []]);
        assert.deepEqual((await call("POST", workspace + "/users/info", { page: 1, pageSize: 20 })).body.map((user) => user.memberships), [[], []]);
        assert.deepEqual((await call("GET", workspace + "/users?memberships=WORKSPACE")).body[0].memberships, [held]);
    });
});
