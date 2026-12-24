import { randomBytes, randomUUID } from "node:crypto";

import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createContext } from "../src/client.js";
import { buildServer } from "../src/server.js";
import { createWorkspaceAccessMemo } from "../src/workspace-diagnostics.js";

const workspaceId = randomBytes(12).toString("hex");
const userId = randomBytes(12).toString("hex");
const closing: Array<() => Promise<void>> = [];

afterEach(async () => {
    for (const close of closing.splice(0)) await close();
});

const project = {
    id: "p1",
    name: "Old",
    billable: true,
    public: false,
    archived: false,
    clientId: "c1",
    color: "#112233",
    note: "keep me",
};

async function session(records: Record<string, unknown>, plan = "PRO", answer = (body: unknown): unknown => body ?? {}) {
    const sent: Array<{ method: string; path: string; body: unknown }> = [];
    const fetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        const request = new Request(input, init);
        const path = new URL(request.url).pathname.replace(`/api/v1/workspaces/${workspaceId}`, "");
        if (request.method === "GET") {
            return path in records ? Response.json(records[path]) : new Response("not found", { status: 404 });
        }
        const text = await request.text();
        const body: unknown = text === "" ? undefined : JSON.parse(text);
        sent.push({ method: request.method, path, body });
        return Response.json(answer(body));
    });
    const ctx = createContext({ apiKey: randomUUID(), workspaceId, fetch });
    ctx.workspaceAccess = createWorkspaceAccessMemo(async () => ({ id: workspaceId, featureSubscriptionType: plan, workspaceSettings: {} }));
    const server = buildServer(ctx, { discoveryEnv: { CLOCKIFY_MCP_TOOLS: "full,group:api" } });
    const [left, right] = InMemoryTransport.createLinkedPair();
    await server.connect(right);
    const client = new Client({ name: "exact-replacing-updates-test", version: "1" });
    await client.connect(left);
    closing.push(async () => {
        await client.close();
        await server.close();
    });
    const call = async (name: string, args: Record<string, unknown>) => {
        const result = await client.callTool({ name, arguments: args });
        const block = result.content[0];
        return {
            isError: result.isError === true,
            text: block?.type === "text" ? block.text : "",
            data: ((result.structuredContent ?? {}) as { data?: Record<string, unknown> }).data ?? {},
            warnings: ((result.structuredContent ?? {}) as { warnings?: unknown[] }).warnings ?? [],
        };
    };
    const write = async (name: string, args: Record<string, unknown>) => {
        const preview = await call(name, { ...args, dry_run: true });
        expect(preview.isError, preview.text).toBe(false);
        const done = await call(name, { ...args, confirm_token: preview.data.confirm_token });
        expect(done.isError, done.text).toBe(false);
        return preview.data.preview as Record<string, unknown>;
    };
    return { call, write, sent };
}

