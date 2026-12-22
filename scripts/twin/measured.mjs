// npm run twin:measured — replay the measured developer-workspace recordings (write refusals and their
// repeat samples, reads, repeats, lag, omissions, effects, input limits, settings and role recordings)
// through the twin and count how often it gives Clockify's answer: the same status and, for a refusal,
// the same body code and a message Clockify gave for the same request. twin:fidelity does not replay
// these files; this is their own agreement measure. Rows that name a record the recording did not
// create (pre-existing workspace data the twin cannot hold) are counted as unbound, outside the score, and so are rows
// whose body lacks a field that nobody can complete (sent-body.mjs).
//
// measured-start.mjs makes the twin of a recording and its callers, and measured-ids.mjs finds the twin's record for each recorded ID.
//
// A row with `existing` shows records that the workspace had before the recording. It is replayed and not scored.
// A row with `settings: "baseline"` ran before the setting was changed that the recording is about (context.baseline).
// Every file is one session. Files whose name hashes into the held-out split are reported apart, in three lines: those that a hand-written module of the
// emulator names, those that only a test names, and the others. split.mjs says what each line proves.
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isDirectInvocation, writeFileAtomic } from "../lib/script-files.mjs";
import { lackedRole } from "../model/lacked-roles.mjs";
import { objectId, operationOf, translate, workspaceId } from "./measured-ids.mjs";
import { roleOf, secondMember, startSession } from "./measured-start.mjs";
import { sentBody, sentForm } from "./sent-body.mjs";
import { heldOutGroups, heldOutNames, splitOf } from "./split.mjs";

const root = new URL("../../", import.meta.url);
const read = path => JSON.parse(readFileSync(new URL(path, root), "utf8"));
const unboundId = "<unbound ID>";
export const measuredPattern = /^(?:write-errors|reads|repeats|lag|omissions|effects|input-limits|settings|clears-roles|probe|directory|money|live)-?.*\.json$|^write-errors\.json$/;

export function measuredFiles() {
    const recordings = readdirSync(new URL("spec/evidence/recordings/", root)).filter(name => measuredPattern.test(name))
        .map(name => "spec/evidence/recordings/" + name);
    const samples = readdirSync(new URL("spec/evidence/samples/", root)).filter(name => /^write-refusals-repeat-.*\.json$/.test(name))
        .map(name => "spec/evidence/samples/" + name);
    return [...recordings, ...samples].sort();
}

export { splitOf };

const keyOf = (row, context) => [operationOf(row), row.case ?? "", roleOf(row, context), row.status].join("|");
// The recorder replaced some messages with "redacted"; those rows compare status and code only.
const messageOf = body => body && typeof body === "object" && !Array.isArray(body) && typeof body.message === "string" &&
    body.message !== "redacted" ? body.message : null;
/** The texts of each request with an empty body in the repeats. */
let repeated;
/**
 * Clockify checks an empty body in no fixed order, and its text names any one of the missing fields. The repeats sent each such request several
 * times. This gives all texts of the requests that got `message` too, whoever sent them. It reads no held-out repeat.
 */
function textsBeside(row, message) {
    const empty = ({ request }) => JSON.stringify(request?.body) === "{}";
    if (!empty(row)) return [];
    if (!repeated) {
        repeated = new Map();
        for (const file of measuredFiles().filter(name => name.includes("/samples/") && splitOf(name) !== "held-out")) {
            const run = read(file);
            for (const sample of run.rows.filter(item => empty(item) && messageOf(item.response) !== null)) {
                const key = keyOf({ ...sample, case: sample.case.replace(/\.sample\d+$/, "") }, run.context);
                repeated.set(key, (repeated.get(key) ?? new Set()).add(messageOf(sample.response)));
            }
        }
    }
    return [...repeated].filter(([key, texts]) => key.startsWith(operationOf(row) + "|") && key.endsWith("|" + row.status) && texts.has(message)).flatMap(([, texts]) => [...texts]);
}
const codeOf = body => body && typeof body === "object" && !Array.isArray(body) && Number.isInteger(body.code) ? body.code : null;

