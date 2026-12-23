import { readFileSync } from "node:fs";

import { createReplay, type Cassette } from "../../testkit/cassettes.mjs";

const capture = new URL("../../spec/evidence/cassettes/elevation/sync-sqlite-20261213033725648.json", import.meta.url);

/**
 * The recorded scan read each list twice: active, then archived or done. The scan reads it once without that filter, and
 * Clockify then answers with the rows of both (directory-clients.json row 7, live-project-writes.json row 228).
 */
function joined(rows: Cassette["rows"]): Cassette["rows"] {
    const result: Cassette["rows"] = [];
    for (const row of rows) {
        const { archived, "is-active": active, ...query } = row.request.query ?? {};
        if (archived === undefined && active === undefined) result.push(row);
        else if (archived === "false" || active === "true") result.push({ ...row, request: { ...row.request, query } });
        else {
            const first = result.pop()!;
            result.push({ ...first, response: [...first.response as unknown[], ...row.response as unknown[]] });
        }
    }
    return result;
}

export function recordedSyncWithSyntheticConfirmation() {
    const recording = JSON.parse(readFileSync(capture, "utf8")) as Cassette;
    if (recording.rows.length !== 64) throw new Error("Expected the original 64-request SQLite sync recording.");

    const { rows } = recording;
    const synthetic = createReplay({
        ...recording, feature: "synthetic-confirmation",
        rows: [rows[52], rows[63], ...rows.slice(54, 61)],
    });
    const recorded = createReplay({ ...recording, rows: joined(rows) });
    const fetch: typeof globalThis.fetch = (input, init) => {
        if (recorded.remaining) return recorded.fetch(input, init);
        recorded.assertDone();
        return synthetic.fetch(input, init);
    };
    return {
        fetch,
        assertDone() {
            recorded.assertDone();
            synthetic.assertDone();
        },
    };
}
