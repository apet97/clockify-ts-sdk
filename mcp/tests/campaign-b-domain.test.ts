import { randomBytes } from "node:crypto";

import { ClockifyApiError } from "@apet97/clockify115-sdk";
import { afterEach, expect, it, vi } from "vitest";

import { normalizeExpenseReport } from "../src/apps/report-app/normalize-expense.js";
import { createContext, type Context } from "../src/client.js";
import { ConfirmationTokenStore } from "../src/orchestration/confirmation.js";

import { callGuarded } from "./guarded-call.js";
import { connectServer, envelope } from "./harness.js";

const id = () => randomBytes(12).toString("hex");
const workspaceId = id();
const userId = id();
let close = async () => {};
afterEach(async () => { await close(); });

async function session(ctx: Context) {
    const app = await connectServer(ctx);
    close = app.close;
    return {
        call: async (name: string, args: Record<string, unknown> = {}) =>
            envelope(await app.client.callTool({ name, arguments: args })),
        write: async (name: string, args: Record<string, unknown>) =>
            envelope(await callGuarded(app.client, { name, arguments: args })),
        client: app.client,
    };
}

function wire(fetch: typeof globalThis.fetch) {
    return createContext({ workspaceId, apiKey: randomBytes(32).toString("hex"), fetch });
}

it("MCP-16 discloses the publication filter before and after a range publish", async () => {
    const projectId = id();
    const created = id();
    const publish = vi.fn(), list = vi.fn().mockRejectedValueOnce(new Error("no answer"));
    const app = await session({ workspaceId, currentUserId: async () => userId, client: {
        projects: { list: async () => [{ id: projectId }] },
        users: { list: async () => [{ id: userId }] },
        scheduling: { createRecurring: async () => [{ id: created }], publish, list },
    } as unknown as Context["client"] });
    const name = "clockify_scheduling_assignments_create";
    const scope = { start: "2026-01-05", end: "2026-01-09", userId };
    const args = { ...scope, projectId, hoursPerDay: 2, published: true };
    expect(await app.call(name, { ...args, dry_run: true })).toMatchObject({
        data: { preview: { publishScope: scope, publishNotice: expect.stringMatching(/other drafts/i) } },
    });
    expect(await app.write(name, args)).toMatchObject({
        meta: { published: true, publishScope: scope },
        warnings: [{ message: expect.stringMatching(/other drafts/i) }],
        changed: { created: [{ id: created }] },
    });
    expect(publish).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        start: scope.start, end: scope.end, userFilter: expect.objectContaining({ ids: [userId] }),
    }));
    // AM-4: a 409 does not prove that nothing was published.
    publish.mockRejectedValueOnce(new ClockifyApiError({ statusCode: 409, message: "publish conflict" }));
    expect(await app.write(name, args)).toMatchObject({
        meta: { published: "unknown", publishScope: scope },
        warnings: expect.arrayContaining([{ code: "publish_scope", message: expect.stringMatching(/other drafts/i) }]),
    });
    // The list then says whether it was. Without a sort its pages can leave the assignment out (live-assignments-order.json rows 39 to 42).
    publish.mockRejectedValueOnce(new ClockifyApiError({ statusCode: 409, message: "publish conflict" }));
    list.mockImplementation(async (request: Record<string, unknown>) => request["sort-column"] === "ID" ? [{ id: created, published: true }] : []);
    expect(await app.write(name, args)).toMatchObject({ meta: { published: true, publishScope: scope } });
});

it("MCP-16 reports the actual range for a stored preview issued before publishScope existed", async () => {
    const name = "clockify_scheduling_assignments_create";
    const confirmationTokens = new ConfirmationTokenStore();
    const args = { userId, projectId: id(), start: "2026-01-01", end: "2026-01-02", hoursPerDay: 2, published: true };
    const { start, end, projectId, hoursPerDay } = args;
    const { confirmToken } = await confirmationTokens.issue({ toolName: name, workspaceId, risk: "business_write", businessArgs: args }, {
        action: "create", entity: "scheduling_assignment",
        createRequest: { workspaceId, body: { userId, projectId, start, end, hoursPerDay } },
        publishRequest: { workspaceId, start, end, userFilter: { contains: "CONTAINS", ids: [userId] } },
    });
    const app = await session({ workspaceId, confirmationTokens, client: {
        scheduling: { createRecurring: async () => [{ id: id() }], publish: vi.fn() },
    } as unknown as Context["client"] });
    expect(await app.call(name, { ...args, confirm_token: confirmToken })).toMatchObject({
        ok: true, meta: { published: true, publishScope: { userId, start, end } },
        warnings: [{ message: expect.stringMatching(/other drafts/i) }],
    });
});

