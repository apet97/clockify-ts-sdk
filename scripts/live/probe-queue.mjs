#!/usr/bin/env node
// Asks Clockify the questions of a file and records the answers. You write questions, not code.
//
//   ~/clockify-platform/.local/live.sh node scripts/live/probe-queue.mjs scripts/live/questions/<topic>.jsonl
//       Sends each question to the developer workspace, writes spec/evidence/recordings/probe-<topic>.json and removes
//       every record it made. --replace writes over an earlier recording of the topic. --dry-run checks the file only.
//   node scripts/live/probe-queue.mjs scripts/live/questions/<topic>.jsonl --twin
//       Sends the same questions to the twin and compares its answers with the recording. Offline. It asks two twins:
//       "recorded" is the default twin, "model" has the recording's workspace settings and decisions "model". It compares
//       the status, the refusal, the order of a list, the names of the twin's fields and which of them are null. It does
//       not compare the other values, nor name a field that the twin does not send.
//   node scripts/live/probe-queue.mjs <queue>.jsonl --queue
//       Reads the queue that the twin writes when CLOCKIFY_TWIN_PROBE_QUEUE names a file. For each line it prints what
//       the twin lacks, and the recorded rows that send the same form as the same role. A line without such a row gets a
//       question to complete: replace each "?" and put it into a question file. Offline.
//   node scripts/live/probe-queue.mjs --register
//       Adds every probe-*.json to the ledger and to the twin's pinned inputs. The maintainer runs it on the merged tree.
//
// A question is one line of JSON. Blank lines and lines that start with // are skipped.
//   {"id":"member-lists-other","operation":"timeEntries.listForUser","role":"member",
//    "needs":{"e1":{"kind":"entry","role":"owner"}},
//    "params":{"userId":{"user":"owner"}},"query":{"start":"2024-03-04T00:00:00Z","end":"2024-03-05T00:00:00Z"}}
//
//   id         names the question. The recorded row has it as "case".
//   operation  an action ID of spec/surface/operation-parity.json. Or give method and path: "GET", "/tags/{tagId}".
//   role       owner (default), admin, team_manager, project_manager or member: whose key sends the request.
//   params     the IDs of the path. query: a list sends the parameter once for each item. body: JSON. form: the text
//              fields of an expense write (multipart; "file":"zz-receipt.png" attaches a small image).
//   needs      records to make first: name -> kind, or name -> {"kind","role","params","body"}. The body fields replace
//              the default ones. Kinds: client project task tag entry group category invoice holiday policy field.
//              A task and an entry use the record bound to "project", and an invoice the one bound to "client". The
//              script makes it when the file has not bound it yet.
//   before     steps to send before the question: [{"operation","role","params","query","body","bind":"name"}].
//   after      steps to send after it, also when it failed. Use them to undo a change that a delete does not undo.
//   answer     "page" keeps the number of rows and their IDs, not the rows. Use it for long lists.
//   entity     facts about the request that a claim needs, copied to the row.
//   undecided  why the twin cannot give this answer. --twin then expects the twin to refuse the question.
//   about      a note for the reader.
//
// References, at any place in params, query, body and form:
//   {"ref":"e1"}          the ID of the record that a need or a step bound to e1. {"ref":"e1.projectId"} gives a field.
//   {"user":"owner"}      the user ID of that role's key.
//   {"name":"alpha"}      a name for this run, zz-probe-<run>-alpha. Every record needs such a name.
//   {"missing":1}         a well-formed ID that names nothing.
// A name stays bound until the end of the file, so later questions can use it. Declare it again to get a new record.
//
// The script refuses a write that invites or changes a person, touches an approval or the workspace itself, a write
// that names a record that the run did not make, and a create whose record it cannot remove. Free text of the answers is
// stored as "redacted".
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { setTimeout as wait } from "node:timers/promises";
import { isDeepStrictEqual, parseArgs } from "node:util";

import { createClockifyEmulator } from "../../testkit/emulator.mjs";
import { shape } from "../../testkit/emulator-probe-queue.mjs";
import { MEASURED_FOLDERS } from "../model/measured-refusals.mjs";
import { roleKeys } from "../sealed/live-walk.mjs";
import { DEVELOPER_WORKSPACE, createSession, evidenceText } from "./developer-recording.mjs";
import { verifyActorRole } from "./elevation.mjs";
import { redactor } from "./invoice-units-probe.mjs";
import { parseQuestions, patient, rolesOf, runQuestions, writes } from "./probe-run.mjs";
import { mask, orderedSettings } from "./reads-probe.mjs";

