import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";

import { probeEntries } from "./capability-entries.mjs";
import { probeEntryFields } from "./capability-entry-fields.mjs";
import { checkReference, referenceProbes, referenceSection } from "./capability-reference.mjs";
import { validateDuplicates } from "./capability-required-duplicates.mjs";
import { validateVariants } from "./capability-variants.mjs";
import { elevationRoute, projectEvidence, roleNames } from "./elevation.mjs";
import { scopedRequestBody, workspaceOnlyFetch } from "./orchestrator.mjs";

const flags = ["--reference", "--kiosk-off", "--managers-unchanged"];
const baseline = JSON.parse(readFileSync(new URL(
    "../../spec/evidence/cassettes/elevation/capabilities-sweep-reference-start-20261214001644316.json", import.meta.url,
)));

function context(run) {
    const workspace = structuredClone(run.rows[0].response);
    return { workspace, workspaceId: workspace.id, observations: () => structuredClone(run), project: structuredClone };
}

test("only explicit training can choose independent reference sections", () => {
    const selected = referenceProbes([...flags, "reports", "field-number"]);
    assert.deepEqual(selected.map((item) => item.label), ["sweep-reference-reports", "sweep-reference-field-number"]);
    assert.equal(referenceProbes(flags).length, 16);
    assert.equal(referenceProbes([...flags, "unmanaged"])[0].label, "sweep-reference-unmanaged");
    assert.equal(referenceProbes([...flags, "managed"])[0].label, "sweep-reference-managed");
    assert.equal(referenceProbes([...flags, "addon"])[0].label, "sweep-reference-addon");
    for (const args of [[], ...flags.map((item) => flags.filter((flag) => flag !== item)), [...flags, "--verify"],
        [...flags, "reports", "reports"], [...flags, "core"], [...flags, "field-unknown"]]) {
        assert.throws(() => referenceProbes(args), /confirm_reference_profile/);
    }
    for (const dataSent of [{ notifyUsers: true }, { sendEmail: true }]) {
        assert.throws(() => selected[0].beforeRequest({ dataSent }), /notification_forbidden/);
    }
});

test("all full-profile settings, workspace and actor are checked before any fixture", async () => {
    checkReference(context(baseline), true);
    for (const alter of [
        (r) => { r.feature = "capabilities-validation"; },
        (r) => { r.feature = "capabilities-incomplete"; },
        (r) => { r.workspaceIdSha256 = "0".repeat(64); },
        (r) => { r.rows[0].role = "member"; },
        (r) => { r.rows[0].plan = "PRO"; },
        (r) => { r.rows[0].response.workspaceSettings.round.minutes = "5"; },
        (r) => { delete r.settings[r.rows[0].settings].activeBillableHours; },
        (r) => { r.settings.extra = { ...r.settings[r.rows[0].settings], unknown: true }; },
        (r) => { r.rows.push(r.rows[0]); },
    ]) {
        const run = structuredClone(baseline);
        alter(run);
        const [section] = referenceProbes([...flags, "reports"]);
        await assert.rejects(section.execute(context(run)), /unexpected_reference_settings/);
    }
    const run = structuredClone(baseline);
    const ctx = context(run);
    ctx.workspace.workspaceSettings.onlyAdminsSeeDashboard = !ctx.workspace.workspaceSettings.onlyAdminsSeeDashboard;
    assert.throws(() => checkReference(ctx, true), /unexpected_reference_settings/);
    // Restoring the last observation cannot erase an intervening settings change.
    run.rows.push(structuredClone(run.rows[0]), structuredClone(run.rows[0]));
    run.rows[1].response.workspaceSettings.forceTasks = true;
    assert.throws(() => checkReference(context(run)), /unexpected_reference_settings/);
});

test("ordinary training and manually labelled contexts cannot opt into held-out helpers", async () => {
    const ctx = { ...context(baseline), reference: true, referenceSection: "entries", kiosk: false };
    assert.equal(referenceSection(ctx), undefined);
    for (const execute of [probeEntries, probeEntryFields, validateDuplicates]) {
        await assert.rejects(execute(ctx), /expected_held_out_capture/);
    }
    assert.throws(() => validateVariants(baseline), /expected_held_out_capture/);
});

