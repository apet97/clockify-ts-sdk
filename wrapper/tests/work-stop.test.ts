import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createClockifyClient } from "../create-client.js";

interface Stop {
    role: "owner" | "project_manager" | "team_manager" | "member";
    settings: string;
    request: { body: { end: string } };
    response: { userId: string; workspaceId: string; timeInterval: { end: string | null } };
}

async function replay(name: string, index: number, missing = false) {
    const file = new URL("../../spec/evidence/cassettes/elevation/capabilities-sweep-" + name + ".json", import.meta.url);
    const record = JSON.parse(readFileSync(file, "utf8")) as { rows: Stop[]; settings: Record<string, Record<string, unknown>> };
    const stop = record.rows[index]!;
    const { workspaceId, userId } = stop.response;
    if (missing) stop.response.timeInterval.end = null;
    const methods: string[] = [];
    const ws = createClockifyClient({
        apiKey: "offline", retryPolicy: false,
        fetch: async (input, init) => {
            const request = new Request(input, init);
            methods.push(request.method);
            if (request.method === "GET") return Response.json(record.rows[index - 1]!.response);
            expect(await request.json()).toEqual(stop.request.body);
            return Response.json(stop.response);
        },
    }).workspace(workspaceId).withContext({ userId, role: stop.role, plan: "TRIAL", settings: record.settings[stop.settings]! });
    const receipt = await ws.work.stop({ end: stop.request.body.end });
    expect(methods).toEqual(["GET", "PATCH"]);
    expect(receipt.returned?.timeInterval?.end).toBe(stop.response.timeInterval.end);
    expect(receipt.sent?.input.end).toBe(stop.request.body.end);
    return receipt.warnings.join(" ");
}

it("reports a changed timer end even on 200 without repeating the write", async () => {
    expect(await replay("compact-duration-core-20261214073807902", 427)).toMatch(/different end time/);
    expect(await replay("full-baseline-20261214001756817", 426)).not.toMatch(/end time/);
    expect(await replay("full-baseline-20261214001756817", 426, true)).toMatch(/did not confirm.*end time/);
});
