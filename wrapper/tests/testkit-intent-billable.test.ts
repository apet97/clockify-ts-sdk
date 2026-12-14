import { readFileSync } from "node:fs";

import { expect, it, onTestFinished } from "vitest";

import { createReplay, MOCK_ROLES, seedWorkspace, type CassetteRow, type SeedWorkspaceOptions } from "../../testkit/index.mjs";
import { createClockifyClient } from "../create-client.js";

const start = "2026-01-15T10:00:00Z";
const end = "2026-01-15T10:01:00Z";
const minute = { start, description: "Billable minute", billable: true };

it.each(MOCK_ROLES)("logs the held-out billable minute as %s and preserves the wire receipt", async (role) => {
    const name = "capabilities-validation-billable-from-true-20261213091401505.json";
    const tape = new URL("../../spec/evidence/cassettes/elevation/" + name, import.meta.url);
    const { rows } = JSON.parse(readFileSync(tape, "utf8")) as { rows: CassetteRow[] };
    const write = rows.find((row) => row.method === "POST" && row.role === role)!;
    const body = write.request.body as { description: string, start: string };
    const replay = createReplay({ schemaVersion: 1, rows: [rows[0], write] });
    const client = createClockifyClient({ apiKey: "offline", fetch: replay.fetch, retryPolicy: false });
    const ws = (await client.workspace("1".padStart(24, "0")).withSettings(role)).withContext({ recordedSettings: "0.11" });
    const receipt = await ws.work.log({
        start: body.start, duration: 60, description: body.description, billable: true,
    });
    expect(receipt.sent.input).toEqual(body);
    expect(receipt.returned).toMatchObject({ description: body.description, billable: true });
    expect(receipt.warnings).toEqual([]);
    replay.assertDone();
});

async function fixture(scenarios: NonNullable<SeedWorkspaceOptions["scenarios"]>) {
    const mock = seedWorkspace({ role: "owner", scenarios });
    onTestFinished(() => mock.close());
    const client = createClockifyClient({ apiKey: "offline", baseUrl: await mock.listen(), retryPolicy: false });
    const ws = (await client.workspace(mock.workspaceId).withSettings("owner")).withContext({
        recordedSettings: "0.11", region: "global", userId: mock.userId,
    });
    return { ws, mock, project: { id: mock.fixtures.projects.public.id } };
}

it("keeps the owner lock exception scoped to the observed entry even with a stale billable hint", async () => {
    const { ws, mock, project } = await fixture(["locked"]);
    const current = ws.withContext({ entity: { billable: false } });
    const before = mock.requests.length;
    for (const input of [minute, { ...minute, project }]) {
        await expect(current.work.log({ ...input, duration: 60 })).rejects.toMatchObject({
            name: "IntentRefusedError", reason: expect.stringMatching(/locked.*unknown/i),
        });
    }
    expect(mock.requests).toHaveLength(before);
    const regular = await ws.withContext({ entity: { billable: true } }).work.log({
        start, duration: 60, project, description: "Nonbillable minute", billable: false,
    });
    expect(regular.returned.billable).toBe(false);
    expect(regular.warnings).toEqual([]);
});

it("warns for an unmeasured billable timer at start and checks its saved flag before stopping", async () => {
    const { ws, project } = await fixture(["archived"]);
    const started = await ws.work.start({ ...minute, project });
    expect(started.sent.input.billable).toBe(true);
    expect(started.warnings.join(" ")).toMatch(/unknown/i);
    const active = ws.withContext({ entity: { approved: false, archived: false, visibility: "public", billable: false } });
    const stopped = await active.work.stop({ end });
    expect(stopped.resolved.timeEntryId).toBe(started.returned.id);
    expect(stopped.warnings.join(" ")).toMatch(/unknown/i);
});

it("warns about the local stop safeguard if a server accepts a billable timer without the required value", async () => {
    // A composed fixture simulates acceptance. The standalone field scenario
    // only replays timer starts that omitted the billable flag.
    const { ws, project } = await fixture(["archived", "required-custom-fields"]);
    const current = ws.withContext({ entity: { requiredCustomField: true, kiosk: false, approved: false } });
    const receipt = await current.work.start({ ...minute, project });
    expect(receipt.returned.billable).toBe(true);
    expect(receipt.warnings.join(" ")).toMatch(/stop.*required custom field.*unknown/i);
});

it("retains the required field safeguard while leaving unmeasured billable outcomes unknown", async () => {
    const { ws, mock } = await fixture(["required-custom-fields"]);
    const field = { requiredCustomField: true, kiosk: false, approved: false };
    const current = ws.withContext({ entity: field });
    const entity = { ...field, task: false, project: false, subject: "self", locked: false, billable: true } as const;
    expect(current.can("timeEntries.create", { entity: { ...entity, mode: "manual" } }).status).toBe("unknown");
    await expect(current.work.log({ ...minute, duration: 60 })).rejects.toMatchObject({
        name: "IntentRefusedError", reason: expect.stringMatching(/billable.*unknown/i),
    });
    expect(mock.requests.every(({ method }) => method === "GET")).toBe(true);
    const started = await current.work.start({ start, description: minute.description });
    expect(started.warnings.join(" ")).toMatch(/stop.*required custom field/i);
    // Simulate a change in Clockify after the start. The missing-field
    // control only measured a timer which remained nonbillable.
    const timer = mock.state.entries.find((row) => row.id === started.returned.id)!;
    timer.billable = true;
    expect(current.can("timeEntries.updateForUser", { entity: { ...entity, running: true } }).status).toBe("unknown");
    await expect(current.work.stop({ end })).rejects.toMatchObject({
        name: "IntentRefusedError", reason: expect.stringMatching(/billable.*unknown/i),
    });
    expect(mock.requests.filter(({ method }) => method !== "GET").map(({ method }) => method)).toEqual(["POST"]);
    expect(timer.timeInterval).toMatchObject({ end: null });
});
