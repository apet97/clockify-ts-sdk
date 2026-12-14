import { readFileSync } from "node:fs";

import { describe, expect, it, onTestFinished, vi } from "vitest";

import { type CassetteRow, createReplay, MOCK_ROLES, seedWorkspace } from "../../testkit/index.mjs";
import { createClockifyClient } from "../create-client.js";
import type { WorkspacePlan } from "../plan.js";

const userId = "abc123".repeat(4);
const action = "timeEntries.update";
const self = { subject: "self", project: false, approved: false, locked: false } as const;

type Profile = "everyone" | "managers" | "admins-only" | "from-true";
type Row = CassetteRow & { case: string; observed?: string };
type Edit = { start: string; end: string; description: string; billable: boolean };
function capture(name: Profile, stamp: string, validation = false) {
    const file = (validation ? "capabilities-validation" : "capabilities") + "-billable-" + name + "-" + stamp + ".json";
    const source = "spec/evidence/cassettes/elevation/" + file;
    const url = new URL("../../" + source, import.meta.url);
    const { rows } = JSON.parse(readFileSync(url, "utf8")) as { rows: Row[] };
    const workspace = rows[0]!;
    const { id } = workspace.response as { id: string };
    return { name, id, workspace, source, rows };
}

const everyone = capture("everyone", "20261213080916569");
const managers = capture("managers", "20261213081736751");
const admins = capture("admins-only", "20261213081922076");
const fromTrue = capture("from-true", "20261213091252300");
const training = [everyone, managers, admins, fromTrue];

function subject(rows: Row[], role: typeof MOCK_ROLES[number]) {
    const fixtureRow = rows.find((row) => row.role === role && row.method === "POST" &&
        (row.case === "billable-fixture" || row.observed === "billable-create-confirmed"))!;
    const { id: timeEntryId, userId: actor } = fixtureRow.response as { id: string; userId: string };
    const updates = rows.filter((row) => row.role === role && row.method === "PUT");
    expect(updates).toHaveLength(2);
    return { actor, path: { timeEntryId }, updates };
}

describe.each(training)("recorded billable edits with $name", ({ name, id, workspace, rows }) => {
    it.each(MOCK_ROLES)("replays both %s PUTs and compares the plan against each saved result", async (role) => {
        const { actor, path, updates } = subject(rows, role);
        const initial = name === "from-true";
        const adminSetting = name === "admins-only" || name === "managers";
        const manager = adminSetting && role.endsWith("_manager");
        const switches = manager ? { managerBillableEdit: name === "managers" } : {};
        for (const [position, put] of updates.entries()) {
            const before = rows[rows.indexOf(put) - 1]!;
            const after = rows[rows.indexOf(put) + 1]!;
            expect([before.case, after.case]).toEqual(["billable-readback", "billable-readback"]);
            const body = put.request.body as Edit;
            expect(body.billable).toBe(position === 1 ? !initial : initial);
            const refused = put.status === 400;
            // Replay the exact recorded PUT between the owner's two independent
            // readbacks. The probe did not send a full plan replacement.
            const replay = createReplay({ schemaVersion: 1, rows: [workspace, before, put, after, before] });
            const client = createClockifyClient({ apiKey: "offline", retryPolicy: false, fetch: replay.fetch });
            const ws = (await client.workspace(id).withSettings(role)).withContext({ recordedSettings: "0.11", userId: actor });
            const original = await ws.timeEntries.get(path);
            expect(original).toMatchObject({ id: path.timeEntryId, userId: actor, billable: initial, projectId: null, isLocked: false });
            const request = ws.timeEntries.update({ ...path, body });
            if (refused) {
                expect(put).toMatchObject({ response: { code: 501 }, observed: "refused-unchanged" });
                await expect(request).rejects.toMatchObject({ statusCode: 400 });
                expect(await ws.timeEntries.get(path)).toEqual(original);
            } else {
                expect(put.status).toBe(200);
                expect(await request).toMatchObject({ description: body.description, billable: body.billable });
                expect(await ws.timeEntries.get(path)).toMatchObject({ description: body.description, billable: body.billable });
            }
            const changesBillable = body.billable !== initial;
            const facts = { ...self, billable: initial, changesBillable };
            const permission = ws.can(action, { entity: { ...facts, ...switches } });
            expect(permission).toMatchObject({ status: refused ? "restricted" : "supported", evidence: "observed" });
            const [file, index] = permission.source!.split("#rows/");
            const cited = training.find((run) => run.source === file);
            expect(cited?.workspace.response).toMatchObject({
                workspaceSettings: { onlyAdminsCanChangeBillableStatus: adminSetting },
            });
            expect(cited?.rows[Number(index)]).toMatchObject({
                method: "PUT", role, status: put.status, entity: { ...facts, ...switches },
            });
            if (manager) expect(ws.can(action, { entity: facts }).status).toBe("unknown");

            // Approval is known from the probe, not from the standalone GET.
            // Lie about the actor and both flags to ensure the read and merged
            // replacement determine the decision for either inherited flag.
            const entity = { ...switches, approved: false, subject: "other", billable: !initial, changesBillable: !changesBillable } as const;
            const patch = { description: body.description, ...(changesBillable && { billable: body.billable }) };
            const plan = await ws.plan([{ action, key: "billable", path, entity, patch }]);
            const restored = JSON.parse(JSON.stringify(plan)) as WorkspacePlan;
            expect(restored.items[0]).toMatchObject({ change: { entity }, capability: permission });
            expect(restored.items[0]?.request).toEqual({
                path, body: { ...body, type: "REGULAR", customFields: [], ...(original.tagIds && { tagIds: original.tagIds }) },
            });
            expect(restored.counts.restricted).toBe(refused ? 1 : 0);
            const modified = structuredClone(restored);
            modified.items[0]!.change.entity = { ...entity, changesBillable };
            await expect(ws.apply(modified, { budget: 1 })).rejects.toMatchObject({ code: "invalid" });
            if (refused) {
                await expect(ws.apply(restored, { budget: 1 })).rejects.toMatchObject({ code: "restricted", key: "billable" });
            }
            replay.assertDone();
        }
    });
});

