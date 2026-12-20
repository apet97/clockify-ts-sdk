import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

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
