import { setTimeout as wait } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { invoiceItemToWire } from "@apet97/clockify115-sdk/money";
import { operations } from "@apet97/clockify115-sdk/operations";
import { looksLikeClockifyId } from "@apet97/clockify115-sdk/resolve";

import { failRun, roleNames, runElevation } from "./elevation.mjs";

const roleCode = { owner: "WORKSPACE_OWN", project_manager: "PROJECT_MANAGER", team_manager: "TEAM_MANAGER" };
const unsent = { invoiceStatus: "UNSENT" };
const validId = (id) => typeof id === "string" && id.length === 24 && looksLikeClockifyId(id);
const dateAt = (offset) => new Date(Date.now() + offset).toISOString().slice(0, 19) + "Z";
const label = (role) => role.replace("_", "-");

function createdId(row, workspaceId) {
    if (!validId(row?.id) || (row.workspaceId !== undefined && row.workspaceId !== workspaceId)) {
        throw new Error("unexpected_fixture");
    }
    return row.id;
}

// Multiple users can hold one role. Confirm each key against a one-minute,
// non-billable entry instead of assigning the first roster match.
async function actors({ clients, workspaceId, prefix, mark }, owner) {
    mark("identity-roles");
    const users = await owner.users.list({ "include-roles": true, "page-size": 200 });
    const ids = new Map();
    for (const role of roleNames) {
        mark("identity-entry");
        const entry = await clients[role].workspace(workspaceId).timeEntries.create({
            description: prefix + label(role), start: dateAt(-600000), end: dateAt(-540000), billable: false,
        });
        const timeEntryId = createdId(entry, workspaceId);
        try {
            const user = users.find((u) => u.id === entry.userId);
            if (!validId(entry.userId) || entry.billable !== false || [...ids.values()].includes(entry.userId) ||
                !Array.isArray(user?.roles) || (role === "member" ? user.roles.length !== 0 :
                    !user.roles.some((record) => record.role === roleCode[role]))) throw new Error("incorrect_role_assignment");
            ids.set(role, user.id);
        } finally {
            mark("cleanup-identity");
            await owner.timeEntries.delete({ timeEntryId });
        }
    }
    return ids;
}

function measure(ctx, role, verify, counts) {
    const { clients, workspaceId, workspace, mark, last, calls } = ctx;
    const ws = clients[role].workspace(workspaceId);
    return async (name, entity, request) => {
        const [resource, method] = name.split(".");
        const before = calls();
        const expected = verify && ws.can(name, {
            role, plan: workspace.featureSubscriptionType, settings: workspace.workspaceSettings, entity,
        });
        mark("probe", { entity });
        let data;
        try {
            data = await ws[resource][method](request);
        } catch (error) {
            if (![400, 403, 404, 409, 422].includes(error?.statusCode)) throw error;
        }
        const row = last();
        if (calls() !== before + 1 || row.role !== role || row.operationId !== operations().get(name)?.operationId) {
            throw new Error("operation_mismatch");
        }
        const ok = row.status >= 200 && row.status < 300;
        const status = ok ? "supported" : row.status === 403 ? "restricted" : "unknown";
        counts[status]++;
        if (verify && status !== expected.status) counts.mismatches++;
        if (status === "unknown") console.info("Unresolved", role, name, row.status);
        return { ok, data };
    };
}

// A refused creation never substitutes for a later read, edit, archive or delete.
// The owner provides a separate fixture for the refused operation's successors.
async function category({ workspaceId, mark }, owner, probe, name, canSeed) {
    const created = await probe("expenseCategories.create", {}, { name });
    if (!created.ok && !canSeed) return false;
    mark("setup-category");
    const target = created.ok ? created.data : await owner.expenseCategories.create({ name });
    const categoryId = createdId(target, workspaceId);
    let archived = target.archived === true;
    let deleted = false;
    try {
        if (target.name !== name || target.archived !== false) throw new Error("unexpected_category");
        await probe("expenseCategories.update", { archived: false }, { categoryId, name: name + "-edit" });
        const result = await probe("expenseCategories.archive", { archived: false }, { categoryId, archived: true });
        mark("setup-archived-category");
        const record = result.ok ? result.data : await owner.expenseCategories.archive({ categoryId, archived: true });
        archived = record?.id === categoryId && record.archived === true;
        if (!archived) throw new Error("category_archive_unconfirmed");
        // An immediate delete returned 400 after a successful archived=true
        // response. Delay the first dispatch, never retry an actor observation.
        await wait(1000);
        deleted = (await probe("expenseCategories.delete", { archived }, { categoryId })).ok;
    } finally {
        if (!deleted) {
            mark("cleanup-category");
            if (!archived) await owner.expenseCategories.archive({ categoryId, archived: true });
            await owner.expenseCategories.delete({ categoryId });
        }
    }
    return true;
}

