import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import type {
    ClockifyWebhookEvent,
    WebhookEventName,
    WebhookEventNewTimerStarted,
    WebhookEventTagDeleted,
} from "../webhook-events.js";
import { CLOCKIFY_WEBHOOK_EVENT_NAMES } from "../webhook-events.js";
import { constructEvent } from "../webhooks.js";

const TEST_TOKEN = "x".repeat(32);

describe("ClockifyWebhookEvent", () => {
    it("CLOCKIFY_WEBHOOK_EVENT_NAMES lists every event of the specification once", () => {
        const spec = readFileSync(
            new URL("../../spec/corrected/clockify.corrected.openapi.yaml", import.meta.url),
            "utf8",
        );
        const schema = /\n    WebhookEventType:\n((?: {6,}.*\n)+)/.exec(spec)?.[1] ?? "";
        const documented = [...schema.matchAll(/^ +- ([A-Z_]+)$/gm)].map(([, name]) => name);
        expect([...CLOCKIFY_WEBHOOK_EVENT_NAMES].sort()).toEqual([...documented].sort());
        expect(documented).toContain("TIME_OFF_REQUEST_STARTED");
    });

    it("constructEvent returns typed union by default", () => {
        const payload = JSON.stringify({
            id: "tag-1",
            name: "x",
            workspaceId: "ws-1",
            archived: false,
        });
        const event = constructEvent({
            headers: {
                "Clockify-Signature": TEST_TOKEN,
                "Clockify-Webhook-Event-Type": "TAG_DELETED",
            },
            payload,
            expectedToken: TEST_TOKEN,
        });
        expect(event.event).toBe("TAG_DELETED");

        const _typed: ClockifyWebhookEvent = event;
        void _typed;

        if (event.event === "TAG_DELETED") {
            const _narrowed: WebhookEventTagDeleted = event;
            void _narrowed;
        }
    });

    it("names an event of every family", () => {
        const names = new Set<WebhookEventName>(CLOCKIFY_WEBHOOK_EVENT_NAMES);
        expect(names.has("NEW_TIMER_STARTED")).toBe(true);
        expect(names.has("NEW_PROJECT")).toBe(true);
        expect(names.has("TASK_DELETED")).toBe(true);
        expect(names.has("NEW_CLIENT")).toBe(true);
        expect(names.has("TAG_UPDATED")).toBe(true);
        expect(names.has("NEW_INVOICE")).toBe(true);
        expect(names.has("USER_JOINED_WORKSPACE")).toBe(true);
        expect(names.has("NEW_APPROVAL_REQUEST")).toBe(true);
        expect(names.has("TIME_OFF_REQUESTED")).toBe(true);
        expect(names.has("EXPENSE_CREATED")).toBe(true);
        expect(names.has("ASSIGNMENT_CREATED")).toBe(true);
        expect(names.has("USER_GROUP_CREATED")).toBe(true);
        expect(names.has("BILLABLE_RATE_UPDATED")).toBe(true);
    });

    it("compile-time: WebhookEventNewTimerStarted is assignable to ClockifyWebhookEvent", () => {
        const fake: WebhookEventNewTimerStarted = {
            event: "NEW_TIMER_STARTED",
            id: "te-1",
            description: "",
            tagIds: [],
            userId: "u-1",
            billable: false,
            taskId: null,
            projectId: null,
            timeInterval: { start: "2024-01-01T00:00:00Z", end: null, duration: null },
            workspaceId: "ws-1",
            isLocked: false,
            hourlyRate: null,
            costRate: null,
            customFieldValues: [],
        };
        const _asUnion: ClockifyWebhookEvent = fake;
        void _asUnion;
        expect(fake.event).toBe("NEW_TIMER_STARTED");
    });
});
