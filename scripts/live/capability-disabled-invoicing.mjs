// The off sweep covers creation, listing, filtering and invoice settings.
// Seed the dependent targets with the module enabled under the same lock.
// Each operation has a verified target even if the previous one was refused.
import { isDeepStrictEqual } from "node:util";

import { invoiceItemToWire } from "@apet97/clockify115-sdk/money";
import { operations } from "@apet97/clockify115-sdk/operations";

import { verifiedActors } from "./capability-domains.mjs";
import { createEmptyFinanceProbe } from "./elevation-finance.mjs";
import { checkedHookInventory } from "./elevation-hook-inventory.mjs";
import { roleNames } from "./elevation.mjs";

const id = (value) => typeof value === "string" && /^[a-f0-9]{24}$/.test(value);
const order = (value) => Number.isInteger(value) && value >= 1 && value <= 2147483647;
const dateAt = (offset) => new Date(Date.now() + offset).toISOString().slice(0, 19) + "Z";
const ok = (row) => row.status >= 200 && row.status < 300;
const unsent = { invoiceStatus: "UNSENT" };
const empty = { ...unsent, empty: true };

// A single exact request. The only status and import calls use the stricter
// existing finance guard separately. Never send a client address or defaults.
function exactRequest(ctx, role, action, args) {
    const op = operations().get(action);
    const body = structuredClone(args);
    const path = op.path.replace(/\{(\w+)\}/g, (_, key) => {
        if (key === "workspaceId") return ctx.workspaceId;
        const value = body[key];
        delete body[key];
        if (key === "order" ? !order(value) : !id(value)) throw new Error("invalid_invoice_target");
        return value;
    });
    const target = new URL(op.server + path);
    if (op.method === "GET") {
        for (const [key, value] of Object.entries(body)) target.searchParams.set(key, String(value));
        target.searchParams.sort();
    }
    const payload = op.input.properties.body ? body : undefined;
    if (/invoiceStatus|payment|recipient|address|mail|sendTo|billFrom|notify/i.test(JSON.stringify(body))) {
        throw new Error("invalid_invoice_payload");
    }
    let pending = true;
    return {
        beforeRequest(wire) {
            wire.url.searchParams.sort();
            if (!pending || role !== wire.role || wire.op.name !== action || wire.url.href !== target.href ||
                !isDeepStrictEqual(payload, wire.dataSent)) throw new Error("unverified_invoice_request");
            pending = false;
        },
        async dispatch() {
            const [resource, method] = action.split(".");
            const response = await ctx.clients[role].workspace(ctx.workspaceId)[resource][method](args);
            if (pending) throw new Error("missing_invoice_wire_check");
            return response;
        },
    };
}

function checkDraft(record, draft, ctx) {
    const { header, invoiceId, line } = draft;
    if (record?.id !== invoiceId || record.clientId !== header.clientId || record.number !== header.number ||
        record.currency !== header.currency || record.status !== "UNSENT" || record.clientAddress ||
        (record.workspaceId != null && record.workspaceId !== ctx.workspaceId) ||
        record.amount !== 0 || (record.paid !== null && record.paid !== 0) ||
        (record.balance ?? 0) !== 0 || (record.subtotal ?? 0) !== 0 ||
        record.containsImportedTimes !== false || record.containsImportedExpenses !== false ||
        !Array.isArray(record.items) || record.items.length !== (line ? 1 : 0)) throw new Error("unsafe_invoice_draft");
    const item = record.items[0];
    if (line && (!order(item.order) || (draft.order != null && item.order !== draft.order) ||
        item.description !== line.description || item.unitPrice !== 0 || item.quantity !== line.quantity ||
        item.expenseIds?.length || item.timeEntryIds?.length || (item.amount ?? 0) !== 0)) throw new Error("unsafe_invoice_line");
    // No invoice defaults, generated numbers, account data or contact fields.
    ctx.last().response.items = line ? [{ order: item.order, quantity: item.quantity, unitPrice: 0 }] : [];
    ctx.last().observed = line ? "unsent-one-zero-line" : "unsent-zero-lines-no-imports";
    if (line) draft.order = item.order;
}

