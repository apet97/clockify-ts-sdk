import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

import { createClockifyEmulator, emulatorSettings, predictClockifyRequest } from "../emulator.mjs";
import { comparable, recordedSession } from "./recorded-session.mjs";

const current = existsSync(new URL("../../spec/evidence/cassettes/elevation/capabilities-sweep-full-baseline-20261214001756817.json", import.meta.url));
const text = { name: "Purchase order", type: "TXT", entityType: "TIMEENTRY", required: false, status: "VISIBLE" };
const inactive = { ...text, status: "INACTIVE" };
const required = { ...text, required: true, onlyAdminCanEdit: false };
const minute = { start: "2026-12-01T08:00:00Z", end: "2026-12-01T08:01:00Z", description: "Estimate" };
const workspace = "/custom-fields";
const project = e => "/projects/" + e.fixtures.projects.public.id + workspace;
const request = (e, method, path, body, caller = e) => caller.fetch("/workspaces/" + e.workspaceId + path, {
    method, ...(body && { body: JSON.stringify(body) }),
});
async function send(e, status, method, path, body, caller) {
    const response = await request(e, method, path, body, caller);
    assert.equal(response.status, status, method + " " + path);
    assert.equal(response.headers.get("X-Clockify-Emulator"), status === 501 ? "unknown" : "observed");
    if (status === 204) return assert.equal(await response.text(), "");
    return response.json();
}

test("one fresh field is shared between callers, while unauthorized writes leave its definition unchanged", async () => {
    for (const role of ["member", "team_manager", "project_manager"]) {
        const e = createClockifyEmulator();
        const user = e.state.users.find(row => row.id === e.fixtures.otherUserId);
        if (role !== "member") user.roles = [{ role: role.toUpperCase(), entities: [] }];
        const caller = e.asUser(user.id, { settings: e.settings, recordedSettings: e.recordedSettings });
        await send(e, 403, "POST", workspace, text, caller);
        assert.deepEqual(e.state.customFields, []);
        const field = await send(e, 201, "POST", workspace, text);
        assert.equal(field.onlyAdminCanEdit, false);
        const ref = "/" + field.id;
        const assigned = { status: "VISIBLE", defaultValue: "Internal" };
        const rename = { name: "Billing code", required: false, status: "VISIBLE", type: "TXT" };
        assert.deepEqual(await send(e, 200, "GET", project(e) + "?entity-type=TIMEENTRY", null, caller), [field]);
        await send(e, 403, "PATCH", project(e) + ref, assigned, caller);
        await send(e, 403, "PUT", workspace + ref, rename, caller);
        await send(e, 403, "DELETE", workspace + ref, null, caller);
        assert.deepEqual(e.state.customFields, [field]);
        const renamed = await send(e, 200, "PUT", workspace + ref, rename);
        assert.equal(renamed.id, field.id);
        assert.equal(renamed.name, rename.name);
        assert.deepEqual(await send(e, 200, "GET", workspace + "?name=illing&status=VISIBLE"), [renamed]);
        assert.deepEqual(await send(e, 200, "GET", workspace + "?entity-type=USER"), []);
        await send(e, 204, "DELETE", workspace + ref);
        assert.deepEqual(await send(e, 200, "GET", workspace), []);
    }
});

test("an inactive workspace field can be attached, inspected and removed on a single project", async () => {
    const e = createClockifyEmulator();
    const id = e.fixtures.projects.public.id;
    const field = await send(e, 201, "POST", workspace, inactive);
    const ref = project(e) + "/" + field.id;
    const list = project(e) + "?entity-type=TIMEENTRY";
    assert.deepEqual(await send(e, 200, "GET", list), []);
    assert.deepEqual(await send(e, 200, "GET", workspace + "?status=INACTIVE"), [field]);
    assert.deepEqual(await send(e, 200, "DELETE", ref), field);
    const patch = { status: "VISIBLE", defaultValue: "Customer choice" };
    const attached = await send(e, 200, "PATCH", ref, patch);
    assert.equal(attached.status, "INACTIVE");
    assert.deepEqual(attached.projectDefaultValues, [{ projectId: id, status: "VISIBLE", value: patch.defaultValue }]);
    assert.deepEqual(await send(e, 200, "GET", list), [attached]);
    assert.deepEqual(await send(e, 200, "GET", list + "&status=VISIBLE"), [attached]);
    await send(e, 501, "POST", "/time-entries", { ...minute, projectId: id });
    assert.deepEqual(await send(e, 200, "PATCH", ref, patch), attached);
    assert.deepEqual((await send(e, 200, "DELETE", ref)).projectDefaultValues, []);
    assert.deepEqual(await send(e, 200, "GET", list), []);
    assert.equal(e.state.customFields[0].status, "INACTIVE");
    await send(e, 204, "DELETE", workspace + "/" + field.id);
    assert.deepEqual(e.state.customFields, []);
});

