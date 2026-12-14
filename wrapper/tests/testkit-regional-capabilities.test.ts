import { expect, it, onTestFinished } from "vitest";

import { createClockifyEmulator, emulatorSettings } from "../../testkit/emulator.mjs";
import { createClockifyClient } from "../create-client.js";

it.each([
    ["eu", "euc1", "TRIAL"], ["us", "use2", "PRO"], ["uk", "euw2", "ENTERPRISE"],
] as const)("uses the %s transport for both the workspace read and the permitted write", async (profile, region, plan) => {
    const local = createClockifyEmulator({ role: "member", region, plan,
        settings: { ...emulatorSettings(), forceDescription: true, expensesEnabled: false } });
    onTestFinished(() => local.close());
    const hosts: string[] = [];
    const client = createClockifyClient({
        apiKey: "offline", routing: { profile, acknowledgeUnconfirmedRegion: true }, retryPolicy: false,
        fetch(input, init) {
            const request = new Request(input, init);
            hosts.push(new URL(request.url).hostname);
            return local.fetch(request);
        },
    });
    const ws = await client.workspace(local.workspaceId).withSettings("member");
    const result = ws.can("projects.create", { region });
    expect(result).toMatchObject({ status: "supported", evidence: "observed", match: { plan: { supplied: plan } } });
    expect(Object.keys(result.match.ignoredSettings)).toEqual(expect.arrayContaining(["forceDescription", "expensesEnabled"]));
    expect(ws.can("projects.create", { region: "global" }).status).toBe("unknown");
    const project = await ws.projects.create({ name: "Editorial calendar", isPublic: true });
    expect(project).toMatchObject({ name: "Editorial calendar", public: true });
    expect(hosts).toEqual([region + ".clockify.me", region + ".clockify.me"]);
});