const root = new URL("../../", import.meta.url);
const RECORDINGS = "spec/evidence/recordings/";
const LOCK = homedir() + "/clockify-platform/mission/runs/R12/settings.lock";
const PREFIX = "zz-probe-";
const PAGE_HEADERS = ["last-page", "total-count"];
const maxItems = 25;
const ok = (status) => status >= 200 && status < 300;
const recordingOf = (file) => RECORDINGS + "probe-" + file.split("/").at(-1).replace(/\.jsonl$/, "") + ".json";

/** One request as a recording row. `people` holds the names and addresses that must not stay in a message. */
export function recordedRow({ question, part, step, query, body, path, answer: { status, data, headers } }, people = []) {
    const hide = (text) => people.reduce((all, name) => all.replaceAll(name, "redacted"), text);
    const text = (value) => typeof value === "string" ? value.startsWith(PREFIX) ? value : hide(value) === value ? mask(value) : "redacted" :
        Array.isArray(value) ? value.map(text) : value && typeof value === "object" ?
            Object.fromEntries(Object.entries(value).map(([key, item]) => [key, text(item)])) : value;
    const list = Array.isArray(data) ? data : undefined;
    const page = step.answer === "page" && list;
    const response = !ok(status) ? { code: data?.code ?? null, message: typeof data?.message === "string" ? hide(data.message) : null } :
        page ? { count: list.length, ids: list.map((item) => item?.id ?? null) } : text(list ? list.slice(0, maxItems) : data);
    return { case: part === "ask" ? question : question + "." + part + (step.bind ? "." + step.bind : ""), role: step.role, operationId: step.operationId,
        method: step.method, path: "/workspaces/{workspaceId}" + step.path, status,
        request: { path: "/workspaces/" + DEVELOPER_WORKSPACE + path, ...(Object.keys(query).length && { query }), ...(body !== undefined && { body }) },
        headers: Object.fromEntries(PAGE_HEADERS.filter((name) => headers.has(name)).map((name) => [name, headers.get(name)])),
        response, ...(step.bind && { bind: step.bind }), ...(!page && list?.length > maxItems && { rowsLeftOut: list.length - maxItems }),
        ...(step.entity && { entity: step.entity }) };
}

/** The rows of a run as a recording keeps them: IDs as ordinals in first-seen order, the workspace first. */
function recordedRows(run, people) {
    const redact = redactor();
    redact(DEVELOPER_WORKSPACE);
    return { redact, rows: run.rows.map((row) => redact(recordedRow(row, people))) };
}

/**
 * The user behind each role's key. The API names the caller only outside the workspace, so an entry of each role shows
 * it. A role whose user does not hold exactly that role in the roster is left out: its rows would carry a wrong label.
 */
async function callers({ send, roles, roster, prefix }) {
    const users = {};
    const made = async (role, method, tail, body) => {
        const { status, data } = await send(role, method, tail, body);
        if (!ok(status)) throw new Error("finding the callers: " + method + " as " + role + " answered " + status + " " + (data?.message ?? ""));
        return data;
    };
    const project = await made("owner", "POST", "/projects", { name: prefix + "callers", isPublic: true });
    try {
        for (const role of roles) {
            const entry = await made(role, "POST", "/time-entries",
                { start: "2024-01-01T00:00:00Z", end: "2024-01-01T00:01:00Z", description: prefix + "caller", projectId: project.id });
            await made(role, "DELETE", "/time-entries/" + entry.id);
            try {
                verifyActorRole(roster, entry.userId, role);
                users[role] = entry.userId;
            } catch {
                console.log("the key of " + role + " belongs to a user without exactly that role: its questions are not asked");
            }
        }
    } finally {
        await made("owner", "PUT", "/projects/" + project.id, { archived: true });
        await made("owner", "DELETE", "/projects/" + project.id);
    }
    return users;
}

