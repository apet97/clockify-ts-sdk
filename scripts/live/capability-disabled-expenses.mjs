// The disabled workspace refuses even the owner's category creation. Seed
// separate active, archived and transaction fixtures before turning it off.
// Never infer a result for a dependent operation from a failed setup request.
import { isDeepStrictEqual } from "node:util";

import { parseId, parseReceiptFileId } from "@apet97/clockify115-sdk/domain";
import { operations } from "@apet97/clockify115-sdk/operations";

import { verifiedActors } from "./capability-domains.mjs";
import { checkedHookInventory } from "./elevation-hook-inventory.mjs";
import { dottedReceiptId, receiptBytes } from "./elevation-receipt-bytes.mjs";
import { compare } from "./elevation-receipt.mjs";
import { roleNames } from "./elevation.mjs";

const id = (value) => typeof value === "string" && /^[a-f0-9]{24}$/.test(value);
const label = (role) => role.replace("_", "-");
const ok = (row) => row.status >= 200 && row.status < 300;
const getWorkspace = operations().get("workspaces.get").operationId;

// Match exactly one serialized request, in addition to the sweep's workspace,
// credential and fixed-file controls. No retries, alternate IDs or extra fields.
async function dispatch(ctx, role, action, args, marker) {
    const op = operations().get(action);
    const body = { ...args };
    const route = op.path.replace(/\{(\w+)\}/g, (_, key) => {
        if (key === "workspaceId") return ctx.workspaceId;
        const value = body[key];
        delete body[key];
        if (!id(value) && !(key === "fileId" && dottedReceiptId(value))) throw new Error("invalid_expense_target");
        return value;
    });
    const expected = new URL(op.server + route);
    if (op.method === "GET") {
        for (const [key, value] of Object.entries(body)) expected.searchParams.set(key, String(value));
        expected.searchParams.sort();
    }
    if (body.file) body.file = "zz-sdk-test.png";
    if (body.changeFields) body.changeFields = "NOTES";
    const payload = op.method === "GET" || op.method === "DELETE" ? undefined : body;
    let pending = true;
    ctx.setGuard((wire) => {
        wire.url.searchParams.sort();
        if (!pending || wire.role !== role || wire.op.name !== action || wire.url.href !== expected.href ||
            !isDeepStrictEqual(wire.dataSent, payload)) throw new Error("unverified_expense_request");
        pending = false;
    });
    const [resource, method] = action.split(".");
    const request = () => {
        // Dotted file keys are restricted to receipt calls in the shared transport.
        if (action === "expenses.downloadReceipt") ctx.mark("receipt-attempt", { entity: marker });
        return ctx.clients[role].workspace(ctx.workspaceId)[resource][method](args);
    };
    const before = ctx.calls();
    try {
        let data;
        if (typeof marker === "string") {
            ctx.mark(marker);
            data = await request();
        } else {
            data = await ctx.probe(role, action, marker, request);
        }
        if (pending || ctx.calls() !== before + 1 || ctx.last().operationId !== op.operationId ||
            ctx.last().role !== role) throw new Error("unconfirmed_expense_dispatch");
        return data;
    } finally {
        ctx.setGuard(undefined);
    }
}

function categoryIdentity(record, target, workspaceId) {
    if (record?.workspaceId !== workspaceId || record.id !== target.id || record.name !== target.name ||
        record.archived !== target.archived || record.hasUnitPrice === true) throw new Error("unconfirmed_expense_category");
}

function expenseIdentity(record, target, workspaceId) {
    const { form, fileId } = target;
    if (record?.workspaceId !== workspaceId || record.id !== target.id || record.userId !== form.userId ||
        record.categoryId !== form.categoryId || record.notes !== form.notes || record.locked !== false ||
        record.billable !== false || record.projectId || record.taskId || record.invoiced || record.approvalRequestId ||
        (record.quantity !== undefined && record.quantity !== 1) || (record.fileId || undefined) !== fileId ||
        Date.parse(record.date) !== Date.parse(form.date)) throw new Error("unconfirmed_expense");
}

