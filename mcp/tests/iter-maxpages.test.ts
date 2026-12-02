import type { ClockifyApi } from "@apet97/clockify115-sdk/requests";
import { describe, expect, it } from "vitest";

import type { Context } from "../src/client.js";

import { connectEach } from "./harness.js";

const MAX_PAGES = 1000;
const PAGE_SIZE = 200;

const connect = connectEach();

function alwaysFullPage(counter: { calls: number }) {
    return async (req: ClockifyApi.ListForUserTimeEntriesRequest) => {
        counter.calls += 1;
        const size = req["page-size"] ?? PAGE_SIZE;
        return Array.from({ length: size }, (_, i) => ({
            id: `g-${counter.calls}-${i}`,
            billable: false,
            description: "",
            isLocked: false,
            timeInterval: { start: "2026-06-15T09:00:00.000Z" },
            type: "REGULAR" as const,
            userId: "user-1",
            workspaceId: "ws-1",
        })) satisfies ClockifyApi.TimeEntry[];
    };
}

describe("iterAll maxPages cap stops an unbounded walk", () => {
    it("clockify_review_week terminates at the cap instead of spinning forever", async () => {
        const counter = { calls: 0 };
        const ctx: Context = {
            workspaceId: "ws-1",
            client: {
                users: { getCurrentUser: async () => ({ id: "user-1" }) },
                timeEntries: { listForUser: alwaysFullPage(counter) },
            } as never,
        };
        const client = await connect(ctx);
        const res = await client.callTool({ name: "clockify_review_week", arguments: {} });
        expect((res as { isError?: boolean }).isError).toBeFalsy();
        expect(counter.calls).toBe(MAX_PAGES);
    });

    it("clockify_groups_get terminates at the cap when the list never ends", async () => {
        const counter = { calls: 0 };
        const ctx: Context = {
            workspaceId: "ws-1",
            client: {
                userGroups: { list: alwaysFullPage(counter) },
            } as never,
        };
        const client = await connect(ctx);
        const res = await client.callTool({
            name: "clockify_groups_get",
            arguments: { groupId: "does-not-exist" },
        });
        expect(counter.calls).toBe(MAX_PAGES);
        const text = ((res as { content: Array<{ text: string }> }).content[0] ?? { text: "{}" }).text;
        expect(JSON.parse(text).ok).toBe(false);
    });
});
