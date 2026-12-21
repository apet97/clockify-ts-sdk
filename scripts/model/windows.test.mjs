// The time-window claims of the entry list (filter.start and filter.end) against the measured lists.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { measuredWindows } from "./recordings.mjs";
import { instantOf, verifyWindow } from "./windows.mjs";

const root = new URL("../../", import.meta.url);
const read = path => JSON.parse(readFileSync(new URL(path, root), "utf8"));
const ZONES = "spec/evidence/drift/time-entry-list-caller-zone-2026-12-21.json";
const EDGES = "spec/evidence/drift/time-entry-list-bound-edges-2026-12-21.json";
const op = read("spec/model/operations/getWorkspacesWorkspaceIdUserUserIdTimeEntries.json");
const claimOf = option => op.claims.effect.find(c => c.id === op.operationId + ".filter." + option);

// The two recordings as the registry serves them. `change` edits the raw file before it is decoded.
function corpusOf(change = () => {}, files = [ZONES, EDGES]) {
    const records = new Map(files.map(path => {
        const data = read(path);
        change(path, data);
        return [path, { cassette: path, pool: "measured", feature: "windows", recordedAt: data.recordedAt, rows: measuredWindows(data) }];
    }));
    return { cite(location, purpose) {
        assert.equal(purpose, "windows");
        const [path, at] = location.split("#rows/");
        const record = records.get(path);
        if (!record) throw new Error("Unregistered recording reference");
        return { row: record.rows[Number(at)], record, index: Number(at), run: record };
    } };
}
const verify = (corpus, claim, operation = op) => verifyWindow(corpus, operation, claim);
const withValue = (option, value) => {
    const operation = structuredClone(op);
    const claim = operation.claims.effect.find(c => c.id === op.operationId + ".filter." + option);
    Object.assign(claim.value, value);
    return [operation, claim];
};

test("both window claims are observed, and every cited list returned what the rule gives", () => {
    for (const option of ["start", "end"]) {
        const claim = claimOf(option);
        assert.equal(claim.label, "observed");
        assert.equal(claim.value.zone, "caller");
        const { scan } = verify(corpusOf(), claim);
        assert.equal(scan.rows, 90, option);
    }
    assert.equal(claimOf("start").value.bound, "inclusive");
    assert.equal(claimOf("end").value.bound, "exclusive");
});

test("a list that returned an entry the rule leaves out is refused", () => {
    // The owner, in Europe/Belgrade, asked for 00:00Z to 23:59:59Z on a winter day: 23:00Z the day before to
    // 22:59:59Z. The entry at 23:30Z is outside. Plant it in that list's answer.
    const planted = corpusOf((path, data) => {
        if (path !== ZONES) return;
        const row = data.rows[0];
        assert.deepEqual([row.caller, row.callerTimeZone, row.start, row.returnedOffsetsHours], ["owner", "Europe/Belgrade", "2032-01-14T00:00:00Z", [-0.5, 12, 22.5]]);
        row.returnedOffsetsHours = [-0.5, 12, 22.5, 23.5];
    });
    for (const option of ["start", "end"]) {
        assert.throws(() => verify(planted, claimOf(option)), new RegExp("disagrees with " + ZONES.replaceAll(".", "\\.") + "#rows/0"));
    }
});

