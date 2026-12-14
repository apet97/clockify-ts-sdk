import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createReplay } from "../../testkit/cassettes.mjs";
import { createClockifyClient } from "../create-client.js";
import {
    currencyId, durationSeconds, majorToMinor, minorToMajor, parseDuration, parseId, parseMajorUnits,
    parseMinorUnits, projectId, roundDuration, roundMinorUnits, userId, workspaceId,
} from "../domain.js";
import { reportQuery } from "../report-query.js";

const capture = new URL("../../spec/evidence/cassettes/elevation/domain-verify-20261213041422811.json", import.meta.url);
const raw = (n: number) => String(n).padStart(24, "0");

async function setup() {
    const replay = createReplay(JSON.parse(readFileSync(capture, "utf8")) as unknown);
    const client = createClockifyClient({ apiKey: "offline", fetch: replay.fetch, retryPolicy: false });
    const scope = workspaceId(raw(1));
    const workspace = await client.workspaces.get({ workspaceId: scope });
    const ws = client.workspace(scope).withContext({
        role: "owner", settings: workspace.workspaceSettings!, plan: workspace.featureSubscriptionType!, timeZone: "UTC",
    });
    return { replay, ws, workspace };
}

it("replays the complete priced entry including setup, the half-cent difference and cleanup", async () => {
    const { ws, replay, workspace } = await setup();
    expect(currencyId(workspace.currencies![0]!.id!)).toBe(raw(2));
    const name = "zz-sdk-test-20261213041422811-priced";
    const rate = majorToMinor(parseMajorUnits("12.34"));
    const created = await ws.projects.create({
        name, billable: true, isPublic: true, hourlyRate: { amount: rate, since: "2026-01-01T00:00:00Z" },
    });
    expect(parseMinorUnits(created.hourlyRate?.amount)).toBe(rate);
    const id = projectId(created.id);
    const duration = roundDuration(parseDuration("1h 7m 30s"), durationSeconds(900));
    const { returned } = await ws.work.log({
        project: { id }, date: "2026-12-07", time: "10:00", description: "zz-sdk-test-20261213041422811-round", billable: true, duration,
    });
    expect(parseDuration(returned.timeInterval?.duration)).toBe(duration);
    expect(parseId("project", returned.projectId)).toBe(id);
    const author = parseId("user", returned.userId);
    const day = { from: "2026-12-07", through: "2026-12-07", timeZone: "UTC" };
    const result = await reportQuery(ws, day).where({ users: [author], projects: [id] }).amounts("EARNED").reconcile();
    expect(result.time).toBe("matched");
    expect(result.money).toBe("different");
    expect(result.differences).toEqual([{
        field: "earned", currency: "USD", reported: 1543, computed: 1542.5, delta: 0.5,
        explanation: "matches-rounded-minor-units",
    }]);
    expect(result.reported.seconds).toBe(4500);
    const amounts = result.amounts.byCurrency[0]!.amounts;
    expect(amounts).toEqual({ EARNED: 1543, TOTAL: 1542.5 });
    expect(minorToMajor(roundMinorUnits(amounts.TOTAL!))).toBe(15.43);
    await ws.timeEntries.delete({ timeEntryId: parseId("timeEntry", returned.id) });
    await ws.projects.update({ projectId: id, name, archived: true });
    await ws.projects.delete({ projectId: id });
    replay.assertDone();
});

it("identifies the subject of an observed action without treating an ID as permission", async () => {
    const { ws, replay } = await setup();
    const actor = userId("a".repeat(24));
    const other = userId(raw(90));
    const active = { locked: false, archived: false, approved: false, visibility: "public" } as const;
    const entity = { ...active, mode: "manual", project: true, userId: actor } as const;
    const before = replay.remaining;
    const partial = ws.withContext({ userId: actor });
    expect(partial.can("timeEntries.create", { entity })).toMatchObject({ status: "unknown", evidence: "none" });
    // This cassette predates the extended workspace projection.
    const bound = partial.withContext({ recordedSettings: "0.11" });
    expect(bound.can("timeEntries.create", { entity })).toMatchObject({ status: "supported", evidence: "observed" });
    expect(bound.capabilities({ entity: { ...active, managed: true, userId: other } })["timeEntries.createForUser"])
        .toMatchObject({ status: "supported", evidence: "observed" });
    expect(ws.can("timeEntries.create", { entity }).status).toBe("unknown");
    for (const override of [
        { subject: "other" as const }, { userId: other }, { userId: actor.toUpperCase() }, { userId: "malformed" },
    ]) {
        expect(bound.can("timeEntries.create", { entity: { ...entity, ...override } }).status).toBe("unknown");
    }
    expect(replay.remaining).toBe(before);
});
