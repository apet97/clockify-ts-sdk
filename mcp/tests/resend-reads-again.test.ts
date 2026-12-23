import { randomUUID } from "node:crypto";

import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { afterEach, describe, expect, it } from "vitest";

import { createContext } from "../src/client.js";
import { buildServer } from "../src/server.js";
import { createWorkspaceAccessMemo } from "../src/workspace-diagnostics.js";

import { clientRecord, entryRecord, policyRecord, taskRecord } from "./records.js";

type Json = Record<string, unknown>;
type Records = Record<string, Json | Json[]>;
interface Reply { ok?: boolean; error?: { code?: string; message?: string }; recovery?: { retryable?: boolean; hint?: string }; data?: Json; changed?: Json; warnings?: Json[] }

const id = (digit: string) => digit.repeat(24);
const [workspaceId, me, projectId, recordId, otherId] = [id("0"), id("1"), id("2"), id("3"), id("4")] as const;
const closing: Array<() => Promise<void>> = [];

afterEach(async () => {
    for (const close of closing.splice(0)) await close();
});

/**
 * A workspace that holds `records` by path; an array is a list. It refuses each write in `refused` (1 is the first) for its
 * rate limit, which applies nothing. A colleague changes the records at that moment: `colleague` gets the number of the write.
 */
async function session(records: Records, colleague: (write: number) => void = () => undefined, refused: readonly number[] = [1]) {
    const sent: Array<{ method: string; path: string; body: Json }> = [];
    const fetch = async (input: string | URL | Request, init?: RequestInit) => {
        const request = new Request(input, init);
        const path = new URL(request.url).pathname.replace(/^(?:\/api)?\/v1/, "").replace(`/workspaces/${workspaceId}`, "");
        if (request.method === "GET") {
            return path in records ? Response.json(records[path]) : Response.json({ message: "Not found", code: 404 }, { status: 404 });
        }
        const text = await request.text();
        sent.push({ method: request.method, path, body: text === "" ? {} : JSON.parse(text) as Json });
        if (refused.includes(sent.length)) {
            colleague(sent.length);
            return Response.json({ message: "Too many requests!", code: 429 }, { status: 429, headers: { "Retry-After": "0" } });
        }
        // The stop of a timer names no entry, and its answer here neither.
        return Response.json({ ...(request.method !== "PATCH" && { id: path.split("/").at(-1) }), ...sent.at(-1)!.body });
    };
    const ctx = createContext({ apiKey: randomUUID(), workspaceId, fetch });
    ctx.workspaceAccess = createWorkspaceAccessMemo(async () => ({ id: workspaceId, featureSubscriptionType: "PRO", workspaceSettings: {} }));
    const server = buildServer(ctx, { discoveryEnv: { CLOCKIFY_MCP_TOOLS: "full,group:api" } });
    const [left, right] = InMemoryTransport.createLinkedPair();
    await server.connect(right);
    const client = new Client({ name: "resend-test", version: "1" });
    await client.connect(left);
    closing.push(async () => {
        await client.close();
        await server.close();
    });
    const call = async (name: string, args: Json): Promise<Reply> =>
        ((await client.callTool({ name, arguments: args })).structuredContent ?? {}) as Reply;
    const preview = async (name: string, args: Json) => {
        const reply = await call(name, { ...args, dry_run: true });
        expect(reply.data?.confirm_token, JSON.stringify(reply)).toEqual(expect.any(String));
        return reply.data!.confirm_token;
    };
    return { call, preview, sent };
}

/** One record, how its path answers (the record, or `list` around it), what the call changes and what a colleague changes in another field. */
interface Case { tool: string; args: Json; path: string; list?: (row: Json) => Json | Json[]; record: Json; edit: Json }
const rows = (row: Json) => [row];

const project = {
    id: projectId, name: "Site", billable: false, public: true, archived: false, clientId: "", color: "#000000", note: "",
    memberships: [{ userId: me }, { userId: id("5") }], budgetEstimate: null, timeEstimate: null,
};
const customField = {
    id: recordId, name: "Cost centre", type: "TXT", allowedValues: [], description: "", placeholder: "", onlyAdminCanEdit: false,
    required: false, status: "VISIBLE", workspaceDefaultValue: "",
};

