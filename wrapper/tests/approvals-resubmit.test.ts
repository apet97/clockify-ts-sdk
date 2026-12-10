import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { createMockClockifyServer, MOCK_ROLE_FIXTURES as FX, type MockClockifyServer } from "../../scripts/mock-clockify-server.mjs";
import { createClockifyClient } from "../create-client.js";
import { callOperation, OperationInputError } from "../operations.js";

// Clockify adds later entries to a submitted period only when the body names the type of the request. Without it,
// every role was answered 400 "type is null but nullable is false" (spec/evidence/role-access-matrix.json), and the
// role-aware mock answers the same.
const MATRIX = path.resolve(import.meta.dirname, "../../spec/evidence/role-access-matrix.json");
const period = { period: "WEEKLY", periodStart: "2099-06-01T00:00:00Z" } as const;

let mock: MockClockifyServer | undefined;

afterEach(async () => {
    await mock?.close();
    mock = undefined;
});

async function as(role: "member" | "team_manager") {
    mock = createMockClockifyServer({ roleProfile: { matrix: MATRIX, role, profile: "a" } });
    const client = createClockifyClient({ apiKey: "mock", environment: await mock.listen(0), maxRetries: 0 });
    return { client, workspaceId: mock.workspaceId, served: () => mock!.requests.map((request) => `${request.status} ${request.case ?? "-"}`) };
}

describe("adding entries to a submitted period", () => {
    it("sends the type of the request from the flat form", async () => {
        const { client, workspaceId, served } = await as("member");
        const submitted = await client.approvals.submit({ workspaceId, ...period });
        const added = await client.approvals.resubmit({ workspaceId, ...period, type: "TIMESHEET" });
        expect(added.id).toBe(submitted.id);
        expect(served()).toEqual(["201 approval.submit_own", "200 approval.resubmit_own"]);
    });

    it("sends the type of the request from the body envelope", async () => {
        const { client, workspaceId, served } = await as("member");
        const submitted = await client.approvals.submit({ workspaceId, body: period });
        const added = await client.approvals.resubmit({ workspaceId, body: { ...period, type: "TIMESHEET" } });
        expect(added.id).toBe(submitted.id);
        expect(served()).toEqual(["201 approval.submit_own", "200 approval.resubmit_own"]);
    });

    it("sends the type of the request for another user's period", async () => {
        const { client, workspaceId, served } = await as("team_manager");
        const userId = FX.otherUserId;
        await client.approvals.submitForUser({ workspaceId, userId, ...period });
        const added = await client.approvals.resubmitForUser({ workspaceId, userId, ...period, type: "TIMESHEET" });
        expect(added.owner?.userId).toBe(userId);
        expect(served()).toEqual(["201 approval.submit_for_other", "200 approval.resubmit_for_other"]);
    });

    it.each(["approvals.resubmit", "approvals.resubmitForUser"] as const)("refuses %s by name without the type, before sending it", async (name) => {
        const { client, workspaceId, served } = await as("member");
        const input = { workspaceId, ...(name === "approvals.resubmitForUser" && { path: { userId: FX.otherUserId } }), body: period };
        expect(() => callOperation(client, name, input)).toThrow(OperationInputError);
        expect(() => callOperation(client, name, input)).toThrow(/body\.type is missing/);
        expect(served()).toEqual([]);
    });
});