test("a project setting keeps its status when a write names none, and a new one is invisible", async () => {
    const read = name => JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/" + name + ".json", import.meta.url), "utf8")).rows;
    const shown = fields => fields.flatMap(field => field.projectDefaultValues).map(({ value, status }) => ({ value, status }));
    const e = createClockifyEmulator({ decisions: "model", rateLimit: false });
    e.state.customFields = [];
    // clears-owner.json: each write of the project's setting, and the list after it.
    const clears = read("clears-owner"), { id } = await send(e, 201, "POST", workspace, { ...clears[107].request.body, name: "Kept" });
    for (let index = 108; index < 119; index += 2) {
        await send(e, 200, "PATCH", project(e) + "/" + id, clears[index].request.body);
        assert.deepEqual(shown(await send(e, 200, "GET", workspace)), shown(clears[index + 1].response), "clears-owner.json row " + index);
    }
    // live-fields.json: an INACTIVE setting is gone, and the one that `{}` makes shows null in the reply and INVISIBLE in the list.
    const live = read("live-fields"), seeded = change => Object.assign(e.state.customFields[0], change);
    seeded({ status: "INACTIVE" });
    await send(e, 200, "PATCH", project(e) + "/" + id, live[35].request.body);
    assert.deepEqual(shown([await send(e, 200, "PATCH", project(e) + "/" + id, live[37].request.body)]), shown([live[37].response]));
    const listed = live[38].response.filter(row => row.id === live[37].response.id);
    assert.deepEqual(shown(await send(e, 200, "GET", project(e))), shown(listed));
    // reads-effect-e2-admin.json rows 19, 25 and 32: the reply shows the status that the setting keeps, also for a visible field.
    seeded({ status: "VISIBLE" });
    for (const [index, { response }] of read("reads-effect-e2-admin").entries()) if ([19, 25, 32].includes(index)) {
        const body = index === 19 ? { status: "INVISIBLE", defaultValue: "redacted" } : index === 25 ? { defaultValue: "redacted" } : {};
        assert.deepEqual(shown([await send(e, 200, "PATCH", project(e) + "/" + id, body)]), shown([response]), "reads-effect-e2-admin.json row " + index);
    }
    // No recording has a write without a status for a required field that has no setting on the project.
    seeded({ projectDefaultValues: [], required: true });
    assert.equal((await send(e, 501, "PATCH", project(e) + "/" + id, {})).parameter, "body.status");
    assert.deepEqual(e.state.customFields[0].projectDefaultValues, []);
});

test("null in a write of a field does what leaving the key out does, as recorded", async () => {
    // live-null-fields.json and live-empty-texts.json: each key as null, empty or blank, in a creation, an update and the setting of a project.
    for (const [name, project, first, last] of [["live-null-fields", [10, 11], 100, 123], ["live-empty-texts", [], 150, 160]]) {
        const session = recordedSession(name);
        session.twin.state.customFields = [];
        for (const index of [...project, ...Array.from({ length: last - first + 1 }, (_, step) => first + step)]) {
            const row = session.rows[index], what = [name, index, row.case].join(" "), { status, body } = await session.send(row);
            assert.equal(status, row.status, what + " " + JSON.stringify(body));
            if (index >= first) assert.deepEqual(comparable(body, row.response), comparable(row.response), what);
        }
    }
});

