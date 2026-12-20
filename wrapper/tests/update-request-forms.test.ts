import { describe, expect, it } from "vitest";

import { ClockifyApiClient } from "../index.js";

function capturing(bodies: unknown[]) {
    const dispatch: typeof fetch = async (input, init) => {
        const request = input instanceof Request && init === undefined ? input : new Request(input, init);
        bodies.push(await request.json());
        return new Response(JSON.stringify({ id: "record-1" }), {
            status: 200,
            headers: { "content-type": "application/json" },
        });
    };
    return new ClockifyApiClient({ apiKey: "test", fetch: dispatch, maxRetries: 0 });
}

describe("update request forms", () => {
    it("sends the same body whether the fields are flattened or nested under body", async () => {
        const bodies: unknown[] = [];
        const client = capturing(bodies);
        const project = { name: "Project A", billable: true, isPublic: true, archived: true };
        await client.projects.update({ workspaceId: "w-1", projectId: "p-1", ...project });
        await client.projects.update({ workspaceId: "w-1", projectId: "p-1", body: project });
        const customer = { name: "Client A", archived: true, address: "", note: "" };
        await client.clients.update({ workspaceId: "w-1", clientId: "c-1", ...customer });
        await client.clients.update({ workspaceId: "w-1", clientId: "c-1", body: customer });
        expect(bodies).toEqual([project, project, customer, customer]);
    });
});
