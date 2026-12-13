import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { createReplay, MOCK_ROLES, type CassetteRow } from "../../testkit/index.mjs";
import { createClockifyClient } from "../create-client.js";
import { parseDuration } from "../domain.js";

const file = new URL("../../spec/evidence/cassettes/elevation/intent-dst-20261213080659368.json", import.meta.url);
const capture = JSON.parse(readFileSync(file, "utf8")) as { rows: (CassetteRow & { case: string })[] };
const timeZone = "America/Los_Angeles";
const local = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit" });

it.each(MOCK_ROLES)("replays %s spring and both November 01:30 receipts with no host timezone dependency", async (role) => {
    const writes = capture.rows.filter((row) => row.method === "POST" && row.role === role);
    expect(writes.map((row) => row.case)).toEqual(["dst-spring", "dst-first", "dst-second"]);
    const replay = createReplay({ schemaVersion: 1, rows: [capture.rows[0], ...writes] });
    const client = createClockifyClient({ apiKey: "offline", fetch: replay.fetch, retryPolicy: false });
    const ws = (await client.workspace("1".padStart(24, "0")).withSettings(role)).withContext({ timeZone });
    await expect(ws.work.log({ date: "2026-03-08", time: "02:30", duration: "1h" })).rejects.toThrow(/does not exist/);
    await expect(ws.work.log({ date: "2026-11-01", time: "01:30", duration: "1h" })).rejects.toThrow(/Ambiguous/);
    expect(replay.remaining).toBe(3);
    const inputs = [
        { date: "2026-03-08", time: "01:30", duration: "2h" },
        { start: "2026-11-01T01:30:00-07:00", duration: "1h" },
        { start: "2026-11-01T01:30:00-08:00", duration: "1h" },
    ] as const;
    const intervals = [];
    for (const [i, input] of inputs.entries()) {
        const body = writes[i]!.request.body as { description: string };
        const receipt = await ws.work.log({ ...input, description: body.description });
        expect(receipt.sent.input).toEqual(body);
        const interval = receipt.returned.timeInterval!;
        intervals.push([local.format(new Date(interval.start!)), local.format(new Date(interval.end!)),
            parseDuration(interval.duration!)]);
    }
    expect(intervals).toEqual([["01:30", "04:30", 7200], ["01:30", "01:30", 3600], ["01:30", "02:30", 3600]]);
    replay.assertDone();
});