it("MCP-17 keeps an acknowledged archive alongside the DELETE failure", async () => {
    const methods: string[] = [];
    const app = await session(wire(async (input, init) => {
        const method = init?.method ?? (input instanceof Request ? input.method : "GET");
        // The write guard's reads are not part of the sequence.
        if (method !== "GET") methods.push(method);
        return method === "DELETE" ? Response.json({}, { status: 409 }) : Response.json({});
    }));
    const categoryId = id();
    const result = await app.write("clockify_expenses_categories_delete", { categoryId });
    expect(methods).toEqual(["PATCH", "DELETE"]);
    expect(result).toMatchObject({ ok: false, error: { status: 409 }, changed: {
        updated: [{ type: "expense_category", id: categoryId, state: "archived" }],
    }, recovery: { retryable: false } });
});

it.each(["clockify_approvals_list", "clockify_invoices_payments_list"])(
    "MCP-19 %s respects Last-Page for a short nonempty page", async (name) => {
        let terminal = false;
        const app = await session(wire(async () =>
            Response.json([{ id: userId }], { headers: { "Last-Page": String(terminal) } })));
        const args = name.includes("payments") ? { invoiceId: id() } : {};
        for (terminal of [false, true]) {
            expect(await app.call(name, args)).toMatchObject({ data: [{ id: userId }],
                meta: { hasMore: !terminal, lastPageHeader: terminal, page: 1, pageSize: 50, count: 1 } });
        }
    },
);

it("MCP-20 distinguishes an absent payment list, null, and an observed empty array", async () => {
    let body: string | null = null;
    const app = await session(wire(async () => new Response(body, { headers: { "content-type": "application/json" } })));
    for (const [value, bodyKind] of [[null, "empty_body"], ["null", "json_null"], ["[]", "array"], ["{}", "unexpected"]] as const) {
        body = value;
        expect(await app.call("clockify_invoices_payments_list", { invoiceId: id() })).toMatchObject({
            ok: true, data: [], meta: { bodyKind },
        });
    }
});

it("MCP-21 retries an unresolved identity and reads a timer only for a resolved user", async () => {
    let available = false;
    let identities = 0;
    let timers = 0;
    const app = await session(wire(async (input) => {
        if ((input instanceof Request ? input.url : String(input)).endsWith("/user")) {
            identities++;
            return Response.json(available ? { id: userId } : { name: "Member" });
        }
        timers++;
        return Response.json([]);
    }));
    expect(await app.call("clockify_status")).toMatchObject({ ok: false });
    expect(await app.call("clockify_stop_work")).toMatchObject({ ok: false });
    expect(timers).toBe(0);
    available = true;
    expect(await app.call("clockify_stop_work")).toMatchObject({ ok: true, data: { stopped: false } });
    expect(await app.call("clockify_stop_work")).toMatchObject({ ok: true, data: { stopped: false } });
    expect([identities, timers]).toEqual([3, 2]);
});

it("MCP-22 refuses an identical terminal page of holidays", async () => {
    let pages = 0;
    // Full pages: a short page before the last one is refused as incomplete.
    const holidays = Array.from({ length: 200 }, (_, i) => ({ id: `holiday-${i}` }));
    const app = await session(wire(async () => Response.json(holidays, {
        headers: { "Last-Page": String(++pages === 2) },
    })));
    expect(await app.call("clockify_holidays_list")).toMatchObject({ ok: false,
        error: { message: expect.stringMatching(/repeat|identical/i) } });
    expect(pages).toBe(2);
});