test("a list that lacks an entry the rule keeps is refused", () => {
    const planted = corpusOf((path, data) => {
        if (path === EDGES) data.rows.find(row => row.case === "plain" && row.bound === "start" && row.start === "2032-07-14T03:15:00Z").returnedOffsetsHours.shift();
    });
    assert.throws(() => verify(planted, claimOf("start")), /disagrees with .*bound-edges.*#rows\/30/);
});

test("every other reading of a bound is refused by the cited lists", () => {
    const corpus = corpusOf();
    for (const [option, value] of [["start", { zone: "listedUser" }], ["start", { zone: "written" }], ["start", { bound: "exclusive" }],
        ["start", { clockChange: "offset-after" }], ["start", { field: "timeInterval.end" }], ["end", { zone: "listedUser" }],
        ["end", { zone: "written" }], ["end", { bound: "inclusive" }], ["end", { clockChange: "offset-after" }], ["end", { field: "timeInterval.end" }]]) {
        const [operation, claim] = withValue(option, value);
        assert.throws(() => verify(corpus, claim, operation), /disagrees with/, option + " " + JSON.stringify(value));
    }
});

test("lists that do not decide a part of the rule do not make it observed", () => {
    // Without the lists at a bound and at a clock change, an inclusive and an exclusive bound fit the same answers.
    const claim = structuredClone(claimOf("start"));
    claim.evidence[0].rows = claim.evidence[0].rows.filter(location => location.startsWith(ZONES));
    assert.throws(() => verify(corpusOf(), claim), /the cited lists also fit/);
    // With callers in one time zone only, the caller's zone and the listed user's zone fit the same answers.
    const oneZone = corpusOf((path, data) => {
        if (path === ZONES) data.rows = data.rows.filter(row => row.callerTimeZone === "Europe/Belgrade" && row.listedUserTimeZone === "Europe/Belgrade");
    });
    const kept = read(ZONES).rows.flatMap((row, index) => row.callerTimeZone === "Europe/Belgrade" && row.listedUserTimeZone === "Europe/Belgrade" ? [index] : []);
    const narrow = structuredClone(claimOf("start"));
    narrow.evidence[0].rows = [...kept.keys()].map(index => ZONES + "#rows/" + index).concat(narrow.evidence[0].rows.filter(location => location.startsWith(EDGES)));
    assert.throws(() => verify(oneZone, narrow), /the cited lists also fit/);
});

test("a claim must cite every list of its recordings that reads its bound", () => {
    const claim = structuredClone(claimOf("end"));
    claim.evidence[0].rows = claim.evidence[0].rows.slice(1);
    assert.throws(() => verify(corpusOf(), claim), /cites a part of the measured lists/);
});

test("the statement names the measured scope, and a narrower recording makes it stale", () => {
    const { statement } = claimOf("start");
    assert.match(statement, /wall-clock time in the caller's time zone/);
    assert.match(statement, /callers in Etc\/UTC and Europe\/Belgrade/);
    assert.match(statement, /API keys of 5 roles and an add-on token installed by the owner/);
    assert.match(claimOf("end").statement, /an entry that starts exactly on `end` is not listed/);
    // The same lists without the add-on token: the sentence would claim a caller that was not measured.
    const kept = read(ZONES).rows.flatMap((row, index) => row.token === "apiKey" ? [index] : []);
    const noAddon = corpusOf((path, data) => { if (path === ZONES) data.rows = data.rows.filter(row => row.token === "apiKey"); });
    const claim = structuredClone(claimOf("start"));
    claim.evidence[0].rows = [...kept.keys()].map(index => ZONES + "#rows/" + index).concat(claim.evidence[0].rows.filter(location => location.startsWith(EDGES)));
    assert.throws(() => verify(noAddon, claim), /inconsistent statement/);
});

test("a bound in a skipped or repeated hour takes the offset before the clock change", () => {
    // The instants are the ones the recording's finding states for Europe/Belgrade.
    const at = text => Date.parse(text);
    assert.equal(instantOf(at("2032-03-28T02:30:00Z"), "Europe/Belgrade", "offset-before"), at("2032-03-28T01:30:00Z"));
    assert.equal(instantOf(at("2032-10-31T02:30:00Z"), "Europe/Belgrade", "offset-before"), at("2032-10-31T00:30:00Z"));
    assert.equal(instantOf(at("2032-03-28T02:30:00Z"), "Europe/Belgrade", "offset-after"), at("2032-03-28T00:30:00Z"));
    assert.equal(instantOf(at("2032-10-31T02:30:00Z"), "Europe/Belgrade", "offset-after"), at("2032-10-31T01:30:00Z"));
    // Away from a clock change there is one answer: UTC+1 in January, UTC+2 in July.
    for (const change of ["offset-before", "offset-after"]) {
        assert.equal(instantOf(at("2032-01-14T00:00:00Z"), "Europe/Belgrade", change), at("2032-01-13T23:00:00Z"));
        assert.equal(instantOf(at("2032-07-14T00:00:00Z"), "Europe/Belgrade", change), at("2032-07-13T22:00:00Z"));
        assert.equal(instantOf(at("2032-03-28T03:00:00Z"), "Europe/Belgrade", change), at("2032-03-28T01:00:00Z"));
        assert.equal(instantOf(at("2032-07-14T00:00:00Z"), "Etc/UTC", change), at("2032-07-14T00:00:00Z"));
    }
});

test("the recording decoder refuses a row it cannot type", () => {
    const broken = edit => () => { const data = read(ZONES); edit(data); measuredWindows(data); };
    assert.throws(broken(data => { data.rows[0].returnedOffsetsHours = [3]; }), /Invalid measured row/);
    assert.throws(broken(data => { data.rows[0].callerTimeZone = "Mars/Olympus"; }), /Invalid measured row/);
    assert.throws(broken(data => { data.rows[0].token = "addonInstallation"; }), /Invalid measured row/);
    assert.throws(broken(data => { data.rows[0].start = "2032-01-14T00:00:00"; }), /Invalid measured row/);
    assert.throws(broken(data => { data.environment = "production"; }), /Invalid measured recording/);
    const rows = measuredWindows(read(ZONES));
    assert.equal(rows.length, 72);
    assert.deepEqual(rows.at(-1), { case: "summer", operationId: op.operationId, method: "GET", path: "/workspaces/{workspaceId}/user/{userId}/time-entries",
        status: 200, request: { path: "/workspaces/{workspaceId}/user/{userId}/time-entries", query: { start: "2032-07-13T19:00:00-05:00", end: "2032-07-14T18:59:59-05:00" } },
        tokenType: "addon", installedBy: "owner", environment: "developer", callerTimeZone: "Europe/Belgrade", listedUser: "admin", listedUserTimeZone: "Etc/UTC",
        entryMs: 600000, entries: [-1.5, -0.5, 12, 22.5, 23.5].map(hours => Date.parse("2032-07-14T00:00:00Z") + hours * 3600000),
        returned: [-1.5, -0.5, 12].map(hours => Date.parse("2032-07-14T00:00:00Z") + hours * 3600000) });
});
