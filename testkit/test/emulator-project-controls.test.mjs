import assert from "node:assert/strict";
import test from "node:test";

import { createClockifyEmulator } from "../emulator.mjs";

const workspaceId = "a".repeat(24), userId = "b".repeat(24);
const project = {
    id: "c".repeat(24), workspaceId, name: "Site visit", public: true, archived: false, template: false,
    billable: false, duration: "PT0S", hourlyRate: { amount: 0, currency: "USD" }, costRate: null, color: "#039BE5",
    memberships: [{ userId, membershipStatus: "ACTIVE", costRate: null, hourlyRate: null }],
};
// The same project in a reply, which has the fields that the seed leaves out.
const shown = { ...project, clientId: "", clientName: "", note: "", estimate: { estimate: "PT0S", type: "AUTO" }, budgetEstimate: null, estimateReset: null,
    timeEstimate: { estimate: "PT0S", type: "AUTO", resetOption: null, active: false, includeNonBillable: true },
    memberships: [{ ...project.memberships[0], targetId: project.id, membershipType: "PROJECT" }] };
const path = "/projects/" + project.id;
const group = { id: "d".repeat(24), workspaceId, name: "New division", userIds: [], teamManagers: [] };
const selection = id => ({ contains: "CONTAINS", status: "ACTIVE", ids: [id] });
const fixture = (options = {}) => createClockifyEmulator({ workspaceId, userId, seed: { projects: [project], groups: [group] }, ...options });
const asMember = local => local.asUser(local.fixtures.otherUserId, {
    settings: local.settings, recordedSettings: local.recordedSettings,
});
async function send(local, status, method, resource, body, actor = local) {
    const response = await actor.fetch("/workspaces/" + local.workspaceId + resource, {
        method, ...(body && { body: JSON.stringify(body) }),
    });
    assert.equal(response.status, status, method + " " + resource);
    assert.equal(response.headers.get("X-Clockify-Emulator"), status === 501 ? "unknown" : status === 429 ? "synthetic" : "observed");
    return response.json();
}

test("POST adds an empty group, PATCH replaces the owner, and both survive a fresh GET", async () => {
    const local = createClockifyEmulator({ rateLimit: false });
    const member = asMember(local);
    const created = await send(local, 201, "POST", "/user-groups", { name: "West office" });
    const groupPath = "/user-groups/" + created.id;
    const filter = selection(created.id);
    for (const method of ["POST", "PATCH"]) {
        const fresh = await send(local, 201, "POST", "/projects", { name: "Pilot " + method, isPublic: true });
        const resource = "/projects/" + fresh.id;
        const before = await send(local, 200, "GET", resource);
        const input = method === "POST" ? { userIds: [], remove: false, userGroups: filter } :
            { memberships: [], userGroups: filter };
        await send(local, 403, method, resource + "/memberships", input, member);
        assert.deepEqual(await send(local, 200, "GET", resource), before);
        // A new project's owner membership carries null rates, so the linked group does too.
        const link = { userId: created.id, membershipStatus: "ACTIVE", costRate: null, hourlyRate: null, targetId: fresh.id, membershipType: "PROJECT" };
        const saved = await send(local, 200, method, resource + "/memberships", input);
        assert.deepEqual(saved.memberships, method === "POST" ? [...before.memberships, link] : [link]);
        assert.deepEqual(await send(local, 200, "GET", resource), saved);
        assert.deepEqual(local.state.groups.find(row => row.id === created.id), created);
        await send(local, 501, method, resource + "/memberships", input);
        await send(local, 200, "PUT", resource, { name: fresh.name, archived: true, isPublic: true });
        await send(local, 200, "DELETE", resource);
    }
    await send(local, 200, "DELETE", groupPath);
});

test("a seeded group needs no workspace ID to join a project", async () => {
    const { workspaceId: _, ...seeded } = group, local = fixture({ seed: { projects: [project], groups: [seeded] } });
    const saved = await send(local, 200, "PATCH", "/projects/" + project.id + "/memberships", { memberships: [], userGroups: selection(group.id) });
    assert.deepEqual(saved.memberships.map(row => row.userId), [group.id]);
});

