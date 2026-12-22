// Replays a recorded walk through one stateful twin (scripts/twin/replay.mjs) and compares each answer with the
// existing comparison (scripts/twin/score.mjs): HTTP status, numeric error code, the shape of the projected
// fields, and the Last-Page header. The sealed scorer and the live differential both read these results.
import { replay } from "../twin/replay.mjs";

export const METRICS = Object.freeze(["status", "code", "fields", "lastPage"]);
const ok = (status) => status >= 200 && status < 300;
const numeric = (code) => (typeof code === "number" ? code : null);

/**
 * One result for each walk row that Clockify answered. The rows marked "context" show the workspace the walk ran
 * in: they seed the twin (scripts/twin/seed.mjs) and are not scored. A walk row never seeds the twin. A metric is absent when the row gives nothing to compare: `code` needs a numeric code from Clockify,
 * `fields` a 2xx body on both sides, `lastPage` the header on a matching status. `abstained` marks a twin 501.
 */
export async function replayWalk(run, actionFor) {
    const results = [];
    let index = 0;
    const context = (row) => (row.case === "context" ? actionFor(row) : undefined);
    await replay({ feature: run.feature, cassette: run.feature + "-walk-0.json" }, run, ({ reply, score }) => {
        const row = run.rows[index++];
        if (row.case !== "walk" || row.status == null) return;
        const same = score.status === "same", code = numeric(row.code ?? row.response?.code);
        results.push({
            row: index - 1, operation: actionFor(row), role: row.role, abstained: reply.provenance === "unknown",
            live: { status: row.status, code }, twin: { status: reply.status, code: numeric(reply.data?.code) },
            metrics: { status: same, ...(code !== null && { code: !score.codeDiffers }),
                ...(same && ok(row.status) && row.response != null && { fields: score.shape === "same" }),
                ...(same && typeof row.lastPage === "boolean" && { lastPage: !score.lastPageDiffers }) },
            // Field names and list positions only: [kind, JSON pointer].
            differences: same && ok(row.status) ? score.differences : [],
        });
    }, context);
    return results;
}
