import { describe, expect, it } from "vitest";

import { accessSummary } from "../src/capability-report.js";
import type { Context } from "../src/client.js";
import { readAccessReport } from "../src/tools/access.js";
import { createWorkspaceAccessMemo } from "../src/workspace-diagnostics.js";

describe("the workspace settings in a diagnostic", () => {
    it("reads them again, and labels them cached when the new read fails", async () => {
        let answer: unknown = { workspaceSettings: { forceProjects: false } };
        let fail = false;
        const memo = createWorkspaceAccessMemo(async () => {
            if (fail) throw new Error("the read failed");
            return answer;
        });
        const ctx = { workspaceId: "w", workspaceAccess: memo, client: { users: { list: async () => [{ id: "u", roles: [] }] } } } as unknown as Context;

        expect((await readAccessReport(ctx, { id: "u" }))?.requiredFields).toEqual([]);
        answer = { workspaceSettings: { forceProjects: true } };
        const changed = await readAccessReport(ctx, { id: "u" });
        expect(changed?.requiredFields).toEqual(["project"]);
        expect(changed).toMatchObject({ settings: "fresh" });

        fail = true;
        const cached = await readAccessReport(ctx, { id: "u" });
        expect(cached?.requiredFields).toEqual(["project"]);
        expect(cached).toMatchObject({ settings: "cached" });
        expect(accessSummary(cached!)).toMatch(/cached/i);
        expect((await memo())?.requiredFields).toEqual(["project"]);
    });
});
