import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { emulatorSettings } from "../../testkit/emulator.mjs";
import { replay } from "./replay.mjs";

const id = "000000000000000000000522";
const workspace = "/workspaces/000000000000000000000001";
const tags = workspace + "/tags";
const tag = { id, workspaceId: "w", name: "Recorded label", archived: false };
const fixture = { feature: "testkit", cassette: "testkit-roles-20261218010203000.json" };
const owner = { role: "owner", settings: "before", tokenType: "apiKey", plan: "TRIAL", region: "global" };
const create = { ...owner, operationId: "createTag", method: "POST", status: 201, response: tag,
    request: { path: tags, query: {}, body: { name: "Test label" } } };
const read = { ...owner, role: "member", settings: "after", operationId: "getTagById", method: "GET", status: 200,
    response: tag, request: { path: tags + "/" + id, query: {} } };
const list = { ...read, operationId: "getWorkspacesWorkspaceIdTags", request: { path: tags, query: {name:"Test label"} },
    response: [tag] };
async function trace(rows, recordedAt = "2026-12-16T12:00:00Z") {
    const before = emulatorSettings();
    const after = { ...before, onlyAdminsCreateTag: true };
    const run = { recordedAt, settings: {before, after}, rows };
    const results = [];
    const count = await replay(fixture, run, ({ input, reply, projected, score, options }) => results.push({input,reply,projected,score,options}));
    assert.equal(count, rows.length);
    return results;
}

test("a new caller has the selected settings and reads the first caller's record, isolated by recording", async () => {
    const settings = { ...read, operationId: "getWorkspaceInfo", request: { path: workspace, query: {} } };
    const [made, seen, lookup, current] = await trace([create, read, list, settings]);
    assert.equal(made.score.result, "matched");
    assert.equal(seen.reply.data.name, "Test label");
    assert.equal(seen.input.role, "member");
    assert.equal(seen.reply.data.id, made.reply.data.id);
    assert.equal(seen.score.result, "matched");
    assert.ok(lookup.reply.data.some(item => item.id === made.reply.data.id));
    assert.equal(current.reply.data.workspaceSettings.onlyAdminsCreateTag, true);
    assert.notEqual((await trace([read]))[0].score.result, "matched");
    // A recorded owner-settings switch is applied through the twin's environment controls.
    const switched = (await trace([{ ...settings, role: "owner", settings:"before" }, { ...settings, role:"owner" }]))[1];
    assert.notEqual(switched.score.reason, "context-not-representable");
    assert.equal(switched.reply.data.workspaceSettings.onlyAdminsCreateTag, true);
    // A region switch has no environment control and stays unrepresentable.
    assert.equal((await trace([{ ...settings, role: "owner", settings:"before" },
        { ...settings, role:"owner", region: "eu" }]))[1].score.reason, "context-not-representable");
});

const mutate = row => ({ ...row, case: "wrong", entity: { role: "admin" }, status: 502, code: 0, path: "/elsewhere",
    lastPage: true, historical: { profile: "b" }, observed: { startOffsetMs: 12345 }, response: {id, wrong: true} });

test("each caller has the time zone that its first recorded entry shows", async () => {
    const zones = { owner: "Asia/Tokyo", member: "America/New_York" };
    const entries = Object.entries(zones).map(([role, timeZone], at) => ({ ...owner, role, operationId: "createTimeEntry", method: "POST", status: 201,
        request: { path: workspace + "/time-entries", query: {}, body: { start: "2026-12-14T09:00:00Z", end: "2026-12-14T10:00:00Z" } },
        response: { id: id.slice(0, -1) + at, userId: String(at).padStart(24, "a"), timeInterval: { timeZone } } }));
    const replies = await trace(entries);
    assert.deepEqual(replies.map(({ reply }) => reply.data.timeInterval.timeZone), Object.values(zones));
});

test("mutating outcomes cannot affect the request, actor, local reply or later state", async () => {
    const rows = [create, read, list];
    const expected = await trace(rows);
    for (const at of [0, 2]) {
        const actual = await trace(rows.with(at, mutate(rows[at])));
        assert.equal(actual[at].score.result, "mismatched");
        assert.notDeepEqual(actual[at].score, expected[at].score);
        actual[at].score = expected[at].score;
        assert.equal(JSON.stringify(actual), JSON.stringify(expected));
    }
});

