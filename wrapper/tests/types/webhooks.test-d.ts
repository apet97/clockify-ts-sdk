import { expectTypeOf, test } from "vitest";

import type { ClockifyApi } from "@apet97/clockify115-sdk";
import type {
    CLOCKIFY_WEBHOOK_EVENT_NAMES,
    ClockifyWebhookEvent,
    WebhookEventName,
    WebhookEventOf,
    WebhookPayloadTag,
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
