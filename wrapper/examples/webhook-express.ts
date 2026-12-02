import { createTestDelivery, createWebhookReceiver } from "@apet97/clockify115-sdk/webhooks";

const token = process.env.CLOCKIFY_WEBHOOK_TOKEN ?? "demo-token-32-chars-aaaaaaaaaaaa";

export const receiver = createWebhookReceiver({
    expectedToken: token,
    handlers: {
        NEW_TIME_ENTRY: (entry) => console.log("new entry:", entry.id, entry.timeInterval.start),
        TIMER_STOPPED: (entry) => console.log("timer stopped:", entry.id),
    },
    onUnhandled: ({ event }) => console.log("no handler for", event),
    onError: (error) => console.error("delivery failed:", error),
});

const { headers, body } = createTestDelivery({
    event: "NEW_TIME_ENTRY",
    payload: {
        id: "65f7c3a4b8e8a31234567891",
        description: "Support",
        tagIds: [],
        userId: "65a3a1c8e8a31234567890ab",
        billable: true,
        taskId: null,
        projectId: null,
        timeInterval: {
            start: "2026-05-24T10:00:00Z",
            end: "2026-05-24T11:00:00Z",
            duration: "PT1H",
        },
        workspaceId: "0123456789abcdef01234567",
        isLocked: false,
        hourlyRate: null,
        costRate: null,
        customFieldValues: [],
    },
    token,
});
const post = (init: RequestInit) =>
    receiver.fetch(new Request("http://localhost/clockify", { method: "POST", ...init }));

console.log("signed:", (await post({ headers, body })).status);
console.log("unsigned:", (await post({ body })).status);
