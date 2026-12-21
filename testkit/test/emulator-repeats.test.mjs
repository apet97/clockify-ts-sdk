import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createClockifyEmulator } from "../index.mjs";

// The twin answers the same write sent twice as Clockify did in the developer workspace
// (spec/evidence/recordings/repeats-*.json, scripts/live/repeat-probe.mjs). Each case reads the
// observed repeatSafe claim of its operation: the repeat's status and code, and whether it changed
// the state again.
const claim = (operationId) => {
    const op = JSON.parse(readFileSync(new URL("../../spec/model/operations/" + operationId + ".json", import.meta.url), "utf8"));
    // The owner's claim: the twin answers as the owner's key did.
    const found = op.claims.repeatSafe.find((c) => c.label === "observed" && c.id === operationId + ".repeatSafe");
    assert.ok(found, "no observed repeatSafe claim for " + operationId);
    return found.value;
};
const path = (e, resource) => "/workspaces/" + e.workspaceId + resource;
const send = (e, method, resource, body) =>
    e.fetch(path(e, resource), { method, ...(body !== undefined && { body: JSON.stringify(body) }) });
const read = async (e, resource) => (await send(e, "GET", resource)).json();
const answer = async (response) => {
    const body = await response.clone().json().catch(() => null);
    return { status: response.status, ...(response.status >= 400 && Number.isInteger(body?.code) ? { code: body.code } : {}) };
};

async function twice(e, operationId, method, resource, body, state) {
    const first = await send(e, method, resource, body);
    assert.ok(first.status < 300, operationId + " first answered " + first.status + " " + await first.clone().text());
    const before = await state();
    const second = await send(e, method, resource, body);
    const after = await state();
    const expected = claim(operationId);
    assert.deepEqual(await answer(second), expected.answer, operationId + " repeat answer");
    assert.equal(JSON.stringify(after) === JSON.stringify(before) ? "safe" : "unsafe", expected.repeat, operationId + " repeat effect");
}

const named = (list, name) => (Array.isArray(list) ? list : []).filter((row) => row?.name === name).length;

test("a repeated create of a named record is refused by name and makes nothing", async () => {
    const e = createClockifyEmulator();
    await twice(e, "postWorkspacesWorkspaceIdTags", "POST", "/tags", { name: "Repeat tag" },
        async () => named(await read(e, "/tags?page-size=200"), "Repeat tag"));
    await twice(e, "postWorkspacesWorkspaceIdClients", "POST", "/clients", { name: "Repeat client" },
        async () => named(await read(e, "/clients?page-size=200"), "Repeat client"));
    await twice(e, "addNewGroup", "POST", "/user-groups", { name: "Repeat group" },
        async () => named(await read(e, "/user-groups?page-size=200"), "Repeat group"));
    await twice(e, "createProject", "POST", "/projects", { name: "Repeat project", isPublic: false },
        async () => named(await read(e, "/projects?page-size=200"), "Repeat project"));
    const projectId = e.fixtures.projects.public.id;
    await twice(e, "addTaskOnProject", "POST", "/projects/" + projectId + "/tasks", { name: "Repeat task" },
        async () => named(await read(e, "/projects/" + projectId + "/tasks?page-size=200"), "Repeat task"));
});

test("a repeated time entry create makes a second entry", async () => {
    const e = createClockifyEmulator();
    const body = { start: "2019-04-11T08:00:00Z", end: "2019-04-11T09:00:00Z", description: "Repeat entry" };
    await twice(e, "postWorkspacesWorkspaceIdTimeEntries", "POST", "/time-entries", body,
        async () => (await read(e, "/user/" + e.userId + "/time-entries?start=2019-04-11T00:00:00Z&end=2019-04-12T00:00:00Z&page-size=200"))
            .filter((row) => row.description === "Repeat entry").length);
});

test("a repeated update changes nothing more and answers as the first did", async () => {
    const e = createClockifyEmulator();
    const tag = await (await send(e, "POST", "/tags", { name: "Update tag" })).json();
    await twice(e, "putWorkspacesWorkspaceIdTagsTagId", "PUT", "/tags/" + tag.id, { name: "Update tag b", archived: false },
        async () => read(e, "/tags/" + tag.id));
    const client = await (await send(e, "POST", "/clients", { name: "Update client" })).json();
    // The twin models a client's name and archived flag only; a note would make it abstain.
    await twice(e, "putWorkspacesWorkspaceIdClientsClientId", "PUT", "/clients/" + client.id, { name: "Update client", archived: true },
        async () => read(e, "/clients/" + client.id));
});

test("a repeated delete answers that the record does not belong to the workspace", async () => {
    const e = createClockifyEmulator();
    const tag = await (await send(e, "POST", "/tags", { name: "Delete tag" })).json();
    await twice(e, "deleteWorkspacesWorkspaceIdTagsTagId", "DELETE", "/tags/" + tag.id, undefined,
        async () => (await send(e, "GET", "/tags/" + tag.id)).status);
    const client = await (await send(e, "POST", "/clients", { name: "Delete client" })).json();
    await send(e, "PUT", "/clients/" + client.id, { name: "Delete client", archived: true });
    await twice(e, "deleteWorkspacesWorkspaceIdClientsClientId", "DELETE", "/clients/" + client.id, undefined,
        async () => (await send(e, "GET", "/clients/" + client.id)).status);
    // An entry without a description is outside the twin's recorded controls.
    const entry = await (await send(e, "POST", "/time-entries", { start: "2019-04-12T08:00:00Z", end: "2019-04-12T09:00:00Z", description: "Delete entry" })).json();
    await twice(e, "deleteWorkspacesWorkspaceIdTimeEntriesTimeEntryId", "DELETE", "/time-entries/" + entry.id, undefined,
        async () => (await send(e, "GET", "/time-entries/" + entry.id)).status);
});
