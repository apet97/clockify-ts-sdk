import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { entryLacks } from "../timer.js";
import { timeEntryUpdate } from "../updates.js";
import { decodeWebhookPayload, WEBHOOK_PAYLOAD_EVIDENCE } from "../webhook-codecs.js";
import { CLOCKIFY_WEBHOOK_EVENT_NAMES, type WebhookEventName } from "../webhook-events.js";
import { constructEvent } from "../webhooks.js";

// Redacted live deliveries from the developer workspace, one file per event (2026-12-20).
const DIR = join(dirname(fileURLToPath(import.meta.url)), "../../spec/evidence/webhook-deliveries");

interface Delivery {
    source: string;
    expectedToken: string;
    headers: Record<string, string> & { "Clockify-Webhook-Event-Type": WebhookEventName };
    payload: Record<string, unknown>;
}

const deliveries = readdirSync(DIR)
    .filter((file) => file.endsWith(".json"))
    .map((file) => ({ file, ...(JSON.parse(readFileSync(join(DIR, file), "utf8")) as Delivery) }));

const WITHOUT_WORKSPACE: WebhookEventName[] = [
    "NEW_INVOICE", "INVOICE_UPDATED", "USER_ACTIVATED_ON_WORKSPACE", "USER_DEACTIVATED_ON_WORKSPACE",
];

describe("recorded webhook deliveries", () => {
    it("hold one live delivery per file, named after its event", () => {
        expect(deliveries).toHaveLength(38);
        for (const { file, source, headers } of deliveries) {
            expect(source).toMatch(/^recorded from a live delivery/);
            expect(file).toBe(headers["Clockify-Webhook-Event-Type"].toLowerCase().replaceAll("_", "-") + ".json");
            expect(CLOCKIFY_WEBHOOK_EVENT_NAMES).toContain(headers["Clockify-Webhook-Event-Type"]);
        }
    });

    it.each(deliveries)("$file decodes as recorded evidence and parses with its token", ({ headers, payload, expectedToken }) => {
        const event = headers["Clockify-Webhook-Event-Type"];
        expect(decodeWebhookPayload(event, payload)).toEqual({ ok: true, event, payload, evidence: "recorded" });
        // Invoice and user deliveries carry no top-level workspaceId; the workspace check still accepts them.
        expect(decodeWebhookPayload(event, payload, { workspaceId: "0123456789abcdef01234567" })).toEqual({
            ok: true, event, payload, evidence: "recorded",
        });
        expect(Object.hasOwn(payload, "workspaceId")).toBe(!WITHOUT_WORKSPACE.includes(event));
        expect(decodeWebhookPayload(event, { ...payload, workspaceId: "ffffffffffffffffffffffff" }, {
            workspaceId: "0123456789abcdef01234567",
        })).toMatchObject({ ok: false, reason: "workspace-mismatch" });
        expect(WEBHOOK_PAYLOAD_EVIDENCE[event]).toBe("recorded");
        expect(constructEvent({ headers, payload: JSON.stringify(payload), expectedToken })).toEqual({ ...payload, event });
    });

    it("pin the shapes the earlier codecs rejected", () => {
        const of = (event: WebhookEventName) => deliveries.find((item) => item.headers["Clockify-Webhook-Event-Type"] === event)!.payload;
        expect(of("ASSIGNMENT_CREATED")).toMatchObject({ id: expect.any(String) });
        expect(of("ASSIGNMENT_CREATED")).not.toHaveProperty("assignmentId");
        expect(of("EXPENSE_UPDATED")).toMatchObject({ id: expect.any(String), total: expect.any(Number) });
        expect(of("EXPENSE_UPDATED")).not.toHaveProperty("expenseId");
        expect(of("TIME_OFF_REQUESTED")).toMatchObject({ timeOffPeriod: { halfDay: false } });
        expect(of("TIME_OFF_REQUESTED")).not.toHaveProperty("halfDay");
        expect(of("APPROVAL_REQUEST_STATUS_UPDATED")).toMatchObject({ owner: { timeZone: expect.any(String) }, status: { note: null } });
        expect(of("BILLABLE_RATE_UPDATED")).toMatchObject({ modifiedEntity: { costRate: null } });
        expect(of("NEW_INVOICE")).not.toHaveProperty("clientName");
        expect(of("NEW_PROJECT")).toMatchObject({ hourlyRate: { amount: expect.any(Number) } });
        expect(of("NEW_PROJECT")).not.toHaveProperty("hourlyRate.currency");
    });
});

// Each change of one run with every delivery it raised, read from Clockify's delivery log (2026-12-22).
const LOG = join(DIR, "../webhook-log");
interface Logged {
    steps: { action: string; label: string; deliveries: { event: WebhookEventName; body: Record<string, unknown> }[] }[];
}
const logged = readdirSync(LOG).flatMap((file) => (JSON.parse(readFileSync(join(LOG, file), "utf8")) as Logged).steps)
    .flatMap(({ action, label, deliveries: rows }) => rows.map(({ event, body }) => ({ title: action + " (" + label + ") " + event, event, body })));
const isEntry = (event: WebhookEventName) => /TIME_ENTRY|TIMER/.test(event);

describe("deliveries of the webhook log", () => {
    it("hold 88 deliveries, 14 of them for changes that only Clockify's page can make", () => {
        expect(logged).toHaveLength(88);
    });

    it.each(logged)("$title decodes", ({ event, body }) => {
        expect(decodeWebhookPayload(event, body)).toEqual({ ok: true, event, payload: body, evidence: "recorded" });
    });

    const entries = [
        ...deliveries.map(({ headers, payload }) => ({ event: headers["Clockify-Webhook-Event-Type"], body: payload })), ...logged,
    ].filter(({ event }) => isEntry(event));

    it("name the task and the tags of an entry as records, only a split also by ID, and the helpers read both", () => {
        const seen = new Set<string>();
        for (const { event, body } of entries) {
            const decoded = decodeWebhookPayload("TIME_ENTRY_UPDATED", body);
            if (!decoded.ok) throw new Error(event + " " + decoded.message);
            const { task, tags = [] } = decoded.payload;
            // A split sends null for an entry without a task or without tags.
            const links = { taskId: task?.id ?? null, tagIds: tags.length ? tags.map(({ id }) => id) : null };
            if (event === "TIME_ENTRY_SPLIT") expect(body).toMatchObject(links);
            else for (const name of Object.keys(links)) expect(body).not.toHaveProperty(name);
            seen.add([task ? "task" : "no task", tags.length ? "tags" : "no tags"].join(", "));
            expect(entryLacks(["task", "tag"], decoded.payload)).toEqual([...(task ? [] : ["task"]), ...(tags.length ? [] : ["tag"])]);
            // A full update from a delivery keeps the task and the tags.
            const update = timeEntryUpdate.body(body, { description: "new" });
            expect(update.taskId).toBe(task?.id);
            // Null is what a read answers for no tags: the update then names none.
            expect(update.tagIds).toEqual(body.tagIds === null ? undefined : tags.map(({ id }) => id));
            expect(timeEntryUpdate.changed(body, { taskId: update.taskId, tagIds: update.tagIds })).toEqual([]);
        }
        expect([...seen].sort()).toEqual(["no task, no tags", "no task, tags", "task, no tags", "task, tags"]);
    });
});