export async function probeDisabledInvoicing(ctx, change) {
    const { workspace, workspaceId, prefix, last } = ctx;
    const actors = verifiedActors(ctx);
    const run = ctx.observations(), baseline = run.settings[last().settings];
    const currency = workspace.hourlyRate?.currency;
    if (run.feature !== "capabilities" || typeof change !== "function" || workspace.featureSubscriptionType !== "TRIAL" ||
        workspace.workspaceSettings?.invoicingEnabled !== true || baseline?.invoicingEnabled !== true ||
        !/^[A-Z]{3}$/.test(currency)) throw new Error("expected_enabled_invoicing_profile");

    const clientName = prefix + "empty-client", projectName = prefix + "empty-project";
    const issued = new Set([workspaceId, ...actors.values()]);
    const drafts = new Map(), probes = [];
    let clientId, projectId, disabledProfile, enabled = true;
    const projectBody = () => ({ name: projectName, clientId, isPublic: false, billable: false });

    async function transition(value) {
        const before = ctx.calls();
        await change("invoicingEnabled", value);
        const row = last();
        if (ctx.calls() <= before || row.role !== "owner" || row.status !== 200 || row.plan !== "TRIAL" ||
            row.operationId !== operations().get("workspaces.get").operationId ||
            !isDeepStrictEqual(ctx.observations().settings[row.settings], { ...baseline, invoicingEnabled: value })) {
            throw new Error("unconfirmed_invoicing_settings");
        }
        enabled = value;
        if (!value) disabledProfile = row.settings;
    }

    async function request(role, action, args, marker) {
        const measuring = typeof marker !== "string";
        if (measuring && (enabled || !disabledProfile)) throw new Error("invoices_not_disabled");
        const section = ["invoiceItems.import", "invoices.updateStatus"].includes(action) ?
            createEmptyFinanceProbe() : exactRequest(ctx, role, action, args);
        const send = () => section.dispatch(ctx, role, action, args.invoiceId, projectId);
        const before = ctx.calls();
        ctx.setGuard(section.beforeRequest);
        try {
            if (!measuring) ctx.mark(marker);
            const data = await (measuring ? ctx.probe(role, action, marker, send) : send());
            const row = last();
            if (ctx.calls() !== before + 1 || row.role !== role || row.operationId !== operations().get(action).operationId ||
                (measuring && row.settings !== disabledProfile)) throw new Error("unconfirmed_invoice_dispatch");
            if (measuring) probes.push(row);
            return data;
        } finally {
            ctx.setGuard(undefined);
        }
    }
    const owner = (action, args, marker) => request("owner", action, args, marker);

    async function noHooks() {
        const hooks = await owner("webhooks.list", {}, "invoice-hook-inventory");
        last().response = null;
        if (checkedHookInventory(hooks, workspaceId).length) throw new Error("nonempty_hook_inventory");
    }

    function claim(record) {
        if (last().status !== 201 || !id(record?.id) || issued.has(record.id) ||
            (record.workspaceId != null && record.workspaceId !== workspaceId)) throw new Error("unverified_invoice_fixture");
        issued.add(record.id);
        return record.id;
    }

    async function absent(resource, name) {
        for (const archived of [false, true]) {
            const rows = await owner(resource + ".list", { name, archived, "page-size": 1 }, "invoice-fixture-absence");
            last().response = null;
            if (!Array.isArray(rows) || rows.length || last().lastPage === false) throw new Error("invoice_fixture_present");
            last().response = [];
        }
    }

    function checkClient(client, archived = false) {
        if (client?.id !== clientId || client.workspaceId !== workspaceId || client.name !== clientName ||
            client.archived !== archived || client.email || client.address || client.ccEmails?.length) {
            throw new Error("unsafe_invoice_client");
        }
    }

    function checkProject(project, archived = false) {
        if (project?.id !== projectId || project.workspaceId !== workspaceId || project.name !== projectName ||
            project.archived !== archived || project.clientId !== clientId || project.public !== false ||
            project.template !== false || project.billable !== false || project.duration !== "PT0S" ||
            project.tasks?.length || project.userGroupIds?.length || !Array.isArray(project.memberships) ||
            project.memberships.some((member) => member.userId !== actors.get("owner") ||
                member.membershipStatus !== "ACTIVE" || (member.targetId && member.targetId !== projectId))) {
            throw new Error("unsafe_invoice_project");
        }
    }
    async function confirmAssets() {
        checkClient(await owner("clients.get", { clientId }, "invoice-client-check"));
        if (projectId) checkProject(await owner("projects.get", { projectId }, "invoice-project-check"));
    }

    // A filtered list checks the complete set of create receipts. It can
    // never add a draft, even when the invoice number matches our prefix.
    async function inventory() {
        const filter = (value) => ({ clients: { contains: "CONTAINS", ids: [value], status: "ACTIVE" }, page: 1, pageSize: 50 });
        const data = await owner("invoices.filter", filter(clientId), "invoice-draft-inventory");
        last().response = null;
        last().request.body = filter(ctx.project(clientId));
        if (!Array.isArray(data?.invoices) || data.total !== drafts.size || data.invoices.length !== drafts.size ||
            last().lastPage === false || new Set(data.invoices.map((r) => r.id)).size !== drafts.size ||
            data.invoices.some((r) => !drafts.has(r.id) || r.clientId !== clientId || r.status !== "UNSENT" ||
                (r.paid ?? 0) !== 0 || r.amount !== 0)) throw new Error("unconfirmed_invoice_inventory");
        last().response = { total: drafts.size, invoices: ctx.project(data.invoices.map(({ id }) => ({ id }))) };
    }

    function checkPayments(rows) {
        last().response = null;
        if (!Array.isArray(rows) || rows.length || last().lastPage !== true) throw new Error("unsafe_invoice_payments");
        last().response = [];
        last().observed = "zero-payments";
    }

    async function confirm(draft) {
        const { invoiceId } = draft;
        checkPayments(await owner("invoicePayments.list", { invoiceId, "page-size": 5 }, "invoice-payments-check"));
        checkDraft(await owner("invoices.get", { invoiceId }, "invoice-draft-check"), draft, ctx);
    }

    function register(record, header) {
        const invoiceId = claim(record);
        if (record.clientId !== clientId || !header.number || (record.currency != null && record.currency !== currency)) {
            throw new Error("unconfirmed_invoice_create");
        }
        const draft = { invoiceId, header };
        drafts.set(invoiceId, draft);
        return draft;
    }

    async function seed(role) {
        const number = prefix + role.replace("_", "-");
        const line = invoiceItemToWire({ description: number + "-line", applyTaxes: "NONE",
            itemType: "Service", quantity: 1, unitPrice: 0 });
        const targets = { role, line };
        for (const purpose of ["read", "edit", "remove", "import", "status"]) {
            const header = { clientId, currency, number: number + "-" + purpose,
                issuedDate: dateAt(-600000), dueDate: dateAt(604800000) };
            const draft = register(await owner("invoices.create", header, "invoice-draft-seed"), header);
            await confirm(draft);
            if (purpose === "remove") {
                await owner("invoiceItems.create", { invoiceId: draft.invoiceId, ...line }, "invoice-line-seed");
                draft.line = line;
                await confirm(draft);
            }
            targets[purpose] = draft;
        }
        return targets;
    }

    async function measure({ role, line, read, edit, remove, import: incoming, status }) {
        const probe = (action, draft, entity = unsent, args = {}) =>
            request(role, action, { invoiceId: draft.invoiceId, ...args }, entity);
        const result = await probe("invoices.get", read);
        if (ok(last())) checkDraft(result, read, ctx);
        const payments = await probe("invoicePayments.list", read, unsent, { "page-size": 5 });
        if (ok(last())) checkPayments(payments);
        const exported = await probe("invoices.export", read, empty, { userLocale: "en-US" });
        if (ok(last())) {
            if (!(await exported.arrayBuffer()).byteLength) throw new Error("empty_invoice_export");
            last().observed = "nonempty-export-discarded";
        }
        const clone = await probe("invoices.duplicate", read, empty);
        if (ok(last())) {
            const duplicate = register(clone, { ...read.header, number: clone.number });
            checkDraft(clone, duplicate, ctx);
        }
        await probe("invoices.delete", read);
        if (ok(last())) drafts.delete(read.invoiceId);

        const edited = await probe("invoices.update", edit, unsent, { ...edit.header, note: line.description });
        if (ok(last())) checkDraft(edited, edit, ctx);
        const added = await probe("invoiceItems.create", edit, unsent, line);
        if (ok(last())) {
            edit.line = line;
            checkDraft(added, edit, ctx);
        }
        const removed = await probe("invoiceItems.delete", remove, unsent, { order: remove.order });
        if (ok(last())) {
            delete remove.line;
            checkDraft(removed, remove, ctx);
        }

        // Dedicated empty targets let each action retain independent before
        // and after owner readbacks even if off-mode GETs are all refused.
        await confirmAssets();
        const imported = await probe("invoiceItems.import", incoming, empty);
        if (ok(last())) checkDraft(imported, incoming, ctx);
        await probe("invoices.updateStatus", status, { ...empty, unchanged: true });
    }

    async function cleanup() {
        await noHooks();
        await confirmAssets();
        await inventory();
        for (const [invoiceId, draft] of drafts) {
            await confirm(draft);
            if (draft.line) {
                await owner("invoiceItems.delete", { invoiceId, order: draft.order }, "invoice-line-cleanup");
                delete draft.line;
                await confirm(draft);
            }
            await owner("invoices.delete", { invoiceId }, "invoice-draft-cleanup");
            drafts.delete(invoiceId);
        }
        await inventory();
        await confirmAssets();
        if (projectId) {
            checkProject(await owner("projects.update", { projectId, ...projectBody(), archived: true }, "invoice-project-archive"), true);
            await owner("projects.delete", { projectId }, "invoice-project-cleanup");
            await absent("projects", projectName);
        }
        checkClient(await owner("clients.get", { clientId }, "invoice-client-check"));
        checkClient(await owner("clients.update", { clientId, name: clientName, archived: true }, "invoice-client-archive"), true);
        await owner("clients.delete", { clientId }, "invoice-client-cleanup");
        await absent("clients", clientName);
    }

    await noHooks();
    await absent("clients", clientName);
    await absent("projects", projectName);
    try {
        const client = await owner("clients.create", { name: clientName }, "invoice-client-seed");
        clientId = claim(client);
        checkClient(client);
        await confirmAssets();
        const project = await owner("projects.create", projectBody(), "invoice-project-seed");
        projectId = claim(project);
        checkProject(project);
        await confirmAssets();
        await inventory();
        const targets = [];
        for (const role of roleNames) targets.push(await seed(role));
        await inventory();
        try {
            enabled = false;
            await transition(false);
            await noHooks();
            await confirmAssets();
            for (const row of targets) await measure(row);
        } finally {
            await transition(true);
        }
    } finally {
        if (enabled && clientId) await cleanup();
    }
    return { probes: probes.length, supported: probes.filter(ok).length, restricted: probes.filter((row) => row.status === 403).length };
}
