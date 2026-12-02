import { describe, expect, it } from "vitest";

import type { Context } from "../src/client.js";

import { connectEach } from "./harness.js";

const connect = connectEach();

function groupsContext(): Context {
    return {
        workspaceId: "ws-1",
        client: {
            userGroups: {
                get: async () => {
                    throw new Error("userGroups.get must not be called (it returns void)");
                },
                list: async () => [
                    { id: "g-1", name: "Engineering" },
                    { id: "g-2", name: "Design" },
                ],
            },
        } as never,
    };
}

function parse(res: unknown): Record<string, unknown> {
    const text = ((res as { content?: Array<{ text: string }> }).content?.[0] ?? { text: "{}" }).text;
    return JSON.parse(text) as Record<string, unknown>;
}

describe("clockify_groups_get reads from the list (generated get is void)", () => {
    it("returns the matching group by id, scanned from the list", async () => {
        const client = await connect(groupsContext());
        const res = await client.callTool({ name: "clockify_groups_get", arguments: { groupId: "g-2" } });
        expect(res.isError).toBeFalsy();
        const env = parse(res);
        expect(env.ok).toBe(true);
        expect(JSON.stringify(env)).toContain("Design");
    });

    it("errors clearly on an unknown id (never silently returns void)", async () => {
        const client = await connect(groupsContext());
        const res = await client.callTool({ name: "clockify_groups_get", arguments: { groupId: "g-absent" } });
        const env = parse(res);
        expect(env.ok).toBe(false);
        expect(JSON.stringify(env)).toMatch(/user group .* not found/);
        expect((env.error as { code?: string }).code).toBe("not_found");
    });
});
