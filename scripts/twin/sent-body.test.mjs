import assert from "node:assert/strict";
import test from "node:test";
import { projection, unretained } from "./projection.mjs";
import { sentBody, sentForm, withheldBody } from "./sent-body.mjs";
import { baselineSources } from "./sources.mjs";

const root = "/workspaces/000000000000000000000001", id = "000000000000000000000035";
const row = (path, body, status = 200, method = "POST") => ({ method, status, request: { path: root + path, query: {}, body } });
const added = (item, mode) => {
    const { body, withheld } = sentBody(item, mode);
    assert.deepEqual(withheld, []);
    for (const [key, value] of Object.entries(item.request.body)) if (value !== "redacted") assert.deepEqual(body[key], value);
    return Object.keys(body).filter(key => body[key] !== item.request.body[key]).sort();
};

test("a needed field that the recorder dropped or masked gets a valid value, also when Clockify refused the role", () => {
    const invoice = { clientId: id, currency: "USD" }, line = { description: "Example" };
    for (const status of [200, 403]) {
        assert.deepEqual(added(row("/invoices", invoice, status)), ["dueDate", "issuedDate", "number"]);
        assert.deepEqual(added(row("/invoices/" + id, invoice, status, "PUT")), ["dueDate", "issuedDate", "number"]);
        assert.deepEqual(added(row("/invoices/" + id + "/items", { ...line, quantity: 100, unitPrice: 0 }, status)), ["applyTaxes", "itemType"]);
        assert.deepEqual(added(row("/invoices/" + id + "/items", line, status)), ["applyTaxes", "itemType", "quantity", "unitPrice"]);
        assert.deepEqual(added(row("/invoices/" + id + "/payments", { amount: 100 }, status)), ["paymentDate"]);
        assert.deepEqual(added(row("/invoices/settings", {}, status, "PUT")), ["labels"]);
        assert.deepEqual(added(row("/shared-reports", { isPublic: false, name: "Example", type: "redacted" }, status)), ["filter", "type"]);
        assert.deepEqual(added(row("/holidays", { name: "Example" }, status)), ["datePeriod"]);
        assert.deepEqual(added(row("/webhooks", { name: "Example", webhookEvent: "NEW_TAG" }, status)), ["triggerSource", "url"]);
        assert.deepEqual(added(row("/time-off/balance/assignment", { policyId: id, userIds: [id] }, status)), ["balance"]);
        // Clockify accepts these two without a value and without a filter (omissions-balances-admin.json, omissions-sharedreport-admin.json).
        assert.deepEqual(added(row("/time-off/balance/policy/" + id, { userIds: [id] }, status, "PATCH")), []);
        assert.deepEqual(added(row("/shared-reports/" + id, { name: "Example", type: "redacted" }, status, "PUT")), ["type"]);
        // An update without a type was sent so: the recorder masks the type and does not drop it (effects-w-e2.json rows 420 and 477).
        assert.deepEqual(added(row("/shared-reports/" + id, { name: "Example", isPublic: true }, status, "PUT")), []);
    }
    // Each invoice has a number of its own.
    assert.notEqual(sentBody(row("/invoices", invoice), {}, 1).body.number, sentBody(row("/invoices", invoice), {}, 2).body.number);
});

test("the part for automatic entries gets the default entities that the recorder dropped", () => {
    const part = (automaticTimeEntryCreation, status) => sentBody(row("/holidays", { name: "Example", automaticTimeEntryCreation }, status)).body.automaticTimeEntryCreation;
    for (const status of [201, 403]) assert.deepEqual(part({ enabled: false }, status), { enabled: false, defaultEntities: {} });
    assert.deepEqual(part({ enabled: false }, 400), { enabled: false });
    assert.equal(part(null, 201), null);
});

test("only a dropdown gets choices", () => {
    const field = { name: "Example", type: "DROPDOWN_SINGLE", status: "VISIBLE", required: true };
    for (const item of [row("/custom-fields", field, 201), row("/custom-fields/" + id, field, 200, "PUT")]) {
        assert.deepEqual(added(item), ["allowedValues"]);
        assert.deepEqual(added({ ...item, request: { ...item.request, body: { ...field, type: "TXT" } } }), []);
    }
});