it("MCP-31 charts only expenses with one known currency", () => {
    function chart(currencies: Array<string | undefined>) {
        const expenses = currencies.map(currency => ({ categoryName: "Travel", amount: 100, currency }));
        const model = normalizeExpenseReport({ expenses }, { dateRangeStart: "2026-01-01", dateRangeEnd: "2026-01-02", page: 1, pageSize: 50 });
        if (model.view.kind !== "expense") throw new Error("expected expense view");
        return model.view.chart;
    }
    expect(chart(["USD", "EUR"])).toEqual([]);
    expect(chart([undefined])).toEqual([]);
    expect(chart(["USD", "USD"])).toMatchObject([{ label: "Travel", amount: 200 }]);
});

it("MCP-38 uses a supplied holiday user ID even when self lookup is unavailable", async () => {
    const self = vi.fn().mockRejectedValue(Error("identity unavailable"));
    const listInPeriod = vi.fn().mockResolvedValue([]);
    const app = await session({ workspaceId, client: { users: { getCurrentUser: self }, holidays: { listInPeriod } } as unknown as Context["client"] });
    expect(await app.call("clockify_holidays_list_in_period", { userId, start: "2026-01-01", end: "2026-01-07" })).toMatchObject({ ok: true });
    expect(self).not.toHaveBeenCalled();
    expect(listInPeriod).toHaveBeenCalledWith(expect.objectContaining({ "assigned-to": userId }));
});

it.each(["amount", "date", "note", "match"] as const)("MCP-40 checks the read-back payment %s", async (field) => {
    const payment = { id: id(), amount: 123, date: "2026-01-05T00:00:00Z", note: "paid" };
    const newRow = { ...payment, ...({ amount: { amount: 124 }, date: { date: "2026-01-04T00:00:00Z" }, note: { note: "different" }, match: {} }[field]) };
    const list = vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([newRow]);
    const create = vi.fn().mockResolvedValue({});
    const app = await session({ workspaceId, client: { invoicePayments: { list, create } } as unknown as Context["client"] });
    const result = await app.write("clockify_invoices_payments_create", {
        invoiceId: id(), amount: payment.amount, paymentDate: "2026-01-05T01:00:00+01:00", note: payment.note,
    });
    expect(create).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ ok: true, data: { paymentId: field === "match" ? payment.id : null } });
    if (field !== "match") {
        expect(result.changed).toBeUndefined();
        expect(result.warnings).toMatchObject([{ code: "payment_id_unrecovered" }]);
    }
});

it("MCP-43 labels returned expense totals while sending the caller's major-unit amount", async () => {
    const dto = { id: id(), total: 1999 };
    const create = vi.fn().mockResolvedValue(dto);
    const get = vi.fn().mockResolvedValue(dto);
    const app = await session({ workspaceId, currentUserId: async () => userId, client: {
        expenses: { create, get, update: async () => dto, list: async () => ({ expenses: { expenses: [dto] } }) },
    } as unknown as Context["client"] });
    const args = { categoryId: id(), projectId: id(), userId, amount: 19.99, date: "2026-01-05" };
    const created = await app.write("clockify_expenses_create", args);
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ amount: 19.99 }));
    const recorded = await app.write("clockify_record_expense", { category_id: args.categoryId, amount: args.amount });
    const updated = await app.write("clockify_expenses_update", { ...args, expenseId: dto.id });
    const fetched = await app.call("clockify_expenses_get", { expenseId: dto.id });
    for (const result of [created, recorded, updated, fetched]) {
        expect(result).toMatchObject({ data: { total: 1999 }, meta: { totalUnit: "minor" } });
    }
    expect(await app.call("clockify_expenses_list")).toMatchObject({ data: [dto], meta: { totalUnit: "minor" } });
    get.mockResolvedValueOnce({ id: dto.id });
    const withoutTotal = await app.call("clockify_expenses_get", { expenseId: dto.id });
    expect(withoutTotal.ok).toBe(true);
    expect(withoutTotal.meta).not.toHaveProperty("totalUnit");
});

it("R-2 lists the time-entry end as exclusive", async () => {
    const app = await session(wire(async () => { throw Error("unexpected request"); }));
    const tools = await app.client.listTools();
    expect(tools.tools.find(t => t.name === "clockify_entries_list")?.inputSchema).toMatchObject({
        properties: { start: { description: expect.stringMatching(/inclusive/) }, end: { description: expect.stringMatching(/exclusive/) } },
    });
});