// Exercise the actual SDK, guard, recorder shape and billable probes on an
// in-memory transport. There is no remote fallback and no file output.
function billableSandbox(section, listener) {
    const run = structuredClone(baseline);
    const { rows } = run;
    const settings = rows[0].settings;
    const workspaceId = "a".repeat(24);
    const workspace = { ...rows[0].response, id: workspaceId };
    const projection = projectEvidence(workspaceId, { reports: true });
    let serial = 0, marker;
    const id = () => (++serial).toString(16).padStart(24, "0");
    const ids = Object.fromEntries(roleNames.map((role) => [role, id()]));
    const users = roleNames.map((role) => ({ id: ids[role], status: "ACTIVE", roles: role === "member" ? [] :
        [{ role: role === "owner" ? "WORKSPACE_OWN" : role.toUpperCase() }] }));
    const entries = new Map();
    const transport = (role) => workspaceOnlyFetch(workspaceId, async (request) => {
        const { op, url, path } = elevationRoute(request, projection.path);
        const dataSent = await scopedRequestBody(request, workspaceId);
        section.beforeRequest({ role, op, url: new URL(url), dataSent: structuredClone(dataSent) });
        const row = { ...marker, role, operationId: op.operationId, settings, method: op.method, path: op.path,
            request: { path, query: projection.query(url.searchParams), body: projection.clean(dataSent) },
            plan: "TRIAL", tokenType: "apiKey", region: "global", lastPage: true };
        rows.push(row);
        const reply = (data, status = 200) => {
            row.status = status;
            row.response = projection.clean(data);
            if (op.name === "workspaces.get") row.response.workspaceSettings = structuredClone(workspace.workspaceSettings);
            return status === 204 ? new Response(null, { status }) : Response.json(data, { status });
        };
        const key = url.pathname.split("/").at(-1);
        switch (op.name) {
            case "webhooks.list": {
                const webhooks = listener ? [{ id: id(), workspaceId, webhookEvent: "NEW_TIME_ENTRY" }] : [];
                return reply({ workspaceWebhookCount: webhooks.length, webhooks });
            }
            case "workspaces.get": return reply(workspace);
            case "users.list": return reply(users);
            case "customFields.listForWorkspace": return reply([]);
            case "timeEntries.listForUser": return reply([...entries.values()].filter((item) =>
                item.userId === url.pathname.split("/").at(-2) &&
                item.description.startsWith(url.searchParams.get("description"))));
            case "timeEntries.create": {
                const entry = { id: id(), workspaceId, userId: ids[role], description: dataSent.description,
                    isLocked: false, billable: dataSent.billable, type: "REGULAR",
                    timeInterval: { start: dataSent.start, end: dataSent.end } };
                entries.set(entry.id, entry);
                return reply(entry, 201);
            }
            case "timeEntries.get": return reply(entries.get(key));
            case "timeEntries.update": {
                const item = entries.get(key);
                assert.equal(item.userId, ids[role]);
                item.description = dataSent.description;
                item.billable = dataSent.billable;
                return reply(item);
            }
            case "timeEntries.delete":
                assert.equal(role, "owner");
                assert.ok(entries.delete(key));
                return reply(null, 204);
            default: assert.fail("unexpected training operation " + op.name);
        }
    });
    const clients = Object.fromEntries(roleNames.map((role) => [role, createClockifyClient({
        apiKey: "synthetic", fetch: transport(role), retryPolicy: false, maxRetries: 0,
    })]));
    const ctx = { ...context(run), clients, workspace, workspaceId, prefix: "zz-sdk-test-20261214000000000-",
        mark(name, extra) { marker = { case: name, ...extra }; }, calls: () => rows.length, last: () => rows.at(-1) };
    return { ctx, entries, run };
}

test("fresh training uses both billability directions for every role and leaves independent readbacks", async () => {
    const [section] = referenceProbes([...flags, "billable"]);
    const { ctx, entries, run } = billableSandbox(section);
    await section.execute(ctx);
    assert.equal(entries.size, 0);
    assert.equal(run.feature, "capabilities");
    assert.equal(run.rows.at(-1).case, "billable-settings");
    for (const role of roleNames) {
        const rows = run.rows.filter((r) => r.case === "probe" && r.role === role);
        assert.deepEqual(rows.map((r) => r.observed), [
            "description-only-confirmed", "false-to-true-confirmed", "billable-create-confirmed",
            "description-only-confirmed", "true-to-false-confirmed",
        ]);
    }
    await assert.rejects(section.execute(ctx), /reused_reference_section/);
});

test("the initial listener check blocks all reference writes", async () => {
    const [section] = referenceProbes([...flags, "billable"]);
    const { ctx, run } = billableSandbox(section, true);
    await assert.rejects(section.execute(ctx), /nonempty_hook_inventory/);
    assert.deepEqual(run.rows.map((r) => r.method), ["GET", "GET"]);
});