export async function probeDisabledExpenses(ctx, change) {
    const { workspaceId, workspace, prefix, last } = ctx;
    const actors = verifiedActors(ctx);
    const settings = ctx.observations().settings[last().settings];
    if (typeof change !== "function" || workspace.featureSubscriptionType !== "TRIAL" ||
        workspace.workspaceSettings?.expensesEnabled !== true || settings?.expensesEnabled !== true ||
        settings.lockTimeEntries || settings.automaticLock) throw new Error("expected_enabled_expense_profile");
    const categories = new Map(), expenses = new Map(), issued = new Set([workspaceId, ...actors.values()]);
    const owner = (action, args, marker) => dispatch(ctx, "owner", action, args, marker);
    const probes = [];
    let disabledProfile, enabled = true;

    async function transition(value) {
        const before = ctx.calls();
        await change("expensesEnabled", value);
        const row = last();
        if (ctx.calls() <= before || row.role !== "owner" || row.operationId !== getWorkspace ||
            row.plan !== "TRIAL" || row.status !== 200 || !isDeepStrictEqual(ctx.observations().settings[row.settings],
                { ...settings, expensesEnabled: value })) throw new Error("unconfirmed_expense_settings");
        enabled = value;
        if (!value) disabledProfile = row.settings;
    }

    async function probe(role, action, entity, args) {
        if (enabled || !disabledProfile) throw new Error("expenses_not_disabled");
        const data = await dispatch(ctx, role, action, args, entity);
        if (last().settings !== disabledProfile) throw new Error("unexpected_expense_profile");
        probes.push(last());
        return data;
    }

    async function noHooks() {
        const hooks = await owner("webhooks.list", {}, "expense-hook-inventory");
        last().response = null;
        if (checkedHookInventory(hooks, workspaceId).length) throw new Error("nonempty_hook_inventory");
    }

    function claim(record) {
        if (last().status !== 201 || !id(record?.id) || issued.has(record.id) ||
            record.workspaceId !== workspaceId) throw new Error("unverified_expense_create");
        issued.add(record.id);
        return record.id;
    }

    // Only receipts from this run can authorize disposal. Listing by prefix
    // confirms those receipts and never adopts a result as a new target.
    async function checkCategories() {
        for (const archived of [false, true]) {
            const list = await owner("expenseCategories.list", { name: prefix, archived, "page-size": 200 }, "expense-category-check");
            last().response = null;
            const rows = list?.categories;
            if (!Array.isArray(rows) || list.count !== rows.length || rows.length >= 200 || last().lastPage === false) {
                throw new Error("incomplete_expense_categories");
            }
            const expected = [...categories.values()].filter((c) => !c.deleted && c.archived === archived);
            const ours = rows.filter((c) => c.archived === archived && (categories.has(c.id) || c.name?.startsWith(prefix)));
            if (ours.length !== expected.length) throw new Error("unexpected_expense_categories");
            for (const target of expected) categoryIdentity(ours.find((c) => c.id === target.id), target, workspaceId);
            last().response = { categories: ctx.project(ours), count: ours.length };
        }
    }

    // Hydrated lists expose a nested category. Only retain synthetic IDs.
    // A partial list cannot prove absence or that a category is unused.
    async function checkExpenses() {
        for (const userId of actors.values()) {
            const data = await owner("expenses.list", { "user-id": userId, "page-size": 200 }, "expense-inventory");
            last().response = null;
            const rows = data?.expenses?.expenses;
            if (!Array.isArray(rows) || data.expenses.count !== rows.length || rows.length >= 200 || last().lastPage === false) {
                throw new Error("incomplete_expense_inventory");
            }
            const expected = [...expenses.values()].filter((e) => !e.deleted && e.form.userId === userId);
            const ours = rows.filter((e) => expenses.has(e.id) || categories.has(e.category?.id ?? e.categoryId) ||
                e.notes?.startsWith(prefix));
            if (ours.length !== expected.length || expected.some((e) => !ours.some((r) => r.id === e.id &&
                r.workspaceId === workspaceId && r.userId === userId &&
                (r.category?.id ?? r.categoryId) === e.form.categoryId))) throw new Error("unexpected_expense_inventory");
            last().response = { expenses: ctx.project(ours.map(({ id }) => ({ id }))) };
        }
    }

    async function archive(target, role) {
        const args = { categoryId: target.id, archived: true };
        const data = role ? await probe(role, "expenseCategories.archive", { archived: false }, args)
            : await owner("expenseCategories.archive", args, "expense-category-archive");
        if (ok(last())) {
            categoryIdentity(data, { ...target, archived: true }, workspaceId);
            target.archived = true;
        }
    }

    async function category(suffix, archived = false) {
        const name = prefix + suffix;
        const record = await owner("expenseCategories.create", { name }, "expense-category-seed");
        const target = { id: claim(record), name, archived: false };
        categoryIdentity(record, target, workspaceId);
        categories.set(target.id, target);
        if (archived) await archive(target);
        return target;
    }

    function remember(record, form, receipt = false) {
        const target = { id: claim(record), form };
        if (receipt) {
            if ((!id(record.fileId) && !dottedReceiptId(record.fileId)) || issued.has(record.fileId)) {
                throw new Error("invalid_expense_receipt");
            }
            issued.add(record.fileId);
            target.fileId = record.fileId;
        }
        expenseIdentity(record, target, workspaceId);
        expenses.set(target.id, target);
        return target;
    }

    async function confirm(target) {
        const current = await owner("expenses.get", { expenseId: target.id }, "expense-confirm");
        expenseIdentity(current, target, workspaceId);
    }

    async function seed() {
        const rows = [];
        const categoryId = (await category("expenses")).id;
        const date = new Date(Date.now() - 600000).toISOString().slice(0, 19) + "Z";
        for (const role of roleNames) {
            const active = await category(label(role));
            const archived = await category(label(role) + "-delete", true);
            const items = [];
            for (const subject of ["self", "other"]) {
                const userId = actors.get(subject === "self" ? role : role === "owner" ? "member" : "owner");
                const notes = prefix + label(role) + "-" + subject;
                const form = { amount: 1, billable: false, categoryId, userId, notes, date };
                const item = remember(await owner("expenses.create", form, "expense-seed"), form);
                await confirm(item);
                items.push({ subject, item });
            }
            rows.push({ role, active, archived, items });
        }
        const form = { amount: 1, billable: false, userId: actors.get("owner"), notes: prefix + "owner-self",
            date, categoryId: (await category("receipt")).id };
        const file = new File([receiptBytes], "zz-sdk-test.png", { type: "image/png" });
        const receipt = remember(await owner("expenses.create", { ...form, file }, "receipt-create"), form, true);
        await confirm(receipt);
        await checkCategories();
        await checkExpenses();
        return { rows, receipt };
    }

    async function measure({ role, active, archived, items }, receipt) {
        const name = active.name + "-edit";
        const updated = await probe(role, "expenseCategories.update", { archived: false }, { categoryId: active.id, name });
        if (ok(last())) {
            categoryIdentity(updated, { ...active, name }, workspaceId);
            active.name = name;
        }
        await archive(active, role);
        await probe(role, "expenseCategories.delete", { archived: true }, { categoryId: archived.id });
        archived.deleted = ok(last());
        for (const { subject, item } of items) {
            const context = { subject, billable: false, project: false };
            const entity = { ...context, locked: false };
            // Distinguish the create control even if it unexpectedly succeeds.
            const date = new Date(Date.parse(item.form.date) + 60000).toISOString().slice(0, 19) + "Z";
            const form = { ...item.form, date };
            const created = await probe(role, "expenses.create", context, form);
            if (ok(last())) remember(created, form);
            const ref = { expenseId: item.id };
            const result = await probe(role, "expenses.get", entity, ref);
            if (ok(last())) expenseIdentity(result, item, workspaceId);
            const notes = item.form.notes + "-edit";
            const data = await probe(role, "expenses.update", entity, { ...item.form, ...ref, notes, changeFields: ["NOTES"] });
            if (ok(last())) {
                expenseIdentity(data, { ...item, form: { ...item.form, notes } }, workspaceId);
                item.form.notes = notes;
            }
            await probe(role, "expenses.delete", entity, ref);
            item.deleted = ok(last());
        }
        const entity = { subject: role === "owner" ? "self" : "other", billable: false, project: false, receipt: true };
        const fileId = id(receipt.fileId) ? parseId("file", receipt.fileId) : parseReceiptFileId(receipt.fileId);
        const response = await probe(role, "expenses.downloadReceipt", entity, { expenseId: parseId("expense", receipt.id), fileId });
        const row = last();
        if (row.status === 403) row.observed = "receipt-refused";
        else if (ok(row)) {
            if (row.status !== 200) throw new Error("unconfirmed_receipt_bytes");
            row.observed = await compare(response);
            if (!["exact-test-png", "recompressed-test-png"].includes(row.observed)) throw new Error("unconfirmed_receipt_bytes");
        }
        row.case = "probe";
    }

    async function cleanup() {
        await noHooks();
        await checkCategories();
        await checkExpenses();
        for (const item of expenses.values()) {
            if (item.deleted) continue;
            await confirm(item);
            await owner("expenses.delete", { expenseId: item.id }, "expense-cleanup");
            item.deleted = true;
        }
        await checkExpenses();
        for (const target of categories.values()) {
            if (target.deleted) continue;
            if (!target.archived) await archive(target);
            await owner("expenseCategories.delete", { categoryId: target.id }, "expense-category-cleanup");
            target.deleted = true;
        }
        await checkCategories();
    }

    await noHooks();
    await checkCategories();
    await checkExpenses();
    try {
        const { rows, receipt } = await seed();
        try {
            enabled = false;
            await transition(false);
            await noHooks();
            for (const row of rows) await measure(row, receipt);
        } finally {
            await transition(true);
        }
    } finally {
        if (enabled && categories.size) await cleanup();
    }
    return { probes: probes.length, supported: probes.filter(ok).length, restricted: probes.filter((row) => row.status === 403).length };
}
