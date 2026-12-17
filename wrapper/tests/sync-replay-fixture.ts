import { readFileSync } from "node:fs";

import { createReplay, type Cassette } from "../../testkit/cassettes.mjs";

const capture = new URL("../../spec/evidence/cassettes/elevation/sync-sqlite-20261213033725648.json", import.meta.url);

export function recordedSyncWithSyntheticConfirmation() {
    const recording = JSON.parse(readFileSync(capture, "utf8")) as Cassette;
    const recorded = createReplay(recording);
    if (recorded.remaining !== 64) throw new Error("Expected the original 64-request SQLite sync recording.");

    const { rows } = recording;
    const synthetic = createReplay({
        ...recording, feature: "synthetic-confirmation",
        rows: [rows[52], rows[63], ...rows.slice(54, 61)],
    });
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
