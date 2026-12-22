// Sends the requests of a recorded session to the twin again and expects the recorded answers.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { roleBindings } from "../emulator-environment.mjs";
import { createClockifyEmulator } from "../index.mjs";

const id = /[0-9a-f]{24}/g;
const recording = name => JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/" + name + ".json", import.meta.url), "utf8"));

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
    const recorded = recording("live-invoiced"), { send, close } = session(recorded);
    try {
        for (const [index, row] of recorded.rows.entries()) {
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

test("an invoice keeps its lines and its amount when one of its entries changes or is deleted", async () => {
    // The rows that change the expense are left out: they change a flag of the invoice, not its lines.
    const recorded = recording("live-invoiced-records"), { send, close } = session(recorded);
    const lines = ({ items, amount, containsImportedTimes }) => ({ items, amount, containsImportedTimes });
    try {
        for (const [index, row] of recorded.rows.entries()) {
            if (row.case.startsWith("expense.") || row.case.endsWith(".expense")) continue;
            const { status, body } = await send(row), at = index + " " + row.case;
            assert.equal(status, row.status, at + " " + JSON.stringify(body)?.slice(0, 300));
            if (row.case.endsWith(".invoice")) assert.deepEqual(lines(body), lines(row.response), at);
        }
    } finally {
        await close();
    }
});