test("unsupported membership writes of the owner abstain, a member is refused each of them, and no project changes", async () => {
    const local = fixture();
    const member = asMember(local);
    const post = { userIds: [], remove: false, userGroups: selection(group.id) };
    const body = { memberships: [], userGroups: post.userGroups };
    const before = structuredClone(local.state.projects);
    for (const patch of [
        { remove: true }, { userIds: [member.userId] }, { userGroups: { ...post.userGroups, status: "ALL" } },
        { userGroups: { ...post.userGroups, contains: "DOES_NOT_CONTAIN" } },
        { userGroups: { ...post.userGroups, ids: [group.id, group.id] } }, { userGroups: selection("missing") },
    ]) {
        await send(local, 501, "POST", path + "/memberships", { ...post, ...patch });
        // Clockify refuses a member before it reads who is named (write-errors-member.json rows 39 to 41, and 55 rows of the sweeps with a group).
        await send(local, 403, "POST", path + "/memberships", { ...post, ...patch }, member);
    }
    const { message } = await send(local, 501, "PATCH", path + "/memberships", { ...body, memberships: [{ userId }] });
    assert.match(message, /decisions: "model"/);
    const modeled = fixture({ decisions: "model" });
    assert.deepEqual((await (await modeled.fetch("/workspaces/" + workspaceId + path + "/memberships", { method: "PATCH", body: JSON.stringify({ memberships: [{ userId: member.userId }] }) })).json()).memberships.map(row => row.userId), [member.userId]);
    await send(local, 501, "PATCH", path + "/memberships", { ...body, replace: true });
    const target = local.state.groups.find(item => item.id === group.id);
    for (const state of [{ teamManagers: undefined }, { userIds: [userId] }, { teamManagers: [{ userId }] }]) {
        Object.assign(target, group, state);
        await send(local, 501, "PATCH", path + "/memberships", body);
    }
    assert.deepEqual(local.state.projects, before);
});

test("a member's GET, list and template change redact the rate without changing the owner's view", async () => {
    const local = fixture();
    const caller = asMember(local);
    const read = await send(local, 200, "GET", path, undefined, caller);
    assert.equal(read.hourlyRate, null);
    const list = await send(local, 200, "GET", "/projects", undefined, caller);
    assert.deepEqual(list.find(item => item.id === project.id), read);
    assert.equal(list.find(item => item.id === local.fixtures.projects.public.id).hourlyRate, null);
    const updated = await send(local, 200, "PATCH", path + "/template", { isTemplate: true }, caller);
    assert.deepEqual(updated, { ...read, template: true });
    assert.deepEqual(await send(local, 200, "GET", path), { ...shown, template: true });
    await send(local, 501, "PATCH", path + "/template", { isTemplate: true });
    assert.deepEqual(await send(local, 200, "PATCH", path + "/template", { isTemplate: false }), shown);
});

test("a caller's own setting controls the rate and project duration independently where measured", async () => {
    const local = fixture();
    for (const patch of [{ onlyAdminsSeeBillableRates: false }, { onlyAdminsSeeProjectStatus: true }]) {
        const actor = local.asUser(local.fixtures.otherUserId, {
            settings: { ...local.settings, ...patch }, recordedSettings: local.recordedSettings,
        });
        const expected = local.recordedSettings ? 501 : 200;
        const read = await send(local, expected, "GET", path, undefined, actor);
        const reply = await send(local, expected, "PATCH", path + "/template", { isTemplate: true }, actor);
        if (expected === 200) {
            assert.deepEqual(read.hourlyRate, patch.onlyAdminsSeeBillableRates === false ? project.hourlyRate : null);
            assert.equal(read.duration, patch.onlyAdminsSeeProjectStatus ? null : "PT0S");
            assert.deepEqual(reply, { ...read, template: true });
            await send(local, 200, "PATCH", path + "/template", { isTemplate: false });
        }
        assert.deepEqual(await send(local, 200, "GET", path), shown);
    }
});

test("a quota refusal keeps the template flag intact and an accepted change uses the delayed replica", async () => {
    const local = fixture({ rateLimit: { limit: 1, windowMs: 1000 }, visibilityDelayMs: { projects: 250 } });
    const member = asMember(local);
    await send(local, 200, "GET", path);
    await send(local, 429, "PATCH", path + "/template", { isTemplate: true });
    assert.equal(local.state.projects.find(item => item.id === project.id).template, false);
    await local.advance(1000);
    await send(local, 200, "PATCH", path + "/template", { isTemplate: true });
    assert.equal(local.state.projects.find(item => item.id === project.id).template, true);
    assert.equal((await send(local, 200, "GET", path, undefined, member)).template, false);
    await local.advance(1000);
    assert.equal((await send(local, 200, "GET", path)).template, true);
});