test("a recording cannot turn a refused create into local data or remap its id", async () => {
    const refused = { ...create, request: { ...create.request, body: {name:""} } };
    const [made, seen] = await trace([refused, read]);
    assert.ok(made.reply.status >= 400);
    assert.equal(seen.input.request.path, tags + "/" + id);
    assert.equal(seen.score.result, "mismatched");
    assert.notEqual(seen.reply.data?.name, tag.name);
});

test("the only influence of a changed create identity is the translation of later identifiers", async () => {
    const other = "000000000000000000000523";
    const changed = { ...create, response: { ...tag, id: other } };
    const [first, seen, translated] = await trace([changed, read, {
        ...read, request:{...read.request, path:tags + "/" + other},
    }]);
    assert.equal(seen.input.request.path, tags + "/" + id);
    assert.equal(translated.input.request.path, tags + "/" + first.reply.data.id);
    assert.equal(translated.reply.data.name, "Test label");
});

test("changing retained keys, array length or withholding a body cannot select the projection", async () => {
    const rows=[create,read,list,list];
    const expected=await trace(rows);
    const noArchive={id,workspaceId:"w",name:"Recorded label"};
    for(const response of [[noArchive],[{...tag,billable:true}],[],null]) {
        const actual=await trace(rows.with(2,{...list,response}));
        assert.notEqual(actual[2].score.result,"matched");
        actual[2].score=expected[2].score;
        assert.equal(JSON.stringify(actual),JSON.stringify(expected));
        assert.equal(actual[2].projected.body.length,expected[2].reply.data.length);
    }
});

test("an absent HTTP outcome between calls changes no dispatch or local state",async()=>{
    const normal=await trace([create,read,list]);
    const missing=await trace([create,{...read,status:null,response:null},list]);
    assert.equal(missing[1].score.reason,"no-http");
    missing[1].score=normal[1].score;
    assert.deepEqual(missing,normal);
});

test("an absent profile or invalid actor is a recording fault in any position",async()=>{
    for(const rows of [[{...create,settings:"missing"}],[create,{...read,role:"owner",settings:"missing"}],
        [create,{...read,settings:"missing"}],[{...create,settings:"constructor"}]]) {
        await assert.rejects(trace(rows),/Unknown settings profile/);
    }
    await assert.rejects(trace([create,{...read,role:"unsupported"}]),/Unrecognised actor/);
});

test("an open-pool replay seeds later requests from earlier exchanges; without seeding it does not", async () => {
    const recorded = { ...tag, id: "000000000000000000000600", name: "Example" };
    const all = { ...owner, operationId: "getWorkspacesWorkspaceIdTags", method: "GET", status: 200,
        request: { path: tags, query: { "page-size": "50" } }, response: [recorded] };
    const one = { ...owner, operationId: "getTagById", method: "GET", status: 200,
        request: { path: tags + "/" + recorded.id, query: {} }, response: recorded };
    const run = { recordedAt: "2026-12-16T12:00:00Z", settings: { before: emulatorSettings() }, rows: [all, one] };
    const seeded = [], plain = [];
    await replay(fixture, run, result => seeded.push(result), () => "tags.list");
    await replay(fixture, run, result => plain.push(result));
    // The list itself is never seeded from its own reply.
    assert.equal(JSON.stringify(seeded[0].reply), JSON.stringify(plain[0].reply));
    assert.equal(seeded[1].reply.status, 200);
    assert.equal(seeded[1].score.result, "matched");
    assert.notEqual(plain[1].reply.status, 200);
});

test("a request finds a person whom an earlier read of the workspace lists, and no other person", async () => {
    // capabilities-new-actions-target-restore-20261216035229926.json: the workspace is read, the list of people is withheld, then the owner activates a person.
    const listed = "000000000000000000000011", other = "000000000000000000000012";
    const response = { id: workspace.split("/")[2], memberships: [{ userId: listed, membershipStatus: "INACTIVE" }] };
    const first = { ...owner, operationId: "getWorkspaceOfUser", method: "GET", status: 200, request: { path: workspace, query: {} }, response };
    const activate = userId => ({ ...owner, operationId: "updateUserStatus", method: "PUT", status: 200, request: { path: workspace + "/users/" + userId, query: {}, body: { status: "ACTIVE" } }, response });
    const people = { ...owner, operationId: "findWorkspaceUsers", method: "GET", status: 200, request: { path: workspace + "/users", query: {} }, response: [] };
    const run = { recordedAt: "2026-12-16T12:00:00Z", settings: { before: emulatorSettings() }, rows: [activate(listed), first, activate(listed), activate(other), people] };
    const actions = { getWorkspaceOfUser: "workspaces.get", updateUserStatus: "workspaces.updateUserStatus", findWorkspaceUsers: "users.list" }, replies = [];
    await replay(fixture, run, ({ reply }) => replies.push(reply), ({ operationId }) => actions[operationId]);
    assert.deepEqual(replies.map(({ status }) => status), [400, 200, 200, 400, 200]);
    assert.deepEqual(replies[2].data.memberships.filter(({ userId }) => userId === listed).map(({ membershipStatus }) => membershipStatus), ["INACTIVE"]);
});

