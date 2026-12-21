// npm run twin:measured — replay the measured developer-workspace recordings (write refusals and their
// repeat samples, reads, repeats, lag, omissions, effects, input limits, settings and role recordings)
// through the twin and count how often it gives Clockify's answer: the same status and, for a refusal,
// the same body code and a message Clockify gave for the same request. twin:fidelity does not replay
// these files; this is their own agreement measure. Rows that name a record the recording did not
// create (pre-existing workspace data the twin cannot hold) are counted as unbound, outside the score.
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isDirectInvocation, writeFileAtomic } from "../live/live-evidence-attestation.mjs";
import { createClockifyEmulator } from "../../testkit/emulator.mjs";

const root = new URL("../../", import.meta.url);
const read = path => JSON.parse(readFileSync(new URL(path, root), "utf8"));
const workspaceId = "000000000000000000000001";
const objectId = /^[0-9a-f]{24}$/;
export const measuredPattern = /^(?:write-errors|reads|repeats|lag|omissions|effects|input-limits|settings|clears-roles)-?.*\.json$|^write-errors\.json$/;

export function measuredFiles() {
    const recordings = readdirSync(new URL("spec/evidence/recordings/", root)).filter(name => measuredPattern.test(name))
        .map(name => "spec/evidence/recordings/" + name);
    const samples = readdirSync(new URL("spec/evidence/samples/", root)).filter(name => /^write-refusals-repeat-.*\.json$/.test(name))
        .map(name => "spec/evidence/samples/" + name);
    return [...recordings, ...samples].sort();
}

const routes = (() => {
    const { operations } = read("spec/surface/operation-parity.json");
    return new Map(operations.map(op => [op.method + " " + op.path, op.operationId]));
})();
const operationOf = row => row.operationId ?? routes.get(row.method + " " + (row.path ?? "").split("?")[0]) ?? row.method + " " + row.path;
const roleOf = (row, context) => (row.role ?? context?.role ?? "owner").replaceAll("-", "_");
const keyOf = (file, row, context) => [operationOf(row), row.case ?? "", roleOf(row, context), row.status].join("|");
// The recorder replaced some messages with "redacted"; those rows compare status and code only.
const messageOf = body => body && typeof body === "object" && !Array.isArray(body) && typeof body.message === "string" &&
    body.message !== "redacted" ? body.message : null;
const codeOf = body => body && typeof body === "object" && !Array.isArray(body) && Number.isInteger(body.code) ? body.code : null;

function translate(value, known, key = "") {
    if (Array.isArray(value)) return value.map(item => translate(item, known, key));
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, item]) => [k, translate(item, known, k)]));
    return typeof value === "string" && known.has(value) ? known.get(value) : value;
}

function requestFor(row, known) {
    const raw = (row.request?.path ?? row.path).replaceAll("{workspaceId}", workspaceId);
    const unbound = raw.split("/").filter(part => objectId.test(part) && part !== workspaceId && !known.has(part));
    const path = raw.split("/").map(part => known.get(part) ?? part).join("/");
    const query = new URLSearchParams();
    for (const [key, item] of Object.entries(row.request?.query ?? {})) {
        for (const field of Array.isArray(item) ? item : [item]) query.append(key, String(translate(field, known)));
    }
    const body = row.request && Object.hasOwn(row.request, "body") ? translate(row.request.body, known) : undefined;
    const init = { method: row.method };
    if (body !== undefined) {
        // Clockify's expense create and update take multipart/form-data (the API's own content type for them), so the
        // recorded form fields are sent as a form, as replay.mjs does for the elevation recordings.
        if (["createExpense", "updateExpense"].includes(operationOf(row)) && body && typeof body === "object") {
            const form = new FormData();
            for (const [key, value] of Object.entries(body)) {
                if (key === "file") form.append(key, new Blob(["receipt"], { type: "image/png" }), String(value));
                else form.append(key, String(value));
            }
            if (!form.has("notes")) form.append("notes", "Withheld note");
            init.body = form;
        } else {
            init.body = JSON.stringify(body);
            init.headers = { "Content-Type": "application/json" };
        }
    }
    return { target: path + (query.size ? "?" + query : ""), init, unbound };
}

// The workspace settings the recording ran under, when it states them: directly, or as the first settings snapshot.
function settingsOf(context) {
    const plain = value => value && typeof value === "object" && !Array.isArray(value) ? value : undefined;
    const first = plain(context.settings) && plain(Object.values(context.settings)[0]);
    const settings = plain(context.workspaceSettings) ?? plain(first?.workspaceSettings) ?? first;
    return settings && Object.hasOwn(settings, "onlyAdminsCreateProject") ? settings : undefined;
}

