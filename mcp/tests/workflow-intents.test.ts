import { describe, expect, it, vi } from "vitest";

import type { Context } from "../src/client.js";
import { createWorkPackage } from "../src/tools/workflows/resolve.js";
import { runWorkflow } from "../src/tools/workflows/run.js";

async function workPackage(resources: object, args: Record<string, unknown>) {
    const ctx = { workspaceId: "workspace", client: resources } as Context;
    const response = await runWorkflow("clockify_create_work_package", args, () => createWorkPackage(ctx, args));
    return response.structuredContent;
}

describe("work package names", () => {
    it.each(["client", "tag"])("asks about duplicate %s names before creating dependent resources", async (field) => {
        const create = vi.fn();
        const list = vi.fn(async () => [{ id: "a", name: "Blue" }, { id: "b", name: "blue" }]);
        const result = await workPackage({
            [field + "s"]: { list, create }, projects: { list: async () => [], create },
        }, { [field]: "blue", project: "Launch" });
        expect(result).toMatchObject({ clarification: { field, candidates: [{ id: "a" }, { id: "b" }] } });
        expect(create).not.toHaveBeenCalled();
    });

    it("only reuses the matching client's project when the server ignores its client filter", async () => {
        const create = vi.fn();
        const list = vi.fn(async () => [
            { id: "wrong", clientId: "other", name: "Launch" }, { id: "right", clientId: "wanted", name: "Launch" },
        ]);
        const result = await workPackage({ projects: { list, create } }, { client_id: "wanted", project: "Launch" });
        expect(result).toMatchObject({ ok: true, ids: { projectId: "right", clientId: "wanted" } });
        expect(create).not.toHaveBeenCalled();
    });

    it.each([
        ["finds a project of the same name", [{ id: "other", clientId: "different", name: "Launch" }], true],
        ["finds no project", [], true],
        ["is asked to create everything anew", [], false],
    ])("fails, and writes no project, when the named client could not be created and it %s", async (_case, projects, upsert) => {
        const create = vi.fn(async () => ({ id: "p", name: "Launch", clientId: "" }));
        const createClient = vi.fn(async () => { throw new Error("Client with name 'Acme' already exists"); });
        const result = await workPackage({
            clients: { list: async () => [], create: createClient },
            projects: { list: async () => projects, create },
            tasks: { list: async () => [], create },
        }, { client: "Acme", project: "Launch", task: "QA", upsert });
        expect(result).toMatchObject({ ok: false, error: { message: expect.stringMatching(/failed at client: .*already exists/) } });
        expect(result).not.toHaveProperty("next.0");
        expect(createClient).toHaveBeenCalledTimes(1);
        expect(create).not.toHaveBeenCalled();
    });

    it("refuses to attach a namesake task from a different project", async () => {
        const create = vi.fn();
        const list = async () => [{ id: "t", projectId: "other", name: "Design" }];
        const result = await workPackage({ tasks: { list, create } }, { project_id: "wanted", task: "Design" });
        expect(result).toMatchObject({ ok: false, error: { code: "invalid_request" } });
        expect(create).not.toHaveBeenCalled();
    });

    it("reuses one new tag for repeated spellings in a single package", async () => {
        const create = vi.fn(async () => ({ id: "t", name: "Café" }));
        const result = await workPackage({ tags: { list: async () => [], create } }, {
            project_id: "p", tags: ["Café", "CAFE\u0301"],
        });
        expect(result).toMatchObject({ ok: true, changed: { created: [{ id: "t" }], reused: [{ id: "t" }] } });
        expect(create).toHaveBeenCalledTimes(1);
    });
});
