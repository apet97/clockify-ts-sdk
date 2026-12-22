// The twin answers the requests of each recording as Clockify did: the recording is the request list and the expected answer.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createClockifyEmulator, emulatorSettings } from "../emulator.mjs";

const read = name => JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/" + name, import.meta.url), "utf8"));
// Clockify gives names that differ only in letter case in no fixed order, and record IDs of one second in no known order.
// It lists custom fields by ID. A project's list ends with the fields that have a setting there.
const settled = (rows, byId) => rows.map((row, i) => [row, byId ? row.projectDefaultValues?.length ? 1 : 0 : row?.name?.toLowerCase() ?? i])
    .sort(([a, x], [b, y]) => x === y ? (a.id < b.id ? -1 : 1) : 0).map(([row]) => row);
const oneRecord = /^\/workspaces\/\{workspaceId\}\/(?:clients|tags|user-groups|custom-fields)|\/custom-fields/;

/** The request log cites a recording for each answer. A row of these recordings shows the same operation with the same status. */
function assertCited({ status, source }, row) {
    assert.ok(source, row.case + " cites no recording");
    const [, name, at] = /^spec\/evidence\/recordings\/([\w-]+\.json)#\/rows\/(\d+)$/.exec(source) ?? [];
    if (!name || status !== row.status) return;
    const cited = read(name).rows[at];
    assert.deepEqual([cited.method, cited.path, cited.status], [row.method, row.path, row.status]);
}

/**
 * Sends each row of a recording to a new twin and compares the answers. `users` maps the recorded user IDs to roles. The
 * IDs that the twin gives to new records take the place of the recorded ones. A record of these kinds must hold every
 * recorded value; of another record the test compares only `others`, from the
 * state for a read, and of a list of other records nothing. A project's member change is no operation of these
 * kinds, so the rows in `applied` write the recorded members into the state. `visibleFields` is the number of visible
 * fields that the workspace had before the run. The recording leaves them out and counts them in `dropped`.
 */
async function replay(name, { users = {}, others = [], applied = [], visibleFields = 0 }) {
    const { rows, context } = read(name);
    const twin = createClockifyEmulator({ settings: { ...emulatorSettings(), ...context.workspaceSettings }, plan: context.plan,
        rateLimit: false, visibilityDelayMs: {}, decisions: "model" });
    const scope = { teamManagerCreation: false };
    const callers = Object.fromEntries(["owner", "admin", "team_manager", "project_manager", "member"].map(role => [role, twin.asRole(role, { scope })]));
    const ids = new Map([[rows[0].request.path.split("/")[2], twin.workspaceId]]);
    for (const [id, role] of Object.entries(users)) ids.set(id, callers[role].userId);
    const local = value => {
        const text = JSON.stringify(value);
        return text === undefined ? undefined : JSON.parse(text.replace(/[0-9a-f]{24}/g, id => ids.get(id) ?? id));
    };
    const tables = ["projects", "tasks", "entries", "invoices"];
    for (const table of ["clients", "tags", "groups", "customFields", ...tables]) twin.state[table].length = 0;
    twin.state.customFields.push(...Array.from({ length: visibleFields }, (_, i) => ({ id: "field-" + i, workspaceId: twin.workspaceId,
        name: "Other " + i, type: "TXT", entityType: "TIMEENTRY", status: "VISIBLE", required: false })));
    const failures = [];
    for (const [index, row] of rows.entries()) {
        if (applied.includes(row.case)) {
            const { id, memberships } = local(row.response);
            twin.state.projects.find(project => project.id === id).memberships = memberships;
            continue;
        }
        const { path, query, body } = local(row.request);
        const search = new URLSearchParams(Object.entries(query ?? {}).flatMap(([key, value]) => [value].flat().map(item => [key, item])));
        const response = await callers[row.role].fetch("https://api.clockify.me/api/v1" + path + (search.size ? "?" + search : ""),
            { method: row.method, ...(body !== undefined && { body: JSON.stringify(body) }) });
        // The recording also lists fields that the run did not make. Its own lists are the ones that the twin can hold.
        const fields = row.path.endsWith("/custom-fields"), foreign = fields && Array.isArray(row.response);
        const known = answer => foreign && Array.isArray(answer) ? answer.filter(({ id }) => !id.startsWith("field-")) : answer;
        const exact = oneRecord.test(row.path);
        const actual = exact || row.method !== "GET" ? known(await response.json().catch(() => null)) :
            tables.flatMap(table => twin.state[table]).find(record => path.endsWith(record.id));
        const learn = (recorded, mine) => {
            if (recorded?.id && mine?.id && !ids.has(recorded.id)) ids.set(recorded.id, mine.id);
            if (recorded?.currencyId && mine?.currencyId) ids.set(recorded.currencyId, mine.currencyId);
        };
        learn(row.response, actual);
        const expected = local(foreign ? row.response.filter(({ id }) => ids.has(id)) : row.response);
        if (!exact && Array.isArray(expected)) continue;
        const kept = (recorded, mine) => recorded && mine && typeof recorded === "object" && typeof mine === "object" ?
            Object.fromEntries(Object.keys(recorded).filter(key => exact || others.includes(key)).map(key => [key, recorded[key] === "redacted" ? "redacted" : mine[key]])) : mine;
        const wanted = recorded => exact || !recorded || row.status >= 400 ? recorded :
            Object.fromEntries(Object.entries(recorded).filter(([key]) => others.includes(key)));
        const byId = query?.["sort-column"] === "ID" || (fields && (row.path.includes("/projects/") || row.method === "GET"));
        const status = exact || row.method !== "GET" ? response.status : row.status;
        const page = row.headers?.["last-page"] ?? null;
        try {
            if (exact) assertCited(twin.requests.at(-1), row);
            assert.deepEqual({ status, page: page && response.headers.get("Last-Page"),
                answer: status >= 400 ? actual : Array.isArray(expected) && Array.isArray(actual) ? settled(actual, byId).map((item, i) => kept(settled(expected, byId)[i] ?? item, item)) : kept(expected, actual) },
            { status: row.status, page, answer: Array.isArray(expected) ? settled(expected, byId).map(wanted) : wanted(expected) });
        } catch (error) {
            failures.push(index + " " + row.role + " " + row.case + "\n" + error.message);
        }
    }
    assert.equal(failures.length, 0, failures.length + " of " + rows.length + " rows differ\n" + failures.join("\n"));
}

