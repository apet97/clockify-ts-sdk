// Replays one recording through the twin and gives the facts that scripts/twin/coverage.mjs counts: for each recorded
// reply, the operation, the caller's role and whether the twin gave the same answer. It is also the replay thread.
//
// A successful reply is compared by its fields. A field is a path in the body with the type of its value; the items of
// a list share one path. The recorder of a measured recording kept some bodies only in part, so the two sides differ:
// - each field that the row recorded must be in the twin's body;
// - a field that the row recorded must have a type that this row shows;
// - each field of the twin's body that the row does not show must be shown, with the same type, by another recorded
//   success of the operation. Only the caller sees every recording, so a fact lists those fields as `unproven`.
// The elevation cassettes went through one projection, which the twin's reply goes through too. There a field that the
// row does not show is a difference at once.
import { readFileSync } from "node:fs";
import { isMainThread, parentPort, workerData } from "node:worker_threads";

import { matchRoute } from "../../testkit/emulator-admission.mjs";
import { loadRecording, recordingInventory } from "../emulator-agreement.mjs";
import { projection, unretained } from "./projection.mjs";
import { replaySession } from "./measured.mjs";
import { replay } from "./replay.mjs";
import { withheldBody } from "./sent-body.mjs";
import { splitOf } from "./split.mjs";

const root = new URL("../../", import.meta.url);
const workspace = "/workspaces/000000000000000000000001";
export const measuredFolders = ["spec/evidence/recordings/", "spec/evidence/role-rows/", "spec/evidence/samples/"];
const isMeasured = file => measuredFolders.some(folder => file.startsWith(folder));
/** A path that names no record: some probes recorded the template of the path. */
export const templatePath = /\{\w+\}|\/undefined/;
// Bodies that the recorder wrote itself in place of Clockify's: a hash, a count, the first ID, renamed report groups.
const recorderKeys = new Set(["hash", "firstId", "first", "length", "starts", "groups", "entries"]);
const countOnly = new Set(["count", "total", "ids"]);
const success = status => status >= 200 && status < 300;
const plain = value => value !== null && typeof value === "object" && !Array.isArray(value);
const typeOf = value => value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
// A map from an ID or a date to a value has no fixed fields: every entry shares one path.
const entryKey = /^(?:[0-9a-f]{24}|\d{4}-\d\d-\d\d.*)$/;

/** The fields of a body: each path with the types that its values have. */
export function fields(value, path = "", found = new Map()) {
    if (Array.isArray(value)) for (const item of value) fields(item, path + "[]", found);
    else if (plain(value)) {
        for (const [key, item] of Object.entries(value)) {
            const child = path + "." + (entryKey.test(key) ? "*" : key);
            if (!found.has(child)) found.set(child, new Set());
            found.get(child).add(typeOf(item));
            fields(item, child, found);
        }
    }
    return found;
}

/** A body that holds only a count or IDs: the recorder kept no field of the records. */
const isCount = body => plain(body) && Object.keys(body).length > 0 && Object.keys(body).every(key => countOnly.has(key));

/** The fields of a body as text: a path and one type of its value. */
const listed = body => [...fields(body)].flatMap(([path, types]) => [...types].map(type => path + " " + type));

/** The number of recorded fields that prove a reply. An ID, a count and a list without items prove nothing. */
export function weigh(body) {
    const kept = plain(body) ? Object.fromEntries(Object.entries(body).filter(([key, item]) =>
        !countOnly.has(key) && !(Array.isArray(item) && !item.length))) : body;
    return listed(kept).filter(field => !/^(?:\[\])?\.id /.test(field)).length;
}

/** The body of a success as the recording shows it, or undefined when the recorder kept only a summary of it. */
export function recordedBody(body) {
    if (body === null || body === undefined || typeof body !== "object") return null;
    if (Array.isArray(body)) return body;
    const keys = Object.keys(body);
    if (keys.some(key => recorderKeys.has(key) || key.includes(".")) || isCount(body)) return undefined;
    // `keys` is the recorder's list of the body's own keys. It left out the values of the keys that it lists only there.
    return Array.isArray(body.keys) ? Object.fromEntries(Object.entries(body).filter(([key]) => key !== "keys")) : body;
}

/**
 * Compares a recorded body with the twin's. `missing` are recorded fields that the twin does not send. `retyped` are
 * recorded fields that the twin sends with a type that this row does not show. `extra` are fields of the twin that an
 * exact recording proves absent. `unproven` are the fields of the twin, with their types, that this row does not show.
 */
