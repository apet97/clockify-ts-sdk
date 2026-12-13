import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ServerResponse } from "node:http";
import { Readable } from "node:stream";
import test from "node:test";

import { MOCK_ROLE_FIXTURES as FX, MOCK_ROLES, seedWorkspace } from "../index.mjs";

// Exercise the mock server's actual HTTP handler with no credentials or network.
async function request(mock, path, body, method = body ? "POST" : "GET") {
    const req = Object.assign(Readable.from(body ? [JSON.stringify(body)] : []), {
        method, url: "/api/v1/workspaces/" + mock.workspaceId + path, headers: {},
    });
    const res = new ServerResponse(req);
    const payload = await new Promise((resolve) => {
        res.end = resolve;
        mock.server.emit("request", req, res);
    });
    return { status: res.statusCode, body: JSON.parse(payload), derived: res.mockDerived };
}

const captures = {
    TXT: ["20261213070151779", "project-20261213070252690", "optional-20261213070511368", "project-optional-20261213070549445"],
    NUMBER: ["20261213070846568", "project-20261213070942790", "optional-20261213071102494", "project-optional-20261213071139508"],
    LINK: ["20261213071643023", "project-20261213071739182", "optional-20261213071859337", "project-optional-20261213071935675"],
    DROPDOWN_SINGLE: ["20261213072049986", "project-20261213072146210", "optional-20261213072306631", "project-optional-20261213072342718"],
    DROPDOWN_MULTIPLE: ["20261213072504402", "project-20261213072600558", "optional-20261213072718517", "project-optional-20261213072754686"],
    CHECKBOX: ["20261213073118620", "unchecked-20261213073214829", "project-20261213073242901", "project-unchecked-20261213073349737",
        "optional-20261213073654428", "project-optional-20261213073731400"],
};
const stopCaptures = {
    DROPDOWN_MULTIPLE: ["stop-20261213080141032", "project-stop-20261213080244438", "optional-stop-20261213080406675",
        "project-optional-stop-20261213080509203"],
    DROPDOWN_SINGLE: ["stop-20261213075636147", "project-stop-20261213075738473", "optional-stop-20261213075901724",
        "project-optional-stop-20261213080004125"],
    LINK: ["stop-20261213075131770", "project-stop-20261213075234244", "optional-stop-20261213075356370",
        "project-optional-stop-20261213075459087"],
    NUMBER: ["stop-20261213074627742", "project-stop-20261213074730790", "optional-stop-20261213074852901",
        "project-optional-stop-20261213074955060"],
    TXT: ["stop-20261213074122621", "project-stop-20261213074224945", "optional-stop-20261213074346943",
        "project-optional-stop-20261213074449168"],
    CHECKBOX: ["stop-20261213073428615", "project-stop-20261213073532377", "optional-stop-20261213073818206",
        "project-optional-stop-20261213073920462"],
};
const samples = {
    TXT: "Fixture note", NUMBER: 89, LINK: "https://example.invalid/field-readback",
    DROPDOWN_SINGLE: "Alpha", DROPDOWN_MULTIPLE: ["Alpha", "Beta"],
};
const scenarios = ["required-custom-fields"];
const own = (mock) => "/user/" + mock.userId + "/time-entries";
const fieldOf = (mock) => mock.state.customFields.find((field) => field.id === FX.customField.id);
const capture = (name, customFieldType) => {
    const path = "../../spec/evidence/cassettes/elevation/capabilities-entry-field-measure-" + name + ".json";
    const { rows } = JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
    // The TXT controls omit fieldType from the probe entity. Every tape
    // records the visible field itself on the workspace inventory read.
    const inventory = rows.find((row) => row.case === "entry-field-inventory").response;
    assert.equal(inventory.length, 1);
    const [recorded] = inventory;
    assert.equal(recorded.type, customFieldType);
    assert.equal(recorded.entityType, "TIMEENTRY");
    assert.equal(recorded.status, "VISIBLE");
    assert.equal(recorded.required, !name.includes("optional"));
    return { rows, recorded };
};

