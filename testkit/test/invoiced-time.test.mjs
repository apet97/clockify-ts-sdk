// Sends the requests of a recorded session to the twin again and expects the recorded answers.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { roleBindings } from "../emulator-environment.mjs";
import { createClockifyEmulator } from "../index.mjs";

const id = /[0-9a-f]{24}/g;
const recording = name => JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/" + name + ".json", import.meta.url), "utf8"));
const invoiced = recording("live-invoiced"), changed = recording("live-invoiced-records");

/** A twin with the people of the session. `send` sends a recorded row as its caller, and the answer has the recorded IDs. */
function session({ context, rows }) {
    const workspaceId = rows[0].request.path.split("/")[2], { callers, rates, timeZones, plan, workspaceSettings } = context;
    const twin = createClockifyEmulator({ role: "owner", userId: callers.owner, workspaceId, plan, decisions: "model", settings: workspaceSettings, rateLimit: false, seed: {
        users: Object.entries(callers).map(([role, userId]) => ({ id: userId, name: role, email: role + "@example.invalid", status: "ACTIVE",
            settings: { timeZone: timeZones[role] }, roles: roleBindings(role),
            memberships: [{ userId, targetId: workspaceId, membershipType: "WORKSPACE", membershipStatus: "ACTIVE", ...rates[role] }] })) } });
    const local = new Map(), recorded = new Map(), swap = (text, ids) => text.replace(id, found => ids.get(found) ?? found);
    return { close: () => twin.close(), async send({ role, method, request: { path, query, body }, response }) {
        const caller = role === "owner" ? twin : twin.asUser(callers[role], { settings: twin.settings }), init = { method };
        if (/\/expenses(\/[0-9a-f]{24})?$/.test(path) && body) {
            init.body = new globalThis.FormData();
            for (const [key, value] of Object.entries(body)) init.body.append(key, swap(String(value), local));
        } else if (body) Object.assign(init, { body: swap(JSON.stringify(body), local), headers: { "Content-Type": "application/json" } });
        const reply = await caller.fetch(swap(path, local) + (query ? "?" + new URLSearchParams(query) : ""), init), text = await reply.text();
        const made = method === "POST" && reply.status < 300 && response?.id && JSON.parse(text).id;
        if (made) { local.set(response.id, made); recorded.set(made, response.id); }
        return { status: reply.status, body: text ? JSON.parse(swap(text, recorded)) : null };
    } };
}

/** What a report says about invoiced work: its rows with their invoice, or the time of a summary, and the totals of the list. */
const invoicing = body => ({ totals: [body.totals].flat().map(total => total && [total.entriesCount ?? total.expensesCount, total.totalTime ?? total.totalAmount]),
    rows: (body.timeentries ?? body.expenses ?? body.groupOne).map(({ _id, invoicingInfo, duration }) => [_id, invoicingInfo ?? duration]) });

test("reports show marked time, and the time and expenses of an invoice, until the mark or the invoice is gone", async () => {
    const { send, close } = session(invoiced);
    try {
        for (const [index, row] of invoiced.rows.entries()) {
            const { status, body } = await send(row), at = index + " " + row.case;
            assert.equal(status, row.status, at + " " + JSON.stringify(body)?.slice(0, 300));
            if (status === 200 && row.request.path.includes("/reports/")) assert.deepEqual(invoicing(body), invoicing(row.response), at);
            // Only a report tells whether an entry is invoiced.
            if (row.request.path.includes("/time-entries")) assert.doesNotMatch(JSON.stringify(body), /"invoic/, at);
        }
    } finally {
        await close();
    }
});

test("an invoice keeps its lines and its amount when an imported expense changes and is deleted", async () => {
    const { send, close } = session(changed), last = changed.rows.findIndex(row => row.case === "entry.delete");
    const shown = ({ amount, containsImportedTimes, containsImportedExpenses, items }) => [amount, containsImportedTimes, containsImportedExpenses,
        ...items.map(({ amount, importType, timeEntryIds, expenseIds }) => [amount, importType, timeEntryIds, expenseIds])];
    try {
        for (const [index, row] of changed.rows.slice(0, last).entries()) {
            const { status, body } = await send(row), at = index + " " + row.case;
            assert.equal(status, row.status, at + " " + JSON.stringify(body)?.slice(0, 300));
            if (row.method === "GET" && row.request.path.includes("/invoices/")) assert.deepEqual(shown(body), shown(row.response), at);
        }
        // No recording writes a line after that. The twin leaves the flag alone.
        const invoice = changed.rows[7], line = { description: "Extra", itemType: "Service", quantity: 100, unitPrice: 100, applyTaxes: "NONE" };
        const added = await send({ ...invoice, method: "POST", request: { path: invoice.request.path + "/items", body: line } });
        assert.deepEqual([added.status, added.body.containsImportedExpenses], [200, false], JSON.stringify(added.body).slice(0, 300));
    } finally {
        await close();
    }
});