export function compareFields(recorded, body, exact = false) {
    const shown = fields(recorded), sent = fields(body);
    const missing = [...shown.keys()].filter(path => !sent.has(path));
    // A row shows which keys an object has only when it shows that object: not below a null or a list without items.
    const objects = new Set(["", ...[...shown.keys()].map(path => path.slice(0, path.lastIndexOf(".")))]);
    if (Array.isArray(recorded)) objects.delete("");
    const extra = exact ? [...sent.keys()].filter(path => !shown.has(path) && objects.has(path.slice(0, path.lastIndexOf(".")))) : [];
    const other = [...sent].flatMap(([path, types]) => [...types].filter(type => !shown.get(path)?.has(type)).map(type => ({ path, text: path + " " + type })));
    const texts = recorded => other.filter(({ path }) => shown.has(path) === recorded).map(({ text }) => text);
    return { missing, retyped: texts(true), extra, unproven: texts(false) };
}

const message = body => plain(body) && typeof body.message === "string" ? ": " + body.message : "";
const files = new Set(["invoices.export", "expenses.downloadReceipt"]);

/** The twin's reply against one recorded reply: `same` or `different` with the cause, and the fields for the caller to check. */
export function judge({ action, status, recorded, reply, exact }) {
    if (!success(status)) {
        const code = plain(recorded) && Number.isInteger(recorded.code) ? recorded.code : null;
        const same = reply.status === status && (code === null || (plain(reply.body) && reply.body.code === code));
        return { code, result: same ? "same" : "different" };
    }
    if (reply.status !== status) return { result: "different", why: "the twin answers " + reply.status + message(reply.body) };
    if (files.has(action)) return reply.empty ? { result: "different", why: "the twin sends no file" } : { result: "same", unproven: [], bare: true };
    // `bare`: the recording shows no body. A body of the twin is then not the same; the caller judges its fields.
    const bare = recorded === null || (!exact && plain(recorded) && !Object.keys(recorded).length);
    const { missing, retyped, extra, unproven } = compareFields(recorded, reply.body, exact && !bare);
    const some = paths => paths.slice(0, 4).join(", ") + (paths.length > 4 ? " and " + (paths.length - 4) + " more" : "");
    if (missing.length) return { result: "different", why: "the twin does not send " + some(missing) };
    if (retyped.length) return { result: "different", why: "the twin sends " + some(retyped) + ", and the recorded reply has another type" };
    if (extra.length) return { result: "different", why: "the twin sends " + some(extra) + ", which the recorded reply does not have" };
    return { result: "same", unproven, bare };
}

/**
 * Collects the facts of one recording. Equal facts count together; the best row of each group stays as its example.
 * A sealed recording gives counts and the fields that it shows, and no cause and no example. `reduced` marks a cassette:
 * its recorder kept a fixed set of fields.
 */
export function collector(file, { sealed = false, reduced = false } = {}) {
    const facts = new Map(), shown = new Map();
    return {
        /** `recorded` is undefined when the recorder kept only a summary; `skip` says why a row cannot be compared. */
        add({ action, role, status, index, recorded, reply, exact, skip }) {
            let weight = 0;
            if (success(status) && recorded !== undefined) {
                weight = weigh(recorded);
                if (!shown.has(action)) shown.set(action, new Set());
                for (const field of listed(recorded)) shown.get(action).add(field);
            }
            if (!skip && success(status) && recorded === undefined) skip = "the recorder kept only a summary of the reply";
            const { code = null, result, why = "", unproven = [], bare = false } = skip ? { result: "not compared", why: skip }
                : judge({ action, status, recorded, reply, exact });
            const fact = { action, role, status, code, result, why: sealed ? "" : why, unproven: unproven.sort(), bare, sealed, reduced,
                accepted: !skip && success(reply.status) };
            const key = JSON.stringify(fact), group = facts.get(key);
            if (!group) facts.set(key, { ...fact, count: 1, weight, ...(!sealed && { example: file + "#rows/" + index }) });
            else {
                group.count++;
                if (weight > group.weight) Object.assign(group, { weight, ...(!sealed && { example: file + "#rows/" + index }) });
            }
        },
        finish: () => ({ facts: [...facts.values()], shown: [...shown].map(([action, known]) => [action, [...known]]) }),
    };
}