for (const [customFieldType, names] of Object.entries(captures)) for (const name of names) {
    test(customFieldType + " reproduces all four role outcomes from " + name, async () => {
        const { rows, recorded } = capture(name, customFieldType);
        for (const role of MOCK_ROLES) {
            const mock = seedWorkspace({ role, scenarios, customFieldType });
            const field = fieldOf(mock);
            assert.equal(field.type, customFieldType);
            assert.equal(field.required, true);
            // Toggle only this test fixture to replay the measured optional control.
            field.required = recorded.required;
            const controls = rows.filter((row) => row.role === role && row.entity);
            assert.equal(controls.length, name.includes("unchecked") ? 1 : field.required ? 4 : 2);
            for (const row of controls) {
                const body = structuredClone(row.request.body);
                if (body.projectId) body.projectId = FX.projects.public.id;
                // Cassettes retain only the field reference. Use synthetic values,
                // keeping the same position within the dropdown choices.
                const sample = customFieldType === "CHECKBOX" ? row.entity.customFieldChecked : samples[customFieldType];
                if (customFieldType === "CHECKBOX") {
                    assert.equal(field.workspaceDefaultValue, row.entity.checkboxDefault);
                    if (body.customFields) assert.equal(sample, !name.includes("unchecked"));
                }
                if (body.customFields) {
                    assert.equal(body.customFields[0].customFieldId, recorded.id);
                    assert.equal(Object.hasOwn(body.customFields[0], "value"), false);
                    Object.assign(body.customFields[0], { customFieldId: field.id, value: sample });
                    assert.equal(row.observed, "field-readback-confirmed");
                }
                const route = row.request.path.includes("/user/") ? own(mock) : "/time-entries";
                const before = mock.state.entries.length;
                const result = await request(mock, route, body);
                assert.equal(result.status, row.status);
                if (row.status === 400) {
                    assert.equal(result.body.code, row.code);
                    assert.equal(mock.state.entries.length, before);
                    continue;
                }
                assert.equal(row.status, 201);
                const entry = result.body;
                assert.equal(mock.state.entries.length, before + 1);
                assert.equal(entry.workspaceId, mock.workspaceId);
                assert.equal(entry.userId, mock.userId);
                assert.equal(entry.projectId, body.projectId ?? null);
                assert.equal(entry.taskId, null);
                assert.deepEqual(entry.timeInterval, row.response.timeInterval);
                assert.equal(entry.tagIds, row.response.tagIds);
                assert.equal(entry.customFieldValues.length, row.response.customFieldValues.length);
                assert.deepEqual(entry.customFieldValues, [{ customFieldId: field.id, ...(body.customFields && { value: sample }) }]);
                const saved = await request(mock, "/time-entries/" + entry.id);
                assert.equal(saved.status, 200);
                assert.deepEqual(saved.body.customFieldValues, entry.customFieldValues);
            }
        }
    });
}

for (const [customFieldType, names] of Object.entries(stopCaptures)) for (const name of names) {
    test(customFieldType + " stops preserve the observed current timer state from " + name, async () => {
        const { rows, recorded } = capture(name, customFieldType);
        assert.equal(rows.filter((row) => row.entity?.running).length, MOCK_ROLES.length);
        for (const role of MOCK_ROLES) {
            const start = rows.find((row) => row.role === role && row.case === "entry-field-stop-start");
            const stop = rows.find((row) => row.role === role && row.entity?.running);
            const after = rows[rows.indexOf(stop) + 1];
            assert.equal(stop.entity.fieldType ?? recorded.type, customFieldType);
            assert.equal(stop.entity.subject, "self");
            assert.equal(stop.entity.requiredCustomField, recorded.required);
            assert.equal(stop.entity.project, name.includes("project"));
            assert.equal(stop.method, "PATCH");
            assert.equal(after.case, "entry-field-stop-after");
            assert.equal(after.response.id, start.response.id);
            const mock = seedWorkspace({ role, scenarios, customFieldType });
            fieldOf(mock).required = stop.entity.requiredCustomField;
            const requestBody = structuredClone(start.request.body);
            if (requestBody.projectId) requestBody.projectId = FX.projects.public.id;
            const created = await request(mock, "/time-entries", requestBody);
            assert.equal(created.status, start.status);
            assert.deepEqual(created.body.timeInterval, start.response.timeInterval);
            const before = structuredClone(mock.state.entries);
            const result = await request(mock, own(mock), stop.request.body, "PATCH");
            assert.equal(result.status, stop.status);
            if (stop.status === 400) {
                assert.equal(result.body.code, stop.code);
                assert.deepEqual(mock.state.entries, before);
            } else {
                assert.equal(stop.status, 200);
                assert.equal(result.body.id, created.body.id);
                assert.deepEqual(result.body.timeInterval, stop.response.timeInterval);
            }
            const saved = await request(mock, "/time-entries/" + created.body.id);
            assert.deepEqual(saved.body, { ...created.body, timeInterval: after.response.timeInterval });
            const current = await request(mock, own(mock) + "?in-progress=true");
            assert.deepEqual(current.body, after.response.timeInterval.end === null ? [saved.body] : []);
        }
    });
}