const guarded: Case[] = [
    {
        tool: "clockify_holidays_update", args: { holidayId: recordId, name: "New Year's Day" }, path: "/holidays", list: rows,
        record: {
            id: recordId, name: "New Year", datePeriod: { startDate: "2027-01-01", endDate: "2027-01-01" }, occursAnnually: true,
            userIds: [me], userGroupIds: [], everyoneIncludingNew: false, automaticTimeEntryCreation: false, projectId: null, taskId: null,
        },
        edit: { occursAnnually: false },
    },
    {
        tool: "clockify_webhooks_update", args: { webhookId: recordId, name: "Renamed" }, path: `/webhooks/${recordId}`,
        record: {
            id: recordId, name: "Hook", url: "https://hooks.example.com/a", webhookEvent: "NEW_PROJECT", triggerSourceType: "WORKSPACE_ID",
            triggerSource: [workspaceId],
        },
        edit: { url: "https://hooks.example.com/b" },
    },
    { tool: "clockify_clients_delete", args: { clientId: recordId }, path: `/clients/${recordId}`, record: clientRecord({ id: recordId }), edit: { note: "theirs" } },
    {
        tool: "clockify_projects_memberships_update", args: { projectId, memberships: [{ userId: me }] }, path: `/projects/${projectId}`,
        record: project, edit: { memberships: [...project.memberships, { userId: id("6") }] },
    },
    { tool: "clockify_projects_delete", args: { projectId }, path: `/projects/${projectId}`, record: project, edit: { note: "theirs" } },
    {
        tool: "clockify_projects_estimates_update", args: { projectId, timeEstimate: "PT40H" }, path: `/projects/${projectId}`, record: project,
        edit: { timeEstimate: { estimate: "PT80H", type: "MANUAL", active: true, resetOption: null } },
    },
    {
        tool: "clockify_tasks_delete", args: { projectId, taskId: recordId }, path: `/projects/${projectId}/tasks/${recordId}`,
        record: taskRecord({ id: recordId, projectId }), edit: { name: "Theirs" },
    },
    {
        tool: "clockify_invoices_update", args: { invoiceId: recordId, note: "ours" }, path: `/invoices/${recordId}`,
        record: {
            id: recordId, number: "1", currency: "USD", clientId: otherId, companyId: otherId, issuedDate: "2026-12-01T00:00:00Z", dueDate: "2026-12-31T00:00:00Z",
            subject: "", note: "", discount: 0, tax: 0, tax2: 0, taxType: "SIMPLE", visibleZeroFields: [], items: [],
        },
        edit: { subject: "theirs" },
    },
    {
        tool: "clockify_expenses_categories_update", args: { categoryId: recordId, name: "Travel costs" }, path: "/expenses/categories", list: rows,
        record: { id: recordId, name: "Travel", unit: "", priceInCents: 0, hasUnitPrice: false, archived: false }, edit: { unit: "km" },
    },
    {
        tool: "clockify_time_off_policies_update", args: { policyId: recordId, hasExpiration: false, name: "Vacation" }, path: `/time-off/policies/${recordId}`,
        record: policyRecord({
            id: recordId, name: "Holiday", allowHalfDay: false, allowNegativeBalance: false, everyoneIncludingNew: true, userIds: [], userGroupIds: [],
            approve: { requiresApproval: false, specificMembers: false, teamManagers: false, userIds: [] }, timeUnit: "DAYS", archived: false,
        }),
        edit: { allowHalfDay: true },
    },
    {
        tool: "clockify_shared_reports_update", path: "/shared-reports", list: (row) => ({ reports: [row] }),
        args: { shared_report_id: recordId, name: "Renamed" },
        record: { id: recordId, name: "Q3", type: "SUMMARY", isPublic: true, fixedDate: false, visibleToUsers: [], visibleToUserGroups: [] },
        edit: { isPublic: false },
    },
    {
        tool: "clockify_scheduling_assignments_update", path: "/scheduling/assignments/all", list: rows,
        args: { assignmentId: recordId, start: "2026-07-01T00:00:00Z", end: "2026-07-05T00:00:00Z" },
        record: {
            id: recordId, userId: me, projectId, taskId: null, note: "", billable: false, hoursPerDay: 5, startTime: "09:00",
            period: { start: "2026-07-01T00:00:00Z", end: "2026-07-04T00:00:00Z" },
        },
        edit: { note: "theirs" },
    },
    {
        tool: "clockify_api_projects_update", args: { path: { projectId }, body: { name: "Renamed" } }, path: `/projects/${projectId}`,
        record: project, edit: { note: "theirs" },
    },
];

