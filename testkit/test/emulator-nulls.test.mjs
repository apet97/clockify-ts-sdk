import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createClockifyEmulator } from "../emulator.mjs";

// The measured answers (spec/evidence/recordings/reads-nulls.json) for records written without their optional fields.
const recording = JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/reads-nulls.json", import.meta.url)));
const measured = (name) => recording.rows.find((row) => row.case === name).response;
const nullKeys = (value) => Object.keys(value).filter((key) => value[key] === null).sort();

const call = async (e, path, body) => {
    const response = await e.fetch("/workspaces/" + e.workspaceId + path, { method: "POST", body: JSON.stringify(body) });
    assert.equal(response.status, 201, path);
    return response.json();
};

test("records created without optional fields answer the measured nulls", async () => {
    const e = createClockifyEmulator({ rateLimit: false });
    const client = await call(e, "/clients", { name: "bare client" });
    for (const key of ["email", "ccEmails", "address", "note"]) {
        assert.equal(measured("client.create.unset")[key], null, "recorded " + key);
        assert.equal(client[key], null, "twin client " + key);
    }
    const project = await call(e, "/projects", { name: "bare project" });
    for (const key of ["budgetEstimate", "estimateReset"]) {
        assert.equal(measured("project.create.unset")[key], null, "recorded " + key);
        assert.equal(project[key], null, "twin project " + key);
    }
    assert.equal(project.timeEstimate.resetOption, measured("project.create.unset").timeEstimate.resetOption);
    const task = await call(e, "/projects/" + project.id + "/tasks", { name: "bare task" });
    assert.equal(measured("task.create.unset").assigneeId, null);
    assert.equal(task.assigneeId, null);
    const entry = await call(e, "/time-entries", { start: "2023-10-17T20:00:00Z", end: "2023-10-17T20:30:00Z", projectId: project.id });
    const recorded = measured("entry.create.unset");
    for (const key of nullKeys(recorded).filter((key) => Object.hasOwn(entry, key) || key === "kioskId")) {
        assert.equal(entry[key], null, "twin entry " + key);
    }
});
