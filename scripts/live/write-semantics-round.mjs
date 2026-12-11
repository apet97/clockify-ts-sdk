#!/usr/bin/env node
// One capped live round in the role-test workspace that measures write semantics the role matrix does not hold: editing
// inside an approved week, changing and removing a time-off balance grant, the invoice chain (items, update, duplicate,
// payments, status, settings), the day window of the time-entry list, the audit log and same-value workspace rates.
// Each step states the statuses it allows before it sends; any other status, a 429, a 5xx, the measuring budget or a
// record its cleanup could not remove stops the measuring, and the cleanup then undoes every record the round made. It
// sends nothing outside the pinned role-test workspace (spec/evidence/role-test-workspace-fingerprint.json).
//
//   CLOCKIFY_ROLE_PROBE_ACK=1 node scripts/live/write-semantics-round.mjs --state <file> --out <dir> --ledger <file>
//        [--matrix spec/evidence/role-access-matrix.json] [--budget 150] [--reserve 30] [--interval 1200]
//        [--allow-permanent-approval-history]
//
// --budget may go down from 150, --reserve up from 30 and --interval up from 1200 ms, never the other way.
// The approved-week step runs only with --allow-permanent-approval-history: it submits, approves and withdraws a far-past
// week, and the withdrawn approval request stays in the workspace for good (no public route deletes one). The round of
// 2026-12-10 left two such requests (weeks of 2023-11-05 and 2023-11-12), recorded as a historical exception in its
// restoration record; the restoration record of a run lists what it leaves this way under residue.
//
// The state file is the role-access probe's (users and the open project). The out directory receives the redacted
// original state, the step results and the restoration report; none of them holds an id, a key or a name (the ids of
// the invoices the round made appear there as sha256 fingerprints).
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createCaller, createPacedClient, createRecorder, mergeMatrix, ProbeStop, readEnvironment, workspaceFingerprint } from "./role-access-probe.mjs";

const W = "/workspaces/{workspaceId}";
const AUDIT = "https://auditlog-api.api.clockify.me/v1";
const PREFIX = "zz-c2";
const ACCOUNTS = Object.freeze(["owner", "member", "manager", "team_manager"]);
const ROLE_OF = Object.freeze({ owner: "owner", member: "member", manager: "project_manager", team_manager: "team_manager" });
const WEEK_DAYS = ["SUNDAY", "MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY"];
// Far-past dates no probe week uses: the member's approved week starts in the week of this Sunday; the window entry's day.
const APPROVED_SUNDAY = "2023-11-05";
const WINDOW_DAY = "2023-10-11";
const APPROVAL_HISTORY_FLAG = "--allow-permanent-approval-history";
// The round's ceilings: an override may tighten them, never loosen them.
const LIMITS = Object.freeze({ budget: 150, reserve: 30, minIntervalMs: 1200 });

const at = (day, offsetDays, hour, minute = 0, second = 0) =>
    new Date(Date.parse(day + "T00:00:00Z") + offsetDays * 86400000 + hour * 3600000 + minute * 60000 + second * 1000).toISOString().replace(/\.\d{3}Z$/, "Z");
const ok = (response) => response !== null && response.status >= 200 && response.status < 300;
// A list answer: the array itself, the array under one of the keys, or else the first array value of the object.
const listOf = (body, ...keys) => {
    if (Array.isArray(body)) return body;
    for (const key of keys) if (Array.isArray(body?.[key])) return body[key];
    if (body && typeof body === "object") for (const value of Object.values(body)) if (Array.isArray(value)) return value;
    return [];
};
// The grants of one user on one policy: a list, or one grant object.
const grantRows = (body) => {
    const rows = listOf(body);
    return rows.length || !body?.id ? rows : [body];
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// Object keys sorted and lists of strings sorted: Clockify returns sets (the working days) in a new order on each read.
const canonical = (value) =>
    Array.isArray(value)
        ? value.every((item) => typeof item === "string")
            ? [...value].sort()
            : value.map(canonical)
        : value && typeof value === "object"
          ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]))
          : value;
const sha = (value) => "sha256:" + createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");
export const stateHash = sha;
const fingerprint = (id) => "sha256:" + createHash("sha256").update(String(id)).digest("hex");
const idsOf = (list) => (list ?? []).map((row) => row?.id).sort();

// The matrix cases of this round. Rows keep the probe's public fields only.
export const ROUND_CASES = Object.freeze(
    [
        ["entry.get_in_approved_week", "GET", W + "/time-entries/{timeEntryId}"],
        ["entry.update_in_approved_week", "PUT", W + "/time-entries/{timeEntryId}"],
        ["entry.delete_in_approved_week", "DELETE", W + "/time-entries/{timeEntryId}"],
        ["entry.create_in_approved_week", "POST", W + "/time-entries"],
        ["time_off.balance_assignment_update", "PUT", W + "/time-off/balance/assignment/{balanceAssignmentId}/user/{userId}/policy/{policyId}"],
        ["time_off.balance_assignment_delete", "DELETE", W + "/time-off/balance/assignment/{balanceAssignmentId}/user/{userId}/policy/{policyId}"],
        ["invoice.item_add", "POST", W + "/invoices/{invoiceId}/items"],
        ["invoice.update", "PUT", W + "/invoices/{invoiceId}"],
        ["invoice.duplicate", "POST", W + "/invoices/{invoiceId}/duplicate"],
        ["invoice.payment_add", "POST", W + "/invoices/{invoiceId}/payments"],
        ["invoice.payments_list", "GET", W + "/invoices/{invoiceId}/payments"],
        ["invoice.payment_delete", "DELETE", W + "/invoices/{invoiceId}/payments/{paymentId}"],
        ["invoice.status_sent", "PATCH", W + "/invoices/{invoiceId}/status"],
        ["invoice.status_paid", "PATCH", W + "/invoices/{invoiceId}/status"],
        ["invoice_settings.update_same", "PUT", W + "/invoices/settings"],
        ["invoice.item_delete", "DELETE", W + "/invoices/{invoiceId}/items/{order}"],
        ["entries.list_window_day", "GET", W + "/user/{userId}/time-entries"],
        ["entries.list_window_next_day", "GET", W + "/user/{userId}/time-entries"],
        ["entries.list_window_start_inside", "GET", W + "/user/{userId}/time-entries"],
        ["entries.list_window_end_same_day", "GET", W + "/user/{userId}/time-entries"],
        ["audit_log.search", "POST", W + "/audit-log"],
        ["workspace.hourly_rate_same", "PUT", W + "/hourly-rate"],
        ["workspace.cost_rate_same", "PUT", W + "/cost-rate"],
    ].map(([id, method, route]) => Object.freeze({ id, group: "write_semantics", method, route })),
);
const CASE = new Map(ROUND_CASES.map((roundCase) => [roundCase.id, roundCase]));

