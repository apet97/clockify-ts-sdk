import {
    constructEvent,
    createTestDelivery,
    verifyClockifyWebhook,
    WebhookSignatureMismatchError,
} from "@apet97/clockify115-sdk/webhooks";

const token = process.env.CLOCKIFY_WEBHOOK_TOKEN ?? "demo-token-32-chars-aaaaaaaaaaaa";

interface Delivery {
    headers: Record<string, string>;
    body: string;
}

function booleanHandler({ headers, body }: Delivery): number {
    if (!verifyClockifyWebhook({ headers, expectedToken: token })) return 401;
    console.log("verified body:", JSON.parse(body));
    return 200;
}

function throwingHandler({ headers, body }: Delivery): number {
    try {
        const event = constructEvent({ headers, payload: body, expectedToken: token });
        if (event.event === "NEW_TAG") console.log("new tag:", event.name);
        return 200;
    } catch (error) {
        return error instanceof WebhookSignatureMismatchError ? 401 : 400;
    }
}

const delivery = createTestDelivery({ event: "NEW_TAG", payload: { name: "Urgent" }, token });

console.log("boolean:", booleanHandler(delivery));
console.log("throwing:", throwingHandler(delivery));
console.log("unsigned:", throwingHandler({ ...delivery, headers: {} }));
