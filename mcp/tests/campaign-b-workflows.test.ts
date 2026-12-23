import { randomBytes } from "node:crypto";

import { afterEach, expect, it, vi } from "vitest";

import type { Context } from "../src/client.js";

import { connectServer, envelope } from "./harness.js";
import { entryRecord } from "./records.js";

const id = () => randomBytes(12).toString("hex");
const workspaceId = id();
const userId = id();
const day = "2026-01-05";
const start = day + "T00:00:00.000Z";
const end = "2026-01-06T00:00:00.000Z";
let close = async () => {};
afterEach(async () => { await close(); vi.useRealTimers(); });

async function session(services: object, currentUserId = async () => userId) {
    const app = await connectServer({ workspaceId, currentUserId, calendar: async () => ({ timeZone: "UTC", weekStart: "MONDAY" }), client: services as Context["client"] });
    close = app.close;
    return async (name: string, args: Record<string, unknown> = {}) =>
        envelope(await app.client.callTool({ name, arguments: args }));
}

function page<T>(data: T[], last: boolean) {
    return Object.assign(Promise.resolve(data), { withRawResponse: async () => ({
        data, rawResponse: { headers: new Headers({ "Last-Page": String(last) }) },
    }) });
}

it("MCP-23 distinguishes hidden issues from a clean day", async () => {
    const entry = { id: id(), projectId: id(), description: "work", timeInterval: { start, end } };
    const call = await session({ timeEntries: { listForUser: () => page([entry], true) } });
    for (const [description, maxRows, total, returned] of [["work", 0, 0, 0], ["", 0, 1, 0], ["", 1, 1, 1]] as const) {
        entry.description = description;
        const receipt = await call("clockify_review_day", { date: day, max_rows: maxRows });
        expect(receipt).toMatchObject({ meta: { review: { totalIssues: total, returnedIssues: returned, rowLimit: maxRows } } });
        if (returned < total) expect(receipt.next).toMatchObject([{ tool: "clockify_review_day", args: { start, end, max_rows: 1 } }]);
        expect((receipt.meta as { review: { scan: string; limited?: true } }).review).toMatchObject({ scan: "complete" });
        expect((receipt.meta as { review: { limited?: true } }).review.limited).toBe(returned < total ? true : undefined);
    }
});

it("BFIX2 B-03 and BFIX3b B2R-08 the offered review continuation reads every issue once and then stops, entries at one instant and pages that end inside one entry's issues included", async () => {
    const at = (second: number) => `${day}T12:00:0${second}Z`;
    const entry = (start: string, description = "work") => ({ id: id(), description, timeInterval: { start, end: `${day}T13:00:00Z` } });
    const cases = [
        { entries: [entry(at(0)), entry(at(1))], maxRows: 1 },
        { entries: Array.from({ length: 101 }, () => entry(at(0))), maxRows: 100 },
        { entries: [...Array.from({ length: 230 }, () => entry(at(0))), entry(at(1)), entry(at(1), "")], maxRows: 15 },
        { entries: [entry(at(0), ""), entry(at(1), "")], maxRows: 1 },
        { entries: Array.from({ length: 150 }, () => entry(at(0), "")), maxRows: 15 },
        { entries: [entry(at(0), "")], maxRows: 0 },
    ];
    for (const { entries, maxRows } of cases) {
        await close();
        const call = await session({ timeEntries: { listForUser: () => page(entries, true) } });
        const seeded = entries.flatMap((item) => [...(item.description ? [] : ["missing_description"]), "missing_project"].map((code) => `${item.id} ${code}`));
        const seen: string[] = [];
        let receipt = await call("clockify_review_day", { date: day, max_rows: maxRows });
        for (let follow = 0; ; follow += 1) {
            const { issues } = receipt.data as { issues: Array<{ code: string; entry_id: string }> };
            if (follow > 0) expect(issues.length).toBeLessThanOrEqual(100);
            seen.push(...issues.map((issue) => `${issue.entry_id} ${issue.code}`));
            const next = (receipt.next as Array<{ tool: string; args: Record<string, unknown> }>).find((action) => action.tool === "clockify_review_day");
            if (!next) break;
            expect(follow, "follow-ups").toBeLessThan(5);
            expect(next.args.max_rows).toBeLessThanOrEqual(100);
            receipt = await call(next.tool, next.args);
        }
        expect(seen).toHaveLength(new Set(seen).size);
        expect([...seen].sort()).toEqual([...seeded].sort());
    }
});