async function expense({ workspaceId, mark, last }, owner, probe, categoryId, userId, name, subject, canSeed) {
    const notes = name + "-" + subject;
    const form = { amount: 1, billable: false, categoryId, userId, notes, date: dateAt(-600000) };
    const context = { subject, billable: false, project: false };
    const created = await probe("expenses.create", context, form);
    if (!created.ok && !canSeed) return false;
    mark("setup-expense");
    const row = created.ok ? created.data : await owner.expenses.create(form);
    const expenseId = createdId(row, workspaceId);
    let deleted = false;
    try {
        // Confirm the exact fixture is readable before measuring the actor.
        // Never retry the measured GET, even when the actor is the owner.
        let target;
        for (const delay of [0, 500, 1500]) {
            if (delay) await wait(delay);
            try {
                target = await owner.expenses.get({ expenseId });
                break;
            } catch (error) {
                if (![400, 404].includes(error?.statusCode) || last().status !== error.statusCode ||
                    last().code !== 501) throw error;
            }
        }
        if (!target) throw new Error("expense_not_visible");
        if (target.id !== expenseId || target.categoryId !== categoryId || target.userId !== userId ||
            target.billable !== false || target.projectId || target.taskId) throw new Error("unexpected_expense");
        const entity = { ...context, ...(typeof target.locked === "boolean" && { locked: target.locked }) };
        await probe("expenses.get", entity, { expenseId });
        await probe("expenses.update", entity, { ...form, expenseId, notes: notes + "-edit", changeFields: ["NOTES"] });
        deleted = (await probe("expenses.delete", entity, { expenseId })).ok;
    } finally {
        if (!deleted) {
            mark("cleanup-expense");
            await owner.expenses.delete({ expenseId });
        }
    }
    return true;
}