it.each([
    ["clockify_audit_log_search", { start: "not-a-date", end: "2026-01-02", actions: ["CREATE_PROJECT"] }],
    ["clockify_audit_log_search", { start: "2026-01-03", end: "2026-01-02", actions: ["CREATE_PROJECT"] }],
    ["clockify_audit_log_search", { start: "2026-01-01", end: "2026-03-01", actions: ["CREATE_PROJECT"] }],
    ["clockify_reports_weekly", { dateRangeStart: "2026-01-01", dateRangeEnd: "2026-01-25", weeklyFilter: { group: "USER", subgroup: "TIME" } }],
    ["clockify_reports_weekly", { dateRangeStart: "2026-02-30", dateRangeEnd: "2026-03-08", weeklyFilter: { group: "USER", subgroup: "TIME" } }],
    ["clockify_reports_weekly", { dateRangeStart: "next week", dateRangeEnd: "2026-03-08", weeklyFilter: { group: "USER", subgroup: "TIME" } }],
])("MCP-37 %s refuses %o as invalid_request before any request", async (name, args) => {
    const fetch = vi.fn(async () => Response.json([]));
    const app = await session(wire(fetch));
    expect(await app.call(name, args)).toMatchObject({ ok: false, error: { code: "invalid_request" } });
    expect(fetch).not.toHaveBeenCalled();
});

it.each([
    ["clockify_expenses_list", {}, { expenses: { expenses: [], count: 400 } }],
    ["clockify_start_work", { project: "Other" }, []],
])("%s reports a repeated page as a local failure, not a cancellation", async (name, args, envelopeShape) => {
    const rows = Array.from({ length: 200 }, (_, i) => ({ id: String(i).padStart(24, "0"), name: "Project", date: "2026-01-02" }));
    const app = await session(wire(async (input) => {
        const { pathname, searchParams } = new URL(input instanceof Request ? input.url : String(input));
        if (pathname.endsWith("/user")) return Response.json({ id: userId });
        const size = Number(searchParams.get("page-size") ?? 50);
        const page = rows.slice(0, size);
        return Response.json(Array.isArray(envelopeShape) ? page : { expenses: { ...envelopeShape.expenses, expenses: page } });
    }));
    const result = await app.call(name, name === "clockify_expenses_list" ? { start: "2026-06-01", end: "2026-06-30" } : args);
    expect(result).toMatchObject({ ok: false, error: { code: "error", message: expect.stringMatching(/identical non-empty page 1 and 2, (50|200) items/) } });
});

it.each([
    ["clockify_expenses_create", { amount: 5, categoryId: id(), projectId: id(), date: "2026-01-02", userId }],
    ["clockify_expenses_update", { expenseId: id(), amount: 5, categoryId: id(), date: "2026-01-02", userId }],
    ["clockify_record_expense", { amount: 5, category_id: id(), project_id: id(), user_id: userId, date: "2026-01-02" }],
].flatMap(([name, args]) => [["empty", null], ["JSON null", "null"]].map(([label, body]) => [name, args, label, body] as const)))(
    "%s %o reports an acknowledged write whose %s body names no total as applied", async (name, args, _label, body) => {
        let writes = 0;
        const app = await session(wire(async (input, init) => {
            if (new Request(input, init).method === "GET") return Response.json([]);
            writes += 1;
            return new Response(body as string | null, { status: 201, headers: { "content-type": "application/json" } });
        }));
        const result = await app.write(name as string, args as Record<string, unknown>);
        expect(result).toMatchObject({ ok: true });
        expect(result.meta).not.toHaveProperty("totalUnit");
        expect(writes).toBe(1);
    });

