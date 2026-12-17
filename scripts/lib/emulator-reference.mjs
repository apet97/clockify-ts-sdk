import assert from "node:assert/strict";

const metrics = ["http", "support", "code", "transport", "fields"];
const columns = ["source", "partition", "rows", "responses",
    ...metrics.flatMap(name => [name + ".compared", name + ".matched"])];
const source = /^spec\/evidence\/(?:role-access-matrix|cassettes\/elevation\/[a-zA-Z0-9._-]+)\.json$/;

function verify(result) {
    const { rows, responses } = result;
    assert.ok(Number.isSafeInteger(rows) && rows >= 0 && Number.isSafeInteger(responses) && responses >= 0 && responses <= rows);
    for (const key of metrics) {
        const { compared, matched } = result[key];
        assert.ok(Number.isSafeInteger(compared) && Number.isSafeInteger(matched) &&
            matched >= 0 && matched <= compared && compared <= rows, "invalid emulator counts for " + key);
    }
}

/**
 * No API requests or replay payloads belong in the public site. Link to the reviewed recording at the same revision as
 * the generated results.
 */
export function emulatorReference(report, base, recording) {
    assert.equal(report.schemaVersion, 1);
    assert.deepEqual(report.columns, columns);
    verify(report.totals);
    const captures = new Map();
    for (const row of report.recordings) {
        const [file, pool, rows, responses] = row;
        assert.equal(row.length, columns.length);
        assert.match(file, source);
        assert.ok(!captures.has(file), "duplicate emulator recording");
        const scores = { rows, responses };
        for (const [i, key] of metrics.entries()) {
            scores[key] = { compared: row[4 + i * 2], matched: row[5 + i * 2] };
        }
        verify(scores);
        captures.set(file, { file, pool, scores, differences: [] });
    }
    const counts = [...captures.values()].map(item => item.scores);
    for (const key of ["rows", "responses"]) {
        assert.equal(counts.reduce((sum, record) => sum + record[key], 0), report.totals[key]);
    }
    for (const key of metrics) {
        for (const field of ["matched", "compared"]) {
            assert.equal(counts.reduce((sum, record) => sum + record[key][field], 0), report.totals[key][field]);
        }
        for (const location of report.differences[key]) {
            const [file, index] = location.split("#rows/");
            const capture = captures.get(file);
            assert.ok(capture && /^\d+$/.test(index) && Number(index) < capture.scores.rows);
            const row = recording(file).links[Number(index)];
            assert.ok(row, "missing emulator comparison row");
            capture.differences.push({ key, row });
        }
    }
    for (const capture of captures.values()) {
        for (const key of metrics) {
            const { compared, matched } = capture.scores[key];
            assert.equal(capture.differences.filter(item => item.key === key).length, compared - matched);
        }
    }
    for (const result of Object.values(report.byAction)) verify(result);
    const model = { base, totals: report.totals, recordings: [...captures.values()], byAction: report.byAction };
    if (report.tagDelivery) {
        const { file, checks, matched } = report.tagDelivery;
        assert.equal(file, "wrapper/tests/fixtures/webhook-events/new-tag.json");
        const fields = Object.values(checks);
        assert.ok(fields.length && fields.every(value => typeof value === "boolean"));
        assert.equal(matched, fields.every(Boolean));
        model.delivery = { url: base + file, matched };
    }
    return model;
}
