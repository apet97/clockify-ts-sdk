import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

import { createClockifyEmulator, emulatorSettings, predictClockifyRequest, predictClockifyResponse } from "../emulator.mjs";
import { seedWorkspace } from "../scenarios.mjs";

const capture = name => new URL("../../spec/evidence/cassettes/elevation/capabilities-" + name + ".json", import.meta.url);
const workspace = file => JSON.parse(readFileSync(file, "utf8")).rows[0].response.workspaceSettings;
const compact = workspace(capture("baseline-20261213022839566"));
const expanded = capture("sweep-full-baseline-20261214001756817");
const current = existsSync(expanded) ? workspace(expanded) : undefined;
const replay = { recordedSettings: "0.11" };
const actor = { role: "member", tokenType: "apiKey", plan: "TRIAL", region: "global", workspaceId: "example" };
const request = { method: "GET", path: "/workspaces/example/projects" };
const post = (e, path, body) => e.fetch("/workspaces/" + e.workspaceId + path, { method: "POST", body: JSON.stringify(body) });

test("the emulator returns isolated copies of its exact unlocked workspace receipt", async () => {
    const e = createClockifyEmulator(actor);
    const settings = emulatorSettings();
    assert.deepEqual(settings, current ?? compact);
    assert.equal(e.recordedSettings, current ? undefined : "0.11");
    assert.deepEqual(e.settings, settings);
    const read = await e.fetch("/workspaces/example");
    assert.equal(read.status, 200);
    assert.deepEqual((await read.json()).workspaceSettings, settings);
    settings.approvalSettings.approvalRoles.length = 0;
    assert.deepEqual(e.settings, current ?? compact);
    assert.deepEqual(emulatorSettings(), current ?? compact);
    assert.equal((await e.fetch(request.path)).status, 200);
});

test("the compact replay marker travels separately through both predictors and the local transport", async () => {
    const settings = emulatorSettings(replay);
    assert.deepEqual(settings, compact);
    assert.equal(Object.hasOwn(settings, "recordedSettings"), false);
    const context = { ...actor, settings, ...replay };
    const direct = predictClockifyResponse("projects.list", context);
    assert.equal(direct.http, 200);
    assert.equal(predictClockifyRequest(request, context).source, direct.source);
    for (const e of [createClockifyEmulator({ ...actor, ...replay }), createClockifyEmulator(context)]) {
        assert.equal(e.recordedSettings, "0.11");
        assert.deepEqual(e.settings, compact);
        assert.equal((await e.fetch(request.path)).status, 200);
        assert.equal(e.requests[0].source, direct.source);
    }
    const raw = { ...actor, settings: structuredClone(compact) };
    const unmarked = createClockifyEmulator(raw);
    assert.equal(unmarked.recordedSettings, undefined);
    assert.equal(predictClockifyResponse("projects.list", raw).status, current ? "unknown" : "supported");
    assert.equal(predictClockifyRequest(request, raw).http, current ? null : 200);
    assert.equal((await unmarked.fetch(request.path)).status, current ? 501 : 200);
    if (current) {
        assert.ok(direct.match.unrecordedSettings.includes("timeOff.active"));
        const mixed = { ...context, settings: { ...compact, timeOff: current.timeOff } };
        assert.equal(predictClockifyResponse("projects.list", mixed).status, "unknown");
        assert.equal(predictClockifyRequest(request, mixed).http, null);
        const expandedResponse = predictClockifyResponse("projects.list", { ...context, settings: current });
        assert.equal(expandedResponse.http, 200);
        assert.equal(expandedResponse.match.unrecordedSettings, undefined);
    }
});

test("missing settings and incomplete projections cannot borrow a recorded answer", async () => {
    assert.equal(predictClockifyResponse("projects.list", actor).status, "unknown");
    assert.equal(predictClockifyRequest(request, actor).status, "unknown");
    for (const context of [{ ...actor, settings: emulatorSettings() }, { ...actor, ...replay, settings: emulatorSettings(replay) }]) {
        delete context.settings.lockTimeZone;
        assert.equal(predictClockifyResponse("projects.list", context).status, "unknown");
        assert.equal(predictClockifyRequest(request, context).http, null);
        assert.equal((await createClockifyEmulator(context).fetch(request.path)).status, 501);
    }
    assert.throws(() => createClockifyEmulator({ recordedSettings: "future" }), /recording format/);
    assert.throws(() => emulatorSettings({ recordedSettings: true }), /recording format/);
});

