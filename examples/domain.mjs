// From a built checkout. Use checked IDs and elapsed seconds in a local workspace.
import assert from "node:assert/strict";
import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";
import {
    durationSeconds, majorToMinor, minorToMajor, parseDuration, parseId, parseMajorUnits,
    reportedMinorUnits, roundDuration, roundMinorUnits, userId, workspaceId,
} from "@apet97/clockify115-sdk/domain";
import { seedWorkspace } from "@apet97/clockify115-testkit";

const scope = workspaceId("1".repeat(24));
const actor = userId("2".repeat(24));
const mock = seedWorkspace({ workspaceId: scope, userId: actor, scenarios: ["multiple-currencies"] });
try {
    const client = createClockifyClient({ baseUrl: await mock.listen(), apiKey: "offline" });
    const ws = client.workspace(scope).withContext({ userId: actor, timeZone: "UTC" });
    const project = parseId("project", mock.fixtures.projects.public.id);
    const worked = parseDuration("1h 7m 30s");
    const rounded = roundDuration(worked, durationSeconds(15 * 60));
    const receipt = await ws.work.log({
        project: { id: project }, date: "2026-12-07", time: "10:00",
        duration: rounded, billable: true, description: "Support",
    });
    const logged = parseDuration(receipt.returned.timeInterval.duration);
    assert.equal(logged, rounded);
    // An illustrative USD quote at 12.34 per hour. Choose explicitly when to round.
    const hourly = majorToMinor(parseMajorUnits("12.34"));
    const prorated = reportedMinorUnits(hourly * logged / 3600);
    const quotedUSD = minorToMajor(roundMinorUnits(prorated));
    assert.equal(quotedUSD, 15.43);
    console.log(JSON.stringify({ worked, logged, hourly, prorated, quotedUSD }));
} finally {
    await mock.close();
}