test("the recorder's own field list decides: a field that it keeps and the body lacks was not sent", () => {
    const attendance = row("/reports/attendance", { dateRangeStart: "2026-12-08T00:00:00Z" });
    const early = { reports: true, unretained: unretained("2026-12-13T04:40:14Z", true) };
    const late = { reports: true, unretained: unretained("2026-12-16T04:30:26Z", true) };
    assert.deepEqual(added(attendance, early), ["attendanceFilter"]);
    assert.deepEqual(added(attendance, late), []);
    // The recorder keeps the name, the client and the approval settings.
    for (const item of [row("/tags", {}, 201), row("/invoices", { currency: "USD" }, 403), row("/time-off/policies", { name: "Example" }, 403)]) {
        const sent = sentBody(item);
        assert.deepEqual(sent.withheld, []);
        for (const key of ["name", "clientId", "approve"]) assert.equal(sent.body[key], item.request.body[key]);
    }
});

test("a lost field can be the cause of a 400 or a server error, so that body stays as it is", () => {
    for (const status of [400, 500, null]) for (const item of [row("/invoices", { currency: "USD" }, status), row("/time-off/policies/" + id + "/requests", {}, status)]) {
        assert.deepEqual(sentBody(item), { body: item.request.body, withheld: [] });
    }
});

test("a lost field without a knowable value is named, for an accepted and for a refused request", () => {
    for (const status of [200, 403]) {
        assert.deepEqual(sentBody(row("/time-off/policies/" + id + "/users/" + id + "/requests", {}, status)).withheld, ["timeOffPeriod"]);
        for (const method of ["POST", "DELETE"]) {
            assert.deepEqual(sentBody(row("/users/" + id + "/roles", { role: "PROJECT_MANAGER" }, status, method)).withheld, ["entityId"]);
        }
    }
    const early = { reports: true, unretained: unretained("2026-12-13T04:40:14Z", true) };
    const batch = row("/time-entries/batch", {});
    assert.deepEqual(sentBody(batch, early).withheld, ["timeEntryIds"]);
    assert.equal(withheldBody(batch, early), true);
    // A later recording keeps the IDs, so there the body was empty.
    assert.equal(withheldBody(batch, { reports: true, unretained: unretained("2026-12-16T04:30:26Z", true) }), false);
});

test("the recordings hold exactly these completed bodies", () => {
    const sources = baselineSources(), completed = {};
    for (const record of sources.records.values()) {
        if (record.pool === "historical") continue;
        const run = sources.load(record);
        for (const item of run.rows) {
            const mode = projection(record, item, run.settings);
            mode.unretained = unretained(run.recordedAt, mode.reports);
            const { body } = sentBody(item, mode);
            if (body === item.request.body) continue;
            const key = [sources.actionFor(item), ...Object.keys(body).filter(name => body[name] !== item.request.body[name]).sort()].join(" ");
            completed[key] = (completed[key] ?? 0) + 1;
        }
    }
    assert.deepEqual(completed, {
        "invoices.create dueDate issuedDate number": 723, "invoices.update dueDate issuedDate number": 259,
        "invoiceItems.create applyTaxes itemType": 446, "invoiceItems.create applyTaxes itemType quantity unitPrice": 1,
        "invoicePayments.create paymentDate": 8, "invoiceSettings.update labels": 3,
        "customFields.createForWorkspace allowedValues": 22, "customFields.updateForWorkspace allowedValues": 38,
        "sharedReports.create filter type": 2, "sharedReports.update type": 1, "reports.attendance attendanceFilter": 1,
        "holidays.create automaticTimeEntryCreation datePeriod": 7, "holidays.update automaticTimeEntryCreation datePeriod": 4,
        "balanceAssignment.createBalanceAssignment balance": 15,
        "webhooks.create triggerSource url": 633, "webhooks.update triggerSource url": 234,
    });
});

test("an expense is sent as a form with the recorded receipt, and a PNG stands in for one of which only the name is known", async () => {
    const recorded = { amount: 10, changeFields: ["NOTES", "FILE"], file: { name: "zz-receipt.txt", type: "text/plain", base64: Buffer.from("zz-text").toString("base64") } };
    const form = sentForm(recorded, "Withheld note"), file = form.get("file"), empty = sentForm({ file: { ...recorded.file, base64: "" } }, "").get("file");
    assert.deepEqual([form.get("amount"), form.get("changeFields"), form.get("notes")], ["10", "NOTES,FILE", "Withheld note"]);
    assert.equal(sentForm({ amount: 10 }, undefined).has("notes"), false, "The recording shows that there was no note.");
    assert.deepEqual([file.name, file.type, await file.text(), empty.size], ["zz-receipt.txt", "text/plain", "zz-text", 0]);
    const named = sentForm({ notes: "Bus", file: "zz-sdk-test.png" }, "Withheld note"), stand = new Uint8Array(await named.get("file").arrayBuffer());
    assert.deepEqual([named.get("notes"), named.get("file").name, named.get("file").type, Buffer.from(stand).toString("latin1").slice(1, 4)], ["Bus", "zz-sdk-test.png", "image/png", "PNG"]);
});
