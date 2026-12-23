// What Clockify's page and an add-on's own requests change together: the events of a write, and what the API shows after act().
import assert from "node:assert/strict";
import test from "node:test";

import { emulateAddon } from "../addon.mjs";

/** A twin without a rate limit that notes each delivery of these events, and `rest`, which returns the body of a request. */
function twin(events = [], options = {}) {
    const seen = [];
    const local = emulateAddon({ rateLimit: false, manifest: { key: "example.changes", scopes: [], webhooks: events.map(event => ({ event, path: "/hook" })) },
        async handler(request) {
            seen.push([request.headers.get("clockify-webhook-event-type"), await request.json()]);
            return new Response(null, { status: 200 });
        }, ...options });
    const answer = async (method, path, body) => {
        const response = await local.fetch("/workspaces/" + local.workspaceId + path, { method, ...(body !== undefined && { body: JSON.stringify(body) }) });
        const text = await response.text();
        return { status: response.status, body: text ? JSON.parse(text) : null };
    };
    const rest = async (method, path, body) => {
        const { status, body: shown } = await answer(method, path, body);
        assert.ok(status < 300, `${method} ${path} answered ${status} ${JSON.stringify(shown)}`);
        return shown;
    };
    return { local, seen, answer, rest };
}
const entry = (from, to) => ({ start: `2026-12-15T${from}:00Z`, end: `2026-12-15T${to}:00Z`, description: "x" });

test("a publication raises an event for each draft that it publishes, and for no other assignment", async () => {
    const { local, seen, rest } = twin(["ASSIGNMENT_PUBLISHED"]);
    const ana = local.userId, ben = local.asRole("member").userId, projectId = local.state.projects.find(row => !row.archived).id;
    const period = { start: "2027-01-04T00:00:00Z", end: "2027-01-05T00:00:00Z" }, own = { userFilter: { ids: [ana], contains: "CONTAINS", status: "ALL" } };
    const plan = async userId => (await rest("POST", "/scheduling/assignments/recurring", { ...period, projectId, userId, hoursPerDay: 2 }))[0].id;
    const publish = async body => {
        seen.length = 0;
        await rest("PUT", "/scheduling/assignments/publish", { ...period, ...body });
        return seen.map(([, { id }]) => id);
    };
    const again = () => local.unrecorded().filter(({ event, reason }) => event === "ASSIGNMENT_PUBLISHED" && /published already/.test(reason));
    const first = await plan(ana), other = await plan(ben);
    assert.deepEqual(await publish(own), [first]);
    const second = await plan(ana);
    assert.deepEqual(await publish({ search: "nobody has this name" }), []);
    assert.deepEqual(again(), []);
    assert.deepEqual(await publish(own), [second]);
    assert.equal(again().length, 1);
    assert.deepEqual(await publish(), [other]);
});