test("a null that no recording has for this kind of field gets a 501 that names the key", async () => {
    const e = createClockifyEmulator({ decisions: "model", rateLimit: false }), hidden = { ...text, status: "INVISIBLE" };
    e.state.customFields = [];
    const missing = async (method, path, body) => (await send(e, 501, method, path, body)).parameter;
    const region = { ...hidden, name: "Region", type: "DROPDOWN_SINGLE", allowedValues: ["North", "South"] };
    assert.equal(await missing("POST", workspace, { ...region, allowedValues: null }), "body.allowedValues");
    assert.equal(await missing("POST", workspace, { ...hidden, type: "CHECKBOX", workspaceDefaultValue: null }), "body.workspaceDefaultValue");
    const choice = await send(e, 201, "POST", workspace, region), field = await send(e, 201, "POST", workspace, hidden);
    assert.equal(await missing("PUT", workspace + "/" + choice.id, { ...region, allowedValues: null }), "body.allowedValues");
    const path = workspace + "/" + field.id, stored = e.state.customFields.find(({ id }) => id === field.id), before = structuredClone(stored);
    assert.equal(await missing("PUT", path, { ...hidden, entityType: null }), "body.entityType");
    for (const key of ["required", "onlyAdminCanEdit"]) {
        stored[key] = true;
        assert.equal(await missing("PUT", path, { ...hidden, [key]: null }), "body." + key);
        stored[key] = false;
    }
    await e.configure({ settings: { kioskEnabled: false } });
    assert.equal(await missing("PUT", path, { ...required, name: hidden.name, onlyAdminCanEdit: null }), "body.onlyAdminCanEdit");
    assert.deepEqual(stored, before);
    await send(e, 200, "PATCH", project(e) + "/" + field.id, { status: "VISIBLE" });
    assert.equal(await missing("PATCH", project(e) + "/" + field.id, { status: null }), "body.status");
});

test("ten USER fields may be visible, the next one is refused, and an update can take the default away", async () => {
    // live-user-field-defaults.json rows 11, 13 and 18. The recorded workspace had seven visible USER fields before.
    const { rows } = JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/live-user-field-defaults.json", import.meta.url), "utf8"));
    const e = createClockifyEmulator({ decisions: "model", rateLimit: false }), next = rows[13].request.body;
    const number = await send(e, 201, "POST", workspace, rows[11].request.body);
    for (let index = 2; index <= 10; index++) await send(e, 201, "POST", workspace, { ...next, name: "Field " + index });
    assert.deepEqual(await send(e, 400, "POST", workspace, next), rows[13].response);
    assert.equal((await send(e, 201, "POST", workspace, { ...next, status: "INVISIBLE" })).status, "INVISIBLE");
    assert.equal((await send(e, 200, "PUT", workspace + "/" + number.id, rows[18].request.body)).workspaceDefaultValue, null);
});

test("four time-entry fields may be visible, and the twin has no answer to the next one", async () => {
    // Rows 30, 33, 37 and 39 make four visible fields, and rows 77 to 80 delete them. No readable recording shows the limit.
    const { rows } = JSON.parse(readFileSync(new URL("../../spec/evidence/cassettes/elevation/capabilities-spot-check-sweep-checks-20261216011056865.json", import.meta.url), "utf8"));
    const e = createClockifyEmulator({ decisions: "model", rateLimit: false }), bodies = [30, 33, 37, 39].map(index => rows[index].request.body);
    const made = [];
    for (const [index, body] of bodies.entries()) made.push(await send(e, 201, "POST", workspace, { ...body, name: "Field " + index }));
    const next = { ...bodies[0], name: "Next" };
    assert.equal((await send(e, 501, "POST", workspace, next)).parameter, "body.status");
    // An invisible field does not count. An update that shows it needs the same answer.
    const hidden = await send(e, 201, "POST", workspace, { ...next, status: "INVISIBLE" });
    assert.equal((await send(e, 501, "PUT", workspace + "/" + hidden.id, next)).parameter, "body.status");
    await send(e, 204, "DELETE", workspace + "/" + made[0].id);
    assert.equal((await send(e, 200, "PUT", workspace + "/" + hidden.id, next)).status, "VISIBLE");
});