test("unverified targets and unmeasured edits have no project transition", async () => {
    const local = fixture();
    for (const body of [{}, { isTemplate: "false" }, { isTemplate: false }, { isTemplate: true, name: "Edited" }]) {
        await send(local, 501, "PATCH", path + "/template", body);
    }
    for (const patch of [
        { archived: true }, { public: false }, { clientId: "existing" }, { duration: "PT1H" }, { memberships: [] },
        { memberships: [{ userId: local.fixtures.otherUserId, membershipStatus: "ACTIVE" }] },
        { memberships: [{ userId, membershipStatus: "INACTIVE" }] }, { hourlyRate: { amount: 5000, currency: "USD" } },
    ]) {
        const candidate = { ...project, ...patch };
        const subject = fixture({ seed: { projects: [candidate] } });
        await send(subject, 501, "PATCH", path + "/template", { isTemplate: true });
        assert.deepEqual(subject.state.projects.find(row => row.id === project.id), candidate);
    }
    local.state.tasks.push({ id: "task", projectId: project.id, name: "Attached" });
    await send(local, 501, "PATCH", path + "/template", { isTemplate: true });
    assert.deepEqual(await send(local, 200, "GET", path), shown);
});

test("a seeded personal template is known to the behaviour model, which reads, renames and deletes it", async () => {
    const { workspaceId, userId, fixtures } = createClockifyEmulator();
    const template = { id: "b".repeat(24), name: "Week", userId, workspaceId, projectsAndTasks: [{ projectId: fixtures.projects.public.id, taskId: null }], weekStart: null, entries: [] };
    const local = createClockifyEmulator({ decisions: "model", workspaceId, userId, seed: { templates: [template] } });
    const send = async (method, body) => {
        const response = await local.fetch("/workspaces/" + workspaceId + "/templates/" + template.id, { method, ...(body && { body: JSON.stringify(body) }) });
        return [response.status, response.ok && (await response.json()).name];
    };
    assert.deepEqual(await send("GET"), [200, "Week"]);
    // Page 0 is the first page (live-templates.json row 37).
    for (const query of ["", "?page=0"]) {
        const response = await local.fetch("/workspaces/" + workspaceId + "/templates" + query);
        assert.deepEqual([response.status, (await response.json()).map?.(row => row.name)], [200, ["Week"]], query);
    }
    assert.deepEqual(await send("PATCH", { name: "Month" }), [200, "Month"]);
    assert.deepEqual(await send("DELETE"), [200, "Month"]);
    assert.equal((await send("GET"))[1], false);
});

test("the hydrated list of templates has no answer for a project or a task with a field that is recorded only empty", async () => {
    const { workspaceId, userId } = createClockifyEmulator(), projectId = "a".repeat(24), taskId = "c".repeat(24), rate = { amount: 100, currency: "USD" };
    const list = async (projectFields, taskFields) => {
        const local = createClockifyEmulator({ decisions: "model", workspaceId, userId, seed: {
            clients: [{ id: "d".repeat(24), workspaceId, name: "Client" }],
            projects: [{ id: projectId, workspaceId, name: "Open", archived: false, public: true, memberships: [{ userId, membershipStatus: "ACTIVE" }], ...projectFields }],
            tasks: [{ id: taskId, projectId, name: "Task", ...taskFields }],
            templates: [{ id: "b".repeat(24), name: "Week", userId, workspaceId, projectsAndTasks: [{ projectId, taskId }], weekStart: null, entries: [] }],
        } });
        const response = await local.fetch("/workspaces/" + workspaceId + "/templates?hydrated=true");
        return [response.status, (await response.json()).parameter];
    };
    assert.deepEqual(await list(), [200, undefined]);
    for (const fields of [{ clientId: "d".repeat(24) }, { hourlyRate: rate }, { costRate: rate }, { memberships: [{ userId, membershipStatus: "ACTIVE", hourlyRate: rate }] },
        { timeEstimate: { estimate: "PT5H", type: "MANUAL", active: true } }, { budgetEstimate: { estimate: 100, type: "MANUAL", active: true } }]) {
        assert.deepEqual(await list(fields), [501, "seed.projects"], JSON.stringify(fields));
    }
    for (const fields of [{ assigneeIds: [userId] }, { estimate: "PT1H" }, { budgetEstimate: 100 }, { hourlyRate: rate }, { costRate: rate }]) {
        assert.deepEqual(await list({}, fields), [501, "seed.tasks"], JSON.stringify(fields));
    }
});

test("an empty personal template list must be explicit and is independent of project template flags", async () => {
    const unseeded = createClockifyEmulator();
    await send(unseeded, 501, "GET", "/templates");
    const local = fixture({ seed: { projects: [project], templates: [] } });
    await send(local, 200, "PATCH", path + "/template", { isTemplate: true });
    assert.deepEqual(await send(local, 200, "GET", "/templates"), []);
    assert.deepEqual(await send(local, 200, "GET", "/templates?name=Schedule&page-size=1", undefined, asMember(local)), []);
    for (const filters of ["?hydrated=true", "?page=2", "?name=Schedule", "?name=Schedule&page-size=2"]) {
        await send(local, 501, "GET", "/templates" + filters);
    }
});