async function draft({ workspaceId, mark, last }, owner, probe, header, description, state) {
    const created = await probe("invoices.create", {}, header);
    if (!created.ok && !state.drafts) return false;
    mark("setup-invoice");
    const invoice = created.ok ? created.data : await owner.invoices.create(header);
    const invoiceId = createdId(invoice, workspaceId);
    const ref = { invoiceId };
    let deleted = false;
    // A draft returned by POST can briefly be absent from GET. Retry only
    // this first owner setup read of that exact ID. A failed confirmation
    // leaves both the unverified draft and its client available for review.
    async function initialRead(target) {
        for (const delay of [0, 500, 1500, 3000]) {
            if (delay) await wait(delay);
            try {
                return await owner.invoices.get(target);
            } catch (error) {
                if (delay === 3000 || ![400, 404].includes(error?.statusCode) || last().code !== 501) {
                    state.unsafe = true;
                    throw error;
                }
            }
        }
    }
    async function confirm(initial = false) {
        mark("confirm-unsent");
        const current = initial ? await initialRead(ref) : await owner.invoices.get(ref);
        if (current.id !== invoiceId || current.number !== header.number || current.clientId !== header.clientId ||
            current.status !== "UNSENT" || (current.paid ?? 0) !== 0 || current.containsImportedTimes || current.containsImportedExpenses) {
            state.unsafe = true;
            throw new Error("unexpected_invoice_state");
        }
        last().observed = "unsent-synthetic-invoice";
        return current;
    }
    try {
        await confirm(true);
        await probe("invoices.get", unsent, ref);
        const payments = await probe("invoicePayments.list", unsent, { ...ref, "page-size": 5 });
        if (payments.ok) {
            const row = last();
            const empty = Array.isArray(payments.data) && payments.data.length === 0;
            row.response = empty ? [] : null;
            if (Array.isArray(payments.data) && payments.data.length) {
                // An actual payment contradicts a new disposable draft. Leave
                // the invoice and its client untouched for manual inspection.
                state.unsafe = true;
                throw new Error("unexpected_invoice_payments");
            }
            // Only the owner's own ordinary draft can qualify a later batch
            // for the independent empty-import and unchanged-status controls.
            if (row.role === "owner") state.paymentsConfirmed = row.status === 200 && empty && row.lastPage === true;
        }
        const emptyDraft = { ...unsent, empty: true };
        const exported = await probe("invoices.export", emptyDraft, { ...ref, userLocale: "en-US" });
        if (exported.ok) {
            if (!(await exported.data.arrayBuffer()).byteLength) throw new Error("empty_invoice_export");
            last().observed = "nonempty-export-discarded";
        }
        const copy = await probe("invoices.duplicate", emptyDraft, ref);
        if (copy.ok) {
            const clone = { invoiceId: createdId(copy.data, workspaceId) };
            if (clone.invoiceId === invoiceId) throw new Error("duplicate_returned_source");
            mark("verify-duplicate");
            const current = await initialRead(clone);
            if (current.id !== clone.invoiceId || current.clientId !== header.clientId || current.status !== "UNSENT" ||
                (current.paid ?? 0) !== 0 || current.containsImportedTimes || current.containsImportedExpenses ||
                current.items?.length) throw new Error("unexpected_duplicate_state");
            mark("cleanup-duplicate");
            await owner.invoices.delete(clone);
        }
        // The draft is empty and created here. Never copy company, address or contact
        // data from workspace defaults into another role's request.
        await probe("invoices.update", unsent, { ...ref, ...header, note: description });
        await confirm();
        const item = { ...ref, ...invoiceItemToWire({
            description, applyTaxes: "NONE", itemType: "Service", quantity: 1, unitPrice: 0,
        }) };
        const added = await probe("invoiceItems.create", unsent, item);
        let accepted = added.ok;
        if (!added.ok && last().role !== "owner" && last().status === 403) {
            mark("setup-invoice-item");
            try {
                await owner.invoiceItems.create(item);
                accepted = true;
            } catch (error) {
                if (![400, 403, 404, 409, 422].includes(error?.statusCode)) throw error;
            }
        }
        let current = await confirm();
        // A successful line POST may be followed by a stale empty draft.
        // Only repeat the owner's exact draft check. The line is never
        // added twice, and we never guess which order to delete.
        for (const delay of [500, 1500]) {
            if (!accepted || !Array.isArray(current.items) || current.items.length) break;
            await wait(delay);
            current = await confirm();
        }
        if (!added.ok && !current.items?.length) {
            // No paid line or guessed order as a fallback. There is no delete observation.
            last().observed = "unsent-no-zero-price-line";
        } else {
            const line = current.items?.find((entry) => entry.description === description);
            if (current.items?.length !== 1 || !Number.isInteger(line?.order) || line.order < 1 ||
                line.order > 2147483647 || line.unitPrice !== 0) throw new Error("unexpected_invoice_line");
            const removed = await probe("invoiceItems.delete", unsent, { ...ref, order: line.order });
            if (!removed.ok) {
                mark("cleanup-invoice-item");
                await owner.invoiceItems.delete({ ...ref, order: line.order });
            }
            const empty = await confirm();
            if (empty.items?.length) throw new Error("invoice_line_remains");
        }
        deleted = (await probe("invoices.delete", unsent, ref)).ok;
    } finally {
        if (!deleted && !state.unsafe) {
            await confirm();
            mark("cleanup-invoice");
            await owner.invoices.delete(ref);
        }
    }
    return true;
}

export async function measureFinance(ctx, verify = false) {
    const { clients, workspaceId, workspace } = ctx;
    const settings = workspace.workspaceSettings;
    if (settings.lockTimeEntries || settings.automaticLock) throw new Error("unexpected_lock");
    const ids = await actors(ctx, clients.owner.workspace(workspaceId));
    return (await measureFinanceForActors(ctx, ids, verify)).counts;
}