it("MCP-30 distinguishes a terminal page at the review cap from a partial scan", async () => {
    let exhausted = false;
    // Full pages: a short page before the last one is a partial scan. Rows outside the window do not count.
    const outside = { description: "work", projectId: userId, timeInterval: { start: "2020-01-01T00:00:00Z", end: "2020-01-01T01:00:00Z" } };
    const filler = Array.from({ length: 199 }, (_, i) => ({ ...outside, id: `outside-${i}` }));
    const listForUser = vi.fn(({ page: n }: { page: number }) => page([{
        id: String(n), description: "work", projectId: userId, timeInterval: { start, end },
    }, ...filler], exhausted && n === 1000));
    const call = await session({ timeEntries: { listForUser } });
    for (exhausted of [false, true]) {
        expect(await call("clockify_review_week", { week_start: day })).toMatchObject({
            meta: { count: 1000, review: { scan: exhausted ? "complete" : "page_limit" } },
        });
    }
    expect(listForUser).toHaveBeenCalledTimes(2000);
});

it("says that a review can miss entries after a short page that is not the last", async () => {
    const listForUser = vi.fn(({ page: n }: { page: number }) => page([{
        id: String(n), description: "work", projectId: userId, timeInterval: { start, end },
    }], n === 2));
    const call = await session({ timeEntries: { listForUser } });
    expect(await call("clockify_review_day", { date: day })).toMatchObject({
        meta: { count: 2, review: { scan: "partial_page" } }, warnings: [{ code: "partial_scan" }],
    });
});

it("does not pick an entry to fix after a short page that is not the last, although one entry matches", async () => {
    const listForUser = vi.fn(({ page: n }: { page: number }) => page([{
        id: String(n), description: n === 1 ? "work" : "other", projectId: userId, timeInterval: { start, end },
    }], n === 2));
    const call = await session({ timeEntries: { listForUser } });
    const receipt = await call("clockify_fix_entry", { exact_description: "work", billable: true });
    expect(receipt.ok).toBe(false);
    expect(JSON.stringify(receipt)).toContain("The time entry list is incomplete");
});

it("MCP-44 identifies the effective account-wall-clock bounds and how they were chosen", async () => {
    vi.setSystemTime(Date.parse(start));
    const listForUser = vi.fn().mockResolvedValue([]);
    const call = await session({ timeEntries: { listForUser } });
    for (const [args, source] of [[{}, "utc_default"], [{ date: day }, "date"], [{ date: "today" }, "date"], [{ start, end }, "range"]] as const) {
        expect(await call("clockify_review_day", args)).toMatchObject({ meta: { review: { start, end, source } } });
        expect(listForUser).toHaveBeenLastCalledWith(expect.objectContaining({ start: "2026-01-04T10:00:00.000Z", end: "2026-01-06T14:00:00.000Z" }));
    }
    expect(await call("clockify_review_week", { week_start: day })).toMatchObject({ meta: { review: { source: "week_start" } } });
});

it.each(["remove a tag from an entry", "remove a tag from a demo entry", "list unpaid invoices", "list unpaid invoices this week", "show scheduled assignments", "who can approve timesheets"])(
    "MCP-27 grounds plans for %s in the requested domain or discovery", async (goal) => {
        const call = await session({});
        const result = await call("clockify_plan_change", { goal });
        expect(result.data).toMatchObject({ plan: [{ tool: "clockify_tools_search", mutates: false }] });
        expect(result.next).toMatchObject([{ tool: "clockify_tools_search", args: { query: goal } }]);
    },
);

it("MCP-27 keeps cleanup available for an explicit demo prefix", async () => {
    const call = await session({});
    const result = await call("clockify_plan_change", { goal: "clean up DEMO-sample" });
    expect(result.data).toMatchObject({ plan: [{ mutates: false }, { tool: "clockify_demo_cleanup", requiresConfirmation: true }] });
});

it("MCP-33 always creates supplied names without looking them up", async () => {
    const list = vi.fn().mockResolvedValue([{ id: id(), name: "Design" }, { id: id(), name: "Design" }]);
    const create = vi.fn(async () => ({ id: id(), name: "Design" }));
    const resource = { list, create };
    const call = await session({ clients: resource, projects: resource, tasks: resource, tags: resource });
    expect(await call("clockify_create_work_package", {
        client: "Design", project: "Design", task: "Design", tag: "Design", upsert: false,
    })).toMatchObject({ ok: true });
    expect(list).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledTimes(4);
});