const direct: Case[] = [
    { tool: "clockify_clients_update", args: { clientId: recordId, note: "ours" }, path: `/clients/${recordId}`, record: clientRecord({ id: recordId }), edit: { address: "theirs" } },
    { tool: "clockify_projects_update", args: { projectId, name: "Renamed" }, path: `/projects/${projectId}`, record: project, edit: { note: "theirs" } },
    {
        tool: "clockify_tasks_update", args: { projectId, taskId: recordId, name: "Renamed" }, path: `/projects/${projectId}/tasks/${recordId}`,
        record: taskRecord({ id: recordId, projectId }), edit: { estimate: "PT8H" },
    },
    { tool: "clockify_tags_update", args: { tagId: recordId, name: "Renamed" }, path: `/tags/${recordId}`, record: { id: recordId, name: "Tag", archived: false }, edit: { archived: true } },
    { tool: "clockify_custom_fields_update", args: { customFieldId: recordId, name: "Renamed" }, path: "/custom-fields", list: rows, record: customField, edit: { description: "theirs" } },
    {
        tool: "clockify_project_custom_fields_update", args: { projectId, customFieldId: recordId, status: "INVISIBLE" }, path: "/custom-fields", list: rows,
        record: { ...customField, projectDefaultValues: [{ projectId, value: "old", status: "VISIBLE" }] },
        edit: { projectDefaultValues: [{ projectId, value: "theirs", status: "VISIBLE" }] },
    },
    {
        tool: "clockify_fix_entry", args: { entry_id: recordId, new_description: "ours" }, path: `/time-entries/${recordId}`,
        record: entryRecord({ id: recordId, userId: me, timeInterval: { start: "2026-12-01T09:00:00Z", end: "2026-12-01T10:00:00Z" } }), edit: { billable: true },
    },
];

function workspace({ path, list, record }: Case) {
    const row = structuredClone(record);
    return { row, records: { [path]: list ? list(row) : row, "/user": { id: me, email: "me@example.com" }, "/users": [{ id: me, name: "Me", status: "ACTIVE" }] } as Records };
}

describe.each(guarded.map((item) => [item.tool, item] as const))("%s, when a colleague changes the record after the preview", (tool, item) => {
    it("refuses the write that a rate limit held back, and sends it no more", async () => {
        const { row, records } = workspace(item);
        const { call, preview, sent } = await session(records, () => Object.assign(row, item.edit));
        const reply = await call(tool, { ...item.args, confirm_token: await preview(tool, item.args) });
        expect(reply).toMatchObject({ ok: false, error: { code: "conflict" }, recovery: { retryable: false } });
        expect(reply.recovery?.hint).not.toMatch(/may already have been applied/);
        expect(sent).toHaveLength(1);
    });

    it("refuses the write before it is sent", async () => {
        const { row, records } = workspace(item);
        const { call, preview, sent } = await session(records);
        const confirm_token = await preview(tool, item.args);
        Object.assign(row, item.edit);
        expect(await call(tool, { ...item.args, confirm_token })).toMatchObject({ ok: false, error: { code: "conflict" } });
        expect(sent).toEqual([]);
    });

    it("sends a refused write again when nothing changed", async () => {
        const { records } = workspace(item);
        const { call, preview, sent } = await session(records);
        const reply = await call(tool, { ...item.args, confirm_token: await preview(tool, item.args) });
        expect(reply.ok, JSON.stringify(reply)).toBe(true);
        expect(sent[1]).toEqual(sent[0]);
    });
});

