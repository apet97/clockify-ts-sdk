import { describe, expect, it, vi } from "vitest";

import { ClockifyApiClient } from "../src/index.js";
import { callOperation, operationInputProblems, operations } from "../operations.js";

const workspaceId = "1".repeat(24);
const userId = "2".repeat(24);
const x = "3".repeat(24);
const y = "4".repeat(24);

function sink() {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => Response.json([]));
    return { fetch, client: new ClockifyApiClient({ apiKey: "k", fetch, maxRetries: 0 }) };
}

const sentIds = (fetch: ReturnType<typeof sink>["fetch"]) =>
    fetch.mock.calls.map(([input]) => new URL((input as Request).url).searchParams.getAll("time-entry-ids"));

describe("a required ID list", () => {
    it.each([
        ["empty", []],
        ["blank", [""]],
        ["space", [" "]],
        ["mixed", [x, ""]],
    ])("that is %s never dispatches from the typed client", async (_label, ids) => {
        const { fetch, client } = sink();
        await expect(client.timeEntries.deleteMany({ workspaceId, userId, "time-entry-ids": ids })).rejects.toThrow(
            /"time-entry-ids" needs at least one value/,
        );
        expect(fetch).not.toHaveBeenCalled();
    });

    it.each([
        ["an empty list", { "time-entry-ids": [] }],
        ["undefined", { "time-entry-ids": undefined }],
        ["a blank item", { "time-entry-ids": [" "] }],
    ])("cannot be erased by request options with %s", async (_label, queryParams) => {
        const { fetch, client } = sink();
        await expect(
            client.timeEntries.deleteMany({ workspaceId, userId, "time-entry-ids": [x] }, { queryParams }),
        ).rejects.toThrow(/needs at least one value/);
        expect(fetch).not.toHaveBeenCalled();
    });

    it("with two valid IDs sends two ordered keys, in either order", async () => {
        const { fetch, client } = sink();
        await client.timeEntries.deleteMany({ workspaceId, userId, "time-entry-ids": [x, y] });
        await client.timeEntries.deleteMany({ workspaceId, userId, "time-entry-ids": [y, x] });
        expect(sentIds(fetch)).toEqual([[x, y], [y, x]]);
    });

    it.each(["listCreated", "listDeleted", "listUpdated"] as const)("of entity-change types never dispatches empty: %s", async (method) => {
        const { fetch, client } = sink();
        await expect(client.entityChangesExperimental[method]({ workspaceId, type: [] } as never)).rejects.toThrow(/"type" needs/);
        expect(fetch).not.toHaveBeenCalled();
    });

    it("is refused by the operation catalog before any preview or dispatch", () => {
        const operation = operations().get("timeEntries.deleteMany")!;
        const problems = (ids: unknown) => operationInputProblems(operation, { workspaceId, path: { userId }, query: { "time-entry-ids": ids } });
        for (const ids of [[], [""], [" "], [x, ""]]) {
            expect(problems(ids)).toContain("query.time-entry-ids needs at least one value, and none may be blank");
        }
        expect(problems([x, y])).toEqual([]);
        const { fetch, client } = sink();
        expect(() => callOperation(client, "timeEntries.deleteMany", { workspaceId, path: { userId }, query: { "time-entry-ids": [] } })).toThrow(
            /needs at least one value/,
        );
        expect(fetch).not.toHaveBeenCalled();
    });
});
