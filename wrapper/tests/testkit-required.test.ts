import { describe, expect, it } from "vitest";

import { seedWorkspace } from "../../testkit/index.mjs";
import { createClockifyClient } from "../create-client.js";
import { IntentRefusedError } from "../intents.js";

const start = "2026-11-17T10:05:00Z";
const end = "2026-11-17T10:15:00Z";

describe("a known required custom field in the workspace", () => {
    it.each(["owner", "team_manager", "project_manager", "member"] as const)(
        "matches %s permissions and prevents both kinds of write",
        async (role) => {
            const mock = seedWorkspace({ role, scenarios: ["required-custom-fields"] });
            try {
                const sdk = createClockifyClient({ apiKey: "mock", baseUrl: await mock.listen() });
                const context = { requiredCustomField: true, kiosk: false };
                const ws = (await sdk.workspace(mock.workspaceId).withSettings(role)).withContext({ region: "global", entity: context });
                const own = { ...context, mode: "manual", subject: "self", approved: false, locked: false, task: false } as const;
                const omitted = { ...own, project: false };
                for (const entity of [omitted, { ...own, project: true, visibility: "public" as const, archived: false }]) {
                    expect(ws.can("timeEntries.create", { entity })).toMatchObject({
                        status: "restricted", evidence: "observed", source: expect.stringMatching(/testkit-custom-fields-/),
                    });
                    for (const extra of [{ mode: "timer" as const }, { kiosk: true }, { task: true }]) {
                        expect(ws.can("timeEntries.create", { entity: { ...entity, ...extra } }).status).toBe("unknown");
                    }
                }
                const before = mock.requests.length;
                await expect(ws.work.log({ start, duration: "10m" })).rejects.toBeInstanceOf(IntentRefusedError);
                expect(mock.requests).toHaveLength(before);
                const plan = await ws.plan([{
                    key: "missing-field", action: "timeEntries.create", body: { start, end, projectId: mock.fixtures.projects.public.id },
                }]);
                expect(plan.items[0]?.restriction).toMatch(/custom text field/);
                await expect(ws.apply(plan, { budget: 1 })).rejects.toMatchObject({ code: "restricted" });
                expect(mock.requests.every((request) => request.method === "GET")).toBe(true);
            } finally {
                await mock.close();
            }
        },
    );
});
