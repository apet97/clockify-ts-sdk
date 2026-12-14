import { describe, expect, it } from "vitest";

import { resolveTaskAcrossProjects } from "../src/tools/workflows/resolve.js";
import type { WorkflowContext as Context } from "../src/tools/workflows/types.js";
import { GuidedError } from "../src/workspace-diagnostics.js";

// The search reads at most five pages of 200 hydrated projects. A fifth page that is full may not be the last one.
function workspace(holdersOn: (page: number) => boolean, pages: number) {
    const calls: number[] = [];
    const list = async ({ page = 1, "page-size": size = 50 }: { page?: number; "page-size"?: number }) => {
        calls.push(page);
        if (page > pages) return [];
        const count = page < pages ? size : 10;
        return Array.from({ length: count }, (_, index) => ({
            id: `p${page}-${index}`,
            name: `Project ${page}-${index}`,
            tasks: index === 0 && holdersOn(page) ? [{ id: `t${page}`, name: "Design", status: "ACTIVE" }] : [],
        }));
    };
    const ctx = { workspaceId: "ws", client: { projects: { list } } } as unknown as Context;
    return { ctx, calls };
}

describe("a task searched across projects", () => {
    it("does not call a match unique when the search stopped at its page limit", async () => {
        const { ctx } = workspace((page) => page === 1 || page === 6, 6);
        const err = await resolveTaskAcrossProjects(ctx, "Design").catch((error: unknown) => error);
        expect(err).toBeInstanceOf(GuidedError);
        expect((err as GuidedError).code).toBe("invalid_request");
        expect((err as GuidedError).recovery.hint).toMatch(/project or project_id/);
    });

    it("does not say the task is missing when the search stopped at its page limit", async () => {
        const { ctx } = workspace((page) => page === 6, 6);
        const err = await resolveTaskAcrossProjects(ctx, "Design").catch((error: unknown) => error);
        expect((err as GuidedError).code).toBe("invalid_request");
        expect((err as GuidedError).message).not.toMatch(/no open task/);
    });

    it("names how many projects the stopped search read", async () => {
        // Pages of ten that Clockify marks as not the last one: five of them are fifty projects, not a thousand.
        const list = ({ page = 1 }: { page?: number }) => {
            const items = Array.from({ length: 10 }, (_, index) => ({ id: `p${page}-${index}`, name: `P${page}-${index}`, tasks: [] }));
            return Object.assign(Promise.resolve(items), {
                withRawResponse: async () => ({ data: items, rawResponse: { headers: new Headers({ "Last-Page": "false" }) } }),
            });
        };
        const ctx = { workspaceId: "ws", client: { projects: { list } } } as unknown as Context;
        const err = await resolveTaskAcrossProjects(ctx, "Design").catch((error: unknown) => error);
        expect((err as GuidedError).message).toMatch(/after 50 projects/);
    });

    it("still finds a unique task when every project was read", async () => {
        const { ctx, calls } = workspace((page) => page === 2, 3);
        expect(await resolveTaskAcrossProjects(ctx, "Design")).toMatchObject({ projectId: "p2-0", taskId: "t2" });
        expect(calls).toEqual([1, 2, 3]);
    });
});