// When a feature is switched off, test each role's create independently.
// A failed owner create cannot supply a verified target for dependent probes.
export async function measureFinanceForActors(ctx, ids, verify = false) {
    const { clients, workspaceId, workspace, prefix } = ctx;
    const owner = clients.owner.workspace(workspaceId);
    const counts = { supported: 0, restricted: 0, unknown: 0, mismatches: 0 };
    const probes = new Map(roleNames.map((role) => [role, measure(ctx, role, verify, counts)]));
    if (ctx.explicitManagers) {
        if (ctx.observations().feature !== "capabilities-validation" || !workspace.workspaceSettings.expensesEnabled) {
            throw new Error("unexpected_manager_profile");
        }
        probes.delete("member");
        return { counts, receipts: await measureExpenses(ctx, owner, probes, ids) };
    }
    let categories = false, receipts = false;
    for (const [role, probe] of probes) {
        const ready = await category(ctx, owner, probe, prefix + label(role), categories);
        if (role === "owner") categories = ready;
    }
    if (categories) receipts = await measureExpenses(ctx, owner, probes, ids);
    const { drafts, paymentsConfirmed } = await measureDrafts(ctx, owner, probes);
    console.info("Finance observations", counts);
    if (counts.mismatches) throw new Error("finance_predictions_changed");
    return { counts, receipts, drafts, paymentsConfirmed };
}

async function measureDrafts(ctx, owner, probes) {
    const { workspace, workspaceId, prefix, mark } = ctx;
    const state = { drafts: false, paymentsConfirmed: false, unsafe: false };
    const currency = workspace.hourlyRate?.currency;
    if (!/^[A-Z]{3}$/.test(currency)) throw new Error("workspace_currency_unconfirmed");
    mark("setup-invoice-client");
    const name = prefix + "drafts";
    const clientId = createdId(await owner.clients.create({ name }), workspaceId);
    try {
        for (const [role, probe] of probes) {
            const ready = await draft(ctx, owner, probe, {
                clientId, currency, number: prefix + label(role), issuedDate: dateAt(-600000), dueDate: dateAt(604800000),
            }, prefix + label(role) + "-line", state);
            if (role === "owner") state.drafts = ready;
        }
    } finally {
        if (!state.unsafe) {
            mark("cleanup-invoice-client");
            const closed = await owner.clients.update({ clientId, name, archived: true });
            if (closed?.id !== clientId || closed.workspaceId !== workspaceId ||
                closed.name !== name || closed.archived !== true) throw new Error("invoice_client_not_archived");
            await owner.clients.delete({ clientId });
        }
    }
    return state;
}

// A missing zero-price line prevents a measured DELETE. Repeat just the
// four draft controls on new fixtures under the same workspace settings.
export async function confirmDraftAccess(ctx) {
    if (ctx.observations().feature !== "capabilities" || ctx.workspace.workspaceSettings.invoicingEnabled !== true) {
        throw new Error("unexpected_draft_control");
    }
    const counts = { supported: 0, restricted: 0, unknown: 0, mismatches: 0 };
    const probes = new Map(roleNames.map((role) => [role, measure(ctx, role, false, counts)]));
    const owner = ctx.clients.owner.workspace(ctx.workspaceId);
    await measureDrafts(ctx, owner, probes);
    if (counts.unknown || counts.supported + counts.restricted !== 36) throw new Error("incomplete_draft_comparison");
}

export async function confirmCategoryAccess(ctx) {
    if (ctx.observations().feature !== "capabilities" || !ctx.workspace.workspaceSettings.expensesEnabled) {
        throw new Error("unexpected_category_control");
    }
    const counts = { supported: 0, restricted: 0, unknown: 0, mismatches: 0 };
    const owner = ctx.clients.owner.workspace(ctx.workspaceId);
    for (const role of roleNames) {
        const probe = measure(ctx, role, false, counts);
        if (!await category(ctx, owner, probe, ctx.prefix + label(role), role !== "owner") ||
            counts.unknown) throw new Error("unconfirmed_category_comparison");
    }
    if (counts.supported + counts.restricted !== 16) throw new Error("incomplete_category_comparison");
}

// A fresh, four-role control for inconclusive expense measurements.
export async function confirmExpenseAccess(ctx) {
    if (!ctx.workspace.workspaceSettings.expensesEnabled || ctx.observations().feature !== "capabilities") {
        throw new Error("unexpected_expense_control");
    }
    const counts = { supported: 0, restricted: 0, unknown: 0, mismatches: 0 };
    const probes = new Map(roleNames.map((role) => [role, measure(ctx, role, false, counts)]));
    const owner = ctx.clients.owner.workspace(ctx.workspaceId);
    if (!await measureExpenses(ctx, owner, probes, new Map(Object.entries(ctx.ids))) || counts.unknown ||
        counts.supported + counts.restricted !== 32) throw new Error("unconfirmed_expense_comparison");
}

