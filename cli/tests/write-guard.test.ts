import { createClockifyClient } from "@apet97/clockify115-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Services } from "../src/commands/types.js";
import { main } from "../src/index.js";

const workspaceId = "a".repeat(24);
const userId = "b".repeat(24);
let plan: string;
let roles: Array<{ role: string }>;
let writes: string[];
let err: string[];

beforeEach(() => {
    plan = "FREE";
    roles = [];
    writes = [];
    err = [];
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation((line: unknown) => void err.push(String(line)));
});

afterEach(() => vi.restoreAllMocks());

/** A workspace on `plan` whose signed-in user holds `roles`; every write is recorded and answered. */
const services: Services = {
    loadConfig: () => ({ workspaceId }),
    buildClient: () =>
        createClockifyClient({
            apiKey: "k",
            maxRetries: 0,
            fetch: async (input, init) => {
                const request = new Request(input, init);
                const { pathname } = new URL(request.url);
                if (request.method !== "GET") {
                    writes.push(`${request.method} ${pathname}`);
                    return Response.json({ id: "inv-1" });
                }
                if (pathname.endsWith("/user")) return Response.json({ id: userId, email: "me@example.com" });
                if (pathname.endsWith(`/workspaces/${workspaceId}`)) {
                    return Response.json({ id: workspaceId, featureSubscriptionType: plan, workspaceSettings: {} });
                }
                if (pathname.endsWith(`/workspaces/${workspaceId}/users`)) {
                    return Response.json([{ id: userId, status: "ACTIVE", roles }]);
                }
                return Response.json([]);
            },
        }),
};

const invoice = JSON.stringify({ clientId: "c".repeat(24), currency: "USD", dueDate: "2026-12-31T00:00:00Z", issuedDate: "2026-12-01T00:00:00Z", number: "1" });

async function createInvoice() {
    const code = await main(["node", "clk115", "--json", "operations", "call", "invoices.create", "--body", invoice], services);
    return { code, error: JSON.parse(err.join("\n")) as { error?: { code?: string; message?: string; recovery?: string } } & Record<string, unknown> };
}

describe("CLI write guard", () => {
    it("refuses a write the workspace plan lacks before sending it, naming the required plan", async () => {
        const { code, error } = await createInvoice();
        expect(code).toBe(1);
        expect(writes).toEqual([]);
        expect(JSON.stringify(error)).toMatch(/feature_unavailable/);
        expect(JSON.stringify(error)).toMatch(/STANDARD/);
    });

    it("refuses a write the measured role table denies before sending it", async () => {
        plan = "PRO";
        const { code, error } = await createInvoice();
        expect(code).toBe(1);
        expect(writes).toEqual([]);
        expect(JSON.stringify(error)).toMatch(/role_access_restricted/);
    });

    it("refuses a raw api write whose method and path match a plan-gated operation", async () => {
        const code = await main(["node", "clk115", "--json", "api", "POST", "/workspaces/{workspaceId}/invoices", "--body", invoice], services);
        expect(code).toBe(1);
        expect(writes).toEqual([]);
        expect(err.join("\n")).toMatch(/feature_unavailable/);
    });

    it("sends the write when the plan and the role allow it", async () => {
        plan = "PRO";
        roles = [{ role: "WORKSPACE_ADMIN" }];
        const code = await main(["node", "clk115", "--json", "operations", "call", "invoices.create", "--body", invoice], services);
        expect(code).toBe(0);
        expect(writes).toEqual([`POST /api/v1/workspaces/${workspaceId}/invoices`]);
    });
});
