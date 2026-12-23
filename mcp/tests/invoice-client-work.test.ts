import { afterEach, describe, expect, it, vi } from "vitest";

import { session } from "./twin-session.js";

describe("clockify_invoice_client_work", () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    const start = async () => {
        vi.useFakeTimers({ now: new Date("2026-12-23T12:00:00Z"), toFake: ["Date"] });
        const { client, workspaceId, write, confirmed } = await session();
        const { id: clientId } = await client.clients.create({ workspaceId, name: "Acme" }) as { id: string };
        const draft = (args = {}) => write("clockify_invoice_client_work", { client: "Acme", currency: "USD", ...args });
        const stored = async (invoice: Record<string, unknown>) => client.invoices.get({ workspaceId, invoiceId: String(invoice.id) });
        return { clientId, draft, stored, confirmed };
    };

    it.each([
        ["2026-05-26", "2026-06-09"],
        ["2027-02-01", "2027-02-15"],
        ["2027-02-01T00:00:00Z", "2027-02-15"],
    ])("counts the default due date of an invoice issued on %s from that day", async (issued_date, due) => {
        const { draft, stored } = await start();
        expect(String((await stored(await draft({ issued_date }))).dueDate).slice(0, 10)).toBe(due);
    });

    it("refuses an issue date that it cannot read, when it has to count the due date from it", async () => {
        const { confirmed } = await start();
        expect((await confirmed("clockify_invoice_client_work", { client: "Acme", currency: "USD", issued_date: "next monday" })).text).toContain("YYYY-MM-DD");
    });

    it("gives each invoice of one client and day its own default number", async () => {
        const { clientId, draft, stored } = await start();
        const numbers = [];
        for (const args of [{ issued_date: "2026-11-30" }, {}, {}, { number: "A-1" }]) numbers.push((await stored(await draft(args))).number);
        const first = `MCP-20261223-${clientId.slice(-6)}`;
        expect(numbers).toEqual([first, `${first}-2`, `${first}-3`, "A-1"]);
    });
});