async function live(file, questions) {
    const keys = roleKeys(), roles = rolesOf(questions);
    const absent = roles.find((role) => !keys[role]);
    if (absent) throw new Error("no key for the role " + absent);
    const session = createSession({ key: keys.owner, feature: "probe", quiet: true });
    const actors = Object.fromEntries(roles.map((role) => [role, session.as(role, keys[role])]));
    const send = patient(async (role, method, tail, body) => {
        while (method !== "GET" && existsSync(LOCK)) await wait(5_000);
        try {
            return await actors[role].send(method, tail, body);
        } catch (error) {
            if (/^live_run_stopped 429/.test(error?.message)) return { status: 429, data: null };
            throw error;
        }
    });
    const workspace = async () => {
        const { data } = await send("owner", "GET", "");
        if (data?.id !== DEVELOPER_WORKSPACE) throw new Error("the owner's key does not open the developer workspace");
        return data;
    };
    const before = await workspace();
    const roster = (await send("owner", "GET", "/users?include-roles=true&page-size=200")).data;
    const prefix = PREFIX + Date.now().toString(36) + "-";
    const users = await callers({ send, roles, roster, prefix });
    const run = await runQuestions({ questions, send, users, prefix,
        onRow: ({ question, part, step, answer }) => console.log([question, part, step.role, step.operation, answer.status, answer.data?.code ?? ""].join(" ")) });
    const after = await workspace();
    console.log(run.left.length ? "cleanup INCOMPLETE: " + run.left.map((item) => item.kind + " " + item.id).join(", ") : "cleanup complete: " + run.removed + " records removed, 0 left");
    for (const { question, reason } of run.failed) console.log("NOT ASKED " + question + ": " + reason);
    if (!isDeepStrictEqual(orderedSettings(before.workspaceSettings), orderedSettings(after.workspaceSettings))) {
        throw new Error("the workspace settings changed during the run: run it again");
    }
    const people = [before.name, ...roster.flatMap((user) => [user.name, user.email])].filter((text) => typeof text === "string" && text.length > 2);
    const { redact, rows } = recordedRows(run, people);
    const recording = { description: "Answers of developer.clockify.me to the questions of " + file + ", sent by scripts/live/probe-queue.mjs with one API key " +
        "for each role. The case of a row is the question; .need, .before and .after rows are the requests around it. Free text is stored as redacted. Every record was removed.",
    environment: "developer", recordedAt: new Date().toISOString(), producer: "scripts/live/probe-queue.mjs",
    context: { plan: String(before.featureSubscriptionType).split("_")[0], tokenType: "apiKey", workspaceSettings: redact(before.workspaceSettings),
        // A list reads its time bounds in the zone of the caller.
        timeZones: Object.fromEntries(Object.entries(users).map(([role, id]) => [role, roster.find((user) => user.id === id).settings?.timeZone])) }, rows };
    // One key could also be part of a longer text, and an address could sit in a field that the mask keeps.
    const text = evidenceText(recording, [...Object.values(keys), ...people.filter((name) => name.includes("@"))]);
    writeFileSync(new URL(recordingOf(file), root), text.replace(/\n {2,}/g, (indent) => "\n" + " ".repeat((indent.length - 1) / 2)));
    console.log(recordingOf(file) + ": " + rows.length + " rows");
    if (run.left.length || run.failed.length) process.exitCode = 1;
}

/** The questions sent to a new twin with these options, whose callers live in the given time zones. */
export async function askTwin(questions, options = {}, timeZones = {}) {
    const twin = createClockifyEmulator({ role: "owner", plan: "ENTERPRISE", rateLimit: false, ...options });
    try {
        const actors = Object.fromEntries(rolesOf(questions).map((role) => [role, twin.asRole(role)]));
        for (const [role, { userId }] of Object.entries(actors)) {
            if (!timeZones[role]) continue;
            const user = twin.state.users.find((item) => item.id === userId);
            user.settings = { ...user.settings, timeZone: timeZones[role] };
        }
        const send = async (role, method, tail, body) => {
            const response = await actors[role].fetch("/workspaces/" + twin.workspaceId + tail, { method,
                ...(body !== undefined && (body instanceof FormData ? { body } : { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } })) });
            const text = await response.text();
            let data = null;
            try { data = text ? JSON.parse(text) : null; } catch { data = null; }
            // A record is visible to the next question at once: the read lag is not the question.
            if (method !== "GET") twin.advance(60_000);
            return { status: response.status, data, headers: response.headers };
        };
        const users = Object.fromEntries(Object.entries(actors).map(([role, actor]) => [role, actor.userId]));
        return await runQuestions({ questions, send, users, prefix: PREFIX + "twin-" });
    } finally {
        await twin.close();
    }
}

