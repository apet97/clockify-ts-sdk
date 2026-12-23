import { expectTypeOf, test } from "vitest";

import type { ClockifyApi } from "@apet97/clockify115-sdk";
import { entryLacks } from "@apet97/clockify115-sdk/timer";
import type {
    CLOCKIFY_WEBHOOK_EVENT_NAMES,
    ClockifyWebhookEvent,
    WebhookEventName,
    WebhookEventOf,
    WebhookPayloadTag,
    WebhookPayloadTimeEntry,
} from "@apet97/clockify115-sdk/webhook-events";
import { createTestDelivery, createWebhookReceiver } from "@apet97/clockify115-sdk/webhooks";

test("the event list and the event union are exactly the specification's events", () => {
    expectTypeOf<(typeof CLOCKIFY_WEBHOOK_EVENT_NAMES)[number]>().toEqualTypeOf<
        ClockifyApi.WebhookEventType
    >();
    expectTypeOf<ClockifyWebhookEvent["event"]>().toEqualTypeOf<ClockifyApi.WebhookEventType>();
    expectTypeOf<WebhookEventName>().toEqualTypeOf<ClockifyApi.WebhookEventType>();
});

test("a handler receives the payload of the event it is registered for", () => {
    createWebhookReceiver({
        expectedToken: ["current", "previous"],
        handlers: {
            NEW_TAG: (event) => {
                expectTypeOf(event).toEqualTypeOf<WebhookEventOf<"NEW_TAG">>();
                expectTypeOf(event.event).toEqualTypeOf<"NEW_TAG">();
                expectTypeOf(event).toExtend<WebhookPayloadTag>();
            },
        },
    });
    createWebhookReceiver({
        expectedToken: "token",
        // @ts-expect-error: not a Clockify event
        handlers: { TAG_INVENTED: () => undefined },
    });
});

test("a test delivery only accepts the payload of its event", () => {
    createTestDelivery({ event: "NEW_TAG", payload: { id: "t1", name: "Urgent" }, token: "x" });
    // @ts-expect-error: name is a string
    createTestDelivery({ event: "NEW_TAG", payload: { name: 1 }, token: "x" });
});

test("a delivered entry has its task and tags as records, and only a split also by ID", () => {
    createWebhookReceiver({
        expectedToken: "token",
        handlers: {
            TIME_ENTRY_UPDATED: (entry) => {
                // Only TIME_ENTRY_SPLIT has tagIds.
                expectTypeOf(entry).not.toHaveProperty("tagIds");
                // Only TIME_ENTRY_SPLIT has a taskId.
                expectTypeOf(entry).not.toHaveProperty("taskId");
                expectTypeOf(entry.tags?.[0]?.id).toEqualTypeOf<string | undefined>();
                expectTypeOf(entry.task?.id).toEqualTypeOf<string | undefined>();
                expectTypeOf(entryLacks(["tag"], entry)).toBeArray();
            },
            TIME_ENTRY_SPLIT: (entry) => {
                expectTypeOf(entry.tagIds).toEqualTypeOf<string[] | null>();
                expectTypeOf(entry.taskId).toEqualTypeOf<string | null>();
                expectTypeOf(entryLacks(["tag"], entry)).toBeArray();
            },
            BILLABLE_RATE_UPDATED: ({ modifiedEntity }) => {
                if ("userId" in modifiedEntity) expectTypeOf(modifiedEntity.targetId).toEqualTypeOf<string>();
                else expectTypeOf(modifiedEntity.name).toEqualTypeOf<string>();
            },
        },
    });
    expectTypeOf<Extract<keyof WebhookPayloadTimeEntry, "tagIds" | "taskId">>().toEqualTypeOf<never>();
    type With = { [Name in WebhookEventName]: "tagIds" extends keyof WebhookEventOf<Name> ? Name : never }[WebhookEventName];
    expectTypeOf<With>().toEqualTypeOf<"TIME_ENTRY_SPLIT">();
});
