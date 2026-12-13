// Read additional collections after cleanup. No invoice data, expenses, user
// details or entry bodies are saved.
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { operations } from "@apet97/clockify115-sdk/operations";

import { verifyWorkspace } from "./elevation-restored.mjs";
import { failRun, runElevation } from "./elevation.mjs";

const prefix = "zz-sdk-test-";
const page = { page: 1, "page-size": 200 };
const drafts = { start: "2099-06-12T00:00:00Z", end: "2099-06-21T00:00:00Z" };
const id = (value) => typeof value === "string" && /^[a-f0-9]{24}$/.test(value);
const workspace = "workspaces.get";

export function recordInventory(items, row, scope, { count, field, empty } = {}) {
    if (!Array.isArray(items) || row.status !== 200 || row.lastPage === false ||
        (count !== undefined ? count !== items.length : items.length >= page["page-size"]) ||
        items.some((item) => !id(item?.id) || item.id === scope || (item.workspaceId != null && item.workspaceId !== scope)) ||
        new Set(items.map((item) => item.id)).size !== items.length) {
        throw new Error("incomplete_record_inventory");
    }
    if ((empty && items.length) || (field && items.some((item) => item[field] != null &&
        (typeof item[field] !== "string" || item[field].startsWith(prefix))))) throw new Error("record_inventory_needs_review");
}

export function createRecordInventory() {
    let pending = { name: workspace }, scope;
    function beforeRequest({ role, op, url, dataSent }) {
        const target = pending;
        pending = undefined;
        if (!target || role !== "owner" || op.effect !== "read" || op.method !== "GET" || dataSent !== undefined ||
            !isDeepStrictEqual(op, operations().get(target.name))) throw new Error("unexpected_inventory_read");
        if (!scope) scope = url.pathname.split("/").at(-1);
        if (!id(scope)) throw new Error("invalid_inventory_scope");
        const path = op.path.replace("{workspaceId}", scope).replace("{userId}", target.userId);
        const expected = new URL(op.server + path);
        for (const [key, value] of Object.entries(target.query ?? {})) expected.searchParams.set(key, String(value));
        expected.searchParams.sort();
        url.searchParams.sort();
        if (url.href !== expected.href) throw new Error("unexpected_inventory_target");
    }
    async function execute(ctx) {
        if (pending || !id(scope) || scope !== ctx.workspaceId || ctx.calls() !== 1) throw new Error("invalid_inventory_scope");
        verifyWorkspace(ctx, ctx.workspace);
        const api = ctx.clients.owner.workspace(scope);
        async function read(name, { userId, query } = {}) {
            const start = ctx.calls();
            ctx.mark("restored-records");
            pending = { name, query, userId };
            const [service, method] = name.split(".");
            try {
                const data = await api[service][method]({ ...query, ...(userId && { userId }) });
                if (pending || ctx.calls() !== start + 1 || ctx.last().status !== 200) throw new Error("unconfirmed_inventory_read");
                return data;
            } finally {
                pending = undefined;
                if (ctx.calls() > start) ctx.last().response = null;
            }
        }
        const users = await read("users.list", { query: { ...page, status: "ALL" } });
        recordInventory(users, ctx.last(), scope);
        if (!users.length) throw new Error("empty_inventory_roster");
        ctx.last().observed = "workspace-roster-verified";
        for (const { id: userId } of users) {
            const entries = await read("timeEntries.listForUser", { userId, query: { ...page, description: prefix } });
            recordInventory(entries, ctx.last(), scope, { empty: true });
            ctx.last().observed = "no-prefix-matches";
        }
        const templates = await read("templateDeprecated.getTemplates", { query: { name: prefix, "page-size": 200 } });
        recordInventory(templates, ctx.last(), scope, { empty: true });
        ctx.last().observed = "no-prefix-matches";
        const assignments = await read("scheduling.list", { query: drafts });
        recordInventory(assignments, ctx.last(), scope, { empty: true });
        ctx.last().observed = "no-assignment-drafts";
        const costs = (await read("expenses.list", { query: page }))?.expenses;
        recordInventory(costs?.expenses, ctx.last(), scope, { count: costs?.count, field: "notes" });
        ctx.last().observed = "no-prefix-matches";
        const bills = await read("invoices.list", { query: page });
        recordInventory(bills?.invoices, ctx.last(), scope, { count: bills?.total, field: "number" });
        ctx.last().observed = "no-prefix-matches";
        verifyWorkspace(ctx, await read(workspace));
        ctx.last().observed = "settings-and-currencies-match";
        return { userScans: users.length, checks: ctx.calls(), matches: 0 };
    }
    return { beforeRequest, execute };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const { beforeRequest, execute } = createRecordInventory();
    await runElevation("capabilities-validation", "restored-records", async (ctx) => {
        console.info("Restored record checks", await execute(ctx));
    }, { beforeRequest }).catch(failRun);
}