const record = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
/** The fields of the twin's record that Clockify does not send, or that are null in only one of the two records. */
function fieldDifferences(theirs, ours, at = "") {
    return Object.entries(ours).flatMap(([key, value]) => {
        const name = at + key;
        if (!(key in theirs)) return ["Clockify sends no field " + name];
        if ((value === null) !== (theirs[key] === null)) return [name + " is null only " + (value === null ? "in the twin" : "at Clockify")];
        return record(value) && record(theirs[key]) ? fieldDifferences(theirs[key], value, name + ".") : [];
    });
}
/** The records of an answer by name: the answer itself, or the records of the run in a list. */
function recordsIn(rows, response) {
    const names = new Map(rows.filter((row) => row.bind).map((row) => [row.response?.id, row.bind]));
    return new Map(Array.isArray(response) ? response.filter((item) => names.has(item?.id)).map((item) => [names.get(item.id), item]) :
        record(response) && !Array.isArray(response.ids) ? [["", response]] : []);
}

const listed = (response) => Array.isArray(response) ? response.map((item) => item?.id) : Array.isArray(response?.ids) ? response.ids : undefined;
/** The bound names of the records in a list answer, in the order of the answer. */
function boundIn(rows, response) {
    const names = new Map(rows.filter((row) => row.bind).map((row) => [row.response?.id, row.bind]));
    return listed(response)?.map((id) => names.get(id)).filter(Boolean);
}

/**
 * The message of a refusal without what changes from run to run. Clockify joins the messages of several wrong fields with a
 * comma, in no fixed order. A name holds the prefix of its run. For one and the same request, Clockify says at random that a
 * record "doesn't belong to User" or "to Workspace" (repeats-*-misc.json: seven times each).
 */
