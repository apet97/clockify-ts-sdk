import { describe, expect, it } from "vitest";

import type { Context } from "../src/client.js";

import { connectEach } from "./harness.js";

const connect = connectEach();

function envelope(res: unknown): Record<string, unknown> {
    const text = (res as { content: Array<{ text: string }> }).content[0]?.text ?? "{}";
    return JSON.parse(text) as Record<string, unknown>;
}

describe("clockify_projects_create next-action hint", () => {
    it("chains to clockify_tasks_create carrying the new project id", async () => {
        const ctx: Context = {
            workspaceId: "ws-1",
            client: {
                projects: { create: async () => ({ id: "p-99", name: "Launch" }) },
            } as never,
        };
        const client = await connect(ctx);
        const res = await client.callTool({
            name: "clockify_projects_create",
            arguments: { name: "Launch" },
        });
        expect(res.isError).toBeFalsy();
        const json = envelope(res);
        expect(json.entity).toBe("project");
        const next = json.next as Array<{ tool?: string; args?: { projectId?: string } }>;
        expect(next[0]?.tool).toBe("clockify_tasks_create");
        expect(next[0]?.args?.projectId).toBe("p-99");
    });
});
