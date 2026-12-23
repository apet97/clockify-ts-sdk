import assert from "node:assert/strict";
import test from "node:test";
import { createClockifyEmulator } from "../emulator.mjs";

const period = { start: "2099-06-15T00:00:00Z", end: "2099-06-17T00:00:00Z" };
const once = { repeat: false, weeks: 1 };
const option = { seriesUpdateOption: "THIS_ONE" };

async function fixture(options = { rateLimit: false }) {
    const local = createClockifyEmulator(options);
    const root = "/workspaces/" + local.workspaceId;
    const actor = local.asUser(local.fixtures.otherUserId, { settings: local.settings });
    const project = await (await local.fetch(root + "/projects", {
        method: "POST", body: JSON.stringify({ name: "Ferry", isPublic: true }),
    })).json();
    const input = { ...period, userId: local.userId, projectId: project.id, note: project.name,
        recurringAssignment: once, hoursPerDay: 1 };
    function request(path, method, body, caller = local) {
        return caller.fetch(root + "/scheduling/assignments/" + path,
            { method, ...(body && { body: JSON.stringify(body) }) });
    }
    const read = () => request("all?start=2099-06-12T00:00:00Z&end=2099-06-21T00:00:00Z&page=1&page-size=50", "GET");
    const remove = id => request("recurring/" + id + "?seriesUpdateOption=THIS_ONE", "DELETE");
    return { local, actor, input, request, project, read, remove };
}

test("one unpublished assignment can be changed, copied and cleared without publishing", async () => {
    const { actor, input, request, project, read, remove } = await fixture();
    assert.equal((await request("recurring", "POST", { ...input, userId: actor.userId }, actor)).status, 403);
    assert.deepEqual(await (await read()).json(), []);
    const created = await request("recurring", "POST", input);
    assert.equal(created.status, 201);
    const [draft] = await created.json();
    assert.deepEqual(draft.period, period);
    assert.equal(draft.published, false);
    assert.equal(draft.recurring, null);
    assert.equal(draft.billable, project.billable);
    const changed = await request("recurring/" + draft.id, "PATCH", { ...period, ...option, hoursPerDay: 2, note: "Ferry" });
    const updated = { ...draft, hoursPerDay: 2 };
    assert.deepEqual(await changed.json(), [updated]);
    const [copy] = await (await request(draft.id + "/copy", "POST", { ...option, userId: input.userId })).json();
    assert.notEqual(copy.id, draft.id);
    assert.deepEqual(copy, { ...updated, id: copy.id });
    const list = await read();
    assert.equal(list.headers.get("Last-Page"), "true");
    assert.deepEqual((await list.json()).map(r => [r.id, r.hoursPerDay]), [[draft.id, 2], [copy.id, 2]]);
    assert.deepEqual(await (await remove(copy.id)).json(), [copy]);
    assert.deepEqual(await (await request("series/" + draft.id, "PUT", once)).json(), [updated]);
    assert.equal((await request("series/" + draft.id, "PUT", { repeat: true, weeks: 2, monthlyRecurringType: "DAY_OF_WEEK" })).status, 501);
    assert.deepEqual(await (await remove(draft.id)).json(), [updated]);
    assert.deepEqual(await (await read()).json(), []);
});