/** The request of a row with the twin's IDs. `unbound` has the IDs of the path that nobody can bind, and `withheld` the fields that the recorder left out. */
function requestFor(row, known, index) {
    const recorded = (row.request?.path ?? row.path).replaceAll("{workspaceId}", workspaceId), parts = recorded.split("/");
    const { body: sent, withheld } = sentBody({ ...row, request: { ...row.request, path: recorded } }, {}, index), body = translate(sent, known);
    const unbound = parts.filter(part => objectId.test(part) && part !== workspaceId && !known.has(part));
    const query = new URLSearchParams();
    for (const [key, item] of Object.entries(row.request?.query ?? {})) {
        for (const field of Array.isArray(item) ? item : [item]) query.append(key, String(translate(field, known)));
    }
    const init = { method: row.method };
    if (body !== undefined) {
        if (["createExpense", "updateExpense"].includes(operationOf(row)) && body && typeof body === "object")
            init.body = sentForm(body, row.response?.notes === "redacted" ? "Withheld note" : undefined, operationOf(row) === "createExpense" && Boolean(row.response?.fileId));
        else {
            init.body = JSON.stringify(body);
            init.headers = { "Content-Type": "application/json" };
        }
    }
    return { target: parts.map(part => known.get(part) ?? part).join("/") + (query.size ? "?" + query : ""), init, unbound, withheld };
}

/**
 * What a recorder did to the workspace with requests that it did not record. The replay does it before the row that `when` tells. A new recorder that
 * leaves requests out gets its line here.
 */
const unrecorded = [
    // `gone` in scripts/live/whole-reply-areas.mjs and scripts/live/whole-reply-lists.mjs archives this project.
    { when: row => row.case === "gone.delete" && operationOf(row) === "deleteProject",
        send: (twin, target) => twin.fetch(target, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ archived: true }) }) },
    // `webhooks` in scripts/live/whole-reply-areas.mjs deletes the webhook of this log.
    { when: row => row.case === "logs.after-delete", send: (twin, target) => twin.fetch(target.replace(/\/logs$/, ""), { method: "DELETE" }) },
    // `clear` of seriesUpdate in scripts/live/whole-reply-states.mjs removes each series before it makes the next one.
    { when: (row, run) => / series-update$/.test(run.producer) && row.case.endsWith(".create"), send: twin => { twin.state.assignments.length = 0; } },
];

/**
 * Moves the twin's clock to the time of the request, because a period can lie between two writes of a recording. A row without a time does not move it.
 * Clockify stamps a change of an approval in whole seconds. A stamp after the request was sent means that the change fell into the next second,
 * which a report shows (live-approval-columns.json rows 45 and 46).
 */
async function followClock(twin, run, row) {
    const asked = Date.parse(run.recordedAt) + row.observed?.sentMs, stamped = Date.parse(row.response?.status?.updatedAt);
    const time = stamped > asked && stamped - asked < 1000 ? stamped : asked;
    if (time > twin.now()) await twin.advance(time - twin.now());
}

/** The status and the body of the twin's reply. An error of the twin counts as a reply of its own kind. */
async function replyTo(caller, target, init) {
    try {
        const response = await caller.fetch(target, init), text = await response.text();
        let body;
        try { body = text ? JSON.parse(text) : undefined; } catch { body = text; }
        return { status: response.status, body };
    } catch (error) {
        return { status: "throws", body: { message: String(error.message) } };
    }
}

/**
 * Whether the twin gave the status, the code and a message that Clockify gave for the same request. A message that quotes an ID quotes the twin's: it is
 * read back as the recorded ID it stands for. An ID that the replay never bound (the caller's own) has no counterpart to compare with.
 */
function compared(row, context, messages, { status, body }, { known, recordedIds }) {
    const recorded = { status: row.status, code: codeOf(row.response), message: messageOf(row.response) };
    const twin = { status, code: codeOf(body), message: messageOf(body)?.replace(/\b[0-9a-f]{24}\b/g, id => recordedIds.get(id) ?? unboundId) ?? null };
    const comparable = message => message.replace(/\b[0-9a-f]{24}\b/g, id => known.has(id) ? id : unboundId);
    const same = { status: status === row.status,
        code: row.status < 400 || recorded.code === null || twin.code === recorded.code,
        message: row.status < 400 || recorded.message === null ||
            [...messages.get(keyOf(row, context)) ?? [recorded.message], ...textsBeside(row, recorded.message)].some(message => comparable(message) === twin.message) };
    return { recorded, twin, same, matched: same.status && same.code && same.message };
}

