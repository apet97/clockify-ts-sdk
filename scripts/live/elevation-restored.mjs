// Owner-only inventory after the workspace campaign. No cleanup or other write
// is performed here. Each fixture run already checks its own mutations.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { confirmSettings, failRun, runElevation } from "./elevation.mjs";
import { checkedHookInventory } from "./elevation-hook-inventory.mjs";

const baseline = new URL("../../spec/evidence/cassettes/elevation/capabilities-creation-start-20261213062807598.json", import.meta.url);
const before = JSON.parse(readFileSync(baseline, "utf8")).rows[0].response;
const prefix = "zz-sdk-test-";
const page = { page: 1, "page-size": 200 };
const named = { ...page, name: prefix };
const reads = [
    ...["projects.list", "clients.list", "tags.list", "expenseCategories.list"].flatMap((operation) =>
        [false, true].map((archived) => [operation, { ...named, archived }])),
    ["customFields.listForWorkspace", named], ["customFields.listForWorkspace", { ...named, status: "INACTIVE" }],
    ["userGroups.list", named], ["timeOffPolicies.list", { ...named, status: "ALL" }],
    ["holidays.list", page], ["sharedReports.list", { page: 1, pageSize: 50 }],
    ["timeEntries.listInProgress", page], ["webhooks.list", {}],
];

export function checkRestoration({ role, op, dataSent }) {
    if (role !== "owner" || op.method !== "GET" || op.effect !== "read" || dataSent !== undefined ||
        (op.name !== "workspaces.get" && !reads.some(([name]) => op.name === name))) {
        throw new Error("unexpected_inventory_request");
    }
}

export function verifyWorkspace(ctx, current) {
    const workspace = ctx.project(current);
    confirmSettings({ workspace: before }, workspace);
    const currencies = (ws) => ws.currencies.map((item) => item.code).sort();
    if (current.id !== ctx.workspaceId || !isDeepStrictEqual(currencies(workspace), currencies(before))) {
        throw new Error("workspace_not_restored");
    }
}

export function checkInventory(name, response, row, scope) {
    const hook = name === "webhooks.list";
    const field = name === "expenseCategories.list" ? "categories" : name === "sharedReports.list" ? "reports" : undefined;
    const items = hook ? checkedHookInventory(response, scope) : field ? response?.[field] : response;
    if (!Array.isArray(items) || row.status !== 200 || row.lastPage === false ||
        (field ? response.count !== items.length : items.length >= page["page-size"]) ||
        items.some((item) => !item || (item.workspaceId != null && item.workspaceId !== scope))) {
        throw new Error("incomplete_inventory");
    }
    const timers = name === "timeEntries.listInProgress";
    const value = (item) => timers ? item.description : item.name;
    if ((!hook && !timers && items.some((item) => typeof value(item) !== "string")) ||
        (hook ? items.length : items.some((item) => value(item)?.startsWith(prefix)))) {
        throw new Error("inventory_needs_review");
    }
    row.observed = "no-prefix-matches";
    if (hook) row.observed = "no-active-listeners";
}

export async function inventory(ctx) {
    const { clients, workspaceId, mark, last } = ctx;
    verifyWorkspace(ctx, ctx.workspace);
    const owner = clients.owner.workspace(workspaceId);
    for (const [name, query] of reads) {
        mark("restored-inventory");
        const [resource, method] = name.split(".");
        const response = await owner[resource][method](query);
        const row = last();
        // Retain no private record values, including on an unexpected result.
        row.response = null;
        checkInventory(name, response, row, workspaceId);
    }
    mark("restored-settings");
    verifyWorkspace(ctx, await clients.owner.workspaces.get({ workspaceId }));
    last().observed = "settings-and-currencies-match";
    return { collections: new Set(reads.map(([name]) => name)).size, checks: reads.length, settings: "matched" };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    await runElevation("capabilities-validation", "restored", async (ctx) => {
        console.info("Restoration verified", await inventory(ctx));
    }, { beforeRequest: checkRestoration }).catch(failRun);
}
