import { expect, it } from "vitest";

import { createClockifyClient } from "../create-client.js";
import { IntentRefusedError } from "../intents.js";

import { noMatchingRecords } from "./create-searches.js";

const workspaceId = "a".repeat(24);
const project = { key: "private", action: "projects.create", body: { name: "Internal", isPublic: false } } as const;
const log = { start: "2026-02-01T00:00:00Z", duration: 60, billable: true } as const;

async function freeWorkspace() {
    const requests: string[] = [];
    const client = createClockifyClient({
        apiKey: "offline", retryPolicy: false,
        fetch: noMatchingRecords(async (input, init) => {
            const request = new Request(input, init);
            requests.push(request.method);
            if (request.method !== "GET" || !new URL(request.url).pathname.endsWith("/workspaces/" + workspaceId)) {
                throw new Error("Unexpected request");
            }
            return Response.json({ id: workspaceId, featureSubscriptionType: "FREE", workspaceSettings: {} });
        }),
    });
    return { ws: await client.workspace(workspaceId).withSettings("member"), requests };
}

it("a Free workspace stops both a private project and a billable time entry before writing", async () => {
    const { ws, requests } = await freeWorkspace();
    const plan = await ws.plan([project]);
    expect(plan.items[0]?.capability).toMatchObject({ status: "restricted", reason: "plan_feature_unavailable" });
    await expect(ws.apply(plan, { budget: 1 })).rejects.toMatchObject({ code: "restricted" });
    await expect(ws.work.log(log)).rejects.toMatchObject({ reason: "plan_feature_unavailable" });
    expect(requests.every(method => method === "GET")).toBe(true);
});

for (const comparison of [{ region: "euc1" }, { tokenType: "addonToken" },
    { historical: { profile: "a", case: "client.create" } }] as const) {
    it("does not use a conflicting " + Object.keys(comparison).join("/") + " comparison as permission to write", async () => {
        const { ws, requests } = await freeWorkspace();
        const plan = await ws.plan([{ ...project, body: { name: "Public", isPublic: true } }]);
        const other = ws.withContext(comparison);
        expect(other.can("projects.create", { entity: { visibility: "private" } }).status).toBe("unknown");
        await expect(other.plan([project])).rejects.toMatchObject({ code: "scope" });
        await expect(other.apply(plan, { budget: 1 })).rejects.toMatchObject({ code: "scope" });
        await expect(other.work.log(log)).rejects.toBeInstanceOf(IntentRefusedError);
        await expect(other.clients.ensure("New client")).rejects.toBeInstanceOf(IntentRefusedError);
        expect(requests).toEqual(["GET"]);
    });
}