test("removing an overridden globally visible field fails without removing its default or the field", async () => {
    const e = createClockifyEmulator();
    const field = await send(e, 201, "POST", workspace, text);
    const ref = project(e) + "/" + field.id;
    const updated = await send(e, 200, "PATCH", ref, { status: "VISIBLE", defaultValue: "Pending" });
    const made = await e.fetch("/workspaces/" + e.workspaceId + "/time-entries", { method: "POST",
        body: JSON.stringify({ ...minute, projectId: e.fixtures.projects.public.id }) });
    assert.equal(made.status, 201);
    const { customFieldValues } = await made.json();
    assert.deepEqual(customFieldValues.map(item => item.value), ["Pending"]);
    assert.equal((await send(e, 400, "DELETE", ref)).code, 501);
    assert.deepEqual(e.state.customFields, [updated]);
    await send(e, 204, "DELETE", workspace + "/" + field.id);
});

test("a workspace profile field remains separate from time entry fields", async () => {
    const e = createClockifyEmulator();
    const field = await send(e, 201, "POST", workspace, { ...text, entityType: "USER", onlyAdminCanEdit: false });
    assert.deepEqual(await send(e, 200, "GET", workspace + "?entity-type=USER"), [field]);
    assert.deepEqual(await send(e, 200, "GET", workspace + "?entity-type=TIMEENTRY"), []);
    await send(e, 204, "DELETE", workspace + "/" + field.id);
});

const values = new Map([
    ["TXT", "Ready"], ["NUMBER", 42], ["LINK", "https://example.org/work"], ["CHECKBOX", false],
    ["DROPDOWN_SINGLE", "North"], ["DROPDOWN_MULTIPLE", ["North", "South"]],
]);

test("required setup uses the saved optional field, then enables, validates and disables each measured type", async () => {
    for (const [type, value] of values) {
        const e = createClockifyEmulator();
        const options = { name: "Order details", type, required: true, onlyAdminCanEdit: false, status: "VISIBLE",
            ...(type.startsWith("DROPDOWN") && { allowedValues: ["North", "South"] }) };
        const identity = { ...options, entityType: "TIMEENTRY" };
        const created = await send(e, current ? 201 : 501, "POST", workspace, identity);
        if (!current) {
            assert.deepEqual(e.state.customFields, []);
            continue;
        }
        assert.equal(created.required, false);
        if (type === "CHECKBOX") assert.equal(created.workspaceDefaultValue, false);
        const [file, offset] = e.requests.at(-1).source.split("#rows/");
        const proof = JSON.parse(readFileSync(new URL("../../" + file, import.meta.url))).rows[Number(offset)];
        assert.equal(proof.request.body.type, type);
        assert.equal(proof.request.body.required, true);
        assert.equal(proof.response.required, false);
        const path = workspace + "/" + created.id;
        const enabled = await send(e, 200, "PUT", path, options);
        assert.equal(enabled.required, true);
        assert.equal(enabled.id, created.id);
        if (type === "CHECKBOX") assert.equal(enabled.workspaceDefaultValue, null);
        const query = "?entity-type=TIMEENTRY&page=1&page-size=200";
        assert.deepEqual(await send(e, 200, "GET", project(e) + query), [enabled]);
        assert.deepEqual(await send(e, 200, "GET", workspace + query), [enabled]);
        const route = "/user/" + e.userId + "/time-entries";
        await send(e, 400, "POST", route, minute);
        const disabled = await send(e, 200, "PUT", path, { ...options, required: false });
        assert.equal(disabled.required, false);
        await send(e, 204, "DELETE", path);
        assert.deepEqual(e.state.customFields, []);

        const field = await send(e, 201, "POST", workspace, identity);
        assert.notEqual(field.id, created.id);
        await send(e, 200, "PUT", workspace + "/" + field.id, options);
        const customFields = [{ customFieldId: field.id, sourceType: "WORKSPACE", value }];
        const saved = await send(e, 201, "POST", route, { ...minute, customFields });
        // Recorded replies name the field and value but do not echo the request's sourceType.
        assert.deepEqual(saved.customFieldValues, [{ customFieldId: field.id, timeEntryId: saved.id, value, name: field.name, type: field.type }]);
        // The entry loses the value of a deleted field (directory-custom-field-use.json row delete.in-use.entry).
        await send(e, 204, "DELETE", workspace + "/" + field.id);
        assert.deepEqual(e.state.entries.find(entry => entry.id === saved.id).customFieldValues, []);
    }
});