describe.each(direct.map((item) => [item.tool, item] as const))("%s, when a colleague changes the record while a rate limit holds the write back", (tool, item) => {
    it("builds the write again from the record as it is now", async () => {
        const { row, records } = workspace(item);
        const { call, sent } = await session(records, () => Object.assign(row, item.edit));
        const reply = await call(tool, item.args);
        expect(reply.ok, JSON.stringify(reply)).toBe(true);
        const without = await session(workspace(item).records);
        await without.call(tool, item.args);
        const withEdit = await session(workspace({ ...item, record: { ...item.record, ...item.edit } }).records);
        await withEdit.call(tool, item.args);
        // The resent body is the one that a call after the colleague's change would send.
        expect(sent).toHaveLength(2);
        expect(sent[0]).toEqual(without.sent[0]);
        expect(sent[1]).toEqual(withEdit.sent[0]);
        expect(sent[1]).not.toEqual(sent[0]);
    });
});

describe.each([
    ["clockify_invoices_items_delete", (order: number) => ({ invoiceId: recordId, order })],
    ["clockify_api_invoice_items_delete", (order: number) => ({ path: { invoiceId: recordId, order } })],
])("%s", (tool, args) => {
    const line = (order: number, description: string, quantity: number) =>
        ({ order, description, itemType: "Service", quantity, unitPrice: 5000, amount: quantity * 50, applyTaxes: "NONE", timeEntryIds: [], expenseIds: [] });
    // Only the quantity tells line 2 from line 3.
    const invoice = (items = [line(1, "Design", 100), line(2, "Hosting", 100), line(3, "Hosting", 200)]) => {
        const record = { id: recordId, items };
        const deleteFirst = () => { record.items = record.items.slice(1).map((item) => ({ ...item, order: item.order - 1 })); };
        const set = (now: typeof items) => { record.items = now; };
        return { records: { [`/invoices/${recordId}`]: record } as Records, deleteFirst, set };
    };
    const twice = () => invoice([line(1, "Design", 100), line(2, "Hosting", 100), line(3, "Hosting", 100)]);
    const refusedFor = (change: string) => ({
        ok: false, error: { code: "conflict", message: `Invoice ${recordId} changed since the preview: ${change}. This call deleted nothing.` },
        recovery: { retryable: false, hint: expect.stringContaining("run this tool again with dry_run:true") as string },
    });
    const refused = refusedFor("line 2 is no longer the line of the preview");

    it("does not delete another line when a colleague removes one while a rate limit holds the delete back", async () => {
        const { records, deleteFirst } = invoice();
        const { call, preview, sent } = await session(records, deleteFirst);
        expect(await call(tool, { ...args(2), confirm_token: await preview(tool, args(2)) })).toMatchObject(refused);
        expect(sent).toHaveLength(1);
    });

    it("does not delete another line when a colleague removes one after the preview", async () => {
        const { records, deleteFirst } = invoice();
        const { call, preview, sent } = await session(records, undefined, []);
        const confirm_token = await preview(tool, args(2));
        deleteFirst();
        expect(await call(tool, { ...args(2), confirm_token })).toMatchObject(refused);
        expect(sent).toEqual([]);
    });

    it.each([
        ["deletes the first", [line(1, "Design", 100), line(2, "Hosting", 100)]],
        ["deletes the first and adds another line", [line(1, "Design", 100), line(2, "Hosting", 100), line(3, "Support", 100)]],
    ])("keeps the second of two equal lines when a colleague %s", async (_what, now) => {
        for (const refusals of [[1], []]) {
            const { records, set } = twice();
            const { call, preview, sent } = await session(records, () => { set(now); }, refusals);
            const confirm_token = await preview(tool, args(2));
            if (refusals.length === 0) set(now);
            expect(await call(tool, { ...args(2), confirm_token })).toMatchObject(refusedFor("it had 2 lines like line 2, and now it has 1"));
            expect(sent).toHaveLength(refusals.length);
        }
    });

    it.each([["another line", "Support"], ["a third equal line", "Hosting"]])("deletes one of two equal lines when a colleague adds %s meanwhile", async (_what, description) => {
        const { records, set } = twice();
        const { call, preview, sent } = await session(records, () => {
            set([line(1, "Design", 100), line(2, "Hosting", 100), line(3, "Hosting", 100), line(4, description, 100)]);
        });
        const reply = await call(tool, { ...args(2), confirm_token: await preview(tool, args(2)) });
        expect(reply.ok, JSON.stringify(reply)).toBe(true);
        expect(sent).toHaveLength(2);
    });

    it("shows the line in the preview, and sends a refused delete again while it is the same", async () => {
        const { call, sent } = await session(invoice().records);
        const { data } = await call(tool, { ...args(2), dry_run: true });
        expect(data?.preview).toMatchObject({ line: { description: "Hosting", quantity: 100 }, equalLines: 1 });
        const reply = await call(tool, { ...args(2), confirm_token: data?.confirm_token });
        expect(reply.ok, JSON.stringify(reply)).toBe(true);
        expect(sent.map(({ method, path }) => `${method} ${path}`)).toEqual(Array(2).fill(`DELETE /invoices/${recordId}/items/2`));
    });

    it("says that a line does not exist, which Clockify answers with success", async () => {
        const { call, sent } = await session(invoice().records);
        const reply = await call(tool, { ...args(4), dry_run: true });
        expect(reply).toMatchObject({ ok: false, error: { code: "not_found", message: expect.stringContaining("no line 4") as string } });
        expect(sent).toEqual([]);
    });
});