// Replaces ids, e-mail addresses and the given names in a message.
export function scrubber(names) {
    return (text) => {
        if (typeof text !== "string") return text;
        const sorted = [...new Set(names.filter((name) => typeof name === "string" && name.trim().length >= 3))].sort((a, b) => b.length - a.length);
        let out = text.replace(/[0-9a-f]{24}/gi, "{id}").replace(/[^\s@"'()<>,;]+@[^\s@"'()<>,;]+\.[a-z]{2,}/gi, "{email}");
        for (const name of sorted) out = out.split(name).join("{name}");
        return out;
    };
}

// The facts of one response: only the fields its list names, each as the list says: "number", "boolean", the words it
// may hold (a word or a list of words, every one listed), or the list of a nested object. Null stays null. Anything
// else, a name, a note, an address or an id, is left out, whatever its case.
export function factsOf(value, fields) {
    if (!fields || typeof fields !== "object" || Array.isArray(fields)) throw new Error("factsOf needs the list of fields it may keep");
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const out = {};
    for (const [key, rule] of Object.entries(fields)) {
        if (!Object.hasOwn(value, key)) continue;
        const item = value[key];
        if (item === null) out[key] = null;
        else if (rule === "number" || rule === "boolean") {
            if (typeof item === rule && (rule !== "number" || Number.isFinite(item))) out[key] = item;
        } else if (Array.isArray(rule)) {
            if (typeof item === "string" && rule.includes(item)) out[key] = item;
            else if (Array.isArray(item) && item.every((entry) => rule.includes(entry))) out[key] = item;
        } else if (rule && typeof rule === "object" && typeof item === "object" && !Array.isArray(item)) out[key] = factsOf(item, rule);
    }
    return out;
}
// Field names of a fixed-schema answer (a time entry, an error body), without anything shaped like an id.
const fieldNames = (body) => (body && typeof body === "object" && !Array.isArray(body) ? Object.keys(body).filter((key) => /^[a-z][A-Za-z0-9]{0,39}$/.test(key) && !/[0-9a-f]{24}/i.test(key)).sort() : []);

const AMOUNT = Object.freeze({ amount: "number" });
const APPROVAL_STATES = Object.freeze(["PENDING", "APPROVED", "WITHDRAWN_SUBMISSION", "WITHDRAWN_APPROVAL", "REJECTED"]);
const INVOICE_FACTS = Object.freeze({
    code: "number",
    status: ["UNSENT", "SENT", "PAID", "PARTIALLY_PAID", "VOID", "OVERDUE"],
    calculationType: ["INVOICE_BASED", "ITEM_BASED"],
    taxType: ["COMPOUND", "SIMPLE", "NONE"],
    visibleZeroFields: ["TAX", "TAX_2", "DISCOUNT"],
    ...Object.fromEntries(["subtotal", "discount", "tax", "tax2", "discountAmount", "taxAmount", "tax2Amount", "amount", "paid", "balance"].map((key) => [key, "number"])),
    containsImportedTimes: "boolean",
    containsImportedExpenses: "boolean",
});
const ITEM_FACTS = Object.freeze({ order: "number", quantity: "number", unitPrice: "number", amount: "number", applyTaxes: ["TAX1", "TAX2", "TAX1TAX2", "NONE"] });
const GRANT_FACTS = Object.freeze({ balance: "number", accrued: "number", used: "number", dateRange: {} });
const BALANCE_FACTS = Object.freeze(Object.fromEntries(["balance", "total", "used", "accrued", "pending", "negativeBalanceAmount"].map((key) => [key, "number"])));
const STATE_BALANCE_FACTS = Object.freeze({ balance: "number", total: "number", used: "number" });
const RATE_FACTS = Object.freeze({ hourlyRate: AMOUNT, costRate: AMOUNT });

// The bookkeeping of a round: measured steps, matrix rows per role, and the undo actions of what the round made.
// created holds the ids of the records the round made (the invoices so far), for its cleanup and its restoration
// record; residue holds what the round leaves that no route removes.
export function createRound({ call, plan, scrub = (text) => text }) {
    const steps = [];
    const undo = [];
    const recorders = new Map();
    const created = { invoices: [] };
    const residue = [];
    const recorder = (role) => {
        if (!recorders.has(role)) recorders.set(role, createRecorder({ role, profile: "a", plan }));
        return recorders.get(role);
    };
    async function measure(step, { as, method, route, query, json, host, accept, allow, guess, caseId, facts, observed }) {
        const response = await call(method, route, { as, query, json, host, accept, label: step });
        const allowed = allow.includes(response.status);
        const body = response.body;
        const record = {
            step,
            role: ROLE_OF[as],
            method,
            route: route.replace(/[0-9a-f]{24}/g, "{id}"),
            expected: { allow, guess },
            status: response.status,
            code: Number.isInteger(body?.code) ? body.code : null,
            message: typeof body?.message === "string" ? scrub(body.message).slice(0, 300) : null,
            facts: facts ? facts(body, response) : undefined,
            verdict: !allowed ? "contradiction" : response.status === guess.status ? "as_guessed" : "allowed_other",
        };
        steps.push(record);
        if (caseId) recorder(ROLE_OF[as]).record(CASE.get(caseId), response, observed ? observed(body, response) : undefined);
        if (!allowed) throw new ProbeStop("contradiction", step + " answered " + response.status);
        return response;
    }
    // Runs the undo actions above the mark, newest first. An action that does not report ok stays for the next pass.
    async function cleanup(mark = 0) {
        const results = [];
        for (let index = undo.length - 1; index >= mark; index -= 1) {
            const { name, run } = undo[index];
            let outcome;
            try {
                outcome = await run();
            } catch (error) {
                // A stop (budget, 429, 5xx) keeps this action and the ones under it for the next cleanup pass.
                if (error instanceof ProbeStop) throw error;
                outcome = { ok: false, error: String(error?.message ?? error).slice(0, 120) };
            }
            results.push({ name, ...outcome });
            if (outcome?.ok === true) undo.splice(index, 1);
        }
        return results;
    }
    return { steps, undo, recorders, created, residue, measure, cleanup };
}

const weekOf = (sunday, weekStart) => at(sunday, Math.max(0, WEEK_DAYS.indexOf(weekStart)), 0).slice(0, 10);
export const invoiceFacts = (body) => {
    if (!body || typeof body !== "object" || Array.isArray(body)) return null;
    const items = listOf(body.items ?? body.invoiceItems ?? []).map((item) => factsOf(item, ITEM_FACTS));
    return { ...factsOf(body, INVOICE_FACTS), items };
};

// The steps, in value order. Each step undoes its own records before the next starts.
export async function approvedWeek(ctx) {
    const { r, call, users, settings } = ctx;
    const wait = ctx.sleep ?? sleep;
    // An approval request has no delete route: withdrawn, it stays in the workspace's history. Off unless asked for.
    if (!ctx.allowApprovalHistory) return { skipped: "permanent_approval_history_not_allowed" };
    if ((settings.approvalPeriod ?? "WEEKLY") !== "WEEKLY") return { skipped: "approval_period_not_weekly" };
    const week = weekOf(APPROVED_SUNDAY, settings.weekStart);
    const made = { entries: [], approval: null, approved: false };
    const entry = (day, text) => ({ start: at(week, day, 9), end: at(week, day, 10), projectId: ctx.project, description: PREFIX + " " + text });
    r.undo.push({
        name: "approved_week",
        run: async () => {
            const out = { ok: true };
            if (made.approval && made.approved) {
                out.withdrawApproval = (await call("PATCH", W + "/approval-requests/" + made.approval, { as: "team_manager", json: { state: "WITHDRAWN_APPROVAL" }, label: "cleanup:withdraw_approval" })).status;
                if (out.withdrawApproval !== 200) out.withdrawApprovalByOwner = (await call("PATCH", W + "/approval-requests/" + made.approval, { as: "owner", json: { state: "WITHDRAWN_APPROVAL" }, label: "cleanup:withdraw_approval_owner" })).status;
                if (out.withdrawApproval === 200 || out.withdrawApprovalByOwner === 200) made.approved = false;
            }
            if (made.approval) {
                const pending = await call("GET", W + "/approval-requests", { as: "owner", query: { status: "PENDING", "page-size": "200" }, label: "cleanup:pending" });
                out.pendingAfterWithdraw = listOf(pending.body).some((row) => (row.approvalRequest?.id ?? row.id) === made.approval);
                if (out.pendingAfterWithdraw) {
                    out.withdrawSubmission = (await call("PATCH", W + "/approval-requests/" + made.approval, { as: "member", json: { state: "WITHDRAWN_SUBMISSION" }, label: "cleanup:withdraw_submission" })).status;
                }
            }
            if (made.entries.length) {
                out.deleteEntries = (await call("DELETE", W + "/user/" + users.member.id + "/time-entries", { as: "owner", query: { "time-entry-ids": made.entries }, label: "cleanup:delete_entries" })).status;
            }
            const left = await call("GET", W + "/user/" + users.member.id + "/time-entries", { as: "owner", query: { start: at(week, 0, 0), end: at(week, 7, 0), "page-size": "50" }, label: "cleanup:verify_week" });
            out.entriesLeft = ok(left) ? listOf(left.body).length : -1;
            out.ok = out.entriesLeft === 0 && !made.approved;
            return out;
        },
    });
    for (const [day, text] of [[1, "approved a"], [2, "approved b"]]) {
        const response = await r.measure("g2.member_create_" + day, { as: "member", method: "POST", route: W + "/time-entries", json: entry(day, text), allow: [201], guess: { status: 201 } });
        made.entries.push(response.body.id);
    }
    const submitted = await r.measure("g2.member_submit_week", {
        as: "member",
        method: "POST",
        route: W + "/approval-requests",
        json: { period: "WEEKLY", periodStart: at(week, 0, 0) },
        allow: [201],
        guess: { status: 201 },
    });
    made.approval = submitted.body?.id ?? submitted.body?.approvalRequest?.id ?? null;
    r.residue.push("one approval request for the member's week of " + week + ": the cleanup withdraws it, and no public route deletes it");
    if (!made.approval) throw new ProbeStop("contradiction", "submission without id");
    await r.measure("g2.team_manager_approve", {
        as: "team_manager",
        method: "PATCH",
        route: W + "/approval-requests/" + made.approval,
        json: { state: "APPROVED" },
        allow: [200],
        guess: { status: 200 },
        facts: (body) => factsOf({ state: body?.status?.state ?? body?.approvalRequest?.status?.state ?? null }, { state: APPROVAL_STATES }),
    });
    made.approved = true;
    await wait(2000);
    const [first, second] = made.entries;
    await r.measure("g2.member_get_entry", {
        as: "member",
        method: "GET",
        route: W + "/time-entries/" + first,
        allow: [200],
        guess: { status: 200, note: "isLocked true and approvalRequestId set" },
        caseId: "entry.get_in_approved_week",
        facts: (body) => ({ isLocked: typeof body?.isLocked === "boolean" ? body.isLocked : null, hasApprovalRequestId: typeof body?.approvalRequestId === "string" && body.approvalRequestId.length > 0, keys: fieldNames(body) }),
        observed: (body) => (body?.isLocked === true ? "locked" : body?.isLocked === false ? "not_locked" : "no_lock_field") + (body?.approvalRequestId ? ",approval_request_set" : ",no_approval_request"),
    });
    await r.measure("g2.member_put_entry", {
        as: "member",
        method: "PUT",
        route: W + "/time-entries/" + first,
        json: entry(1, "approved a, edited by member"),
        allow: [400, 403],
        guess: { status: 400, note: "refused; wording unknown, the SDK maps only the locked-entry wording to entry_locked" },
        caseId: "entry.update_in_approved_week",
    });
    await r.measure("g2.member_delete_entry", {
        as: "member",
        method: "DELETE",
        route: W + "/time-entries/" + second,
        allow: [400, 403],
        guess: { status: 400, note: "refused like the edit" },
        caseId: "entry.delete_in_approved_week",
    });
    const created = await r.measure("g2.member_post_into_week", {
        as: "member",
        method: "POST",
        route: W + "/time-entries",
        json: entry(3, "approved c, added after approval"),
        allow: [201, 400, 403],
        guess: { status: 400, note: "low confidence: a new entry in an approved week may be refused or may land" },
        caseId: "entry.create_in_approved_week",
    });
    if (ok(created) && created.body?.id) made.entries.push(created.body.id);
    await r.measure("g2.owner_put_entry", {
        as: "owner",
        method: "PUT",
        route: W + "/time-entries/" + first,
        json: entry(1, "approved a, edited by owner"),
        allow: [200, 400, 403],
        guess: { status: 400, note: "low confidence: the owner is refused like the member" },
        caseId: "entry.update_in_approved_week",
    });
    return { week: "far past (2023-11)", entries: made.entries.length };
}

async function balanceGrant(ctx) {
    const { r, call, users } = ctx;
    const member = users.member.id;
    const policy = ctx.policy;
    const assignmentRoute = W + "/time-off/balance/assignment/user/" + member + "/policy/" + policy.id;
    const balanceOf = (body) => {
        const row = listOf(body, "balances").find((entry) => entry.policyId === policy.id);
        return row ? factsOf(row, BALANCE_FACTS) : null;
    };
    const rows = grantRows;
    const made = { granted: false };
    r.undo.push({
        name: "balance_grant",
        run: async () => {
            const out = {};
            const before = await call("GET", assignmentRoute, { as: "owner", label: "cleanup:read_grants" });
            const left = ok(before) ? rows(before.body) : null;
            out.deleted = [];
            // The pre-read was empty, so every row on this policy is the round's.
            for (const row of left ?? []) out.deleted.push((await call("DELETE", W + "/time-off/balance/assignment/" + row.id + "/user/" + member + "/policy/" + policy.id, { as: "owner", json: { note: PREFIX + " cleanup" }, label: "cleanup:delete_grant" })).status);
            if ((left ?? []).length) {
                const after = await call("GET", assignmentRoute, { as: "owner", label: "cleanup:verify_grants" });
                out.rowsLeft = ok(after) ? rows(after.body).length : -1;
            } else out.rowsLeft = left === null ? -1 : 0;
            out.ok = out.rowsLeft === 0;
            return out;
        },
    });
    await r.measure("g4.owner_grant", {
        as: "owner",
        method: "POST",
        route: W + "/time-off/balance/assignment",
        json: { policyId: policy.id, userIds: [member], balance: 1, note: PREFIX + " grant" },
        allow: [201],
        guess: { status: 201 },
    });
    made.granted = true;
    const read1 = await r.measure("g4.owner_read_grants", { as: "owner", method: "GET", route: assignmentRoute, allow: [200], guess: { status: 200, note: "one row of 1" }, facts: (body) => ({ rows: rows(body).map((row) => factsOf(row, GRANT_FACTS)) }) });
    const grant = rows(read1.body)[0];
    if (!grant?.id || rows(read1.body).length !== 1) throw new ProbeStop("contradiction", "the grant is not one row");
    const grantRoute = W + "/time-off/balance/assignment/" + grant.id + "/user/" + member + "/policy/" + policy.id;
    await r.measure("g4.owner_read_balance_after_grant", { as: "owner", method: "GET", route: W + "/time-off/balance/user/" + member, allow: [200], guess: { status: 200, note: "original + 1" }, facts: balanceOf });
    await r.measure("g4.owner_put_change_2", {
        as: "owner",
        method: "PUT",
        route: grantRoute,
        json: { balanceChange: 2, note: PREFIX + " change" },
        allow: [200, 204],
        guess: { status: 204 },
        caseId: "time_off.balance_assignment_update",
    });
    await r.measure("g4.owner_read_grants_after_put", { as: "owner", method: "GET", route: assignmentRoute, allow: [200], guess: { status: 200, note: "3 if balanceChange is a delta, 2 if it sets" }, facts: (body) => ({ rows: rows(body).map((row) => factsOf(row, GRANT_FACTS)) }) });
    await r.measure("g4.owner_read_balance_after_put", { as: "owner", method: "GET", route: W + "/time-off/balance/user/" + member, allow: [200], guess: { status: 200, note: "original + 3 if delta" }, facts: balanceOf });
    for (const as of ["member", "manager", "team_manager"]) {
        await r.measure("g4." + as + "_put", { as, method: "PUT", route: grantRoute, json: { balanceChange: 1, note: PREFIX + " role" }, allow: [403], guess: { status: 403 }, caseId: "time_off.balance_assignment_update" });
        await r.measure("g4." + as + "_delete", { as, method: "DELETE", route: grantRoute, json: { note: PREFIX + " role" }, allow: [403], guess: { status: 403 }, caseId: "time_off.balance_assignment_delete" });
    }
    await r.measure("g4.owner_delete", { as: "owner", method: "DELETE", route: grantRoute, json: { note: PREFIX + " remove" }, allow: [200, 204], guess: { status: 200 }, caseId: "time_off.balance_assignment_delete" });
    await r.measure("g4.owner_read_balance_after_delete", { as: "owner", method: "GET", route: W + "/time-off/balance/user/" + member, allow: [200], guess: { status: 200, note: "back to the original" }, facts: balanceOf });
    return { policy: policy.synthetic ? "synthetic" : "existing" };
}

export async function invoiceChain(ctx) {
    const { r, call } = ctx;
    const wait = ctx.sleep ?? sleep;
    // The invoices to remove: only those whose id the round's own create and duplicate answers gave. Any other invoice,
    // one someone made while the round ran included, is left alone and counted.
    const pending = [];
    const made = (id) => {
        pending.push(id);
        r.created.invoices.push(id);
    };
    r.undo.push({
        name: "invoices",
        run: async () => {
            const out = { deleted: [] };
            for (const id of [...pending]) {
                let status = (await call("DELETE", W + "/invoices/" + id, { as: "owner", label: "cleanup:delete_invoice" })).status;
                const entry = { first: status };
                if (status >= 300 && status !== 404) {
                    entry.void = (await call("PATCH", W + "/invoices/" + id + "/status", { as: "owner", json: { invoiceStatus: "VOID" }, label: "cleanup:void_invoice" })).status;
                    status = (await call("DELETE", W + "/invoices/" + id, { as: "owner", label: "cleanup:delete_invoice_after_void" })).status;
                    entry.after = status;
                }
                out.deleted.push(entry);
                if (status < 300 || status === 404) pending.splice(pending.indexOf(id), 1);
            }
            // Checked by id: every original invoice is still there, and none of the round's is.
            const list = await call("GET", W + "/invoices", { as: "owner", query: { "page-size": "100" }, label: "cleanup:verify_invoices" });
            const now = ok(list) ? idsOf(listOf(list.body, "invoices")) : null;
            const original = idsOf(ctx.original.invoiceList);
            out.count = now === null ? -1 : now.length;
            out.originalsMissing = now === null ? -1 : original.filter((id) => !now.includes(id)).length;
            out.roundLeft = now === null ? -1 : r.created.invoices.filter((id) => now.includes(id)).length;
            out.otherNew = now === null ? -1 : now.filter((id) => !original.includes(id) && !r.created.invoices.includes(id)).length;
            out.ok = pending.length === 0 && out.originalsMissing === 0 && out.roundLeft === 0;
            return out;
        },
    });
    const today = new Date().toISOString().slice(0, 10);
    const head = { clientId: ctx.client.id, currency: ctx.currency, number: "ZZ-C2-" + ctx.run, issuedDate: today + "T00:00:00Z", dueDate: at(today, 30, 0) };
    const created = await r.measure("g3.owner_create_invoice", { as: "owner", method: "POST", route: W + "/invoices", json: head, allow: [201], guess: { status: 201 }, facts: invoiceFacts });
    const id = created.body?.id;
    if (!id) throw new ProbeStop("contradiction", "invoice without id");
    made(id);
    await wait(4000);
    const route = W + "/invoices/" + id;
    const item = { applyTaxes: "NONE", description: PREFIX + " item", itemType: ctx.itemType, quantity: 150, unitPrice: 123456 };
    const added = await r.measure("g3.owner_add_item", {
        as: "owner",
        method: "POST",
        route: route + "/items",
        json: item,
        allow: [200, 201, 404],
        guess: { status: 200, note: "quantity 150 = 1.50 and unitPrice 123456 = 1234.56 minor (wire = minor x100): amount 1851.84 minor, so 1852 rounded half up" },
        caseId: "invoice.item_add",
        facts: invoiceFacts,
    });
    const hasItem = ok(added);
    for (const as of ["member", "manager", "team_manager"]) {
        await r.measure("g3." + as + "_add_item", { as, method: "POST", route: route + "/items", json: item, allow: [403], guess: { status: 403 }, caseId: "invoice.item_add" });
    }
    await r.measure("g3.owner_read_after_item", { as: "owner", method: "GET", route, allow: [200], guess: { status: 200 }, facts: invoiceFacts });
    await r.measure("g3.owner_put_invoice_tax", {
        as: "owner",
        method: "PUT",
        route,
        json: { ...head, taxPercent: 10, taxType: "SIMPLE", visibleZeroFields: ["TAX"], note: PREFIX, subject: PREFIX },
        allow: [200],
        guess: { status: 200, note: "the item's applyTaxes NONE becomes TAX1 (memory claim)" },
        caseId: "invoice.update",
        facts: invoiceFacts,
    });
    await r.measure("g3.owner_read_after_put", { as: "owner", method: "GET", route, allow: [200], guess: { status: 200, note: "item applyTaxes TAX1; taxAmount 10% of the subtotal" }, facts: invoiceFacts });
    const duplicate = await r.measure("g3.owner_duplicate", { as: "owner", method: "POST", route: route + "/duplicate", allow: [200, 201], guess: { status: 201 }, caseId: "invoice.duplicate", facts: invoiceFacts });
    // A duplicate the round cannot name would stay: stop, and let the end state show it.
    if (!duplicate.body?.id) throw new ProbeStop("contradiction", "duplicate without id");
    made(duplicate.body.id);
    await r.measure("g3.owner_add_payment", {
        as: "owner",
        method: "POST",
        route: route + "/payments",
        json: { amount: 1001, note: PREFIX + " payment", paymentDate: today + "T00:00:00Z" },
        allow: [200, 201, 400],
        guess: { status: 201, note: "amount 1001 = 10.01 in minor units" },
        caseId: "invoice.payment_add",
        facts: invoiceFacts,
    });
    const payments = await r.measure("g3.owner_list_payments", {
        as: "owner",
        method: "GET",
        route: route + "/payments",
        allow: [200],
        guess: { status: 200, note: "one payment of 1001" },
        caseId: "invoice.payments_list",
        facts: (body) => ({ payments: listOf(body, "payments", "content").map((row) => factsOf(row, AMOUNT)) }),
    });
    const payment = listOf(payments.body, "payments", "content")[0];
    if (payment?.id) {
        await r.measure("g3.owner_delete_payment", { as: "owner", method: "DELETE", route: route + "/payments/" + payment.id, allow: [200, 204], guess: { status: 200 }, caseId: "invoice.payment_delete", facts: invoiceFacts });
    }
    await r.measure("g3.owner_status_sent", { as: "owner", method: "PATCH", route: route + "/status", json: { invoiceStatus: "SENT" }, allow: [200, 204], guess: { status: 200 }, caseId: "invoice.status_sent", facts: invoiceFacts });
    await r.measure("g3.owner_status_paid", {
        as: "owner",
        method: "PATCH",
        route: route + "/status",
        json: { invoiceStatus: "PAID" },
        allow: [200, 204, 400],
        guess: { status: 400, note: "manual PAID refused (memory claim)" },
        caseId: "invoice.status_paid",
        facts: invoiceFacts,
    });
    if (ctx.settingsSendable) {
        await r.measure("g3.owner_settings_put_same", {
            as: "owner",
            method: "PUT",
            route: W + "/invoices/settings",
            json: ctx.original.settingsBody,
            allow: [200, 204],
            guess: { status: 200 },
            caseId: "invoice_settings.update_same",
        });
    }
    if (hasItem) {
        const read = await call("GET", route, { as: "owner", label: "g3.owner_read_item_order" });
        const order = listOf(read.body?.items ?? read.body?.invoiceItems ?? [])[0]?.order;
        if (order !== undefined) {
            await r.measure("g3.owner_delete_item", { as: "owner", method: "DELETE", route: route + "/items/" + order, allow: [200, 204], guess: { status: 200 }, caseId: "invoice.item_delete", facts: invoiceFacts });
        }
    }
    return { itemAdded: hasItem, settingsPut: ctx.settingsSendable };
}

async function entryWindow(ctx) {
    const { r, call, users } = ctx;
    const owner = users.owner.id;
    const made = { entry: null };
    r.undo.push({
        name: "window_entry",
        run: async () => {
            const out = {};
            if (made.entry) out.delete = (await call("DELETE", W + "/time-entries/" + made.entry, { as: "owner", label: "cleanup:delete_window_entry" })).status;
            const left = await call("GET", W + "/user/" + owner + "/time-entries", { as: "owner", query: { start: at(WINDOW_DAY, -1, 0), end: at(WINDOW_DAY, 2, 0) }, label: "cleanup:verify_window" });
            out.entriesLeft = ok(left) ? listOf(left.body).length : -1;
            out.ok = out.entriesLeft === ctx.original.windowEntries;
            return out;
        },
    });
    const created = await r.measure("window.owner_create_entry", {
        as: "owner",
        method: "POST",
        route: W + "/time-entries",
        json: { start: at(WINDOW_DAY, 0, 10), end: at(WINDOW_DAY, 0, 11), projectId: ctx.project, description: PREFIX + " window" },
        allow: [201],
        guess: { status: 201 },
    });
    made.entry = created.body?.id;
    const listed = (body) => (listOf(body).some((row) => row.id === made.entry) ? "listed" : "not_listed");
    const windows = [
        ["entries.list_window_day", at(WINDOW_DAY, 0, 0), at(WINDOW_DAY, 0, 23, 59, 59), "listed if the end is exact; Harvest saw it missing"],
        ["entries.list_window_next_day", at(WINDOW_DAY, 0, 0), at(WINDOW_DAY, 1, 0), "listed"],
        ["entries.list_window_start_inside", at(WINDOW_DAY, 0, 10, 30), at(WINDOW_DAY, 1, 0), "not listed if start is exact; listed if start is cut back to the day"],
        ["entries.list_window_end_same_day", at(WINDOW_DAY, 0, 0), at(WINDOW_DAY, 0, 11, 30), "listed if the end is exact"],
    ];
    const seen = {};
    for (const [caseId, start, end, note] of windows) {
        const response = await r.measure("window." + caseId.split(".")[1], {
            as: "owner",
            method: "GET",
            route: W + "/user/" + owner + "/time-entries",
            query: { start, end },
            allow: [200],
            guess: { status: 200, note },
            caseId,
            facts: (body) => ({ window: [start, end], listed: listed(body) === "listed" }),
            observed: listed,
        });
        seen[caseId] = listed(response.body);
    }
    return { timeZone: users.owner.timeZone, seen };
}

async function auditAndRates(ctx) {
    const { r, users, workspace } = ctx;
    await r.measure("g8.owner_audit_log", {
        as: "owner",
        method: "POST",
        route: W + "/audit-log",
        host: AUDIT,
        accept: [401],
        json: { actions: ["CREATE_TIME_PERSONAL_MANUAL"], authors: { contains: "CONTAINS", authorIds: [users.owner.id] }, start: at(WINDOW_DAY, 0, 0), end: at(WINDOW_DAY, 1, 0), page: 1, "page-size": 1 },
        allow: [200, 401, 403],
        guess: { status: 401, note: "measured 401 before on this plan; body not kept then" },
        caseId: "audit_log.search",
        facts: (body) => ({ keys: fieldNames(body) }),
    });
    const hourly = workspace.hourlyRate;
    const cost = workspace.costRate;
    const out = {};
    if (hourly && Number.isInteger(hourly.amount)) {
        await r.measure("g10.owner_hourly_rate_same", {
            as: "owner",
            method: "PUT",
            route: W + "/hourly-rate",
            json: { amount: hourly.amount, ...(hourly.currency ? { currency: hourly.currency } : {}) },
            allow: [200],
            guess: { status: 200, note: "same value, no since: nothing changes" },
            caseId: "workspace.hourly_rate_same",
            facts: (body) => factsOf(body, RATE_FACTS),
        });
        out.hourly = true;
    } else out.hourly = "skipped_no_rate";
    if (cost && Number.isInteger(cost.amount)) {
        await r.measure("g10.owner_cost_rate_same", {
            as: "owner",
            method: "PUT",
            route: W + "/cost-rate",
            json: { amount: cost.amount },
            allow: [200],
            guess: { status: 200 },
            caseId: "workspace.cost_rate_same",
            facts: (body) => factsOf(body, RATE_FACTS),
        });
        out.cost = true;
    } else out.cost = "skipped_null_rate";
    return out;
}

// The state that the round must leave as it found it, read through the given call. Values that could identify anyone
// are kept as hashes or counts.
async function readState(call, ctx, label) {
    const get = async (route, query, host) => {
        const response = await call("GET", route, { as: "owner", query, host, label });
        if (!ok(response)) throw new ProbeStop("state_read_failed", route.replace(/[0-9a-f]{24}/g, "{id}") + " " + response.status);
        return response.body;
    };
    const workspace = await get(W);
    const usersBody = await get(W + "/users", { "include-roles": "true", "page-size": "100" });
    const known = new Map(ACCOUNTS.map((account) => [ctx.users[account].id, account]));
    let other = 0;
    const roles = listOf(usersBody)
        .map((user) => ({
            who: known.get(user.id) ?? "other-" + ++other,
            status: user.status ?? null,
            roles: (user.roles ?? []).map((role) => ({ role: role.role, entities: sha((role.entities ?? []).map((entity) => entity.id).sort()), entityCount: (role.entities ?? []).length })).sort((a, b) => a.role.localeCompare(b.role)),
        }))
        .sort((a, b) => a.who.localeCompare(b.who));
    const pending = await get(W + "/approval-requests", { status: "PENDING", "page-size": "200" });
    const approved = await get(W + "/approval-requests", { status: "APPROVED", "page-size": "200" });
    const week = weekOf(APPROVED_SUNDAY, workspace.workspaceSettings?.weekStart ?? "MONDAY");
    const weekEntries = await get(W + "/user/" + ctx.users.member.id + "/time-entries", { start: at(week, 0, 0), end: at(week, 7, 0), "page-size": "50" });
    const windowEntries = await get(W + "/user/" + ctx.users.owner.id + "/time-entries", { start: at(WINDOW_DAY, -1, 0), end: at(WINDOW_DAY, 2, 0), "page-size": "50" });
    const invoices = await get(W + "/invoices", { "page-size": "100" });
    const settingsBody = await get(W + "/invoices/settings");
    const policyList = listOf(await get(W + "/time-off/policies", { "page-size": "200" }));
    const state = {
        workspace,
        settingsHash: sha({ workspaceSettings: workspace.workspaceSettings, hourlyRate: workspace.hourlyRate, costRate: workspace.costRate }),
        roles,
        rolesHash: sha(roles),
        pendingApprovals: listOf(pending).length,
        approvedApprovals: listOf(approved).length,
        weekEntries: listOf(weekEntries).length,
        windowEntries: listOf(windowEntries).length,
        invoices: listOf(invoices, "invoices").length,
        invoiceList: listOf(invoices, "invoices"),
        settingsBody,
        invoiceSettingsHash: sha(settingsBody),
        policyList,
        roundPolicies: policyList.filter((row) => String(row.name).startsWith(PREFIX)).length,
    };
    // A synthetic policy is gone after the round; its absence is checked through roundPolicies instead.
    if (ctx.policy && !ctx.policy.synthetic) {
        state.grantRows = grantRows(await get(W + "/time-off/balance/assignment/user/" + ctx.users.member.id + "/policy/" + ctx.policy.id)).length;
        const balances = await get(W + "/time-off/balance/user/" + ctx.users.member.id);
        state.balance = factsOf(listOf(balances, "balances").find((row) => row.policyId === ctx.policy.id) ?? {}, STATE_BALANCE_FACTS);
    }
    return state;
}

const redactState = (state) => ({
    plan: state.workspace.featureSubscriptionType ?? null,
    settings: {
        weekStart: state.workspace.workspaceSettings?.weekStart ?? null,
        forceProjects: state.workspace.workspaceSettings?.forceProjects ?? null,
        approvalEnabled: state.workspace.workspaceSettings?.approvalSettings?.approvalEnabled ?? null,
        approvalPeriod: state.workspace.workspaceSettings?.approvalSettings?.approvalPeriod ?? null,
        approvalRoles: state.workspace.workspaceSettings?.approvalSettings?.approvalRoles ?? null,
        lockTimeEntries: state.workspace.workspaceSettings?.lockTimeEntries ?? null,
        workingDays: canonical(state.workspace.workspaceSettings?.workingDays ?? null),
        hourlyRate: factsOf(state.workspace.hourlyRate ?? {}, AMOUNT),
        costRate: state.workspace.costRate ? factsOf(state.workspace.costRate, AMOUNT) : null,
        hash: state.settingsHash,
    },
    roles: state.roles,
    rolesHash: state.rolesHash,
    counts: {
        pendingApprovals: state.pendingApprovals,
        approvedApprovals: state.approvedApprovals,
        memberEntriesInRoundWeek: state.weekEntries,
        ownerEntriesAroundWindowDay: state.windowEntries,
        invoices: state.invoices,
        memberGrantRowsOnRoundPolicy: state.grantRows ?? null,
        roundPolicies: state.roundPolicies,
    },
    memberBalanceOnRoundPolicy: state.balance ?? null,
    invoiceSettingsHash: state.invoiceSettingsHash,
    invoiceIdsHash: sha(idsOf(state.invoiceList)),
});

export function compareStates(before, after) {
    const checks = {
        settings: before.settingsHash === after.settingsHash,
        roles: before.rolesHash === after.rolesHash,
        pendingApprovals: before.pendingApprovals === after.pendingApprovals,
        approvedApprovals: before.approvedApprovals === after.approvedApprovals,
        memberEntriesInRoundWeek: before.weekEntries === after.weekEntries,
        ownerEntriesAroundWindowDay: before.windowEntries === after.windowEntries,
        invoices: before.invoices === after.invoices,
        // The same invoices, not only as many: an original replaced by another keeps the count.
        invoiceIds: JSON.stringify(idsOf(before.invoiceList)) === JSON.stringify(idsOf(after.invoiceList)),
        invoiceSettings: before.invoiceSettingsHash === after.invoiceSettingsHash,
        grantRows: before.grantRows === after.grantRows,
        roundPolicies: before.roundPolicies === after.roundPolicies,
        balance: JSON.stringify(before.balance) === JSON.stringify(after.balance),
    };
    const settingsKeysChanged = Object.keys({ ...before.workspace.workspaceSettings, ...after.workspace.workspaceSettings }).filter(
        (key) => JSON.stringify(canonical(before.workspace.workspaceSettings?.[key])) !== JSON.stringify(canonical(after.workspace.workspaceSettings?.[key])),
    );
    return { equal: Object.values(checks).every(Boolean), checks, settingsKeysChanged };
}

// Whether the settings read can go back unchanged: only the three keys of the request, and inside them only known keys.
const SETTINGS_KEYS = {
    defaults: ["companyId", "dueDays", "itemTypeId", "notes", "subject", "tax2Percent", "taxPercent", "taxType"],
    exportFields: ["itemType", "quantity", "rtl", "tax", "tax2", "unitPrice"],
    labels: ["amount", "billFrom", "billTo", "description", "discount", "dueDate", "issueDate", "itemType", "notes", "paid", "quantity", "subtotal", "tax", "tax2", "total", "totalAmountDue", "unitPrice"],
};
export function settingsSendable(body) {
    if (!body || typeof body !== "object") return { sendable: false, extra: ["not_an_object"] };
    const extra = [];
    for (const [key, value] of Object.entries(body)) {
        if (!(key in SETTINGS_KEYS)) extra.push(key);
        else if (value && typeof value === "object") for (const inner of Object.keys(value)) if (!SETTINGS_KEYS[key].includes(inner)) extra.push(key + "." + inner);
    }
    return { sendable: extra.length === 0 && "labels" in body, extra };
}

function option(args, name) {
    const index = args.indexOf("--" + name);
    return index === -1 ? undefined : args[index + 1];
}

// The options that bound what the round sends, read before its first request: a budget, reserve or interval that is
// not a whole number, or that loosens LIMITS, stops the round here.
export function roundOptions(args) {
    const whole = (name, fallback) => {
        if (!args.includes("--" + name)) return fallback;
        const raw = option(args, name);
        if (typeof raw !== "string" || !/^\d{1,9}$/.test(raw)) throw new ProbeStop("invalid_limits", "--" + name + " " + raw);
        return Number(raw);
    };
    const budget = whole("budget", LIMITS.budget);
    const reserve = whole("reserve", LIMITS.reserve);
    const minIntervalMs = whole("interval", LIMITS.minIntervalMs);
    if (budget > LIMITS.budget) throw new ProbeStop("invalid_limits", "--budget above " + LIMITS.budget);
    if (reserve < LIMITS.reserve) throw new ProbeStop("invalid_limits", "--reserve below " + LIMITS.reserve);
    if (reserve >= budget) throw new ProbeStop("invalid_limits", "--reserve not below --budget");
    if (minIntervalMs < LIMITS.minIntervalMs) throw new ProbeStop("invalid_limits", "--interval below " + LIMITS.minIntervalMs);
    return { budget, reserve, minIntervalMs, allowApprovalHistory: args.includes(APPROVAL_HISTORY_FLAG) };
}

// Runs the steps in order; each removes its own records before the next starts. A record its cleanup could not remove
// stops the measuring, and stays for the final cleanup.
export async function measureSteps(round, steps, ctx, results) {
    const mark = round.undo.length;
    for (const [name, run] of steps) {
        results[name] = await run(ctx);
        results[name].cleanup = await round.cleanup(mark);
        if (round.undo.length > mark) throw new ProbeStop("cleanup_failed", round.undo.slice(mark).map((entry) => entry.name).join(","));
    }
}

// Up to three passes over what is left, 30 s apart (the first one too after a 429, a 5xx or a network error). The
// restoration fails when an undo action is still left after them.
export async function finalCleanup(round, { stopped = null, sleep: wait = sleep } = {}) {
    const results = [];
    for (let pass = 0; pass < 3 && round.undo.length; pass += 1) {
        if (pass > 0 || (stopped && ["rate_limited", "server_error", "network_error"].includes(stopped.reason))) await wait(30000);
        try {
            results.push(...(await round.cleanup()));
        } catch (error) {
            results.push({ pass, stoppedBy: error instanceof ProbeStop ? error.reason : String(error) });
            if (error instanceof ProbeStop && error.reason === "budget_exhausted") break;
        }
    }
    const undoLeft = round.undo.map((entry) => entry.name);
    return { results, undoLeft, restoration: undoLeft.length ? "failed" : "complete" };
}

// The round's rows into the matrix, as group write_semantics of profile a measured on the given day; the probe groups
// keep their own days.
export function mergeRound(matrix, recorders, { workspace, measuredOn }) {
    let merged = matrix;
    for (const [role, recorder] of recorders) {
        merged = mergeMatrix(merged, { role, profile: "a", plan: merged?.plan ?? null, groups: ["write_semantics"], rows: recorder.rows, workspace, measuredOn });
    }
    return merged;
}

async function main() {
    const args = process.argv.slice(2);
    const options = roundOptions(args);
    const { workspaceId, keys } = readEnvironment(process.env);
    for (const account of ACCOUNTS) if (!keys[account]) throw new ProbeStop("key_missing", account);
    const stateFile = option(args, "state");
    const outDir = option(args, "out");
    const ledgerFile = option(args, "ledger");
    if (!stateFile || !outDir || !ledgerFile) throw new ProbeStop("usage", "--state, --out and --ledger are required");
    const probeState = JSON.parse(fs.readFileSync(stateFile, "utf8"));
    if (!probeState.openProject) throw new ProbeStop("open_project_missing");
    const matrixFile = option(args, "matrix");
    const client = createPacedClient({
        budget: options.budget,
        reserve: options.reserve,
        minIntervalMs: options.minIntervalMs,
        retryServerError: false,
        onRequest: (line) => fs.appendFileSync(ledgerFile, JSON.stringify(line) + "\n", { mode: 0o600 }),
    });
    const call = createCaller({ client, workspaceId, keys, role: "owner" });
    const write = (name, value) => fs.writeFileSync(path.join(outDir, name), JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
    const ctx = { call, users: {}, project: probeState.openProject, run: Math.random().toString(36).slice(2, 7), allowApprovalHistory: options.allowApprovalHistory };
    const report = { startedAt: new Date().toISOString(), preflight: {}, results: {}, stopped: null };
    let round = null;
    let original = null;
    try {
        // Preflight: no write before the workspace, the plan, the four keys and the roles are what this round expects.
        const workspaceRead = await call("GET", W, { as: "owner", label: "preflight:workspace" });
        if (!ok(workspaceRead) || workspaceRead.body?.id !== workspaceId) throw new ProbeStop("preflight", "workspace read " + workspaceRead.status);
        const plan = typeof workspaceRead.body.featureSubscriptionType === "string" ? workspaceRead.body.featureSubscriptionType : (workspaceRead.body.featureSubscriptionType?.type ?? null);
        report.preflight.plan = plan;
        report.preflight.pinnedRoleTestWorkspace = true;
        report.preflight.approvalHistoryAllowed = options.allowApprovalHistory;
        if (plan !== "TRIAL") throw new ProbeStop("preflight", "plan " + plan);
        for (const account of ACCOUNTS) {
            const who = await call("GET", "/user", { as: account, label: "preflight:user" });
            const theirs = ok(who) && (who.body.activeWorkspace === workspaceId || who.body.defaultWorkspace === workspaceId || (who.body.memberships ?? []).some((row) => row.targetId === workspaceId));
            report.preflight[account] = { status: who.status, workspaceIsTheirs: theirs };
            if (!theirs) throw new ProbeStop("preflight", account + " key");
            ctx.users[account] = { id: who.body.id, name: who.body.name, email: who.body.email, timeZone: who.body.settings?.timeZone ?? null, weekStart: who.body.settings?.weekStart ?? null };
        }
        if (new Set(ACCOUNTS.map((account) => ctx.users[account].id)).size !== ACCOUNTS.length) throw new ProbeStop("preflight", "two keys of one user");
        for (const account of ["owner", "member", "manager"]) if (probeState.users?.[account] && probeState.users[account] !== ctx.users[account].id) throw new ProbeStop("preflight", "state file of another user set");
        const names = [...ACCOUNTS.flatMap((account) => [ctx.users[account].name, ctx.users[account].email]), workspaceRead.body.name];
        round = createRound({ call, plan, scrub: scrubber(names) });
        original = await readState(call, ctx, "original");
        const roleOf = (account) => original.roles.find((row) => row.who === account)?.roles.map((role) => role.role) ?? [];
        report.preflight.roles = Object.fromEntries(ACCOUNTS.map((account) => [account, roleOf(account)]));
        if (!roleOf("manager").includes("PROJECT_MANAGER") || !roleOf("team_manager").includes("TEAM_MANAGER") || roleOf("member").length) throw new ProbeStop("preflight", "role set differs from profile a");
        if (original.weekEntries !== 0) throw new ProbeStop("preflight", "the round week holds entries");
        // One page of 100 must hold every invoice, or the cleanup could not check them all by id.
        if (original.invoiceList.length >= 100) throw new ProbeStop("preflight", "100 invoices or more");
        ctx.original = original;
        ctx.workspace = original.workspace;
        ctx.settings = { weekStart: original.workspace.workspaceSettings?.weekStart ?? "MONDAY", approvalPeriod: original.workspace.workspaceSettings?.approvalSettings?.approvalPeriod ?? "WEEKLY" };
        ctx.currency = (original.workspace.currencies ?? []).find((row) => row.isDefault)?.code ?? original.workspace.hourlyRate?.currency ?? "USD";
        // Fixtures the steps need: a policy whose grants of the member are empty, a client, an item type.
        const candidate = original.policyList.find((row) => row.status === "ACTIVE" && !row.archived && !String(row.name).startsWith("zz-") && (row.everyoneIncludingNew || (row.users?.ids ?? []).includes(ctx.users.member.id)));
        if (candidate) {
            const grants = await call("GET", W + "/time-off/balance/assignment/user/" + ctx.users.member.id + "/policy/" + candidate.id, { as: "owner", label: "original:grants" });
            if (ok(grants) && grantRows(grants.body).length === 0) ctx.policy = { id: candidate.id, synthetic: false };
        }
        if (!ctx.policy) {
            const made = await call("POST", W + "/time-off/policies", {
                as: "owner",
                label: "original:synthetic_policy",
                json: { name: PREFIX + " " + ctx.run, timeUnit: "DAYS", allowNegativeBalance: true, everyoneIncludingNew: true, color: "#8BC34A", approve: { requiresApproval: true, teamManagers: true, specificMembers: false, userIds: [] }, users: { contains: "CONTAINS", ids: [], status: "ALL" }, userGroups: { contains: "CONTAINS", ids: [], status: "ALL" } },
            });
            if (!ok(made)) throw new ProbeStop("preflight", "synthetic policy " + made.status);
            ctx.policy = { id: made.body.id, synthetic: true };
            round.undo.push({
                name: "synthetic_policy",
                run: async () => {
                    const archive = (await call("PATCH", W + "/time-off/policies/" + ctx.policy.id, { as: "owner", json: { status: "ARCHIVED" }, label: "cleanup:archive_policy" })).status;
                    const deleted = (await call("DELETE", W + "/time-off/policies/" + ctx.policy.id, { as: "owner", label: "cleanup:delete_policy" })).status;
                    return { ok: deleted < 300, archive, deleted };
                },
            });
        }
        if (!ctx.policy.synthetic) {
            original.grantRows = 0;
            const balances = await call("GET", W + "/time-off/balance/user/" + ctx.users.member.id, { as: "owner", label: "original:balance" });
            original.balance = factsOf(listOf(balances.body, "balances").find((row) => row.policyId === ctx.policy.id) ?? {}, STATE_BALANCE_FACTS);
        }
        const clients = await call("GET", W + "/clients", { as: "owner", query: { archived: "false", "page-size": "50" }, label: "original:clients" });
        ctx.client = listOf(clients.body).find((row) => !row.archived) ?? null;
        if (ctx.client) names.push(ctx.client.name);
        ctx.itemType = "Service";
        if (original.invoiceList[0]?.id) {
            const existing = await call("GET", W + "/invoices/" + original.invoiceList[0].id, { as: "owner", label: "original:existing_invoice" });
            ctx.itemType = listOf(existing.body?.items ?? existing.body?.invoiceItems ?? [])[0]?.itemType ?? ctx.itemType;
        }
        const sendable = settingsSendable(original.settingsBody);
        ctx.settingsSendable = sendable.sendable;
        report.preflight.invoiceSettingsSendable = sendable;
        report.preflight.fixtures = { policy: ctx.policy.synthetic ? "synthetic" : "existing", client: Boolean(ctx.client), itemTypeFromExistingInvoice: ctx.itemType !== "Service" };
        write("C2-original-state.json", { recordedAt: new Date().toISOString(), workspace: workspaceFingerprint(workspaceId), timeZones: Object.fromEntries(ACCOUNTS.map((account) => [account, ctx.users[account].timeZone])), ...redactState(original) });
        ctx.r = round;
        const steps = [
            ["approved_week", approvedWeek],
            ["balance_grant", balanceGrant],
            ["invoice_chain", ctx.client ? invoiceChain : async () => ({ skipped: "no_client" })],
            ["entry_window", entryWindow],
            ["audit_and_rates", auditAndRates],
        ];
        // The fixtures made above stay until the end; each step removes its own records before the next starts.
        await measureSteps(round, steps, ctx, report.results);
    } catch (error) {
        report.stopped = error instanceof ProbeStop ? { reason: error.reason, detail: error.message } : { reason: "error", detail: String(error?.stack ?? error).slice(0, 400) };
    }
    client.startCleanup();
    let cleanup = null;
    if (round) {
        cleanup = await finalCleanup(round, { stopped: report.stopped });
        report.finalCleanup = cleanup.results;
        report.undoLeft = cleanup.undoLeft;
    }
    let restoration = null;
    if (original) {
        try {
            const after = await readState(call, ctx, "verify");
            restoration = { verifiedAt: new Date().toISOString(), ...compareStates(original, after), before: redactState(original), after: redactState(after) };
        } catch (error) {
            restoration = { verifiedAt: new Date().toISOString(), equal: false, error: error instanceof ProbeStop ? error.message : String(error).slice(0, 200) };
        }
        // An undo action still left fails the restoration, whatever the end state reads.
        restoration.cleanup = { result: cleanup.restoration, undoLeft: cleanup.undoLeft };
        restoration.result = restoration.equal && cleanup.restoration === "complete" ? "restored" : "failed_restoration";
        restoration.created = { invoices: round.created.invoices.map(fingerprint) };
        restoration.residue = round.residue;
        write("C2-restoration.json", restoration);
    }
    report.requests = client.count;
    if (round) {
        write("C2-steps.json", { ...report, steps: round.steps });
        if (matrixFile && round.recorders.size) {
            let matrix = null;
            try {
                matrix = JSON.parse(fs.readFileSync(matrixFile, "utf8"));
            } catch (error) {
                if (error?.code !== "ENOENT") throw error;
            }
            const merged = mergeRound(matrix, round.recorders, { workspace: workspaceFingerprint(workspaceId), measuredOn: new Date().toISOString().slice(0, 10) });
            fs.writeFileSync(matrixFile, JSON.stringify(merged, null, 2) + "\n");
        }
    }
    console.log(JSON.stringify({ requests: client.count, stopped: report.stopped, restored: restoration?.result ?? (cleanup?.restoration === "failed" ? "failed_restoration" : null) }));
    if (report.stopped?.reason !== "contradiction" && report.stopped) process.exitCode = 1;
    if ((restoration && restoration.result !== "restored") || cleanup?.restoration === "failed") process.exitCode = 2;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
    main().catch((error) => {
        console.error(error instanceof ProbeStop ? "write-semantics-round stopped: " + error.message : error);
        process.exitCode = 1;
    });
}