/** Replays a cassette of the agreement gate. */
export async function replayCassette(record, run, actionFor) {
    // Held-out and unclassified recordings give counts only (scripts/twin/baseline.mjs).
    const sealed = ["heldOut", "other"].includes(record.pool);
    const found = collector(record.cassette, { sealed, reduced: true });
    if (record.pool === "historical") {
        for (const [index, row] of run.rows.entries()) {
            if (row.status != null) found.add({ action: actionFor(row), role: row.role, status: row.status, index, skip: "the recording does not keep the request" });
        }
        return found.finish();
    }
    let index = 0;
    await replay(record, run, ({ reply, projected }) => {
        const row = run.rows[index], mode = projection(record, row, run.settings);
        if (row.status != null) {
            // The probe built these bodies itself from the reply (probe-writes.mjs), so they prove no field.
            const summary = mode.list || mode.order || mode.amounts || mode.withhold;
            const lost = withheldBody(row, { ...mode, unretained: unretained(run.recordedAt, mode.reports) });
            const skip = mode.uncited || lost ? "the recording does not keep the request"
                : mode.withhold && success(row.status) ? "the probe wrote the body of the recorded reply"
                : row.operationId === "getWorkspaceInfo" && row.role === "owner" ? "the twin got its settings from this reply" : undefined;
            found.add({ action: actionFor(row), role: row.role, status: row.status, index, skip, exact: true,
                recorded: success(row.status) && (summary || isCount(row.response)) ? undefined : row.response,
                reply: { status: reply.status, body: success(reply.status) ? projected.body : reply.data, empty: reply.empty } });
        }
        index++;
    }, sealed ? undefined : actionFor);
    return found.finish();
}

// The settings recordings of role-rows shorten a path, put the query in it, and hash an ID to `id` with 8 digits.
function normalized(run) {
    const id = value => typeof value === "string" ? value.replace(/^id(?=[0-9a-f]{8}$)/, "0".repeat(16))
        : Array.isArray(value) ? value.map(id) : plain(value) ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, id(item)])) : value;
    return { ...run, context: { ...(run.snapshot?.settings && { workspaceSettings: run.snapshot.settings }), ...run.context }, rows: run.rows.map(row => {
        const [path, query] = (row.request?.path ?? row.path).split("?");
        const tail = path.replace(/^\/reports(?=\/workspaces\/|\/reports\/)/, "").split("/").map(id).join("/");
        const body = row.request ? row.request.body : row.body ?? undefined;
        const full = /^\/(?:workspaces|shared-reports|user$|file)/.test(tail) ? tail : workspace + tail;
        return { ...row, response: id(row.response), request: { path: full, query: { ...Object.fromEntries(new URLSearchParams(query)), ...row.request?.query },
            ...(body !== undefined && { body: id(body) }) } };
    }) };
}

/** Some probes kept only the record that they looked for, without the object around the list that held it. */
export const probed = ({ probe, read, readAs, response }, body) => (probe || read || readAs) && plain(body) &&
    (Array.isArray(response) || (plain(response) && Object.hasOwn(response, "id") && !Object.hasOwn(body, "id")));

/** Replays a measured recording: one session on the developer workspace. A held-out session (split.mjs) is sealed. */
export async function replayMeasured(file, run) {
    const found = collector(file, { sealed: splitOf(file) === "held-out" });
    if (!Array.isArray(run.rows)) return found.finish();
    await replaySession(file, normalized(run), new Map(), (score, row, reply) => {
        const path = row.request.path.replaceAll("{workspaceId}", workspace.split("/").at(-1));
        const action = matchRoute({ method: row.method, path })?.action;
        if (!action) throw new Error("row " + score.index + " names no operation: " + row.method + " " + path);
        const unnamed = score.unbound || templatePath.test(path) || (success(row.status) && reply.unshown);
        const skip = score.lacked ? "the key did not have the role that the recording names"
            : unnamed ? "the request names a record that the recording does not show"
            : !success(row.status) && row.settingsSha ? "the recording does not state the workspace settings" : undefined;
        const kept = success(row.status) ? probed(row, reply.body) ? undefined : recordedBody(row.response) : row.response;
        const recorded = Array.isArray(reply.body) && plain(kept) && Object.keys(kept).length ? [kept] : kept;
        found.add({ action, role: score.role, status: row.status, index: score.index, skip, recorded, reply: { ...reply, empty: !reply.body } });
    });
    return found.finish();
}

/** Replays a recording by its file name. */
export function coverageReplay({ records, legacy, actionFor }) {
    return file => isMeasured(file) ? replayMeasured(file, JSON.parse(readFileSync(new URL(file, root), "utf8")))
        : replayCassette(records.get(file), loadRecording(records.get(file), legacy), actionFor);
}

if (!isMainThread && workerData?.coverage) {
    const run = coverageReplay(recordingInventory());
    parentPort.on("message", async file => {
        try {
            parentPort.postMessage({ file, ...await run(file) });
        } catch (error) {
            parentPort.postMessage({ file, error: file + ": " + error.message });
        }
    });
}