test("an administrator's update without the billable flag takes that of the project, and has a reason when it sends other fields than the period and the hours", async () => {
    const { input, local, project, request } = await fixture(), admin = local.asRole("admin");
    assert.equal(project.billable, true);
    const [draft] = await (await request("recurring", "POST", { ...input, billable: false })).json();
    const change = (caller, body) => request("recurring/" + draft.id, "PATCH", { ...period, ...option, hoursPerDay: 1, note: draft.note, ...body }, caller);
    const refused = await change(admin);
    assert.deepEqual([refused.status, (await refused.json()).parameter], [501, "body.billable"]);
    assert.equal((await request("recurring/" + draft.id, "PATCH", period, admin)).status, 501);
    assert.deepEqual(local.state.assignments, [draft]);
    assert.deepEqual(await (await change(admin, { billable: false })).json(), [draft]);
    // live-assignment-changes.json rows 14 to 22.
    assert.equal((await (await request("recurring/" + draft.id, "PATCH", { ...period, hoursPerDay: 1 }, admin)).json())[0].billable, true);
    assert.deepEqual(await (await change(local, { billable: false })).json(), [draft]);
    // omissions-scheduling-owner.json rows 22 and 23, and reads-effect-e3-admin.json row 112.
    for (const caller of [local, admin]) assert.deepEqual(await (await change(caller)).json(), [{ ...draft, billable: true }]);
    // While everyone plans, a member and a team manager change their own assignment. No recording has such an update of theirs with two different flags.
    local.configure({ settings: { schedulingSettings: { enabled: true, everyoneCanSeeAllAssignments: false, whoCanCreateAssignments: "ANYONE" } } });
    for (const role of ["member", "team_manager"]) {
        const caller = local.asRole(role), [{ id }] = await (await request("recurring", "POST", { ...input, userId: caller.userId, billable: false })).json();
        const reply = await request("recurring/" + id, "PATCH", { ...period, hoursPerDay: 1 }, caller);
        assert.deepEqual([reply.status, (await reply.json()).parameter], [501, "role"], role);
        assert.equal((await request("recurring/" + id, "PATCH", { ...period, hoursPerDay: 1, billable: false }, caller)).status, 200, role);
    }
});

test("unmeasured series and an exhausted quota leave the draft inventory alone", async () => {
    const { input, local, request, remove } = await fixture({ rateLimit: { limit: 2, windowMs: 5000 } });
    for (const change of [{ hoursPerDay: false }, { recurringAssignment: { repeat: true, weeks: 2, interval: 2 } },
        { recurringAssignment: { frequency: "MONTHLY", occurrences: 2 } }, { recurringAssignment: { recurringEndType: "ON_DATE", until: period.end } }]) {
        assert.equal((await request("recurring", "POST", { ...input, ...change })).status, 501);
    }
    assert.deepEqual(local.state.assignments, []);
    const [draft] = await (await request("recurring", "POST", input)).json();
    assert.equal((await request("recurring/" + draft.id, "PATCH", { ...period, published: true })).status, 501);
    assert.equal((await remove(draft.id)).status, 429);
    assert.deepEqual(local.state.assignments, [draft]);
    await local.advance(5000);
    assert.equal((await remove(draft.id)).status, 200);
    assert.deepEqual(local.state.assignments, []);
});

test("an assignment of two years counts on each of its days", async () => {
    const { local, input, request, project } = await fixture();
    const plan = await request("recurring", "POST", { ...input, start: "2097-01-01T00:00:00Z", end: "2098-12-31T23:59:59Z", hoursPerDay: 4, includeNonWorkingDays: true });
    assert.equal(plan.status, 201);
    const hours = async (start, end) => (await (await request(`projects/totals/${project.id}?start=${start}T00:00:00Z&end=${end}T23:59:59Z`, "GET")).json()).totalHours;
    assert.equal(await hours("2098-01-01", "2098-01-02"), 8);
    assert.equal(await hours("2098-06-01", "2098-06-14"), 56);
    assert.equal(await hours("2097-01-01", "2098-12-31"), 730 * 4);
    const person = await (await request(`users/${local.userId}/totals?start=2098-06-02T00:00:00Z&end=2098-06-09T00:00:00Z`, "GET")).json();
    assert.ok(person.totalHoursPerDay.length >= 7 && person.totalHoursPerDay.every(({ totalHours }) => totalHours === 4));
    // The day between two assignments that are more than a year apart is a day without one.
    await request("recurring", "POST", { ...input, start: "2101-01-03T00:00:00Z", end: "2101-01-03T23:59:59Z", includeNonWorkingDays: true });
    const { assignments } = await (await request(`projects/totals/${project.id}?start=2098-12-31T00:00:00Z&end=2101-01-03T23:59:59Z`, "GET")).json();
    assert.deepEqual([assignments.length, assignments.filter(({ hasAssignment }) => hasAssignment).length], [734, 2]);
});