test("the fixed and automatic lock seeds use compact receipts only until replaced by caller settings", async () => {
    for (const [lockSchedule, file] of [
        [undefined, "fields-locked-20261213060628963"], ["fixed", "fields-locked-20261213060628963"],
        ["weekly", "fields-automatic-20261213060811925"], ["monthly", "fields-automatic-20261213060919425"],
        ["older-than-months", "fields-automatic-20261213061021103"], ["older-than-weeks", "fields-automatic-20261213061119060"],
        ["older-than-days", "fields-automatic-20261213061220658"],
    ]) {
        const options = { ...actor, scenarios: ["locked"], lockSchedule };
        const e = createClockifyEmulator(options);
        assert.equal(e.recordedSettings, "0.11");
        const run = JSON.parse(readFileSync(capture(file), "utf8"));
        const receipt = run.rows.find(r => r.role === "member" && r.case === "settings-probe" && r.entity.locked && !r.entity.task);
        assert.deepEqual(e.settings, run.settings[receipt.settings]);
        const entry = { ...receipt.request.body, projectId: e.fixtures.projects.public.id };
        const refusal = await post(e, "/time-entries", entry);
        assert.equal(refusal.status, receipt.status);
        assert.equal((await refusal.json()).code, 1003);
        const supplied = createClockifyEmulator({ ...options, settings: e.settings });
        assert.equal(supplied.recordedSettings, undefined);
        // The caller's own settings with the same date give the recorded refusal too, for a fixed date and for the date of an automatic lock.
        const suppliedRefusal = await post(supplied, "/time-entries", entry);
        assert.equal(suppliedRefusal.status, receipt.status, String(lockSchedule));
        assert.equal((await suppliedRefusal.json()).code, 1003);
        const unlocked = createClockifyEmulator({ ...options, settings: emulatorSettings() });
        assert.equal(unlocked.settings.lockTimeEntries, null);
        assert.equal((await post(unlocked, "/time-entries", entry)).status, 201);
    }
});

test("public projects inherit recorded default billability and abstain without the setting", async () => {
    const file = capture("sweep-default-billability-off-core-20261214090310707");
    const off = JSON.parse(readFileSync(file));
    const on = JSON.parse(readFileSync(expanded));
    for (const run of [off, on]) {
        const controls = run.rows.filter(row => row.case === "probe" && row.operationId === "createProject");
        assert.equal(new Set(controls.map(row => row.role)).size, 4);
        for (const row of controls) {
            const settings = run.settings[row.settings];
            const e = createClockifyEmulator({ role: row.role, settings });
            const result = await post(e, "/projects", { name: "New account", isPublic: true });
            assert.equal(result.status, 201);
            const project = await result.json();
            assert.equal(project.billable, row.response.billable);
            assert.equal(e.state.projects.find(record => record.id === project.id).billable, row.response.billable);
        }
    }
    const settings = emulatorSettings();
    delete settings.defaultBillableProjects;
    const e = createClockifyEmulator({ settings });
    const before = structuredClone(e.state.projects);
    assert.equal((await post(e, "/projects", { name: "Unconfirmed", isPublic: true })).status, 501);
    assert.deepEqual(e.state.projects, before);
});

test("a missing member display setting cannot invent duration or default visibility on a write", async () => {
    for (const key of ["onlyAdminsSeeProjectStatus", "isProjectPublicByDefault"]) {
        const settings = emulatorSettings();
        delete settings[key];
        const e = createClockifyEmulator({ ...actor, settings });
        const before = structuredClone(e.state.projects);
        assert.equal((await post(e, "/projects", { name: "Missing display setting" })).status, 501);
        assert.deepEqual(e.state.projects, before);
    }
    const settings = emulatorSettings();
    delete settings.expensesEnabled;
    const e = createClockifyEmulator({ ...actor, settings });
    assert.equal((await post(e, "/projects", { name: "Unrelated switch", isPublic: true })).status, current ? 201 : 501);
});

test("a wrong scenario is named, with the ones that the emulator has", () => {
    const message = scenarios => { try { return String(createClockifyEmulator({ scenarios })); } catch (error) { return error.name + ": " + error.message; } };
    assert.equal(message(["locked", "lock"]), 'TypeError: The emulator has no scenario "lock". Use locked, approved, archived or required-custom-fields.');
    for (const name of ["dst", "multiple-currencies"]) {
        assert.equal(message([name]), `TypeError: The emulator has no scenario "${name}". Only seedWorkspace has it.`);
        assert.doesNotThrow(() => seedWorkspace({ scenarios: [name] }));
    }
    assert.equal(message("locked"), "TypeError: Supply scenarios as an array of names.");
    assert.doesNotThrow(() => createClockifyEmulator({ scenarios: ["locked", "approved", "archived", "required-custom-fields"] }));
});

test("the package page has each creation option of the emulator, with its default", () => {
    const source = readFileSync(new URL("../emulator.mjs", import.meta.url), "utf8"), page = readFileSync(new URL("../README.md", import.meta.url), "utf8");
    const start = source.indexOf("export function createClockifyEmulator("), body = source.slice(start, source.indexOf("function bind(", start));
    const [, taken] = /const \{([^}]*(?:\{\}[^}]*)*)\} = options/.exec(body);
    const defaults = new Map(taken.split(",").map(part => part.trim().split(/\s*=\s*/)).map(([name, value]) => [name.split(":")[0], value]));
    const options = new Set([...defaults.keys(), ...[...body.matchAll(/\boptions\.(\w+)/g)].map(match => match[1]), "settings", "recordedSettings"]);
    const table = page.slice(page.indexOf("### Creation options"), page.indexOf("## Test an add-on offline"));
    const rows = new Map(table.split("\n").filter(line => line.startsWith("| `")).flatMap(line => {
        const [, names, values] = line.split("|");
        const list = names.match(/\w+/g), given = list.length > 1 ? values.split(",") : [values];
        return list.map((name, index) => [name, (given[index] ?? given[0]).trim()]);
    }));
    assert.deepEqual([...rows.keys()].sort(), [...options].sort());
    for (const [name, value] of defaults) if (value !== undefined) assert.equal(rows.get(name), "`" + value + "`", name);
});