/**
 * Replays one session. `accept` gets the score of each row, the recorded row, and the twin's reply. `unshown` tells that
 * the query or the body names a record that no earlier row showed. `recordedIds` gives the recorded ID for an ID of the twin.
 * `learned` tells that the replay takes a state from before the recording out of this row, so the twin's reply does not show it.
 * `run.decisions` is the twin's option of that name. `lacked` tells that the key did not have the role of the row
 * (scripts/model/lacked-roles.mjs): the row is replayed and not scored.
 */
export async function replaySession(file, run, messages, accept) {
    if (!Array.isArray(run.rows)) return;
    const context = run.context ?? {}, split = splitOf(file), session = startSession(file, run), { twin, ids } = session, { known } = ids;
    try {
        for (const [index, row] of run.rows.entries()) {
            if (!Number.isInteger(row.status) || !row.method) continue;
            session.settle(row);
            const role = roleOf(row, context), binding = ids.bind(row, session.sender(role)), ranked = ids.rankHolidays(row);
            const { target, init, unbound, withheld } = requestFor(row, known, index);
            for (const { when, send } of unrecorded) if (when(row, run)) await send(twin, target);
            await followClock(twin, run, row);

            const { status, body } = await replyTo(session.actor(role), target, init);

            const managed = session.learnPeople(row, status), { learned, recordedIds } = ids.learn(row, status, body);
            accept({ file, split, index, operationId: operationOf(row), role: role === secondMember ? "member" : role, case: row.case ?? null,
                unbound: row.existing === true || unbound.length > 0 || withheld.length > 0, lacked: lackedRole(file, role), binding,
                ...compared(row, context, messages, { status, body }, { known, recordedIds }) }, row,
            { status, body, recordedIds, learned: ranked || managed || learned, unshown: ids.namesUnshown(row) });
        }
    } finally {
        await twin.close();
    }
}

/**
 * One recording with the sender of each row. Some recordings say that an admin read the record before and after each write of another role, and name that role
 * in all three rows. Others have the rows of two people without a role, and name the rows of the second one in the head. Some probes kept the form of an
 * expense beside the body, or inside of it.
 */
function recordingOf(file) {
    const run = read(file);
    for (const { request } of run.rows ?? []) {
        const form = request?.form ?? request?.body?.multipart;
        if (form) request.body = form;
    }
    for (const index of run.context?.secondMember?.rows ?? []) run.rows[index].role = secondMember;
    if (/an admin read, the write, an admin read/.test(run.description)) for (const row of run.rows) if (/(?:^|\.)(?:before|after)\./.test(row.case)) row.role = "admin";
    return run;
}

/** Replays the files and gives the score of each row. `accept` also gets the recorded row, the twin's reply and the recording. */
export async function measureRecorded(files = measuredFiles(), accept = () => {}) {
    // Every message Clockify gave for the same request (operation, case, role, status) across all the files.
    const messages = new Map();
    for (const file of files) {
        const run = recordingOf(file);
        for (const row of run.rows ?? []) {
            const message = messageOf(row.response);
            if (message === null || !Number.isInteger(row.status)) continue;
            const key = keyOf(row, run.context);
            if (!messages.has(key)) messages.set(key, new Set());
            messages.get(key).add(message);
        }
    }
    const results = [];
    for (const file of files) {
        const run = recordingOf(file);
        await replaySession(file, run, messages, (item, row, reply) => {
            results.push(item);
            accept(item, row, reply, run);
        });
    }
    return results;
}

const isScored = ({ unbound, lacked }) => !unbound && !lacked;

