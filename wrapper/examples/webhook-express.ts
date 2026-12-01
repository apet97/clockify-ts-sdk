import { WebhookSignatureMismatchError, constructEvent } from "clockify-sdk-ts-115";

interface ExpressLikeRequest {
    headers: Record<string, string>;
    rawBody: string;
}
interface ExpressLikeResponse {
    status: (code: number) => { send: (body: string) => void };
}

const DEFAULT_TOKEN = "demo-token-32-chars-aaaaaaaaaaaa";

export function handler(req: ExpressLikeRequest, res: ExpressLikeResponse): void {
    try {
        const event = constructEvent<{ webhookEvent: string }>({
            headers: req.headers,
            payload: req.rawBody,
            expectedToken: process.env.CLOCKIFY_WEBHOOK_TOKEN ?? DEFAULT_TOKEN,
        });
        console.log("received event:", event.webhookEvent);
        res.status(200).send("ok");
    } catch (err) {
        if (err instanceof WebhookSignatureMismatchError) {
            res.status(401).send("invalid signature");
            return;
        }
        res.status(400).send("invalid payload");
    }
}

function fakeRes(label: string): ExpressLikeResponse {
    return { status: (code) => ({ send: (body) => console.log(`${label}: ${code} ${body}`) }) };
}
const token = process.env.CLOCKIFY_WEBHOOK_TOKEN ?? DEFAULT_TOKEN;
const body = JSON.stringify({ webhookEvent: "NEW_TIME_ENTRY" });
handler({ headers: { "Clockify-Signature-Token": token }, rawBody: body }, fakeRes("valid"));
handler({ headers: {}, rawBody: body }, fakeRes("missing token"));