async function replayFile(file, messages, accept) {
    const run = read(file);
    if (!Array.isArray(run.rows)) return 0;
    const context = run.context ?? {};
    const options = { role: "owner", plan: context.plan ?? "ENTERPRISE", workspaceId, rateLimit: false, decisions: "model",
        now: run.recordedAt ?? "2026-12-20T12:00:00Z",
        ...(settingsOf(context) && { settings: settingsOf(context) }) };
    const twin = createClockifyEmulator(options);
    const known = new Map([[workspaceId, workspaceId]]);
    const actors = new Map();
    const actor = role => {
        if (role === "owner") return twin;
        if (!actors.has(role)) actors.set(role, twin.asRole(role));
        return actors.get(role);
    };
    try {
        for (const [index, row] of run.rows.entries()) {
            if (!Number.isInteger(row.status) || !row.method) continue;
            const role = roleOf(row, context);
            const { target, init, unbound } = requestFor(row, known);
            let status, body;
            try {
                const response = await actor(role).fetch(target, init);
                status = response.status;
                const text = await response.text();
                try { body = text ? JSON.parse(text) : undefined; } catch { body = text; }
            } catch (error) {
                status = "throws";
                body = { message: String(error.message) };
            }
            // Bind a record the recording created to the one the twin created.
            const made = Array.isArray(body) && body.length === 1 ? body[0] : body;
            const seen = Array.isArray(row.response) && row.response.length === 1 ? row.response[0] : row.response;
            if (row.method === "POST" && row.status < 300 && status < 300 && typeof made?.id === "string" && typeof seen?.id === "string" && !known.has(seen.id)) {
                known.set(seen.id, made.id);
            }
            const recordedCode = codeOf(row.response), recordedMessage = messageOf(row.response);
            const same = { status: status === row.status,
                code: row.status < 400 || recordedCode === null || codeOf(body) === recordedCode,
                message: row.status < 400 || recordedMessage === null ||
                    (messages.get(keyOf(file, row, context)) ?? new Set([recordedMessage])).has(messageOf(body)) };
            accept({ file, index, operationId: operationOf(row), role, case: row.case ?? null, unbound: unbound.length > 0,
                recorded: { status: row.status, code: recordedCode, message: recordedMessage },
                twin: { status, code: codeOf(body), message: messageOf(body) }, same,
                matched: same.status && same.code && same.message });
        }
    } finally {
        await twin.close();
    }
}

export async function measureRecorded(files = measuredFiles()) {
    // Every message Clockify gave for the same request (operation, case, role, status) across all the files.
    const messages = new Map();
    for (const file of files) {
        const run = read(file);
        for (const row of run.rows ?? []) {
            const message = messageOf(row.response);
            if (message === null || !Number.isInteger(row.status)) continue;
            const key = keyOf(file, row, run.context);
            if (!messages.has(key)) messages.set(key, new Set());
            messages.get(key).add(message);
        }
    }
    const results = [];
    for (const file of files) await replayFile(file, messages, item => results.push(item));
    return results;
}

export function summarize(results, top = 25) {
    const scored = results.filter(r => !r.unbound);
    const matched = scored.filter(r => r.matched).length;
    const byFile = {};
    for (const r of scored) {
        const f = byFile[r.file] ??= { scored: 0, matched: 0 };
        f.scored++;
        if (r.matched) f.matched++;
    }
    const groups = new Map();
    for (const r of scored.filter(item => !item.matched)) {
        const what = !r.same.status ? "status" : !r.same.code ? "code" : "message";
        const key = JSON.stringify([r.operationId, r.role, what, r.recorded.status, r.recorded.code, r.recorded.message?.slice(0, 120) ?? null,
            r.twin.status, r.twin.code, r.twin.message?.slice(0, 120) ?? null]);
        groups.set(key, (groups.get(key) ?? 0) + 1);
    }
    return {
        rows: results.length, unbound: results.length - scored.length, scored: scored.length, matched,
        score: scored.length ? matched / scored.length : null,
        status: scored.filter(r => r.same.status).length,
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
        `(${(100 * result.score).toFixed(2)}%); status alone ${result.status}. ${result.unbound} rows name a record the recording did not create (unscored).`);
    for (const g of result.groups) {
        console.log(`  ${g.count}× ${g.operationId} [${g.role}] ${g.what}: Clockify ${g.clockify.status}/${g.clockify.code} ${JSON.stringify(g.clockify.message)} — twin ${g.twin.status}/${g.twin.code} ${JSON.stringify(g.twin.message)}`);
    }
}
