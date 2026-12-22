import { describe, expect, it } from "vitest";

import { createClockifyEmulator } from "../../testkit/emulator.mjs";
import { createClockifyClient } from "../create-client.js";
import { expenseUpdate } from "../updates.js";

/** Two categories in the twin, one with a price of 0.73 for each unit, and an expense of `amount` in one of them. */
async function expense(amount: number, priced: boolean) {
    const local = createClockifyEmulator({ rateLimit: false });
    const client = createClockifyClient({ apiKey: "offline", fetch: local.fetch, retryPolicy: false });
    const { workspaceId, userId } = local;
    const mileage = await client.expenseCategories.create({ workspaceId, body: { name: "Mileage", hasUnitPrice: true, priceInCents: 73, unit: "km" } });
    const travel = await client.expenseCategories.create({ workspaceId, body: { name: "Travel 2", hasUnitPrice: false } });
    const { id } = await client.expenses.create({ workspaceId, body: {
        amount, categoryId: priced ? mileage.id! : travel.id!, date: "2026-02-01T00:00:00Z", userId, notes: "Before", billable: true,
    } });
    const ref = { workspaceId, expenseId: id! };
    const held = async () => {
        const { quantity, total, notes, billable, categoryId } = await client.expenses.get(ref);
        return { quantity, total, notes, billable, categoryId };
    };
    return { client, ref, held, mileage: mileage.id!, travel: travel.id!, before: await held() };
}

describe("an expense update and the unit of the amount", () => {
    it.each([[100, true, 7300], [1, true, 73], [45.5, false, 4550]])(
        "keeps the amount %s (unit price: %s) when only the note and the billable flag change", async (amount, priced, total) => {
            const { client, ref, held, before } = await expense(amount, priced);
            expect(before).toMatchObject({ quantity: priced ? amount : 1, total });
            expect((await expenseUpdate.apply(client, ref, { notes: "After", billable: false })).changed).toEqual(["notes", "billable"]);
            expect(await held()).toEqual({ ...before, notes: "After", billable: false });
        });

    it("writes a new number of units that equals the old total in currency", async () => {
        const { client, ref, held } = await expense(100, true);
        expect((await expenseUpdate.apply(client, ref, { amount: 73 })).changed).toEqual(["amount"]);
        expect(await held()).toMatchObject({ quantity: 73, total: 5329 });
    });

    it("writes nothing when the record is sure to have the amount", async () => {
        const { client, ref } = await expense(100, true);
        expect((await expenseUpdate.apply(client, ref, { amount: 100 })).changed).toEqual([]);
    });

    // money-expenses.json row 57: Clockify reads the amount of the request in the unit of the new category.
    it("asks for the amount when the category changes, and sends nothing without it", async () => {
        const { client, ref, held, before, travel } = await expense(100, true);
        await expect(expenseUpdate.apply(client, ref, { categoryId: travel })).rejects.toThrow(
            "The expense update needs amount with a new categoryId. In a category with a unit price, amount is the number of units and Clockify computes the total. Nothing was sent.");
        expect(await held()).toEqual(before);
        await expenseUpdate.apply(client, ref, { categoryId: travel, amount: 20 });
        expect(await held()).toEqual({ ...before, categoryId: travel, quantity: 1, total: 2000 });
    });

    it("does not name the category that the expense already has", async () => {
        const { client, ref, held, before, mileage } = await expense(100, true);
        expect((await expenseUpdate.apply(client, ref, { categoryId: mileage, notes: "After" })).changed).toEqual(["notes"]);
        expect(await held()).toEqual({ ...before, notes: "After" });
    });
});