async function measureExpenses(ctx, owner, probes, ids) {
    const { prefix, mark, workspaceId } = ctx;
    let self = false, other = false;
    mark("setup-expense-category");
    const categoryId = createdId(await owner.expenseCategories.create({ name: prefix + "expenses" }), workspaceId);
    try {
        for (const [role, probe] of probes) {
            const name = prefix + label(role);
            // For a non-owner's self case, the owner must be able to seed
            // another person's record. Its counterpart targets the owner.
            const mine = await expense(ctx, owner, probe, categoryId, ids.get(role), name, "self", other);
            const theirs = await expense(ctx, owner, probe, categoryId,
                ids.get(role === "owner" ? "member" : "owner"), name, "other", self);
            if (role === "owner") {
                self = mine;
                other = theirs;
            }
        }
    } finally {
        mark("cleanup-expense-category");
        await owner.expenseCategories.archive({ categoryId, archived: true });
        await wait(1000);
        await owner.expenseCategories.delete({ categoryId });
    }
    return self;
}

const importAction = "invoiceItems.import";
const statusAction = "invoices.updateStatus";
const fixtureActions = new Set([
    "workspaces.get", "users.list", "timeEntries.create", "timeEntries.delete",
    "clients.create", "clients.get", "clients.update", "clients.delete", "clients.list",
    "projects.create", "projects.get", "projects.update", "projects.delete", "projects.list",
    "invoices.create", "invoices.get", "invoices.delete", "invoices.filter", "invoicePayments.list",
]);

function emptyImport(projectId) {
    return {
        from: "2099-11-03T00:00:00Z", to: "2099-11-04T00:00:00Z",
        projectFilter: { contains: "CONTAINS", ids: [projectId], status: "ACTIVE" },
        importExpenses: false, roundTimeEntryDuration: false, timeEntryGroupType: "GROUPED",
        timeEntryPrimaryGroupBy: "PROJECT", timeEntrySecondaryGroupBy: "TASK",
    };
}

// A single exact dispatch. A retry, extra field, alternate status, query parameter
// or wider import filter cannot reuse it. The ordinary finance run never opts in.
export function createEmptyFinanceProbe(verify = false) {
    let pending;
    function beforeRequest({ role, op, url, dataSent }) {
        const expected = pending;
        pending = undefined;
        if (!expected && fixtureActions.has(op.name) && (role === "owner" || op.name === "timeEntries.create") &&
            !/invoiceStatus|payment|recipient|address|mail|sendTo|billFrom|notify/i.test(JSON.stringify(dataSent ?? {}))) return;
        if (!expected || role !== expected.role || op.name !== expected.action || url.href !== expected.url ||
            !isDeepStrictEqual(dataSent, expected.body)) throw new Error("unverified_empty_invoice_request");
    }
    async function dispatch({ clients, workspaceId }, role, action, invoiceId, projectId) {
        if (pending || !roleNames.includes(role) || ![workspaceId, invoiceId, projectId].every(validId) ||
            invoiceId === projectId || ![importAction, statusAction].includes(action)) throw new Error("invalid_empty_invoice_target");
        const api = clients[role].workspace(workspaceId);
        const base = "https://api.clockify.me/api/v1/workspaces/" + workspaceId + "/invoices/" + invoiceId;
        const importing = action === importAction;
        pending = { role, action, url: base + (importing ? "/items/import" : "/status"),
            body: importing ? emptyImport(projectId) : { invoiceStatus: "UNSENT" } };
        try {
            const result = importing ? await api.invoiceItems.import({ invoiceId, body: emptyImport(projectId) })
                : await api.invoices.updateStatus({ invoiceId, invoiceStatus: "UNSENT" });
            if (pending) throw new Error("missing_empty_invoice_check");
            return result;
        } finally {
            pending = undefined;
        }
    }
    return { beforeRequest, dispatch, execute: (ctx, ids) => emptyFinance(ctx, dispatch, verify, ids) };
}

