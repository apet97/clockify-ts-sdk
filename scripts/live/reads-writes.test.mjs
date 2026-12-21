import assert from "node:assert/strict";
import test from "node:test";
import { resolve } from "./reads-writes.mjs";

test("a concrete write path resolves to its catalog operation, literal segments before parameters", () => {
    const ws = "/workspaces/000000000000000000000001";
    assert.deepEqual(resolve("PATCH", ws + "/time-entries/invoiced"),
        { operationId: "patchWorkspacesWorkspaceIdTimeEntriesInvoiced", template: "/workspaces/{workspaceId}/time-entries/invoiced" });
    assert.deepEqual(resolve("DELETE", ws + "/invoices/000000000000000000000002/payments/000000000000000000000003"),
        { operationId: "deleteInvoicePayment", template: "/workspaces/{workspaceId}/invoices/{invoiceId}/payments/{paymentId}" });
    assert.equal(resolve("GET", ws + "/no-such-route"), undefined);
});