const anonymous = () => wire(async (input, init) => {
    const { pathname } = new URL(new Request(input, init).url);
    if (pathname.endsWith("/v1/user")) return Response.json({});
    return Response.json(pathname.endsWith("/users") ? [{ id: userId, name: "Member" }] : [], { headers: { "Last-Page": "true" } });
});
it.each([
    ["clockify_holidays_list_in_period", { start: "2026-01-01", end: "2026-01-31" }],
    ["clockify_time_off_balance_for_user", {}],
    ["clockify_time_off_balance_assignments_list", { policyId: id() }],
])("%s needs the current user only for \"me\"", async (name, args) => {
    const app = await session(anonymous());
    expect(await app.call(name, { ...args, userId })).toMatchObject({ ok: true });
    const self = await app.call(name, { ...args, userId: "me" });
    expect(self).toMatchObject({ ok: false, error: { message: expect.stringMatching(/Could not determine current user/) } });
});
const groupId = id();
const policyId = id();
it.each([
    ["clockify_groups_add_member", { groupId, userId }],
    ["clockify_users_grant_role", { userId, role: "TEAM_MANAGER", entityId: id() }],
    ["clockify_users_set_status", { userId, status: "ACTIVE" }],
    ["clockify_scheduling_assignments_create", { userId, projectId: id(), start: "2026-01-05", end: "2026-01-09", hoursPerDay: 2 }],
    ["clockify_time_off_balance_for_user", { userId }],
    ["clockify_time_off_balance_assignments_list", { userId, policyId }],
    ["clockify_time_off_requests_list", { users: [userId] }],
    ["clockify_projects_memberships_update", { projectId: id(), memberships: [{ userId }] }],
])("%s resolves an explicit member without looking up the caller", async (name, args) => {
    const paths: string[] = [];
    const app = await session(wire(async (input, init) => {
        const { pathname } = new URL(new Request(input, init).url);
        paths.push(pathname);
        if (pathname.endsWith("/v1/user")) return Response.json({ message: "refused" }, { status: 403 });
        if (pathname.endsWith("/users")) return Response.json([{ id: userId, name: "Member" }], { headers: { "Last-Page": "true" } });
        return Response.json(/\/(projects|user-groups)\/[0-9a-f]{24}$/.test(pathname) ? { id: groupId } : [], { headers: { "Last-Page": "true" } });
    }));
    const dryRun = ["clockify_time_off_balance_for_user", "clockify_time_off_balance_assignments_list", "clockify_time_off_requests_list", "clockify_groups_add_member"].includes(name) ? {} : { dry_run: true };
    const result = await app.call(name, { ...args, ...dryRun });
    // The tool does not look the caller up. The one call here that sends a write has the write guard's read of the
    // caller, once, and its refused read does not stop the write.
    expect(paths.filter((path) => path.endsWith("/v1/user"))).toHaveLength(name === "clockify_groups_add_member" ? 1 : 0);
    expect(JSON.stringify(result)).not.toMatch(/refused|current user/i);
});
it.each([["refused", 403, { message: "refused" }], ["unnamed", 200, {}]])(
    "clockify_users_set_status never deactivates anyone while the caller is %s", async (_label, status, body) => {
        let writes = 0;
        const app = await session(wire(async (input, init) => {
            const request = new Request(input, init);
            if (request.method !== "GET") writes += 1;
            const { pathname } = new URL(request.url);
            if (pathname.endsWith("/v1/user")) return Response.json(body, { status });
            return Response.json([{ id: userId, name: "Member" }], { headers: { "Last-Page": "true" } });
        }));
        expect(await app.call("clockify_users_set_status", { userId, status: "INACTIVE", dry_run: true })).toMatchObject({ ok: false });
        expect(writes).toBe(0);
    });
it("clockify_expenses_create asks for userId when the current user cannot be determined", async () => {
    const app = await session(anonymous());
    expect(await app.call("clockify_expenses_create", { amount: 5, categoryId: id(), projectId: id(), date: "2026-01-02", dry_run: true }))
        .toMatchObject({ ok: false, error: { code: "invalid_request", message: expect.stringMatching(/provide userId/) } });
});

it("clockify_plan_change returns a callable search for a goal longer than a search query", async () => {
    const app = await session(wire(async () => Response.json([])));
    const goal = `Delete the Acme website project, ${"then keep every task and member exactly as it is now; ".repeat(10)}`;
    const { next } = await app.call("clockify_plan_change", { goal });
    const [action] = next as Array<{ tool: string; args: Record<string, unknown> }>;
    expect(action!.tool).toBe("clockify_tools_search");
    expect(await app.call(action!.tool, action!.args)).toMatchObject({ ok: true });
});