it("MCP-36 rejects a missing project before resolving or creating a client", async () => {
    const list = vi.fn().mockResolvedValue([]);
    const create = vi.fn().mockResolvedValue({ id: id(), name: "Buyer" });
    const call = await session({ clients: { list, create } });
    expect(await call("clockify_create_work_package", { client: "Buyer" })).toMatchObject({
        ok: false, error: { code: "invalid_request" },
    });
    expect(list).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
});

it.each(["backdated", "before running", "future", "default"] as const)(
    "MCP-41 uses one timer read and the correct %s switch boundary", async (mode) => {
        const now = "2026-01-05T14:00:00.000Z";
        vi.setSystemTime(new Date(now));
        const running = { id: id(), userId, timeInterval: { start: day + "T12:00:00Z", end: null } };
        const listForUser = vi.fn().mockResolvedValue([running]);
        const updateForUser = vi.fn().mockResolvedValue(running);
        const create = vi.fn().mockResolvedValue({ id: id() });
        const call = await session({ timeEntries: { listForUser, updateForUser, create } });
        const requested = { backdated: day + "T13:00:00Z", "before running": start, future: end, default: undefined }[mode];
        const result = await call("clockify_switch_work", requested ? { start: requested } : {});
        expect(listForUser).toHaveBeenCalledTimes(1);
        if (mode === "before running") {
            expect(result).toMatchObject({ ok: false, error: { code: "invalid_request" } });
            expect(updateForUser).not.toHaveBeenCalled();
            expect(create).not.toHaveBeenCalled();
        } else {
            expect(result).toMatchObject({ ok: true });
            expect(updateForUser).toHaveBeenCalledWith(expect.objectContaining({ end: mode === "backdated" ? requested : now }));
            expect(create).toHaveBeenCalledWith(expect.objectContaining({ start: requested ?? now }));
        }
    },
);

it("MCP-41 preserves stop_failed recovery for a switch to now after a timer read failure", async () => {
    const listForUser = vi.fn().mockRejectedValue(new Error("timer read failed"));
    const create = vi.fn().mockResolvedValue({ id: id() });
    const call = await session({ timeEntries: { listForUser, create } });
    expect(await call("clockify_switch_work", {})).toMatchObject({ ok: true, warnings: [{ code: "stop_failed" }] });
    expect(create).toHaveBeenCalledTimes(1);
});

it("MCP-42 rejects replacement-only corrections before even reading self", async () => {
    const listForUser = vi.fn().mockResolvedValue([{ id: id(), description: "work", timeInterval: { start, end } }]);
    const update = vi.fn();
    const self = vi.fn().mockResolvedValue(userId);
    const call = await session({ timeEntries: { listForUser, update } }, self);
    for (const args of [{ new_description: "edit" }, { description: "edit" }, { exact_description: " ", description: "edit" }]) {
        expect(await call("clockify_fix_entry", args)).toMatchObject({
            ok: false, error: { code: "invalid_request", message: expect.stringMatching(/entry_id.*exact_description.*description_contains.*start_after.*start_before/) },
        });
    }
    expect(self).not.toHaveBeenCalled();
    expect(listForUser).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
});

it("R-3 includes this second at UTC+14 but excludes a far-future match", async () => {
    vi.setSystemTime(new Date("2026-01-05T10:00:00.999Z"));
    const current = entryRecord({ id: id(), description: "work", timeInterval: { start, end } });
    const future = { ...current, id: id() };
    const listForUser = vi.fn(({ end: before }: { end?: string }) => {
        const limit = before ? Math.floor(Date.parse(before) / 1000) : Infinity;
        return [current, future].filter((_, index) => Date.parse(index === 0 ? end : "2026-01-08") / 1000 < limit);
    });
    const update = vi.fn().mockResolvedValue(current);
    const call = await session({ timeEntries: { listForUser, update } });
    expect(await call("clockify_fix_entry", { exact_description: "work", billable: true })).toMatchObject({ ok: true });
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ timeEntryId: current.id }));
    await call("clockify_fix_entry", { start_before: start });
    expect(listForUser).toHaveBeenLastCalledWith(expect.objectContaining({ end: "2026-01-05T14:00:00.000Z" }));
});
