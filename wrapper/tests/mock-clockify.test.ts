import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { createMockClockifyServer, type MockClockifyServer } from "../../scripts/mock-clockify-server.mjs";
import { createClockifyClient } from "../create-client.js";
import { iterAll } from "../iter.js";
import { invoiceItemFromWire, invoiceItemToWire } from "../money.js";

let mock: MockClockifyServer;
let baseUrl: string;

beforeEach(async () => {
    mock = createMockClockifyServer();
    baseUrl = await mock.listen();
});

afterEach(async () => {
    await mock.close();
});

describe("mock Clockify server", () => {
    it("supports health checks through the real SDK client", async () => {
        const client = createClockifyClient({ apiKey: "mock", environment: baseUrl, maxRetries: 0 });

        const result = await client.health();

        expect(result.ok).toBe(true);
        expect(result.user?.id).toBe(mock.userId);
    });

    it("walks paginated tags through iterAll", async () => {
        const client = createClockifyClient({ apiKey: "mock", environment: baseUrl, maxRetries: 0 });
        const names: string[] = [];

        for await (const tag of iterAll(client.tags.list.bind(client.tags), { workspaceId: mock.workspaceId })) {
            names.push((tag as { name?: string }).name ?? "");
        }

        expect(names).toContain("Deep Work");
        expect(names).toContain("Review");
    });

    it("totals a 3 × 50.00 line encoded with invoiceItemToWire and reads it back as 3 × 50.00", async () => {
        const client = createClockifyClient({ apiKey: "mock", environment: baseUrl, maxRetries: 0 });

        const invoice = (await client.invoiceItems.create({
            workspaceId: mock.workspaceId,
            invoiceId: "000000000000000000000401",
            body: { description: "Consulting", itemType: "Service", applyTaxes: "NONE", ...invoiceItemToWire({ quantity: 3, unitPrice: 5000 }) },
        })) as { items: Array<{ quantity: number; unitPrice: number; amount: number }> };

        const line = invoice.items.at(-1);
        expect(line?.amount).toBe(15000);
        expect(line && invoiceItemFromWire(line)).toMatchObject({ quantity: 3, unitPrice: 5000, amount: 15000 });
    });
});
