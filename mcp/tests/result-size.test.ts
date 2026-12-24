import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";

import { expect, it } from "vitest";

import { createContext } from "../src/client.js";

import { connectServer } from "./harness.js";
import { session, type Json } from "./twin-session.js";

/** Claude Code gives the model a file path instead of a text result that is longer, unless the tool declares a higher limit. */
const CLAUDE_CODE_LIMIT = 50_000;
const DECLARED_LIMIT = 100_000;

it("declares a higher result limit on the tools that return many entries, and on no other", async () => {
    const { listTools } = await session();
    const declared = (await listTools()).tools.filter((tool) => tool._meta && "anthropic/maxResultSizeChars" in tool._meta);
    expect(Object.fromEntries(declared.map((tool) => [tool.name, tool._meta!["anthropic/maxResultSizeChars"]]))).toEqual({
        clockify_entries_list: DECLARED_LIMIT,
        clockify_reports_detailed: DECLARED_LIMIT,
        clockify_tools_read: DECLARED_LIMIT,
    });
});

it("keeps the recorded default page of a detailed report with custom fields within the declared limit", async () => {
    const recording = JSON.parse(await readFile(new URL("../../spec/evidence/recordings/reads-uncalled-admin.json", import.meta.url), "utf8")) as {
        rows: { path: string; request: { body: Json }; response: { timeentries?: unknown[] } }[];
    };
    const row = recording.rows.find(({ path, response }) => path.endsWith("/reports/detailed") && response.timeentries?.length === 50)!;
    const { client, close } = await connectServer(createContext({
        apiKey: randomUUID(), workspaceId: "000000000000000000000001", fetch: async () => Response.json(row.response),
    }));
    try {
        const { exportType: _json, ...args } = row.request.body;
        const report = await client.callTool({ name: "clockify_tools_read", arguments: { tool: "clockify_reports_detailed", arguments: args } });
        expect(report.isError, JSON.stringify(report.structuredContent).slice(0, 300)).toBeFalsy();
        const { text } = (report.content as { text: string }[])[0]!;
        expect(text.length).toBeGreaterThan(CLAUDE_CODE_LIMIT);
        expect(text.length).toBeLessThan(DECLARED_LIMIT);
    } finally {
        await close();
    }
});

it("lists 100 entries without empty fields and repeated IDs, with their local times", async () => {
    const { client, workspaceId, call } = await session();
    const project = await client.projects.create({ workspaceId, body: { name: "Website relaunch" } });
    const task = await client.tasks.create({ workspaceId, projectId: project.id!, body: { name: "Implementation" } });
    const tag = await client.tags.create({ workspaceId, body: { name: "Deep work" } });
    for (let index = 0; index < 100; index += 1) {
        const start = Date.UTC(2026, 5, 1 + (index % 25), 8 + Math.floor(index / 25));
        await client.timeEntries.create({
            workspaceId,
            body: {
                start: new Date(start).toISOString(), end: new Date(start + 45 * 60_000).toISOString(),
                projectId: project.id!, taskId: task.id!, tagIds: [tag.id!], description: "Reviewed the relaunch plan with the client",
            },
        });
    }
    const window = { start: "2026-06-01T00:00:00Z", end: "2026-07-01T00:00:00Z" };
    const list = await call("clockify_entries_list", { ...window, pageSize: 100 });
    expect(list.isError, list.text).toBe(false);
    const rows = list.data as unknown as Json[];
    expect(rows).toHaveLength(100);
    const { meta } = JSON.parse(list.text) as { meta: Json };
    const full = await call("clockify_entries_get", { timeEntryId: rows[0]!.id });
    const { userId, workspaceId: _workspace, customFieldValues, kioskId, approvalStatus, detailedApprovalStatus, currentApprovalLevel, ...rest } = full.data;
    expect([customFieldValues, kioskId, approvalStatus ?? null, detailedApprovalStatus ?? null, currentApprovalLevel ?? null]).toEqual([[], null, null, null, null]);
    expect(rows[0]).toEqual(rest);
    expect(rest).toMatchObject({ billable: false, timeInterval: { zonedStart: expect.any(String), zonedEnd: expect.any(String) } });
    expect(meta).toMatchObject({ userId, workspaceId });
    // The full rows are about 71,000 characters. The twin takes one tag for a new entry.
    expect(list.text.length).toBeLessThan(56_000);
});