// These independent runs used the same full replacement as plan/apply. The
// replay compares every field on the wire, with no edits to any recorded PUT.
const validation = [
    capture("admins-only", "20261213082216657", true),
    capture("managers", "20261213082326614", true),
    capture("everyone", "20261213082450108", true),
    capture("from-true", "20261213091401505", true),
];
describe.each(validation)("serialized plans with $name", ({ name, id, workspace, rows }) => {
    it.each(MOCK_ROLES)("applies only the %s replacements accepted in the held-out run", async (role) => {
        const { actor, path, updates } = subject(rows, role);
        const initial = name === "from-true";
        const adminSetting = name === "admins-only" || name === "managers";
        const switches = adminSetting && role.endsWith("_manager") ? { managerBillableEdit: name === "managers" } : {};
        for (const put of updates) {
            const prior = rows[rows.indexOf(put) - 1]!;
            const after = rows[rows.indexOf(put) + 1]!;
            const body = put.request.body as Edit;
            expect(put.case).toBe("billable-verified");
            const accepted = put.status === 200;
            // In these two runs only the owner's control PUT changed tagIds
            // from null to []. The next PUT omitted tags. Plan retains [] on
            // replacement, so replay that edit independently from the earlier
            // GET of this same untagged entry. Verify all other facts agree.
            const independent = role === "owner" && body.billable && adminSetting;
            const before = independent ? rows[rows.indexOf(updates[0]!) - 1]! : prior;
            if (independent) {
                expect(before.response).toMatchObject({ id: path.timeEntryId, tagIds: null, billable: false });
                const description = (updates[0]!.request.body as Edit).description;
                expect(prior.response).toEqual({ ...(before.response as object), description, tagIds: [] });
            }
            const duringApply = accepted ? [workspace, before, put, after] : [];
            const replay = createReplay({ schemaVersion: 1, rows: [workspace, before, ...duringApply] });
            const fetch = vi.fn(replay.fetch);
            const client = createClockifyClient({ apiKey: "offline", retryPolicy: false, fetch });
            const ws = (await client.workspace(id).withSettings(role)).withContext({ recordedSettings: "0.11", userId: actor });
            const plan = await ws.plan([{
                action, key: "replace", path, entity: { approved: false, ...switches },
                patch: { description: body.description, ...(body.billable !== initial && { billable: body.billable }) },
            }]);
            const restored = JSON.parse(JSON.stringify(plan)) as WorkspacePlan;
            expect(restored.items[0]?.request.body).toEqual(body);
            expect(restored.items[0]?.capability.status).toBe(accepted ? "supported" : "restricted");
            if (initial) {
                expect(before.response).toMatchObject({ billable: true });
                expect(restored.items[0]?.capability.source).toContain(fromTrue.source);
            }
            if (accepted) {
                await expect(ws.apply(restored, { budget: 1 })).resolves.toMatchObject({ complete: true, applied: 1 });
                expect(await ws.timeEntries.get(path)).toMatchObject({ description: body.description, billable: body.billable });
            } else {
                expect(put).toMatchObject({ status: 400, response: { code: 501 } });
                expect(before.response).toEqual(after.response);
                await expect(ws.apply(restored, { budget: 1 })).rejects.toMatchObject({ code: "restricted", key: "replace" });
                expect(fetch).toHaveBeenCalledTimes(2);
            }
            replay.assertDone();
        }
    });
});