const settled = (value) => typeof value !== "string" ? value : value.split(/(?<=\.),/).sort().join()
    .replace(new RegExp(PREFIX + "[a-z0-9]+-", "gi"), PREFIX).replace(/(doesn't belong to) User$/, "$1 Workspace");

/**
 * What differs between the recorded answers and the twin's: the status, the body code, the message of a refusal, in a
 * list which of the run's records it holds and in which order, and the names and null fields of the records. A record that
 * the twin could not make is left out of the lists. One item per question. `unasked` says why the twin did not get the
 * question, or got it in another state: an earlier write of the run, which Clockify carried out, was refused by the twin.
 */
export function compared(questions, recorded, run) {
    const own = recordedRows(run).rows;
    const refusesWrite = ({ id }) => run.rows.some((row) => row.question === id && row.answer.status === 501 && writes(row.step) &&
        (row.part !== "ask" || ok(recorded.find((item) => item.case === id)?.status)));
    const refusedStep = (id) => run.rows.find((row) => row.question === id && row.part === "before" && row.answer.status === 501);
    const held = new Set(own.filter((row) => ok(row.status)).map((row) => row.bind));
    // The first question whose write the twin refused although Clockify carried it out. The two states differ from there on.
    let apart;
    return questions.map((question) => {
        const result = comparison(question), before = apart;
        if (refusesWrite(question)) apart ??= question.id;
        if (before === undefined || result.refused || !result.differs.length) return result;
        return { id: question.id, clockify: result.clockify, unasked: "the twin refused a write before it, in the question " + before, differs: [] };
    });
    function comparison(question) {
        const [theirs, ours] = [recorded, own].map((rows) => rows.find((row) => row.case === question.id));
        if (!theirs) return { id: question.id, unasked: "Clockify was not asked", differs: [] };
        const unasked = (reason) => ({ id: question.id, clockify: theirs.status, unasked: reason, differs: [] });
        if (!ours) return unasked(run.failed.find((item) => item.question === question.id)?.reason);
        if (refusedStep(question.id)) return unasked("the twin refuses a step before it: " + refusedStep(question.id).answer.data.message);
        const twin = run.rows.find((row) => row.question === question.id && row.part === "ask").answer;
        if (twin.status === 501) return { id: question.id, clockify: theirs.status, refused: twin.data.message, differs: ["the twin refuses"] };
        const differs = [];
        if (theirs.status !== ours.status) differs.push("status " + theirs.status + ", twin " + ours.status);
        else if (!ok(theirs.status)) {
            for (const key of ["code", "message"]) {
                if (settled(theirs.response?.[key]) !== settled(ours.response?.[key]) && !theirs.response?.[key]?.includes?.("redacted")) {
                    differs.push(key + " " + JSON.stringify(theirs.response?.[key]) + ", twin " + JSON.stringify(ours.response?.[key]));
                }
            }
        } else {
            const all = boundIn(recorded, theirs.response), a = all?.filter((name) => held.has(name)), b = boundIn(own, ours.response);
            if (all?.length && !a.length) return unasked("the twin made none of the records of this list");
            if (!isDeepStrictEqual(a, b)) differs.push("lists " + JSON.stringify(a) + ", twin " + JSON.stringify(b));
            const live = recordsIn(recorded, theirs.response);
            differs.push(...new Set([...recordsIn(own, ours.response)].flatMap(([name, item]) => live.has(name) ? fieldDifferences(live.get(name), item) : [])));
        }
        return { id: question.id, clockify: theirs.status, differs };
    }
}

/**
 * Compares the recording of a file with two twins: `recorded`, the default twin on the recording's plan, and `model`, the
 * twin with the recording's workspace settings and model decisions. A question is open when a twin gives another answer or
 * refuses it, or when neither twin was asked because it could not make the records.
 */
export async function twinResults(file, input = new URL(file, root)) {
    const questions = parseQuestions(readFileSync(input, "utf8"));
    const { context: { plan, workspaceSettings: settings, timeZones }, recordedAt: now, rows } = JSON.parse(readFileSync(new URL(recordingOf(file), root), "utf8"));
    const [recorded, model] = [compared(questions, rows, await askTwin(questions, { plan, now }, timeZones)),
        compared(questions, rows, await askTwin(questions, { plan, now, settings, decisions: "model" }, timeZones))];
    return questions.map(({ id, undecided }, index) => ({ id, ...(undecided && { undecided }), clockify: recorded[index].clockify,
        recorded: recorded[index], model: model[index],
        open: [recorded[index], model[index]].some((result) => undecided ? !result.refused : result.differs.length > 0) ||
            Boolean(recorded[index].unasked && model[index].unasked) }));
}

const form = ({ method, path, role, query, body }) => JSON.stringify([method, path, role, [...query].sort(), body ?? null]);

/** The measured rows by the form of their request: the same route, role, query keys and body fields. */
export function recordedForms(files) {
    const forms = new Map();
    for (const [file, { rows, context }] of files) {
        for (const [index, row] of (Array.isArray(rows) ? rows : []).entries()) {
            const { query = {}, body } = row.request ?? {};
            const key = form({ method: row.method, path: (row.path ?? row.route ?? "").split("?")[0],
                role: (row.role ?? context?.role ?? "owner").replaceAll("-", "_"), query: Object.keys(query), body: body === undefined ? undefined : shape(body) });
            if (!forms.has(key)) forms.set(key, []);
            forms.get(key).push({ row: file + "#/rows/" + index, status: row.status });
        }
    }
    return forms;
}

/** What one queue line needs: the rule that the twin lacks, and the recorded rows of its form or a question to complete. */
export function queueAnswer(line, forms) {
    const { operation, role, query, body, path, parameter, reason } = line;
    const rows = forms.get(form(line)) ?? [];
    const blank = (value) => Array.isArray(value) ? value.map(blank) : value && typeof value === "object" ?
        Object.fromEntries(Object.entries(value).map(([key, item]) => [key, blank(item)])) : "?";
    const params = [...(path ?? "").matchAll(/\{(\w+)\}/g)].map(([, name]) => name).filter((name) => name !== "workspaceId");
    return { lacks: (parameter ? parameter + ": " : "") + reason, rows, ...(!rows.length && operation && { draft: { id: "?", operation, role,
        ...(params.length && { params: Object.fromEntries(params.map((name) => [name, "?"])) }),
        ...(query.length && { query: Object.fromEntries(query.map((name) => [name, "?"])) }), ...(body !== undefined && { body: blank(body) }) } }) };
}

function reportQueue(file) {
    const lines = [...new Set(readFileSync(file, "utf8").split("\n").filter(Boolean))].map((line) => JSON.parse(line));
    const forms = recordedForms(MEASURED_FOLDERS.flatMap((folder) => readdirSync(new URL(folder, root)).filter((name) => name.endsWith(".json"))
        .map((name) => [folder + name, JSON.parse(readFileSync(new URL(folder + name, root), "utf8"))])));
    let recorded = 0;
    for (const line of lines) {
        const { lacks, rows, draft } = queueAnswer(line, forms);
        console.log([line.operation ?? "no operation", line.method, line.path ?? "", "as " + line.role].join(" ") + "\n    the twin lacks: " + lacks);
        if (rows.length) recorded++;
        for (const status of new Set(rows.map((row) => row.status))) {
            const same = rows.filter((row) => row.status === status);
            console.log("    recorded: HTTP " + status + " in " + same.length + " rows, first " + same[0].row);
        }
        if (draft) console.log("    not recorded with this form. Ask: " + JSON.stringify(draft));
    }
    console.log(lines.length + " questions, " + recorded + " with a recording of the same form");
}

function register() {
    const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
    const ledgerPath = "spec/evidence/live-probe-ledger.json", pinnedPath = "scripts/twin/baseline-inputs.json";
    const [ledger, pinned] = [ledgerPath, pinnedPath].map((path) => JSON.parse(readFileSync(new URL(path, root), "utf8")));
    const files = readdirSync(new URL(RECORDINGS, root)).filter((name) => /^probe-.*\.json$/.test(name)).sort().map((name) => RECORDINGS + name);
    const entries = files.map((cassette) => {
        const bytes = readFileSync(new URL(cassette, root));
        pinned[cassette] = sha(bytes);
        return { cassette, sha256: sha(bytes), feature: "outcomes", pool: "measured", calls: JSON.parse(bytes).rows.length };
    });
    ledger.additional = [...ledger.additional.filter((item) => !item.cassette.startsWith(RECORDINGS + "probe-")), ...entries];
    const text = JSON.stringify(ledger, null, 2) + "\n";
    pinned[ledgerPath] = sha(text);
    writeFileSync(new URL(ledgerPath, root), text);
    writeFileSync(new URL(pinnedPath, root), JSON.stringify(Object.fromEntries(Object.entries(pinned).sort(([a], [b]) => a.localeCompare(b))), null, 2) + "\n");
    console.log(files.length + " probe recordings registered");
}

async function main() {
    const { values, positionals: [input] } = parseArgs({ allowPositionals: true, options: { twin: { type: "boolean" }, register: { type: "boolean" },
        replace: { type: "boolean" }, "dry-run": { type: "boolean" }, queue: { type: "boolean" } } });
    if (values.register) return register();
    if (values.queue && input) return reportQueue(input);
    if (!input?.endsWith(".jsonl")) throw new Error("usage: probe-queue.mjs <topic>.jsonl [--twin | --dry-run | --replace | --queue], or --register. The top of the file explains it.");
    const file = input.replace(/^.*(?=scripts\/live\/questions\/)/, "");
    const questions = parseQuestions(readFileSync(input, "utf8"));
    if (values["dry-run"]) return console.log(questions.length + " questions, roles " + rolesOf(questions).join(", "));
    const output = new URL(recordingOf(file), root), recorded = existsSync(output);
    if (values.twin) {
        if (!recorded) throw new Error(recordingOf(file) + " does not exist yet. Ask Clockify first.");
        const results = await twinResults(file, input);
        for (const { id, undecided, clockify, open, ...twins } of results) {
            console.log((open ? "OPEN " : undecided ? "undecided " : "same ") + id + " " + (clockify ?? "") + (undecided ? " (" + undecided + ")" : ""));
            if (open) for (const mode of ["recorded", "model"]) console.log("    " + mode + ": " + (twins[mode].refused ?? (twins[mode].unasked ? "not asked, " + twins[mode].unasked : twins[mode].differs.join("; ") || "same")));
        }
        console.log(results.filter((item) => !item.open).length + " of " + results.length + " settled");
        return;
    }
    if (recorded && !values.replace) throw new Error(recordingOf(file) + " exists. Use another topic, or --replace.");
    return live(file, questions);
}

if (process.argv[1] && import.meta.filename === process.argv[1]) await main().catch((error) => { console.error(error.message); process.exitCode = 1; });
