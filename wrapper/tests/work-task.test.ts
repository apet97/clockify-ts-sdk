import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { createClockifyClient } from "../create-client.js";

const baseline = new URL(
    "../../spec/evidence/cassettes/elevation/capabilities-sweep-full-baseline-20261214001756817.json", import.meta.url,
);
const { rows } = JSON.parse(readFileSync(baseline, "utf8")) as { rows: { response: { workspaceSettings: Record<string, unknown> } }[] };
const workspaceId = "a".repeat(24);
const projectId = "b".repeat(24);
const taskId = "c".repeat(24);
const userId = "d".repeat(24);
const assignee = "e".repeat(24);

function workspace(assignment: object) {
    const project = { workspaceId, id: projectId, name: "Project", archived: false, public: true };
    const task = { id: taskId, projectId, name: "Task", status: "ACTIVE", ...assignment };
    const client = createClockifyClient({
        apiKey: "offline", retryPolicy: false,
        fetch: async (input, init) => {
            const req = new Request(input, init);
            const path = new URL(req.url).pathname;
            const root = "/api/v1/workspaces/" + workspaceId;
            if (path === "/api/v1/user") return Response.json({ id: userId });
            if (path === root + "/projects") return Response.json([project]);
            if (path === root + "/projects/" + projectId + "/tasks") return Response.json([task]);
            if (req.method === "POST" && path === root + "/time-entries") {
                return Response.json({ id: "f".repeat(24), userId, workspaceId }, { status: 201 });
            }
            throw new Error("Unexpected call " + path);
        },
    });
    return client.workspace(workspaceId).withContext({
        plan: "PRO", settings: rows[0]!.response.workspaceSettings, role: "member", userId,
    });
}

describe("logging against a task by name", () => {
    const input = { start: "2026-12-12T09:15:00Z", duration: 1800, description: "Morning", project: "Project", task: "Task" };
    it("matches the open task control", async () => {
        const result = await workspace({ assigneeIds: [], userGroupIds: [] }).work.log(input);
        expect(result.sent.input.taskId).toBe(taskId);
        expect(result.warnings).toEqual([]);
    });
    it.each([{ assigneeIds: [assignee] }, { assigneeId: userId }, { userGroupIds: [assignee] }])(
        "warns when the task has untested assignments %o", async (assignments) => {
            const result = await workspace(assignments).work.log(input);
            expect(result.sent.input.taskId).toBe(taskId);
            expect(result.warnings).toContain("Permission for timeEntries.create was unknown before the request.");
        },
    );
});
