// Read-only identifier sampling. Never create a payment or change an invoice to
// obtain a sample. The filter is a read-only POST in the corrected OpenAPI.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { operations } from "@apet97/clockify115-sdk/operations";

import { failRun, runElevation } from "./elevation.mjs";

const scope = "https://api.clockify.me/api/v1/workspaces/";
const id = (value) => typeof value === "string" && /^[a-f0-9]{24}$/.test(value);
const filter = () => ({ statuses: ["PAID", "PARTIALLY_PAID"], page: 1, pageSize: 5 });
const inScope = (item, workspaceId) => item && typeof item === "object" && !Array.isArray(item) &&
    (!Object.hasOwn(item, "workspaceId") || item.workspaceId === workspaceId);

function firstSample(page, workspaceId, lastPage) {
    // The list's schema is InvoiceListResponse, not an array of payments.
    const invoices = page?.invoices;
    if (!inScope(page, workspaceId) || !Number.isSafeInteger(page.total) || !Array.isArray(invoices) ||
        page.total < invoices.length || invoices.length > 5 || (!invoices.length && (page.total !== 0 || lastPage === false)) ||
        invoices.some((item) => !inScope(item, workspaceId) || !id(item.id) || item.id === workspaceId ||
            !filter().statuses.includes(item.status)) || new Set(invoices.map((item) => item.id)).size !== invoices.length) {
        throw new Error("invalid_paid_invoice_page");
    }
    return invoices[0]?.id;
}

function shape(payments, workspaceId, invoiceId, lastPage) {
    if (!Array.isArray(payments) || payments.length > 1 || (!payments.length && lastPage === false)) {
        throw new Error("invalid_payment_page");
    }
    if (!payments.length) return "no-payment-sample";
    const [payment] = payments;
    if (!inScope(payment, workspaceId) || (Object.hasOwn(payment, "invoiceId") && payment.invoiceId !== invoiceId) ||
        payment.id === invoiceId || payment.id === workspaceId) throw new Error("invalid_payment_scope");
    if (typeof payment.id !== "string" || !payment.id.trim()) return "payment-id-unconfirmed";
    return /^[a-f0-9]{24}$/i.test(payment.id) ? "payment-id-24hex" : "payment-id-other-string";
}

export function createPaymentIdProbe(workspaceIdSha256) {
    let workspaceId, started = false;
    let pending = { name: "workspaces.get", method: "GET", tail: "" };
    function beforeRequest({ role, op, url, dataSent }) {
        const expected = pending;
        pending = undefined; // consume the allowance even if validation or transport fails
        if (!expected || role !== "owner" || op.method !== expected.method ||
            !isDeepStrictEqual(op, operations().get(expected.name))) throw new Error("unexpected_payment_probe_operation");
        if (expected.name === "workspaces.get") {
            const target = url.pathname.split("/").at(-1);
            if (!id(target) || createHash("sha256").update(target).digest("hex") !== workspaceIdSha256) {
                throw new Error("unexpected_payment_workspace");
            }
            workspaceId = target;
        }
        if (url.href !== scope + workspaceId + expected.tail || !isDeepStrictEqual(expected.body, dataSent)) {
            throw new Error("unexpected_payment_probe_request");
        }
    }

    async function execute(ctx) {
        if (started) throw new Error("payment_probe_reused");
        started = true;
        const { clients, workspace, calls, last, mark } = ctx;
        function confirm(count, name) {
            const row = last();
            if (pending || calls() !== count || row?.role !== "owner" || row.status !== 200 ||
                row.operationId !== operations().get(name).operationId) throw new Error("unconfirmed_payment_probe_request");
            return row;
        }
        if (last()) last().response = null;
        confirm(1, "workspaces.get");
        if (!id(workspaceId) || ctx.workspaceId !== workspaceId || workspace?.id !== workspaceId ||
            workspace.featureSubscriptionType !== "TRIAL") throw new Error("unexpected_payment_workspace");
        const ws = clients.owner.workspace(workspaceId);
        async function read(count, expected, send) {
            pending = expected;
            try {
                const data = await send();
                const row = confirm(count, expected.name);
                // The generic projector redacts these statuses. Preserve the
                // exact verified constants, never values read from an invoice.
                if (expected.body) row.request.body = expected.body;
                return data;
            } finally {
                pending = undefined;
                if (calls() === count) last().response = null;
            }
        }
        mark("paid-invoice-filter");
        const page = await read(2, { name: "invoices.filter", method: "POST", tail: "/invoices/info", body: filter() },
            () => ws.invoices.filter(filter()));
        const invoiceId = firstSample(page, workspaceId, last().lastPage);
        last().observed = invoiceId ? "paid-status-sample" : "no-paid-sample";
        if (!invoiceId) return last().observed;
        mark("payment-id-shape");
        const payments = await read(3, {
            name: "invoicePayments.list", method: "GET", tail: "/invoices/" + invoiceId + "/payments?page=1&page-size=1",
        }, () => ws.invoicePayments.list({ invoiceId, page: 1, "page-size": 1 }));
        last().observed = shape(payments, workspaceId, invoiceId, last().lastPage);
        return last().observed;
    }
    return { beforeRequest, execute };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    if (process.argv.length !== 2) failRun(new Error("invalid_payment_probe_options"));
    else {
        const pin = JSON.parse(readFileSync(new URL("../../spec/evidence/live-sandbox-fingerprint.json", import.meta.url)));
        const { beforeRequest, execute } = createPaymentIdProbe(pin.workspaceIdSha256);
        await runElevation("domain", "payment-ids", async (ctx) => {
            console.info("Invoice payment ID sample", await execute(ctx));
        }, { beforeRequest }).catch(failRun);
    }
}