describe("a general call that does not name the timer that it changes, when a rate limit refuses it", () => {
    const start = "2026-12-01T12:00:00Z", end = "2026-12-01T13:00:00Z", path = { userId: me };

    it.each([
        ["clockify_api_time_entries_create", { body: { start } }],
        ["clockify_api_time_entries_create_for_user", { path, body: { start } }],
        ["clockify_api_time_entries_update_for_user", { path, body: { end } }],
    ])("%s is sent once, and the reply says to read the running timer again", async (tool, args) => {
        const { call, preview, sent } = await session({});
        const reply = await call(tool, { ...args, confirm_token: await preview(tool, args) });
        expect(reply).toMatchObject({
            ok: false, error: { code: "rate_limited", message: expect.stringContaining("nothing was applied") as string },
            recovery: { retryable: false, hint: "Read the running timer again. Then run the same call again with dry_run:true, and confirm with the new token." },
        });
        expect(reply.changed).toBeUndefined();
        expect(sent).toHaveLength(1);
    });

    it.each([
        ["clockify_api_time_entries_create", { body: { start, end } }],
        ["clockify_api_time_entries_create_for_user", { path, body: { start, end } }],
    ])("%s with an end is no timer, so it is sent again", async (tool, args) => {
        const { call, preview, sent } = await session({});
        const reply = await call(tool, { ...args, confirm_token: await preview(tool, args) });
        expect(reply.ok, JSON.stringify(reply)).toBe(true);
        expect(sent).toHaveLength(2);
        expect(sent[1]).toEqual(sent[0]);
    });
});

