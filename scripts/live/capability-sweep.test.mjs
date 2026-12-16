import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";

import { confirmedCreation, confirmedDelta, createProbe, knownSetting, probeProfileFields, referenceProfile, trainingPart } from "./capability-sweep.mjs";
import { retryContext, validateSweep } from "./capability-validation.mjs";
import { elevationRoute, projectEvidence, roleNames } from "./elevation.mjs";

function sandbox({ verify = true, feature = "capabilities-validation", explicitManagers = false, managersSeeAll = false,
    restricted = false, visibility = "all", tamper = false } = {}) {
    const workspaceId = "a".repeat(24);
    const actors = new Map(roleNames.map((role, i) => [role, String(i + 1).repeat(24)]));
    const { path } = projectEvidence(workspaceId);
    let guard, label, field;
    const rows = [];
    const clients = Object.fromEntries(roleNames.map((role) => [role, createClockifyClient({
        apiKey: "offline", retryPolicy: false, maxRetries: 0,
        fetch: async (request) => {
            const { op, url } = elevationRoute(request, path);
            const body = request.body ? await request.json() : undefined;
            if (tamper && label.entity?.managerEntryVisibility) url.searchParams.set("notify", "true");
            guard({ op, role, url, dataSent: body });
            const row = { ...label, role, operationId: op.operationId, request: { path: url.pathname, body } };
            rows.push(row);
            const reply = (value, status = 200) => {
                row.status = status;
                row.response = structuredClone(value);
                return status === 204 ? new Response(null, { status }) : Response.json(value, { status });
            };
            if (["users.updateUserCustomFieldValue", "memberProfiles.update"].includes(op.name)) {
                return reply({ code: 501 }, 403);
            }
            assert.equal(role, "owner");
            if (op.name === "memberProfiles.get") return reply({ userCustomFieldValues: [] });
            if (op.name === "customFields.listForWorkspace") return reply(field ? [field] : []);
            if (op.name === "customFields.createForWorkspace") {
                assert.equal(field, undefined);
                field = { ...body, workspaceId, id: "f".repeat(24) };
                return reply(field, 201);
            }
            assert.equal(op.name, "customFields.deleteForWorkspace");
            assert.equal(url.pathname.split("/").at(-1), field.id);
            field = undefined;
            return reply(null, 204);
        },
    })]));
    const ctx = {
        workspaceId, clients, prefix: "zz-sdk-test-20261214000000000-", explicitManagers, managersSeeAll,
        managerEntryVisibility: visibility,
        workspace: { id: workspaceId, workspaceSettings: { onlyAdminsSeeAllTimeEntries: restricted } },
        project: structuredClone, observations: () => ({ feature }), calls: () => rows.length, last: () => rows.at(-1),
        setGuard(fn) { guard = fn; }, mark(name, details) { label = { case: name, ...details }; },
    };
    return { run: () => probeProfileFields(ctx, actors, verify), rows, clean: () => !field && !guard, actors };
}

test("a held-out primary measures each manager's editable other-user PUT with and without visibility", async () => {
    const { run, rows, clean, actors } = sandbox();
    await run();
    assert.ok(clean());
    const probes = rows.filter((r) => r.case === "probe");
    assert.equal(probes.length, 18);
    assert.equal(probes.filter((r) => r.entity.managerEntryVisibility).length, 2);
    for (const role of ["team_manager", "project_manager"]) {
        const puts = probes.filter((r) => r.role === role && r.entity.subject === "other" &&
            r.operationId === "updateUserCustomFieldValue");
        assert.deepEqual(puts.map((r) => r.entity.managerEntryVisibility), [undefined, "all"]);
        assert.notEqual(puts[0].request.body.value, puts[1].request.body.value);
        for (const row of puts) {
            const i = rows.indexOf(row);
            assert.equal(row.entity.onlyAdminCanEdit, false);
            assert.equal(row.request.path.split("/").at(-4), actors.get("member"));
            assert.equal(row.observed, "field-unchanged");
            assert.equal(rows[i - 1].case, "profile-field-list");
            assert.equal(rows[i + 1].case, "profile-field-read");
            assert.equal(rows[i + 1].request.path.split("/").at(-1), actors.get("member"));
        }
    }
});

test("training and already annotated requests keep the original field panel", async () => {
    for (const options of [{ feature: "capabilities", verify: false }, { explicitManagers: true },
        { restricted: true }, { managersSeeAll: true }]) {
        const { run, rows, clean } = sandbox(options);
        await run();
        assert.ok(clean());
        assert.equal(rows.filter((r) => r.case === "probe").length, 16);
    }
});