function checkEmptyDraft(invoice, header, invoiceId, row) {
    if (invoice?.id !== invoiceId || invoice.clientId !== header.clientId || invoice.number !== header.number ||
        invoice.currency !== header.currency || invoice.status !== "UNSENT" ||
        (invoice.paid !== 0 && invoice.paid !== null) || invoice.amount !== 0 ||
        invoice.containsImportedTimes !== false || invoice.containsImportedExpenses !== false ||
        !Array.isArray(invoice.items) || invoice.items.length || invoice.clientAddress ||
        (invoice.balance ?? 0) !== 0 || (invoice.subtotal ?? 0) !== 0) {
        row.observed = "empty-draft-unconfirmed";
        throw new Error("unexpected_empty_invoice_state");
    }
    // Only retain the observation of no lines. Never persist a line or an address.
    row.response.items = [];
    row.observed = "unsent-zero-lines-no-imports";
}

async function emptyFinance(ctx, dispatch, verify, batchActors) {
    const { clients, workspaceId, workspace, prefix, mark, last, calls } = ctx;
    const settings = workspace.workspaceSettings;
    const currency = workspace.hourlyRate?.currency;
    if (!validId(workspaceId) || !/^zz-sdk-test-\d{17}-$/.test(prefix) || !/^[A-Z]{3}$/.test(currency) ||
        (!batchActors && (settings.lockTimeEntries !== null || settings.automaticLock !== null ||
            ["forceProjects", "forceTasks", "forceTags"].some((key) => settings[key] !== false)))) {
        throw new Error("unexpected_empty_invoice_scope");
    }
    const owner = clients.owner.workspace(workspaceId);
    const ids = batchActors ?? await actors(ctx, owner);
    const clientName = prefix + "empty-client", projectName = prefix + "empty-project";
    const issued = new Set(), observations = [];
    const counts = { supported: 0, restricted: 0, unknown: 0, mismatches: 0 };

    async function absent(resource, name) {
        mark("empty-absence");
        for (const archived of [false, true]) {
            const matches = await owner[resource].list({ name, archived, "page-size": 1 });
            if (!Array.isArray(matches) || matches.length || last().lastPage === false) throw new Error("empty_fixture_present");
        }
    }
    await absent("clients", clientName);
    await absent("projects", projectName);
    mark("empty-client");
    const clientId = createdId(await owner.clients.create({ name: clientName }), workspaceId);
    async function confirmClient() {
        mark("verify-empty-client");
        const client = await owner.clients.get({ clientId });
        if (client?.id !== clientId || client.workspaceId !== workspaceId || client.name !== clientName ||
            client.archived !== false || client.email || client.address || client.ccEmails?.length) {
            throw new Error("unexpected_empty_client");
        }
    }
    await confirmClient();
    mark("empty-project");
    const projectBody = { name: projectName, clientId, isPublic: false, billable: false };
    const projectId = createdId(await owner.projects.create(projectBody), workspaceId);
    async function confirmProject() {
        mark("verify-empty-project");
        const project = await owner.projects.get({ projectId });
        if (project?.id !== projectId || project.workspaceId !== workspaceId || project.name !== projectName ||
            project.clientId !== clientId || project.public !== false || project.archived !== false ||
            project.billable !== false || project.template !== false || project.duration !== "PT0S" ||
            project.tasks?.length || project.userGroupIds?.length || !Array.isArray(project.memberships) ||
            project.memberships.some((member) => member.userId !== ids.get("owner") ||
                member.membershipStatus !== "ACTIVE" || (member.targetId && member.targetId !== projectId))) {
            throw new Error("unexpected_empty_project");
        }
    }
    async function noDrafts() {
        mark("verify-no-drafts");
        const filter = (id) => ({ clients: { contains: "CONTAINS", ids: [id], status: "ACTIVE" }, page: 1, pageSize: 1 });
        const response = await owner.invoices.filter(filter(clientId));
        if (response?.total !== 0 || !Array.isArray(response.invoices) || response.invoices.length || last().lastPage === false) {
            throw new Error("invoice_cleanup_unconfirmed");
        }
        // Retain the exact synthetic client filter and verified absence, without invoice metadata.
        last().request.body = filter(ctx.project(clientId));
        last().response = { total: 0, invoices: [] };
        last().observed = "zero-invoices-for-client";
    }
    await noDrafts();
    for (const role of roleNames) {
        await confirmClient();
        await confirmProject();
        const number = prefix + (batchActors ? "empty-" : "") + label(role);
        const header = { clientId, currency, number, issuedDate: dateAt(-600000), dueDate: dateAt(604800000) };
        mark("create-empty-draft");
        const invoiceId = createdId(await owner.invoices.create(header), workspaceId);
        if (issued.has(invoiceId) || [projectId, clientId].includes(invoiceId)) throw new Error("unexpected_draft_id");
        issued.add(invoiceId);
        async function confirm() {
            // Clockify returned a nullable paid amount for a new zero-value draft.
            // Require an independent empty payment list on every pre/post check.
            mark("verify-empty-payments");
            const payments = await owner.invoicePayments.list({ invoiceId, "page-size": 5 });
            const row = last();
            row.response = null;
            if (!Array.isArray(payments) || payments.length !== 0 || row.lastPage === false) {
                throw new Error("unexpected_empty_invoice_payments");
            }
            row.response = [];
            row.observed = "zero-payments";
            mark("verify-empty-draft");
            const current = await owner.invoices.get({ invoiceId });
            checkEmptyDraft(current, header, invoiceId, last());
        }
        await confirm();
        for (const action of [importAction, statusAction]) {
            const entity = { ...unsent, empty: true, ...(action === statusAction && { unchanged: true }) };
            const expected = verify && clients[role].workspace(workspaceId).can(action, {
                role, plan: workspace.featureSubscriptionType, settings, entity,
            });
            const before = calls();
            mark("empty-attempt", { entity });
            let result, refusal;
            try {
                result = await dispatch(ctx, role, action, invoiceId, projectId);
            } catch (error) {
                if (![400, 403, 404, 409, 422].includes(error?.statusCode)) throw error;
                refusal = error;
            }
            const row = last();
            if (calls() !== before + 1 || row.operationId !== operations().get(action).operationId || row.role !== role ||
                (refusal ? row.status !== refusal.statusCode : !(row.status >= 200 && row.status < 300))) {
                throw new Error("operation_mismatch");
            }
            if (!refusal && action === importAction) checkEmptyDraft(result, header, invoiceId, row);
            // The status endpoint returns no body. This read is also the precondition
            // for the next same-state request or disposal, even after a refusal.
            await confirm();
            const status = !refusal ? "supported" : row.status === 403 ? "restricted" : "unknown";
            counts[status]++;
            if (verify && expected.status !== status) counts.mismatches++;
            observations.push(row);
        }
        mark("delete-empty-draft");
        await owner.invoices.delete({ invoiceId });
        await noDrafts();
    }
    await confirmProject();
    mark("cleanup-empty-project");
    const archived = await owner.projects.update({ projectId, ...projectBody, archived: true });
    if (archived?.id !== projectId || archived.archived !== true || archived.workspaceId !== workspaceId ||
        archived.name !== projectName) throw new Error("project_archive_unconfirmed");
    await owner.projects.delete({ projectId });
    await absent("projects", projectName);
    await confirmClient();
    mark("cleanup-empty-client");
    const closed = await owner.clients.update({ clientId, name: clientName, archived: true });
    if (closed?.id !== clientId || closed.archived !== true || closed.workspaceId !== workspaceId ||
        closed.name !== clientName) throw new Error("client_archive_unconfirmed");
    await owner.clients.delete({ clientId });
    await absent("clients", clientName);
    for (const row of observations) row.case = "probe";
    if (counts.mismatches) throw new Error("finance_predictions_changed");
    return counts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    if (process.argv.slice(2).some((flag) => !["--empty", "--verify"].includes(flag))) throw new Error("unknown_finance_mode");
    const verify = process.argv.includes("--verify");
    const feature = verify ? "capabilities-validation" : "capabilities";
    if (process.argv.includes("--empty")) {
        const { beforeRequest, execute } = createEmptyFinanceProbe(verify);
        await runElevation(feature, "finance-empty", async (ctx) => {
            console.info("Empty draft observations", await execute(ctx));
        }, { beforeRequest }).catch(failRun);
    } else {
        await runElevation(feature, "finance", (ctx) => measureFinance(ctx, verify)).catch(failRun);
    }
}
