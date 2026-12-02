import { describe, expect, it } from "vitest";

import type { Context } from "../src/client.js";

import { connectEach } from "./harness.js";

const connect = connectEach();

function timeOffContext(): Context {
    return {
        workspaceId: "ws-1",
        client: {
            timeOff: {
                get: async () => {
                    throw new Error("timeOff.get must not be called (it 404s on the wire)");
                },
                list: async () => ({
                    count: 2,
                    requests: [
                        { id: "req-1", policyName: "Vacation", statusType: "APPROVED" },
                        { id: "req-2", policyName: "Sick", statusType: "PENDING" },
                    ],
                }),
            },
        } as never,
    };
}

function parse(res: unknown): Record<string, unknown> {
    const text = ((res as { content?: Array<{ text: string }> }).content?.[0] ?? { text: "{}" }).text;
    return JSON.parse(text) as Record<string, unknown>;
}

describe("clockify_time_off_requests_get scans the POST search (dead single-GET)", () => {
    it("returns the matching request by id, scanned from the search envelope", async () => {
        const client = await connect(timeOffContext());
        const res = await client.callTool({ name: "clockify_time_off_requests_get", arguments: { requestId: "req-2" } });
        expect(res.isError).toBeFalsy();
        const env = parse(res);
        expect(env.ok).toBe(true);
        expect(JSON.stringify(env)).toContain("Sick");
    });

    it("errors clearly on an unknown id", async () => {
        const client = await connect(timeOffContext());
        const res = await client.callTool({ name: "clockify_time_off_requests_get", arguments: { requestId: "req-absent" } });
        const env = parse(res);
        expect(env.ok).toBe(false);
        expect(JSON.stringify(env)).toMatch(/time-off request .* not found/);
        expect((env.error as { code?: string }).code).toBe("not_found");
    });
});

describe("clockify_time_off_requests_list unwraps the search envelope", () => {
    it("returns the requests array as data with count from the envelope", async () => {
        const client = await connect(timeOffContext());
        const res = await client.callTool({ name: "clockify_time_off_requests_list", arguments: {} });
        expect(res.isError).toBeFalsy();
        const env = parse(res);
        expect(env.ok).toBe(true);
        expect(Array.isArray(env.data)).toBe(true);
        expect((env.data as unknown[]).length).toBe(2);
        expect((env.meta as { count?: number }).count).toBe(2);
    });
});