test("a fresh required field permits a timer start and refuses the unfilled stop", async () => {
    const e = createClockifyEmulator();
    const field = await send(e, current ? 201 : 501, "POST", workspace, required);
    if (!current) return assert.deepEqual(e.state.customFields, []);
    const path = workspace + "/" + field.id;
    const toggle = { name: required.name, type: required.type, status: "VISIBLE", required: true, onlyAdminCanEdit: false };
    await send(e, 200, "PUT", path, toggle);
    const timer = await send(e, 201, "POST", "/time-entries", { description: minute.description, start: minute.start });
    assert.deepEqual(timer.customFieldValues, [{ customFieldId: field.id, timeEntryId: timer.id, value: null, name: field.name, type: field.type }]);
    await send(e, 400, "PATCH", "/user/" + e.userId + "/time-entries", { end: minute.end });
    assert.equal(e.state.entries.find(entry => entry.id === timer.id).timeInterval.end, null);
});

test("extra controls need exact settings, supported wire inputs, target identity and unambiguous assignments", async () => {
    const e = createClockifyEmulator();
    const incomplete = emulatorSettings();
    delete incomplete.lockTimeZone;
    const request = { path: "/workspaces/" + e.workspaceId + workspace, method: "POST", body: inactive };
    const base = { role: "owner", settings: e.settings, userId: e.userId, workspaceId: e.workspaceId, seed: e.state };
    for (const extra of [{ settings: incomplete }, { plan: "PRO" }, { tokenType: "addonToken" }]) {
        assert.equal(predictClockifyRequest(request, { ...base, ...extra }).http, null);
    }
    if (current) {
        const result = predictClockifyRequest(request, { ...base, plan: "BASIC" });
        assert.equal(result.requiredPlan, "PRO");
        assert.equal(result.http, null);
        const name = "capabilities-sweep-default-billability-off-fields-20261214091130893.json";
        const file = new URL("../../spec/evidence/cassettes/elevation/" + name, import.meta.url);
        const settings = JSON.parse(readFileSync(file)).rows[0].response.workspaceSettings;
        const conflicting = createClockifyEmulator({ settings });
        const dormant = await send(conflicting, 201, "POST", workspace, inactive);
        await send(conflicting, 200, "PATCH", project(conflicting) + "/" + dormant.id,
            { status: "VISIBLE", defaultValue: "Assigned" });
    }
    const field = await send(e, 201, "POST", workspace, text);
    // A taken name is refused as recorded (spec/evidence/recordings/input-limits.json field.dup-exact, repeats-projects.json).
    await send(e, 400, "POST", workspace, text);
    assert.deepEqual(e.state.customFields, [field]);
});

test("a project default of a seeded dropdown without its options gets a local 501 that names the seed", async () => {
    const field = { id: "f".repeat(24), name: "Region", type: "DROPDOWN_SINGLE", entityType: "TIMEENTRY", required: false, status: "VISIBLE" };
    for (const allowedValues of [undefined, null]) {
        const e = createClockifyEmulator({ rateLimit: false, seed: { customFields: [{ ...field, allowedValues }] } });
        const response = await request(e, "PATCH", project(e) + "/" + field.id, { status: "VISIBLE", defaultValue: "North" });
        assert.equal(response.status, 501);
        const { parameter, reason } = await response.json();
        assert.equal(parameter, "seed.customFields");
        assert.match(reason, /dropdown.*allowedValues/);
        assert.equal(e.state.customFields[0].projectDefaultValues, undefined);
    }
    const e = createClockifyEmulator({ rateLimit: false, seed: { customFields: [{ ...field, allowedValues: ["North", "South"] }] } });
    await send(e, 200, "PATCH", project(e) + "/" + field.id, { status: "VISIBLE", defaultValue: "North" });
});

test("refused and unmodeled field operations cannot partially change the workspace or spend extra quota", async () => {
    const e = createClockifyEmulator({ rateLimit: { limit: 1, windowMs: 1000 } });
    const field = await send(e, 201, "POST", workspace, text);
    assert.equal((await request(e, "DELETE", workspace + "/" + field.id)).status, 429);
    assert.deepEqual(e.state.customFields, [field]);
    await e.advance(1000);
    await send(e, 204, "DELETE", workspace + "/" + field.id);
});