test("manager controls require a verified held-out context and preserve the wire guard and cleanup", async () => {
    for (const options of [{ feature: "capabilities" }, { visibility: "own" }]) {
        const { run, rows, clean } = sandbox(options);
        await assert.rejects(run(), /invalid_manager_control/);
        assert.ok(clean());
        assert.equal(rows.length, 0);
    }
    const { run, rows, clean } = sandbox({ tamper: true });
    await assert.rejects(run());
    assert.ok(clean());
    assert.ok(rows.some((r) => r.case === "profile-field-cleanup"));
    assert.ok(rows.every((r) => !r.entity?.managerEntryVisibility && r.case !== "probe"));
});

test("a manager transport interruption before the second roster keeps a replayable target", async () => {
    const settings = { base: { canManagerEditUsersTime: true } };
    for (const managedUser of [true, false]) {
        let label;
        const rows = [];
        const probe = createProbe({ mark(name, details) { label = { case: name, ...details }; },
            calls: () => rows.length, last: () => rows.at(-1) }, true);
        const entity = { subject: "other", managedUser };
        await assert.rejects(probe("team_manager", "expenses.create", entity, async () => {
            rows.push({ ...label, role: "team_manager", operationId: "createExpense", settings: "base", status: 429 });
            throw Object.assign(new Error("rate limit"), { statusCode: 429 });
        }), /rate limit/);
        const prior = { feature: "capabilities-validation-incomplete", settings, rows };
        assert.deepEqual(retryContext(prior, rows[0], 0).context.entity, entity);
        const check = validateSweep({ ...prior, feature: "capabilities-validation" }, true, () => ({ status: "supported" }));
        assert.equal(check.predicted, 0);
    }
});

const reference = JSON.parse(readFileSync(referenceProfile, "utf8")).rows[0].response.workspaceSettings;

test("a setting is named by itself or by one field of its group", () => {
    for (const path of ["numberFormat", "breakSettings", "breakSettings.breaksEnabled", "schedulingSettings.whoCanCreateAssignments",
        "timeOff.regularUserCanSeeOtherUsersTimeOff", "expenseApprovalSettings.approvalEnabled"]) assert.equal(knownSetting(path), true, path);
    for (const path of ["", "other", "toString", "numberFormat.length", "breakSettings.", "breakSettings.other", "breakSettings.breaksEnabled.x",
        "workingDays.0", "timeOff.toString"]) assert.equal(knownSetting(path), false, path);
});

test("a named field doesn't license a change to its neighbour", () => {
    const { breakSettings, timeOff } = reference;
    const changed = { ...reference, breakSettings: { ...breakSettings, breaksEnabled: !breakSettings.breaksEnabled } };
    assert.equal(confirmedDelta(changed, ["breakSettings.breaksEnabled"]), true);
    assert.equal(confirmedDelta(changed, ["breakSettings"]), true);
    assert.equal(confirmedDelta(reference, []), true);
    for (const paths of [[], ["timeOff"], ["breakSettings", "breakSettings.breaksEnabled"], ["breakSettings.breaksEnabled", "breakSettings.breaksEnabled"],
        ["breakSettings.breaksEnabled", "forceTags"]]) assert.equal(confirmedDelta(changed, paths), false, paths.join());
    const both = { ...reference, timeOff: { ...timeOff, active: !timeOff.active,
        regularUserCanSeeOtherUsersTimeOff: !timeOff.regularUserCanSeeOtherUsersTimeOff } };
    assert.equal(confirmedDelta(both, ["timeOff.regularUserCanSeeOtherUsersTimeOff"]), false);
    assert.equal(confirmedDelta(both, ["timeOff.active", "timeOff.regularUserCanSeeOtherUsersTimeOff"]), true);
});

test("a creation switch counts only with the mirrored policy", () => {
    const policy = (change) => ({ ...reference.entityCreationPermissions, ...change });
    const limited = "ADMINS_AND_PROJECT_MANAGERS";
    for (const [name, field] of [["onlyAdminsCreateProject", "whoCanCreateProjectsAndClients"], ["onlyAdminsCreateTask", "whoCanCreateTasks"],
        ["onlyAdminsCreateTag", "whoCanCreateTags"]]) {
        assert.equal(confirmedCreation({ ...reference, [name]: true, entityCreationPermissions: policy({ [field]: limited }) }), true);
        for (const part of ["domains", "hooks", "extras"]) assert.equal(trainingPart(part, "x-" + part, [name, "entityCreationPermissions"]), true, part);
        assert.equal(trainingPart("domains", "x-domains", [name]), false);
        assert.equal(trainingPart("domains", "x-domains", [name, "entityCreationPermissions", "numberFormat"]), false);
    }
    for (const change of [{}, { onlyAdminsCreateTask: true }, { onlyAdminsCreateTask: true, entityCreationPermissions: policy({ whoCanCreateTags: limited }) },
        { entityCreationPermissions: policy({ whoCanCreateTasks: limited }) },
        { onlyAdminsCreateTask: true, onlyAdminsCreateTag: true, entityCreationPermissions: policy({ whoCanCreateTasks: limited, whoCanCreateTags: limited }) }]) {
        assert.equal(confirmedCreation({ ...reference, ...change }), false);
    }
});