test("clients answer as recorded", () => replay("directory-clients.json", { others: ["clientId", "archived", "status"], applied: ["member.of-private"],
    users: { "000000000000000000000011": "member", "000000000000000000000012": "team_manager" } }));
test("a client's currency and links answer as recorded", () => replay("directory-client-links.json", { others: ["clientId", "archived"],
    applied: ["project.assign-group"], users: { "000000000000000000000011": "member" } }));
test("tags answer as recorded", () => replay("directory-tags.json", { others: ["tagIds"] }));
test("user groups answer as recorded", () => replay("directory-user-groups.json", { others: ["name"], applied: ["project.assign-group"],
    users: { "000000000000000000000010": "member", "000000000000000000000011": "team_manager" } }));
test("custom fields answer as recorded", () => replay("directory-custom-fields.json", {}));
test("each role's field lists, and the defaults of an update, answer as recorded", () => replay("directory-custom-field-use.json", {}));
test("required fields and the statuses that a project gives answer as recorded", () => replay("directory-custom-field-required.json", {}));
test("the sixth visible time-entry field is refused as recorded", () => replay("directory-custom-field-limit.json", { visibleFields: 2 }));
test("a member lists no user groups when only admins open the team page", async () => {
    // capabilities-sweep-member-team-off-20261214043658590.json rows 1122, 1144 and 1166.
    const twin = createClockifyEmulator({ settings: { ...emulatorSettings(), adminOnlyPages: ["TEAM"] } });
    const status = async role => (await twin.asRole(role).fetch("/workspaces/" + twin.workspaceId + "/user-groups")).status;
    assert.deepEqual(await Promise.all(["team_manager", "project_manager", "member"].map(status)), [200, 200, 403]);
});
test("an update keeps the currency of a client when the workspace does not list that currency", async () => {
    // capabilities-validation-sweep-holdout-d-entities-20261214154159073.json row 206.
    const client = { id: "0000000000000000000000c1", name: "zz-before", archived: true, currencyId: "0000000000000000000000c2" };
    const twin = createClockifyEmulator({ settings: emulatorSettings(), seed: { clients: [client] } });
    const reply = await twin.fetch("/workspaces/" + twin.workspaceId + "/clients/" + client.id, { method: "PUT",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "zz-after", archived: true }) });
    const { name, archived, currencyId } = await reply.json();
    assert.deepEqual([reply.status, name, archived, currencyId], [200, "zz-after", true, client.currencyId]);
});