test("a request names the only payment that the twin holds for an invoice, and none of two", async () => {
    // Row 33 deletes the payment of row 31. The reply to that one is the invoice, and the recorder withheld the list in row 32.
    const cassette = "capabilities-sweep-new-actions-payments-20261216035024394.json";
    const { rows, ...recording } = JSON.parse(readFileSync(new URL("../../spec/evidence/cassettes/elevation/" + cassette, import.meta.url), "utf8"));
    const statuses = async (...indexes) => {
        const replies = [];
        await replay({ feature: recording.feature, cassette }, { ...recording, rows: indexes.map(index => rows[index]) }, ({ reply }) => replies.push(reply.status));
        return replies;
    };
    assert.deepEqual(await statuses(25, 26, 28, 31, 32, 33), [201, 201, 200, 201, 200, 200]);
    assert.deepEqual(await statuses(25, 26, 28, 31, 37, 33), [201, 201, 200, 201, 201, 400]);
});

test("a team manager of the developer workspace creates no client while only managers and admins may, elsewhere the twin does not know", async () => {
    const settings = { ...emulatorSettings(), onlyAdminsCreateProject: true, entityCreationPermissions: {
        whoCanCreateTasks: "EVERYONE", whoCanCreateTags: "EVERYONE", whoCanCreateProjectsAndClients: "ADMINS" } };
    // spec/evidence/recordings/directory-clients.json#/rows/142
    const row = { ...owner, role: "team_manager", operationId: "createClient", method: "POST", status: 403, response: { code: 501, message: "Access Denied" },
        request: { path: workspace + "/clients", query: {}, body: { name: "Test client" } } };
    const run = { recordedAt: "2026-12-16T12:00:00Z", settings: { before: settings }, rows: [row] };
    const status = async environment => {
        let answer;
        await replay(fixture, { ...run, ...(environment && { environment }) }, ({ reply }) => { answer = reply; });
        return answer.status;
    };
    assert.equal(await status("developer"), 403);
    assert.equal(await status(), 501);
});

test("the twin gets the lost fields of a body, and a row with a lost field of unknown value is not compared", async () => {
    const invoice = { ...owner, operationId: "createInvoice", method: "POST", status: 201, response: { id },
        request: { path: workspace + "/invoices", query: {}, body: { clientId: id, currency: "USD" } } };
    const timeOff = { ...owner, operationId: "createTimeOffRequest", method: "POST", status: 200, response: { id },
        request: { path: workspace + "/time-off/policies/" + id + "/requests", query: {}, body: {} } };
    const [first, second, withheld] = await trace([invoice, invoice, timeOff]);
    assert.deepEqual(Object.keys(first.input.request.body), ["clientId", "currency", "number", "issuedDate", "dueDate"]);
    assert.notEqual(first.input.request.body.number, second.input.request.body.number);
    assert.notEqual(first.score.reason, "request-body-withheld");
    assert.deepEqual([withheld.score.result, withheld.score.reason], ["not-comparable", "request-body-withheld"]);
    const batch = { ...owner, operationId: "getMultipleTimeEntries", method: "POST", status: 200, response: [],
        request: { path: workspace + "/time-entries/batch", query: {}, body: {} } };
    // The recorder keeps timeEntryIds from 13 December 2026, 09:27:51Z. Before that the body can have lost it.
    assert.equal((await trace([batch], "2026-12-13T09:27:50Z"))[0].score.reason, "request-body-withheld");
    assert.notEqual((await trace([batch], "2026-12-13T09:27:51Z"))[0].score.reason, "request-body-withheld");
});