describe("a timer that changes while a rate limit holds the write back", () => {
    const running = (entryId: string, start = "2026-12-01T09:00:00Z") =>
        entryRecord({ id: entryId, userId: me, workspaceId, timeInterval: { start, end: null } as Json });
    const timers = `/user/${me}/time-entries`;
    const base = (): Records => ({ [timers]: [running(recordId)], [`/time-entries/${recordId}`]: running(recordId), "/user": { id: me, email: "me@example.com" } });

    it.each([
        ["clockify_timer_stop", {}],
        ["clockify_stop_work", {}],
        ["clockify_switch_work", { description: "next" }],
    ])("%s does not stop the timer that the user started by hand meanwhile", async (tool, args) => {
        const records = base();
        const { call, sent } = await session(records, () => { records[timers] = [running(otherId, "2026-12-01T11:00:00Z")]; });
        expect(await call(tool, args)).toMatchObject({ ok: false, error: { code: "conflict" }, recovery: { retryable: false } });
        expect(sent.map(({ method }) => method)).toEqual(["PATCH"]);
    });

    it.each([
        ["clockify_timer_stop", {}],
        ["clockify_stop_work", {}],
        ["clockify_switch_work", { description: "next" }],
    ])("%s says that it can be repeated when the rate limit refuses every stop, and does not call the stop unconfirmed", async (tool, args) => {
        const { call, sent } = await session(base(), undefined, Array.from({ length: 50 }, (_, write) => write + 1));
        const reply = await call(tool, args);
        expect(reply).toMatchObject({ ok: false, error: { code: "rate_limited_retry_after" }, recovery: { retryable: true } });
        expect(reply.error?.message).not.toContain("unconfirmed");
        expect(reply.changed).toBeUndefined();
        expect(new Set(sent.map(({ method }) => method))).toEqual(new Set(["PATCH"]));
    });

    it("clockify_stop_work says that the timer still runs when the rate limit refuses every stop after the fields were set", async () => {
        const { call } = await session(base(), undefined, Array.from({ length: 50 }, (_, write) => write + 2));
        const reply = await call("clockify_stop_work", { description: "ours" });
        expect(reply).toMatchObject({
            ok: false, error: { stage: "partially_applied", message: expect.stringContaining("the fields were set, but the timer was not stopped") as string },
            recovery: { retryable: false }, changed: { updated: [{ id: recordId, state: "running" }] },
        });
    });

    it("clockify_switch_work does not start its timer over one that the user started by hand meanwhile", async () => {
        const records = base();
        const { call, sent } = await session(records, (write) => { records[timers] = write === 2 ? [running(otherId, "2026-12-01T11:00:00Z")] : []; }, [2]);
        const reply = await call("clockify_switch_work", { description: "next" });
        expect(reply).toMatchObject({ ok: false, error: { code: "conflict" }, changed: { updated: [{ id: recordId, state: "stopped" }] } });
        expect(sent.map(({ method }) => method)).toEqual(["PATCH", "POST"]);
    });

    describe.each(["clockify_timer_start", "clockify_start_work"])("%s", (tool) => {
        const none = (): Records => ({ ...base(), [timers]: [] });

        it("does not end the timer that the user started by hand meanwhile", async () => {
            const records = none();
            const { call, sent } = await session(records, () => { records[timers] = [running(otherId, "2026-12-01T11:00:00Z")]; });
            const reply = await call(tool, { description: "ours" });
            expect(reply).toMatchObject({ ok: false, error: { code: "conflict", message: expect.stringContaining(otherId) as string }, recovery: { retryable: false } });
            expect(sent).toHaveLength(1);
        });

        it("sends a refused start again when no timer runs", async () => {
            const { call, sent } = await session(none());
            const reply = await call(tool, { description: "ours" });
            expect(reply.ok, JSON.stringify(reply)).toBe(true);
            expect(sent).toHaveLength(2);
            expect(sent[1]).toEqual(sent[0]);
        });
    });

    it("clockify_stop_work with a field keeps the end that the user gave the entry meanwhile, and does not stop another timer", async () => {
        const records = base();
        const { call, sent } = await session(records, () => {
            records[`/time-entries/${recordId}`] = { ...running(recordId), timeInterval: { start: "2026-12-01T09:00:00Z", end: "2026-12-01T10:00:00Z" } };
            records[timers] = [running(otherId, "2026-12-01T11:00:00Z")];
        });
        const reply = await call("clockify_stop_work", { description: "ours" });
        expect(sent.map(({ method }) => method)).toEqual(["PUT", "PUT"]);
        expect(sent[1]!.body).toMatchObject({ description: "ours", end: "2026-12-01T10:00:00Z" });
        expect(reply).toMatchObject({ ok: false, error: { code: "conflict" }, changed: { updated: [{ id: recordId }] } });
        expect(JSON.stringify(reply.changed)).not.toContain("running");
    });
});

describe("a confirmed write that fails before anything was applied", () => {
    it("asks for a new preview, because its token is used up", async () => {
        const tool = "clockify_clients_delete", args = { clientId: recordId };
        const { call, preview } = await session(
            { [`/clients/${recordId}`]: clientRecord({ id: recordId, archived: true }) }, undefined, Array.from({ length: 50 }, (_, write) => write + 1));
        const failed = await call(tool, { ...args, confirm_token: await preview(tool, args) });
        expect(failed).toMatchObject({ ok: false, error: { code: "rate_limited_retry_after" } });
        expect(failed.recovery).toEqual({
            hint: expect.stringMatching(/^Nothing was applied, but the confirm_token is used up\. .*dry_run:true/) as string,
            retryable: false, retryAfterSeconds: 0, tool, args: { ...args, dry_run: true },
        });
    });
});