it.each(["project_manager", "team_manager"] as const)("cannot infer the %s switch from the member setting", async (role) => {
    for (const { id, rows, workspace } of [managers, admins]) {
        const { actor, path, updates } = subject(rows, role);
        const before = rows[rows.indexOf(updates[1]!) - 1]!;
        const replay = createReplay({ schemaVersion: 1, rows: [workspace, before] });
        const client = createClockifyClient({ apiKey: "offline", retryPolicy: false, fetch: replay.fetch });
        const ws = (await client.workspace(id).withSettings(role)).withContext({ recordedSettings: "0.11", userId: actor });
        const plan = await ws.plan([{
            key: "missing-switch", action, path, entity: { approved: false },
            patch: { description: (updates[1]!.request.body as Edit).description, billable: true },
        }]);
        expect(plan.items[0]?.capability).toMatchObject({ status: "unknown", evidence: "none" });
        replay.assertDone();
    }
});

it("rechecks member permissions on apply after the workspace switch changes", async () => {
    // Model the same entry under the two measured settings using only recorded
    // reads. There is no PUT in this replay, including after plan restoration.
    const { actor, path, updates } = subject(everyone.rows, "member");
    const before = everyone.rows[everyone.rows.indexOf(updates[1]!) - 1]!;
    const replay = createReplay({ schemaVersion: 1, rows: [everyone.workspace, before, admins.workspace, before] });
    const client = createClockifyClient({ apiKey: "offline", retryPolicy: false, fetch: replay.fetch });
    const ws = (await client.workspace(everyone.id).withSettings("member")).withContext({ recordedSettings: "0.11", userId: actor });
    const plan = await ws.plan([{
        key: "member-change", action, path, entity: { approved: false, changesBillable: false },
        patch: { description: (updates[1]!.request.body as Edit).description, billable: true },
    }]);
    expect(plan.items[0]?.capability.status).toBe("supported");
    const restored = JSON.parse(JSON.stringify(plan)) as WorkspacePlan;
    await expect(ws.apply(restored, { budget: 1 })).rejects.toMatchObject({ code: "restricted", key: "member-change" });
    replay.assertDone();
});

function fixture(adminsOnly = false, plan?: string) {
    const mock = seedWorkspace({ role: "member", scenarios: ["archived"], userId });
    const settings = { ...mock.workspace.workspaceSettings, onlyAdminsCanChangeBillableStatus: adminsOnly };
    const projectId = mock.fixtures.projects.public.id;
    const entry = {
        id: mock.fixtures.entries.own.id, userId, workspaceId: mock.workspaceId,
        projectId: null, taskId: null, tagIds: [], approvalRequestId: null,
        timeInterval: { start: "2026-12-01T10:00:00Z", end: "2026-12-01T10:01:00Z" },
        description: "Example", billable: false, customFieldValues: [], type: "REGULAR",
    };
    const prefix = "/api/v1/workspaces/" + mock.workspaceId;
    const writes: string[] = [];
    onTestFinished(() => { expect(writes).toEqual([]); });
    const client = createClockifyClient({
        apiKey: "offline", retryPolicy: false,
        fetch: async (input, init) => {
            const request = new Request(input, init);
            const path = new URL(request.url).pathname;
            if (request.method !== "GET") writes.push(request.method);
            if (path === prefix) return Response.json({ ...mock.workspace, workspaceSettings: settings,
                ...(plan && { featureSubscriptionType: plan }) });
            if (path === prefix + "/time-entries/" + entry.id) return Response.json(entry);
            if (path === prefix + "/projects/" + projectId) return Response.json(mock.state.projects.find((row) => row.id === projectId));
            throw new Error("Unexpected request " + path);
        },
    });
    const ws = client.workspace(mock.workspaceId).withContext({ recordedSettings: "0.11", role: "member", userId });
    const edit = { action, key: "edit", path: { timeEntryId: entry.id }, patch: { description: "Corrected" } } as const;
    const toggle = { ...edit, patch: { ...edit.patch, billable: true } };
    return { entry, projectId, settings, ws, edit, toggle };
}

