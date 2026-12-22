import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it, vi } from "vitest";

import { decodeWebhookPayload, WEBHOOK_PAYLOAD_EVIDENCE } from "../webhook-codecs.js";
import { CLOCKIFY_WEBHOOK_EVENT_NAMES, type WebhookEventName } from "../webhook-events.js";
import { constructEvent, createWebhookReceiver, WebhookSignatureMismatchError } from "../webhooks.js";

const FIXTURES_DIR = join(dirname(fileURLToPath(import.meta.url)), "fixtures/webhook-events");

interface WebhookFixture {
    source: string;
    expectedToken: string;
    headers: Record<string, string> & { "Clockify-Webhook-Event-Type": WebhookEventName };
    payload: Record<string, unknown>;
}

const fixtures = readdirSync(FIXTURES_DIR)
    .filter((file) => file.endsWith(".json"))
    .map((file) => ({
        file,
        ...(JSON.parse(readFileSync(join(FIXTURES_DIR, file), "utf8")) as WebhookFixture),
    }));

describe("webhook fixtures", () => {
    it("include recorded deliveries", () => {
        expect(fixtures).toHaveLength(4);
        expect(fixtures.filter(({ source }) => source.startsWith("recorded"))).toHaveLength(2);
    });

    it.each(fixtures)("$file decodes the original payload with its recorded provenance", (fixture) => {
        const name = fixture.headers["Clockify-Webhook-Event-Type"];
        const result = decodeWebhookPayload(name, fixture.payload);
        expect(result).toEqual({ ok: true, event: name, payload: fixture.payload, evidence: WEBHOOK_PAYLOAD_EVIDENCE[name] });
        if (fixture.source.startsWith("recorded")) expect(WEBHOOK_PAYLOAD_EVIDENCE[name]).toBe("recorded");
        if (result.ok) expect(result.payload).toBe(fixture.payload);
    });

    it.each(fixtures)("$file parses with the matching token", (fixture) => {
        const name = fixture.headers["Clockify-Webhook-Event-Type"];
        expect(CLOCKIFY_WEBHOOK_EVENT_NAMES).toContain(name);
        expect(
            constructEvent({
                headers: fixture.headers,
                payload: JSON.stringify(fixture.payload),
                expectedToken: fixture.expectedToken,
            }),
        ).toEqual({ ...fixture.payload, event: name });
    });

    it.each(fixtures)("$file reaches its handler", async (fixture) => {
        const name = fixture.headers["Clockify-Webhook-Event-Type"];
        const handler = vi.fn();
        const receipt = await createWebhookReceiver({
            expectedToken: fixture.expectedToken,
            handlers: { [name]: handler },
        }).receive({ headers: fixture.headers, payload: JSON.stringify(fixture.payload) });
        expect(receipt).toEqual({ status: 200, event: name });
        expect(handler.mock.calls[0]?.[0]).toEqual({ ...fixture.payload, event: name });
    });

    it.each(fixtures)("$file is rejected with a wrong token", ({ headers, payload }) => {
        expect(() =>
            constructEvent({
                headers,
                payload: JSON.stringify(payload),
                expectedToken: "wrong-token-".padEnd(32, "x"),
            }),
        ).toThrow(WebhookSignatureMismatchError);
    });

    it.each(fixtures)("$file is rejected without its signature", (fixture) => {
        const { "Clockify-Signature": _signature, ...headers } = fixture.headers;
        expect(() =>
            constructEvent({
                headers,
                payload: JSON.stringify(fixture.payload),
                expectedToken: fixture.expectedToken,
            }),
        ).toThrow(WebhookSignatureMismatchError);
    });
});
