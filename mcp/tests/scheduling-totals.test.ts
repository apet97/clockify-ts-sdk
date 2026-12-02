import { describe, expect, it } from "vitest";

import type { Context } from "../src/client.js";

import { connectEach } from "./harness.js";

const connect = connectEach();

function schedulingContext(captured: Record<string, unknown>): Context {
    return {
        workspaceId: "ws-1",
        client: {
            scheduling: {
                listOnProject: async (req: unknown) => {
                    captured.listOnProject = req;
                    return { projectId: "proj-1", total: 40 };
                },
                listPerProject: async (req: unknown) => {
                    captured.listPerProject = req;
                    return [{ projectId: "proj-1" }, { projectId: "proj-2" }];
                },
            },
        } as never,
    };
}

describe("clockify_scheduling_assignments_list_per_project — single vs all routing", () => {
    it("uses the single-project GET endpoint when projectId is given", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(schedulingContext(captured));
        const res = await client.callTool({
            name: "clockify_scheduling_assignments_list_per_project",
            arguments: { projectId: "proj-1", start: "2020-01-01T00:00:00Z", end: "2030-01-01T00:00:00Z" },
        });
        expect(res.isError).toBeFalsy();
        expect(captured.listOnProject).toEqual({
            workspaceId: "ws-1",
            projectId: "proj-1",
            start: "2020-01-01T00:00:00Z",
            end: "2030-01-01T00:00:00Z",
        });
        expect(captured.listPerProject).toBeUndefined();
    });

    it("uses the all-projects endpoint when no projectId is given, with camel pageSize", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(schedulingContext(captured));
        await client.callTool({
            name: "clockify_scheduling_assignments_list_per_project",
            arguments: { start: "2020-01-01T00:00:00Z", end: "2030-01-01T00:00:00Z" },
        });
        expect(captured.listPerProject).toBeDefined();
        expect(captured.listOnProject).toBeUndefined();
        const req = captured.listPerProject as Record<string, unknown>;
        expect(req.pageSize).toBe(50);
        expect(req["page-size"]).toBeUndefined();
        expect(req.start).toBe("2020-01-01T00:00:00Z");
        expect(req.end).toBe("2030-01-01T00:00:00Z");
    });

    it("requires start and end (rejects the request at the input layer)", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(schedulingContext(captured));
        const res = await client.callTool({
            name: "clockify_scheduling_assignments_list_per_project",
            arguments: {},
        });
        expect(res.isError).toBeTruthy();
        expect(captured.listPerProject).toBeUndefined();
    });
});