describe("exact tools for operations an update builder replaces", () => {
    it("carries the fields a project PUT would reset, and warns which were carried", async () => {
        const { write, sent } = await session({ "/projects/p1": project });
        const preview = await write("clockify_api_projects_update", { path: { projectId: "p1" }, body: { name: "New" } });
        const body = { name: "New", billable: true, isPublic: false, archived: false, clientId: "c1", color: "#112233", note: "keep me" };
        expect(sent).toEqual([{ method: "PUT", path: "/projects/p1", body }]);
        expect(preview.body).toEqual(body);
        expect(preview.carried).toEqual(expect.arrayContaining(["billable", "isPublic", "archived", "clientId", "color", "note"]));
        expect(JSON.stringify(preview.warnings)).toContain("isPublic");
    });

    it("sends isPublic: true for a project on the Free plan", async () => {
        const { write, sent } = await session({ "/projects/p1": project }, "FREE");
        const preview = await write("clockify_api_projects_update", { path: { projectId: "p1" }, body: { name: "New" } });
        expect(sent).toEqual([{ method: "PUT", path: "/projects/p1", body: expect.objectContaining({ name: "New", isPublic: true }) }]);
        expect(preview.carried).not.toContain("isPublic");
    });

    it("refuses a private project on the Free plan before anything is sent", async () => {
        const { call, sent } = await session({ "/projects/p1": project }, "FREE");
        const refused = await call("clockify_api_projects_update", { path: { projectId: "p1" }, body: { name: "New", isPublic: false }, dry_run: true });
        expect(refused.isError).toBe(true);
        expect(refused.text).toMatch(/Free plan/);
        expect(sent).toEqual([]);
    });

    it("keeps a finished entry finished when the body has no end, and starts its timer again for a null", async () => {
        const [start, end] = ["2026-06-01T09:00:00Z", "2026-06-01T10:00:00Z"];
        const entry = { id: "e1", description: "Old", billable: true, projectId: "p1", taskId: null, tagIds: ["g1"], type: "REGULAR", customFieldValues: [], timeInterval: { start, end } };
        const { write, sent } = await session({ "/time-entries/e1": entry });
        const preview = await write("clockify_api_time_entries_update", { path: { timeEntryId: "e1" }, body: { start, description: "New" } });
        expect(preview.carried).toContain("end");
        await write("clockify_api_time_entries_update", { path: { timeEntryId: "e1" }, body: { start, end: null } });
        expect(sent.map(({ body }) => body)).toMatchObject([{ start, end, description: "New", projectId: "p1", tagIds: ["g1"] }, { start, end: null, description: "Old" }]);
    });

    it("keeps what a bulk update of time entries leaves out, and names it in the preview", async () => {
        const stored = { description: "kept", projectId: "p1", taskId: "t1", tagIds: ["g1", "g2"] };
        const { write, sent } = await session({ "/time-entries/e1": { ...stored, id: "e1" }, "/time-entries/e2": { ...stored, id: "e2" } });
        const times = { start: "2026-06-01T09:00:00Z", end: "2026-06-01T10:00:00Z", billable: true };
        const preview = await write("clockify_api_time_entries_start_timer", {
            path: { userId }, body: [{ ...times, id: "e1" }, { ...times, id: "e2", description: "new", tagIds: [] }],
        });
        expect(sent).toEqual([{ method: "PUT", path: `/user/${userId}/time-entries`, body: [
            { ...times, ...stored, id: "e1" }, { ...times, ...stored, id: "e2", description: "new", tagIds: [] },
        ] }]);
        expect(preview.carried).toEqual(["[0].description", "[0].projectId", "[0].taskId", "[0].tagIds", "[1].projectId", "[1].taskId"]);
    });

    it("warns when the answer to a bulk update has lost a task or a tag that the tool carried, by the ID of the entry", async () => {
        const stored = { description: "kept", projectId: "p1", taskId: "t1", tagIds: ["g1", "g2"] };
        const ids = ["e1", "e2", "e3"];
        const records = Object.fromEntries(ids.map((id) => [`/time-entries/${id}`, { ...stored, id }]));
        // Clockify drops a task that is done for a member (entry-rules-2026-12-22.json row 321). The answer here is in another order.
        const answer = (body: unknown) => [...(body as { id: string; tagIds: string[] }[])].reverse().map((entry) => ({
            ...entry, tagIds: [...entry.tagIds].reverse(), ...(entry.id === "e1" && { taskId: null }), ...(entry.id === "e2" && { taskId: null, tagIds: ["g1"] }),
        }));
        const { call } = await session(records, "PRO", answer);
        const times = { start: "2026-06-01T09:00:00Z", end: "2026-06-01T10:00:00Z", billable: true };
        const args = { path: { userId }, body: [{ ...times, id: "e1" }, { ...times, id: "e2", taskId: "t9" }, { ...times, id: "e3" }] };
        const name = "clockify_api_time_entries_start_timer";
        const { data } = await call(name, { ...args, dry_run: true });
        const { warnings } = await call(name, { ...args, confirm_token: data.confirm_token });
        expect(warnings).toEqual([
            { code: "value_not_kept", message: expect.stringMatching(/taskId of the time entry e1\b/) },
            { code: "value_not_kept", message: expect.stringMatching(/tagIds of the time entry e2\b/) },
        ]);
    });

    it("warns when the answer to the update of one entry has lost an archived tag that the tool carried", async () => {
        const [start, end] = ["2026-06-01T09:00:00Z", "2026-06-01T10:00:00Z"];
        const entry = { id: "e1", description: "Old", billable: true, projectId: "p1", taskId: null, tagIds: ["g1"], type: "REGULAR", customFieldValues: [], timeInterval: { start, end } };
        // entry-rules-2026-12-22.json row 305: 200 with tagIds [] for a member.
        const { call } = await session({ "/time-entries/e1": entry }, "PRO", (body) => ({ ...entry, ...(body as object), tagIds: [] }));
        const change = async (body: object) => {
            const args = { path: { timeEntryId: "e1" }, body: { start, description: "New", ...body } };
            const { data } = await call("clockify_api_time_entries_update", { ...args, dry_run: true });
            return (await call("clockify_api_time_entries_update", { ...args, confirm_token: data.confirm_token })).warnings;
        };
        expect(await change({})).toEqual([{ code: "value_not_kept", message: expect.stringMatching(/tagIds of the time entry e1\b.*archived tag/) }]);
        expect(await change({ tagIds: [] })).toEqual([]);
    });

    it("does not warn about the tags of an entry without tags, which a member gets back as null", async () => {
        const [start, end] = ["2026-06-01T09:00:00Z", "2026-06-01T10:00:00Z"];
        const entry = { id: "e1", description: "Old", billable: true, projectId: "p1", taskId: null, tagIds: [], type: "REGULAR", customFieldValues: [], timeInterval: { start, end } };
        // live-entry-replacements.json row 70: the answer to a member has tagIds null where the owner gets [].
        const { call } = await session({ "/time-entries/e1": entry }, "PRO", (body) => ({ ...entry, ...(body as object), tagIds: null }));
        const args = { path: { timeEntryId: "e1" }, body: { start, billable: false } };
        const { data } = await call("clockify_api_time_entries_update", { ...args, dry_run: true });
        expect(data).toMatchObject({ preview: { body: { tagIds: [] } } });
        expect((await call("clockify_api_time_entries_update", { ...args, confirm_token: data.confirm_token })).warnings ?? []).toEqual([]);
    });

    it("does not call a task carried that an entry leaves behind in its old project", async () => {
        const [start, end] = ["2026-06-01T09:00:00Z", "2026-06-01T10:00:00Z"];
        const entry = { id: "e1", description: "Old", billable: true, projectId: "p1", taskId: "t1", tagIds: ["g1"], type: "REGULAR", customFieldValues: [], timeInterval: { start, end } };
        const { write } = await session({ "/time-entries/e1": entry });
        const left = { message: expect.stringMatching(/also changes what you left out: (\[0\]\.)?taskId\./) };
        const one = await write("clockify_api_time_entries_update", { path: { timeEntryId: "e1" }, body: { start, projectId: "p2" } });
        expect(one.body).toMatchObject({ projectId: "p2", taskId: null });
        expect(one.carried).toEqual(["end", "description", "billable", "tagIds", "customFields", "type"]);
        expect(one.warnings).toEqual([expect.anything(), left]);
        const bulk = await write("clockify_api_time_entries_start_timer", { path: { userId }, body: [{ id: "e1", start, end, billable: true, projectId: "p2" }] });
        expect(bulk.carried).toEqual(["[0].description", "[0].tagIds"]);
        expect(bulk.warnings).toEqual([expect.anything(), left]);
    });

    it("says that a budget switches the time estimate off, and that an amount makes the estimate MANUAL", async () => {
        const timeEstimate = { estimate: "PT10H", type: "AUTO", active: true, includeNonBillable: true };
        const budgetEstimate = { estimate: 0, type: "AUTO", active: false, includeExpenses: false };
        const { write } = await session({ "/projects/p1": { ...project, timeEstimate, budgetEstimate } });
        const preview = await write("clockify_api_projects_update_estimate", { path: { projectId: "p1" }, body: { budgetEstimate: { estimate: 100000, active: true } } });
        expect(preview.body).toMatchObject({ timeEstimate: { active: false }, budgetEstimate: { type: "MANUAL" } });
        expect(preview.carried).toEqual(["budgetEstimate.includeExpenses"]);
        expect(preview.warnings).toContainEqual({ message: expect.stringContaining("left out: timeEstimate.active, budgetEstimate.type.") });
    });

    it("limits a holiday that is for everyone to the group that the body names, and says that this changes the rest", async () => {
        const holiday = {
            id: "h1", name: "Day", datePeriod: { startDate: "2026-06-01", endDate: "2026-06-01" }, occursAnnually: false,
            userIds: ["u1"], userGroupIds: [], everyoneIncludingNew: true, automaticTimeEntryCreation: false, projectId: null, taskId: null,
        };
        const { write, sent } = await session({ "/holidays": [holiday] });
        const userGroups = { contains: "CONTAINS", ids: ["g1"], status: "ALL" };
        const { name, datePeriod, occursAnnually } = holiday;
        const preview = await write("clockify_api_holidays_update", { path: { holidayId: "h1" }, body: { name, datePeriod, occursAnnually, userGroups } });
        expect(sent).toMatchObject([{ method: "PUT", path: "/holidays/h1", body: { everyoneIncludingNew: false, users: { ids: [] }, userGroups } }]);
        expect(preview.carried).toBeUndefined();
        expect(preview.warnings).toEqual([{ message: expect.stringContaining("left out: users.ids, everyoneIncludingNew.") }]);
    });

    it("limits a policy that is for everyone to the user that the body names, and does not call the empty group list carried", async () => {
        const policy = {
            id: "y1", name: "Leave", allowHalfDay: false, allowNegativeBalance: false, archived: false, everyoneIncludingNew: true,
            userIds: ["u1", "u2"], userGroupIds: ["g1"], approve: { requiresApproval: false, specificMembers: false, teamManagers: false, userIds: [] },
            automaticAccrual: null, automaticTimeEntryCreation: null, color: null, icon: null, negativeBalance: null,
        };
        const { write, sent } = await session({ "/time-off/policies/y1": policy });
        const { name, allowHalfDay, allowNegativeBalance, archived, approve } = policy;
        const users = { contains: "CONTAINS", ids: ["u1"], status: "ACTIVE" };
        const preview = await write("clockify_api_time_off_policies_update", {
            path: { policyId: "y1" },
            body: { name, allowHalfDay, allowNegativeBalance, archived, approve, everyoneIncludingNew: false, hasExpiration: false, users },
        });
        expect(sent).toMatchObject([{ method: "PUT", body: { everyoneIncludingNew: false, users, userGroups: { ids: [] } } }]);
        expect(preview.carried ?? []).not.toContain("userGroups");
    });

    it("sends the caller's body unchanged for an operation no builder replaces", async () => {
        const { write, sent } = await session({});
        await write("clockify_api_tags_create", { body: { name: "Fresh" } });
        expect(sent).toEqual([{ method: "POST", path: "/tags", body: { name: "Fresh" } }]);
    });

    // What each PATCH takes away: clears-admin.json rows 55 to 111, clears-memberships-set.json rows 2 to 4, omissions-scheduling-owner.json rows 13 to 35.
    const member = (id: string, amount?: number) => ({ userId: id, membershipType: "PROJECT", hourlyRate: amount === undefined ? null : { amount, currency: "USD" }, costRate: null });

    it("takes a membership list as the whole member set, keeps the stored rates and names who loses the project", async () => {
        const { write, sent } = await session({ "/projects/p1": { ...project, memberships: [member("u1", 7700), member("u2", 1200)] } });
        const preview = await write("clockify_api_projects_update_memberships", { path: { projectId: "p1" }, body: { memberships: [{ userId: "u1" }, { userId: "u3" }] } });
        const body = { memberships: [{ userId: "u1", hourlyRate: { amount: 7700 } }, { userId: "u3" }] };
        expect(sent).toEqual([{ method: "PATCH", path: "/projects/p1/memberships", body }]);
        expect(preview).toMatchObject({ body, carried: ["memberships[0].hourlyRate"], removed: ["u2"] });
        expect(preview.warnings).toHaveLength(2);
        expect(JSON.stringify(preview.warnings)).toContain("leaves out u2, so they lose the project");
    });

    it("sends no membership list when somebody joined the project after the preview", async () => {
        const records = { "/projects/p1": { ...project, memberships: [member("u1")] } };
        const { call, sent } = await session(records);
        const args = { path: { projectId: "p1" }, body: { memberships: [{ userId: "u1" }] } };
        const preview = await call("clockify_api_projects_update_memberships", { ...args, dry_run: true });
        expect(preview.data.preview).not.toHaveProperty("removed");
        records["/projects/p1"].memberships.push(member("u2"));
        const refused = await call("clockify_api_projects_update_memberships", { ...args, confirm_token: preview.data.confirm_token });
        expect(refused.isError).toBe(true);
        expect(refused.text).toMatch(/changed after the preview/);
        expect(sent).toEqual([]);
    });

    // Clockify shows a member null for the amount, and stores 0 for an active budget without it.
    it("refuses to keep a budget with a hidden amount on, and still sets a new one", async () => {
        const timeEstimate = { estimate: "PT0S", type: "AUTO", active: false, resetOption: null, includeNonBillable: true };
        const budgetEstimate = { estimate: null, type: "MANUAL", active: true, resetOption: null, includeExpenses: false };
        const { call, write, sent } = await session({ "/projects/p1": { id: "p1", timeEstimate, budgetEstimate } });
        const args = (body: object) => ({ path: { projectId: "p1" }, body });
        const refused = await call("clockify_api_projects_update_estimate", { ...args({ budgetEstimate: { includeExpenses: true } }), dry_run: true });
        expect(JSON.stringify(refused)).toContain("budgetEstimate.estimate");
        await write("clockify_api_projects_update_estimate", args({ budgetEstimate: { estimate: 5000 } }));
        expect(sent).toMatchObject([{ body: { budgetEstimate: { estimate: 5000, type: "MANUAL", active: true } } }]);
    });

    it("keeps the settings and the other estimate that an estimate PATCH takes away", async () => {
        const timeEstimate = { estimate: "PT10H", type: "MANUAL", active: true, resetOption: "MONTHLY", includeNonBillable: false };
        const budgetEstimate = { estimate: 100000, type: "MANUAL", active: false, includeExpenses: true };
        const { write, sent } = await session({ "/projects/p1": { ...project, timeEstimate, budgetEstimate } });
        const preview = await write("clockify_api_projects_update_estimate", { path: { projectId: "p1" }, body: { timeEstimate: { estimate: "PT20H" } } });
        expect(sent).toEqual([{ method: "PATCH", path: "/projects/p1/estimate", body: { timeEstimate: { ...timeEstimate, estimate: "PT20H" }, budgetEstimate } }]);
        expect(preview.carried).toEqual(["timeEstimate.type", "timeEstimate.active", "timeEstimate.resetOption", "timeEstimate.includeNonBillable", "budgetEstimate"]);
    });

    it("keeps the default value of a custom field on a project", async () => {
        const field = { id: "f1", name: "Cost centre", projectDefaultValues: [{ projectId: "p1", value: "kept", status: "VISIBLE" }] };
        const { write, sent } = await session({ "/custom-fields": [field] });
        const preview = await write("clockify_api_custom_fields_update_for_project", { path: { projectId: "p1", customFieldId: "f1" }, body: { status: "INVISIBLE" } });
        expect(sent).toEqual([{ method: "PATCH", path: "/projects/p1/custom-fields/f1", body: { status: "INVISIBLE", defaultValue: "kept" } }]);
        expect(preview.carried).toEqual(["defaultValue"]);
    });

    it("keeps the hours, note, task and start time of a recurring assignment, and refuses one that it cannot find", async () => {
        const kept = { hoursPerDay: 4, billable: false, note: "kept", taskId: "t1", startTime: "09:00:00" };
        const assignment = { id: "a1", ...kept, period: { start: "2026-06-01T00:00:00Z", end: "2026-06-05T00:00:00Z" } };
        const { call, write, sent } = await session({ "/scheduling/assignments/all": [assignment] });
        const dates = { start: "2026-06-02T00:00:00Z", end: "2026-06-06T00:00:00Z" };
        await write("clockify_api_scheduling_update_recurring", { path: { assignmentId: "a1" }, body: dates });
        expect(sent).toEqual([{ method: "PATCH", path: "/scheduling/assignments/recurring/a1", body: { ...dates, ...kept } }]);
        const refused = await call("clockify_api_scheduling_update_recurring", { path: { assignmentId: "a2" }, body: dates, dry_run: true });
        expect(refused.isError).toBe(true);
        expect(refused.text).toMatch(/must overlap its current ones/);
        expect(sent).toHaveLength(1);
    });
});