describe("entry edits outside the ordinary description controls", () => {
    it("checks the billable change on Free for a linked entry, including a simultaneous move", async () => {
        const { ws, entry, edit, projectId, toggle } = fixture(false, "FREE");
        Object.assign(entry, { projectId });
        const retained = await ws.plan([{ ...edit, entity: { changesBillable: true } }]);
        expect(retained.items[0]?.capability.status).toBe("unknown");
        expect(retained.items[0]?.restriction).toBeUndefined();
        for (const original of [projectId, null]) {
            Object.assign(entry, { projectId: original });
            const plan = await ws.plan([{ ...toggle, patch: { ...toggle.patch, projectId },
                entity: { changesBillable: false } }]);
            expect(plan.items[0]?.capability).toMatchObject({
                status: "restricted", reason: "plan_feature_unavailable", requiredPlan: "BASIC",
            });
            expect(plan.items[0]?.restriction).toBeDefined();
        }
    });

    const unknown = { status: "unknown", evidence: "none" };
    it.each([false, true])("separates the role rule for another user from the billable control, admins only %s", async (adminsOnly) => {
        const { ws, edit, entry } = fixture(adminsOnly);
        Object.assign(entry, { userId: "d".repeat(24), billable: true });
        for (const patch of [edit.patch, { billable: false }]) {
            const member = await ws.plan([{ ...edit, patch }]);
            expect(member.items[0]?.capability).toMatchObject({
                status: "restricted", reason: "role_permission_unavailable", evidence: "inferred",
                source: expect.stringContaining("otherTime"), match: { corroboratingCase: expect.stringContaining("#rows/") },
            });
            expect(member.counts.restricted).toBe(1);
            const plan = await ws.withContext({ role: "owner" }).plan([{ ...edit, patch }]);
            expect(plan.items[0]?.capability).toMatchObject(unknown);
            expect(plan.counts.restricted).toBe(0);
        }
    });

    it.each([false, true])("keeps a retained true flag separate from false, admins only %s", async (adminsOnly) => {
        const { ws, edit, entry } = fixture(adminsOnly);
        const bound = (await ws.withSettings("member")).withContext({ recordedSettings: "0.11" });
        const other = (await bound.plan([edit])).items[0]!.capability;
        entry.billable = true;
        const item = (await bound.plan([edit])).items[0]!;
        expect(item.request.body?.billable).toBe(true);
        const retained = bound.can(action, { entity: { ...self, billable: true, changesBillable: false } });
        expect(item.capability).toEqual(retained);
        expect(item.capability.source).not.toBe(other.source);
        if (adminsOnly) expect(item.capability).toMatchObject(unknown);
        else expect(item.capability).toMatchObject({ status: "supported", source: expect.stringContaining(fromTrue.source) });
    });

    it("does not reuse the no-project control when removing a project or the untagged control when clearing tags", async () => {
        const { ws, edit, entry, projectId } = fixture();
        Object.assign(entry, { projectId });
        const unlinked = await ws.plan([{ ...edit, patch: { projectId: "" } }]);
        expect(unlinked.items[0]?.capability).toMatchObject(unknown);
        Object.assign(entry, { projectId: null, tagIds: ["d".repeat(24)] });
        const untagged = await ws.plan([{ ...edit, patch: { tagIds: [] } }]);
        expect(untagged.items[0]?.capability).toMatchObject(unknown);
    });

    it("keeps another user's edit restricted when the tag change has no matching observation", async () => {
        const { ws, edit, entry } = fixture();
        const changes = [{ ...edit, patch: { tagIds: ["b".repeat(24)] } }];
        Object.assign(entry, { userId: "d".repeat(24) });
        const plan = await ws.plan(changes);
        expect(plan.items[0]?.capability).toMatchObject({
            status: "restricted", evidence: "inferred", source: expect.stringContaining("otherTime"),
        });
        expect(plan.counts.restricted).toBe(1);
        await expect(ws.apply(plan, { budget: 1 })).rejects.toMatchObject({ code: "restricted" });
        Object.assign(entry, { userId: null });
        const missing = await ws.plan([{ ...changes[0]!, entity: { subject: "other" } }]);
        expect(missing.items[0]?.capability).toMatchObject(unknown);
    });

    it("keeps a required-tag removal separate from a confirmed tagged update", async () => {
        const { ws, edit, entry, settings } = fixture();
        const control = everyone.workspace.response as { workspaceSettings: Record<string, unknown> };
        Object.assign(settings, control.workspaceSettings, { forceTags: true });
        Object.assign(entry, { tagIds: ["d".repeat(24)] });
        const entity = { task: false, tag: true, description: true, kiosk: false };
        const preserved = await ws.plan([{ ...edit, entity }]);
        expect(preserved.items[0]?.capability.status).toBe("supported");
        const removed = await ws.plan([{ ...edit, entity, patch: { tagIds: [] } }]);
        expect(removed.items[0]?.restriction).toMatch(/missing required fields.*tag/i);
        expect(removed.items[0]?.capability).toMatchObject(unknown);
    });

    it("distinguishes a description edit on the same public project from a billable change or a move", async () => {
        const { ws, entry, edit, projectId, toggle } = fixture();
        const entity = { managed: false };
        Object.assign(entry, { projectId });
        expect((await ws.plan([{ ...edit, entity }])).items[0]?.capability.status).toBe("supported");
        expect((await ws.plan([{ ...toggle, entity }])).items[0]?.capability).toMatchObject(unknown);
        Object.assign(entry, { projectId: "d".repeat(24) });
        const moved = await ws.plan([{ ...edit, entity, patch: { projectId } }]);
        expect(moved.items[0]?.capability).toMatchObject(unknown);
    });

    it("does not rely on a stale self hint if the owner was absent from the read", async () => {
        const { ws, entry, edit } = fixture();
        Object.assign(entry, { userId: undefined });
        const entity = { subject: "self" } as const;
        const remove = { key: "remove", action: "timeEntries.delete", path: edit.path } as const;
        for (const change of [edit, remove]) {
            expect((await ws.plan([{ ...change, entity }])).items[0]?.capability).toMatchObject(unknown);
        }
    });

    it("distinguishes requesting a break from retaining one on a description-only update", async () => {
        const { ws, entry, edit } = fixture(false, "FREE");
        const convert = await ws.plan([{ ...edit, patch: { type: "BREAK" as const } }]);
        expect(convert.items[0]?.capability).toMatchObject({ evidence: "documented", requiredPlan: "BASIC" });
        entry.type = "BREAK";
        const retained = await ws.plan([edit]);
        expect(retained.items[0]?.capability).toMatchObject(unknown);
    });

    it("does not assume regular-entry controls apply to breaks", async () => {
        const { ws, entry, edit } = fixture();
        const body = { ...entry.timeInterval, type: "BREAK" as const, description: entry.description };
        const created = await ws.plan([{ key: "break", action: "timeEntries.create", body }]);
        expect(created.items[0]?.capability).toMatchObject(unknown);
        const converted = await ws.plan([{ ...edit, patch: { type: "BREAK" as const } }]);
        expect(converted.items[0]?.capability).toMatchObject(unknown);
        entry.type = "BREAK";
        const removed = await ws.plan([{ key: "remove", action: "timeEntries.delete", path: edit.path }]);
        expect(removed.items[0]?.capability).toMatchObject(unknown);
    });
});