const tally = results => {
    const scored = results.filter(isScored);
    const matched = scored.filter(r => r.matched).length;
    const bound = how => scored.filter(r => r.binding?.includes(how));
    return { recordings: new Set(results.map(r => r.file)).size, rows: results.length, unbound: results.filter(r => r.unbound && !r.lacked).length, lacked: results.filter(r => r.lacked).length, scored: scored.length, matched,
        score: scored.length ? matched / scored.length : null, status: scored.filter(r => r.same.status).length,
        seeded: { scored: bound("seeded").length, matched: bound("seeded").filter(r => r.matched).length },
        absent: { scored: bound("absent").length, matched: bound("absent").filter(r => r.matched).length } };
};

/**
 * Totals, the same per split, and the largest mismatch groups. Groups come from the tuning split only. `named` says for each
 * recording whether a module or a test of the emulator names it (split.mjs): each of these groups of held-out ones has a line.
 */
export function summarize(results, top = 25, named = heldOutGroups([...new Set(results.map(r => r.file))])) {
    const lines = Object.fromEntries(["tuning", ...heldOutNames.map(name => "held-out, " + name)].map(name => [name, []]));
    for (const r of results) lines[r.split === "held-out" ? "held-out, " + named.get(r.file) : "tuning"].push(r);
    const scored = results.filter(isScored);
    const byFile = {};
    for (const r of scored) {
        const f = byFile[r.file] ??= { scored: 0, matched: 0 };
        f.scored++;
        if (r.matched) f.matched++;
    }
    const groups = new Map();
    for (const r of scored.filter(item => !item.matched && item.split !== "held-out")) {
        const what = !r.same.status ? "status" : !r.same.code ? "code" : "message";
        const key = JSON.stringify([r.operationId, r.role, what, r.recorded.status, r.recorded.code, r.recorded.message?.slice(0, 120) ?? null,
            r.twin.status, r.twin.code, r.twin.message?.slice(0, 120) ?? null]);
        groups.set(key, (groups.get(key) ?? 0) + 1);
    }
    return {
        ...tally(results),
        splits: Object.fromEntries(Object.entries(lines).map(([name, rows]) => [name, tally(rows)])),
        byFile,
        groups: [...groups].sort(([, a], [, b]) => b - a).slice(0, top).map(([key, count]) => {
            const [operationId, role, what, rs, rc, rm, ts, tc, tm] = JSON.parse(key);
            return { count, operationId, role, what, clockify: { status: rs, code: rc, message: rm }, twin: { status: ts, code: tc, message: tm } };
        }),
    };
}

if (isDirectInvocation(process.argv[1], import.meta.filename)) {
    const result = summarize(await measureRecorded(), Number(process.argv[2] ?? 25));
    const out = fileURLToPath(new URL("../../output/", import.meta.url));
    writeFileAtomic(out + "twin-measured.json", JSON.stringify(result, null, 2) + "\n");
    console.log(`Measured recordings: ${result.matched} of ${result.scored} scored rows give Clockify's answer ` +
        `(${(100 * result.score).toFixed(2)}%); status alone ${result.status}. ${result.unbound} rows name a record no earlier row showed, and ${result.lacked} have a key without the role of their label (unscored).`);
    for (const [name, t] of Object.entries(result.splits)) {
        console.log(`  ${name}: ${t.matched} of ${t.scored} (${t.scored ? (100 * t.score).toFixed(2) + "%" : "no score"}) in ${t.recordings} recordings, ${t.unbound} unbound; ` +
            `seeded rows ${t.seeded.matched}/${t.seeded.scored}, probe-named absent rows ${t.absent.matched}/${t.absent.scored}`);
    }
    console.log("  (Named: a hand-written module or a test of the emulator names the recording, so a rule can be written with the recording in view. " +
        "Generated tables and the behaviour model read every recording. The check on unseen requests is the sealed walk, scripts/sealed/score.mjs.)");
    console.log("Largest mismatch groups (tuning split):");
    for (const g of result.groups) {
        console.log(`  ${g.count}× ${g.operationId} [${g.role}] ${g.what}: Clockify ${g.clockify.status}/${g.clockify.code} ${JSON.stringify(g.clockify.message)} — twin ${g.twin.status}/${g.twin.code} ${JSON.stringify(g.twin.message)}`);
    }
}
