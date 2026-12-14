import { describe, expect, it } from "vitest";

import { seedWorkspace } from "../../testkit/index.mjs";
import { createClockifyClient } from "../create-client.js";
import { IntentRefusedError } from "../intents.js";

const start = "2026-11-17T10:05:00Z";
const end = "2026-11-17T10:15:00Z";

describe("a known required custom field in the workspace", () => {
    it.each(["owner", "team_manager", "project_manager", "member"] as const)(
        "permits the observed %s timer starts but blocks completed writes in intents and plans",
        async (role) => {
            const mock = seedWorkspace({ role, scenarios: ["required-custom-fields"] });
            try {
                const sdk = createClockifyClient({ apiKey: "mock", baseUrl: await mock.listen() });
                const context = { requiredCustomField: true, kiosk: false };
                const ws = (await sdk.workspace(mock.workspaceId).withSettings(role)).withContext({ recordedSettings: "0.11", region: "global", entity: context });
                const own = { ...context, subject: "self", approved: false, locked: false, task: false } as const;
                const omitted = { ...own, project: false };
                for (const facts of [omitted, { ...own, project: true, visibility: "public" as const, archived: false }]) {
                    const manual = { ...facts, mode: "manual" as const };
                    expect(ws.can("timeEntries.create", { entity: manual })).toMatchObject({
                        status: "restricted", evidence: "observed", source: expect.stringMatching(/testkit-custom-fields-/),
                    });
                    const timer = { ...facts, mode: "timer" as const };
                    const source = facts.project ? "entry-field-measure-project-20261213070252690" : "entry-field-measure-20261213070151779";
                    expect(ws.can("timeEntries.create", { entity: timer })).toMatchObject({
                        status: "supported", evidence: "observed", source: expect.stringContaining(source),
                    });
                    for (const entry of [manual, timer]) {
                        for (const extra of [{ kiosk: true }, { task: true }, { tag: true }]) {
                            expect(ws.can("timeEntries.create", { entity: { ...entry, ...extra } }).status).toBe("unknown");
                        }
                    }
                    // Only a separate stop probe and its matching optional control establish this outcome.
                    const stop = ws.can("timeEntries.updateForUser", { entity: { ...facts, running: true } });
                    expect(stop).toMatchObject({
                        status: "restricted", evidence: "observed",
                        source: expect.stringMatching(/entry-field-measure-(project-)?stop-/),
                    });
                    expect(ws.can("timeEntries.updateForUser", { entity: { ...facts, running: true, task: true } }).status).toBe("unknown");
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