test("a changed timer, field configuration or stop request stays outside the control", async () => {
    const mock = seedWorkspace({ scenarios, customFieldType: "CHECKBOX" });
    const started = await request(mock, "/time-entries", { description: "Sample timer", start: "2026-12-13T07:00:58Z" });
    const entry = mock.state.entries.find((row) => row.id === started.body.id);
    const field = fieldOf(mock);
    const stop = { end: "2026-12-13T07:01:58Z" };
    const unmeasured = async (route = own(mock), body = stop) => {
        const before = structuredClone(mock.state.entries);
        const response = await request(mock, route, body, "PATCH");
        assert.equal(response.derived, "unmeasured_custom_field");
        assert.deepEqual(mock.state.entries, before);
    };
    await unmeasured("/user/" + FX.otherUserId + "/time-entries");
    await unmeasured(own(mock) + "?other=true");
    await unmeasured(own(mock), { ...stop, description: "extra" });
    await unmeasured(own(mock), { end: entry.timeInterval.start });
    field.required = false;
    await unmeasured();
    field.required = true;
    field.workspaceDefaultValue = false;
    await unmeasured();
    field.workspaceDefaultValue = null;
    entry.customFieldValues[0].value = false;
    await unmeasured();
    delete entry.customFieldValues[0].value;
    mock.state.entries.push(structuredClone(entry));
    await unmeasured();
    mock.state.entries.splice(mock.state.entries.indexOf(entry), 1);
    await unmeasured();
});

const outsideControls = {
    TXT: [null, "", {}, 17, ["Fixture note"]],
    NUMBER: [null, "173", [], {}, true],
    LINK: ["Fixture note", 17, null, ["https://example.invalid"], "ftp://example.invalid/field"],
    DROPDOWN_SINGLE: [null, "", 0, true, ["Alpha"], "Beta", "Other"],
    DROPDOWN_MULTIPLE: [null, "", "Alpha", [], ["Alpha"], ["Alpha", "Alpha"], ["Beta", "Alpha"], ["Alpha", "Other"]],
    CHECKBOX: [null, 0, 1, "true", "false", [true], {}],
};
for (const [customFieldType, values] of Object.entries(outsideControls)) test(customFieldType + " rejects unmeasured shapes locally", async () => {
    const mock = seedWorkspace({ scenarios, customFieldType });
    const before = structuredClone(mock.state.entries);
    for (const value of values) {
        const response = await request(mock, own(mock), {
            start: "2026-12-01T09:00:00Z", end: "2026-12-01T09:01:00Z", description: "Readback",
            customFields: [{ customFieldId: fieldOf(mock).id, sourceType: "WORKSPACE", value }],
        });
        assert.equal(response.derived, "unmeasured_custom_field");
    }
    assert.deepEqual(mock.state.entries, before);
});