describe("planning billable edits on completed projectless time entries", () => {
    it("keeps the ordinary description control when the flag is inherited", async () => {
        const { ws, edit } = fixture();
        const item = (await ws.plan([edit])).items[0]!;
        expect(item.request.body?.billable).toBe(false);
        expect(item.capability).toMatchObject({
            status: "supported", source: expect.stringMatching(/capabilities-time-entries-/),
        });
    });

    it.each([false, true])("uses the original flag and the actual replacement, admins only %s", async (adminsOnly) => {
        const { ws, toggle } = fixture(adminsOnly);
        const bound = (await ws.withSettings("member")).withContext({ recordedSettings: "0.11", entity: { billable: true, changesBillable: false } });
        const expected = bound.can(action, { entity: { ...self, billable: false, changesBillable: true } });
        const decision = vi.spyOn(bound, "can");
        const plan = await bound.plan([{ ...toggle, entity: { subject: "other", changesBillable: false } }]);
        expect(plan.items[0]?.capability).toEqual(expected);
        expect(decision).toHaveBeenCalledWith(action, expect.objectContaining({
            entity: expect.objectContaining({ userId, billable: false, changesBillable: true }),
        }));
    });

    it("distinguishes a retained flag under the admin setting or a contradictory change hint", async () => {
        for (const adminsOnly of [true, false]) {
            const { ws, edit } = fixture(adminsOnly);
            const decision = vi.spyOn(ws, "can");
            const input = adminsOnly ? edit : { ...edit, entity: { billable: true, changesBillable: true } };
            await ws.plan([input]);
            expect(decision).toHaveBeenCalledWith(action, expect.objectContaining({
                entity: expect.objectContaining({ userId, billable: false, changesBillable: false }),
            }));
        }
    });

    it.each([false, true])("never treats true to false as a measured false to true, admins only %s", async (adminsOnly) => {
        const { ws, edit, entry } = fixture(adminsOnly);
        entry.billable = true;
        const bound = (await ws.withSettings("member")).withContext({ recordedSettings: "0.11" });
        const plan = await bound.plan([{
            ...edit, patch: { ...edit.patch, billable: false }, entity: { billable: false, changesBillable: true },
        }]);
        const reverse = bound.can(action, { entity: { ...self, billable: true, changesBillable: true } });
        expect(plan.items[0]?.capability).toEqual(reverse);
        expect(plan.items[0]?.capability.source).not.toBe(bound.can(action, {
            entity: { ...self, billable: false, changesBillable: true },
        }).source);
        if (adminsOnly) expect(reverse).toMatchObject({ status: "unknown", evidence: "none" });
        else expect(reverse).toMatchObject({ status: "supported", source: expect.stringContaining(fromTrue.source) });
    });

    it.each([undefined, null, "false"])("refuses to infer a missing or malformed original %o from the patch", async (billable) => {
        const { ws, entry, toggle } = fixture();
        Object.assign(entry, { billable });
        const plan = await ws.plan([{ ...toggle, entity: { billable: false, changesBillable: true } }]);
        expect(plan.items[0]?.capability).toMatchObject({ status: "unknown", evidence: "none" });
    });

    it("keeps the other-user refusal for a retained false flag despite a forged transition", async () => {
        const { ws, entry, edit } = fixture();
        entry.userId = "d".repeat(24);
        const input = { ...edit, entity: { subject: "self", billable: true, changesBillable: true } } as const;
        expect((await ws.plan([input])).items[0]?.capability.status).toBe("restricted");
    });

    it("cannot apply a self-edit or a description control to a different actor's transition", async () => {
        const { ws, entry, toggle } = fixture();
        entry.userId = "d".repeat(24);
        const input = { ...toggle, entity: { subject: "self" } } as const;
        const owner = await ws.withContext({ role: "owner" }).plan([input]);
        expect(owner.items[0]?.capability).toMatchObject({ status: "unknown", evidence: "none" });
        const member = await ws.plan([input]);
        expect(member.items[0]?.capability).toMatchObject({
            status: "restricted", reason: "role_permission_unavailable", evidence: "inferred",
            source: expect.stringContaining("otherTime"),
        });
        expect(member.items[0]?.capability.match.recordedCase).toBeUndefined();
    });

    it("cannot apply a completed-entry observation to an open timer", async () => {
        const { ws, entry, toggle } = fixture();
        Object.assign(entry.timeInterval, { end: null });
        expect((await ws.plan([toggle])).items[0]?.capability.status).toBe("unknown");
    });

    it("rechecks the flag transition under fresh settings before any write", async () => {
        const { ws, toggle, settings } = fixture();
        // Supply an actual recorded refusal only when apply refreshes both
        // the workspace policy and the transition facts.
        const { workspaceSettings } = admins.workspace.response as { workspaceSettings: Record<string, unknown> };
        const refusal = ws.can(action, { plan: "TRIAL", settings: workspaceSettings,
            entity: { ...self, billable: false, changesBillable: true } });
        expect(refusal).toMatchObject({ status: "restricted", evidence: "observed" });
        const missing = ws.can(action);
        expect(missing).toMatchObject({ status: "unknown", evidence: "none" });
        vi.spyOn(ws, "can").mockImplementation((_action, context) =>
            context?.settings?.onlyAdminsCanChangeBillableStatus === true &&
            context.entity?.billable === false && context.entity.changesBillable === true
                ? refusal : missing);
        const plan = await ws.plan([{ ...toggle, entity: { changesBillable: false } }]);
        expect(plan.counts.restricted).toBe(0);
        settings.onlyAdminsCanChangeBillableStatus = true;
        await expect(ws.apply(plan, { budget: 1 })).rejects.toMatchObject({ code: "restricted", key: "edit" });
    });
});