test("example values stay isolated and the default text fixture and composed scenarios are preserved", async () => {
    const text = seedWorkspace({ scenarios });
    const numeric = seedWorkspace({ scenarios, customFieldType: "NUMBER" });
    const linked = seedWorkspace({ scenarios, customFieldType: "LINK" });
    const dropdown = seedWorkspace({ scenarios, customFieldType: "DROPDOWN_SINGLE" });
    const multiple = seedWorkspace({ scenarios, customFieldType: "DROPDOWN_MULTIPLE" });
    const checkbox = seedWorkspace({ scenarios, customFieldType: "CHECKBOX" });
    const sample = (mock) => mock.state.entries.find((row) => row.id === FX.entries.own.id).customFieldValues[0].value;
    assert.equal(sample(text), "Sample");
    assert.equal(sample(numeric), 173);
    assert.equal(sample(linked), "https://example.invalid/entry");
    assert.deepEqual(fieldOf(dropdown).allowedValues, ["Alpha", "Beta"]);
    assert.equal(sample(dropdown), fieldOf(dropdown).allowedValues[0]);
    assert.deepEqual(sample(multiple), ["Alpha", "Beta"]);
    assert.equal(sample(checkbox), true);
    assert.equal(fieldOf(checkbox).workspaceDefaultValue, null);
    sample(multiple).pop();
    assert.deepEqual(fieldOf(multiple).allowedValues, ["Alpha", "Beta"]);
    fieldOf(dropdown).allowedValues.reverse();
    const changed = await request(dropdown, own(dropdown), {
        description: "Changed options", start: "2026-12-01T09:00:00Z", end: "2026-12-01T09:01:00Z",
        customFields: [{ customFieldId: fieldOf(dropdown).id, sourceType: "WORKSPACE", value: "Beta" }],
    });
    assert.equal(changed.derived, "unmeasured_custom_field");
    const fresh = seedWorkspace({ scenarios, customFieldType: "DROPDOWN_SINGLE" });
    assert.deepEqual(fieldOf(fresh).allowedValues, ["Alpha", "Beta"]);
    fieldOf(numeric).required = false;
    assert.ok(fieldOf(text).required);
    const combined = seedWorkspace({ scenarios: [...scenarios, "dst"] });
    assert.equal(sample(combined), "Sample");
    const response = await request(combined, "/time-entries", { start: "2026-11-17T10:05:00Z", end: "2026-11-17T10:06:00Z" });
    assert.equal(response.status, 400);
    assert.equal(response.derived, "required_custom_field");
    assert.equal(fieldOf(seedWorkspace()).required, false);
    for (const options of [{ scenarios, customFieldType: "DATE" }, { customFieldType: "TXT" },
        { scenarios, profile: "b", customFieldType: "NUMBER" }, { scenarios: [...scenarios, "locked"], customFieldType: "NUMBER" }]) {
        assert.throws(() => seedWorkspace(options), /customFieldType/);
    }
});

test("unmeasured requests never fall through to the permissive owner server or change a running timer", async () => {
    const mock = seedWorkspace({ scenarios });
    const field = fieldOf(mock);
    const running = { description: "Sample timer", start: "2026-12-13T07:00:58Z" };
    assert.equal((await request(mock, "/time-entries", running)).status, 201);
    const before = structuredClone(mock.state.entries);
    const input = { ...running, end: "2026-12-13T07:01:58Z" };
    const item = { customFieldId: field.id, sourceType: "WORKSPACE", value: "Example text" };
    const unmeasured = async (body, route = "/time-entries") => {
        const response = await request(mock, route, body);
        assert.equal(response.status, 404);
        assert.equal(response.derived, "unmeasured_custom_field");
    };
    await unmeasured(running);
    await unmeasured(running, own(mock));
    await unmeasured(input, "/user/" + FX.otherUserId + "/time-entries");
    await unmeasured({ ...input, customFields: [item] });
    await unmeasured({ ...input, taskId: FX.tasks.public.id, projectId: FX.projects.public.id });
    await unmeasured({ ...input, projectId: FX.projects.joined.id });
    await unmeasured({ ...input, tagIds: [FX.tag.id] });
    await unmeasured({ ...input, customFieldValues: [item] });
    await unmeasured({ ...input, description: " " });
    await unmeasured({ ...input, end: input.start });
    for (const customFields of [[], [item, item], [{ ...item, value: 42 }], [{ ...item, value: "" }],
        [{ ...item, sourceType: "PROJECT" }], [{ ...item, customFieldId: FX.client.id }]]) {
        await unmeasured({ ...input, customFields }, own(mock));
    }
    const project = mock.state.projects.find((row) => row.id === FX.projects.public.id);
    project.archived = true;
    await unmeasured({ ...input, projectId: project.id });
    field.required = false;
    await unmeasured({ ...input, customFields: [item] }, own(mock));
    field.required = true;
    field.status = "INACTIVE";
    await unmeasured(input);
    field.status = "VISIBLE";
    mock.workspace.workspaceSettings.forceTags = true;
    await unmeasured(input);
    assert.deepEqual(mock.state.entries, before);
});
