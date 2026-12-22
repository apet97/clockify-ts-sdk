import { isDeepStrictEqual } from "node:util";
import { createClockifyEmulator } from "../../testkit/emulator.mjs";
import { emulatorRoles } from "../../testkit/emulator-controls.mjs";
import { lockProfile } from "../../testkit/fixtures.mjs";
import { project, projection, unretained } from "./projection.mjs";
import { compare } from "./score.mjs";
import { observe } from "./seed.mjs";
import { matchRoute } from "../../testkit/emulator-admission.mjs";
import { EMPTY_BODY_REFUSALS } from "../../testkit/emulator-write-refusals.mjs";

// A field that the recorder dropped from the body it kept. Clockify refuses a body without it with 400 for every role, before any other
// check (spec/evidence/recordings/omissions-holiday-*.json, spec/evidence/samples/write-refusals-repeat-timeoff-10.json).
const droppedField = { "holidays.create": "datePeriod", "holidays.update": "datePeriod", "balanceAssignment.createBalanceAssignment": "balance" };

/**
 * A recorded write whose body is `{}` and that Clockify answered otherwise than it answers a truly empty body
 * (spec/evidence/samples/write-refusals-repeat-*.json, testkit/emulator-write-refusals.mjs): it accepted the write, or it
 * refused with another status or body code than the empty body's refusal, which is measured for the row's role. The
 * recorder kept no fields of the body it sent, so replaying `{}` would not repeat the recorded request. The same holds for a body
 * without a field that the recorder drops, when Clockify answered otherwise than it answers a body without that field.
 */
export function withheldBody(row) {
    const body = row.request?.body;
    if (!body || typeof body !== "object" || Array.isArray(body)) return false;
    const action = matchRoute({ method: row.method, path: row.request.path })?.action;
    if (Object.keys(body).length) {
        return Object.hasOwn(droppedField, action) && !Object.hasOwn(body, droppedField[action]) && row.status !== 400;
    }
    const empty = action && EMPTY_BODY_REFUSALS[action];
    if (!empty) return false;
    if (row.status >= 200 && row.status < 300) return true;
    const code = row.response?.code ?? row.code;
    return empty.roles.includes(row.role) && (row.status !== empty.status || (Number.isInteger(code) && code !== empty.code));
}

const roster = new Map(emulatorRoles.slice(1).map((role, index) => [role, {
    id: String(9001 + index).padStart(24, "0"), status: "ACTIVE", name: "Test " + role, settings: { timeZone: "Europe/Belgrade" },
    roles: role === "member" ? [] : role.split("+").map(name => ({
        role: name === "admin" ? "WORKSPACE_ADMIN" : name.toUpperCase(),
    })),
}]));
// Roles & permissions of the developer workspace leave team managers out of creating projects and clients: each of the 18
// creates that spec/evidence/role-rows/ and recordings/ hold for one answers 403. No reply of the API names the switch.
export const grants = { developer: { teamManagerCreation: false } };
const compact = Object.keys(lockProfile).sort();
const profile = settings => ({ settings,
    ...(isDeepStrictEqual(Object.keys(settings).sort(), compact) && { recordedSettings: "0.11" }) });

function ids(value, known, key = "") {
    if (Array.isArray(value)) return value.map(item => ids(item, known, key));
    if (value && typeof value === "object") {
        return Object.fromEntries(Object.entries(value).map(([k, item]) => [k, ids(item, known, k)]));
    }
    return /(?:ids?|tags?|users?|projects?|clients?|tasks?|assigned-to)$/i.test(key) ? known.get(value) ?? value : value;
}

function inputFor({ operationId, method, request, settings, role, tokenType, plan, region }, known) {
    const path = request.path.split("/").map(part => known.get(part) ?? part).join("/");
    const query = ids(request.query, known);
    const body = ids(request.body, known);
    return { operationId, method, role, settings, tokenType, plan, region, request: {
        path, query, ...(body !== undefined && { body }),
    } };
}

/** Each role's time zone, as the first entry that the role made for itself shows it. Some list bounds and week starts follow it. */
function recordedZones(rows) {
    const zones = new Map();
    for (const { role, method, request, status, response } of rows) {
        const zone = response?.timeInterval?.timeZone;
        if (zone && !zones.has(role) && method === "POST" && status === 201 && /^\/workspaces\/[^/]+\/time-entries$/.test(request.path)) zones.set(role, zone);
    }
    return zones;
}

// A sender receives requests and run context only. The scorer cannot reach mutable emulator state.
function sender(first, settings, now, zones, scope) {
    const options = { now, rateLimit: false, decisions: "model", role: "owner", plan: first.plan, region: first.region,
        tokenType: first.tokenType, workspaceId: first.request.path.split("/")[2],
        ...profile(settings[first.settings]), ...(zones.has("owner") && { timeZone: zones.get("owner") }), seed: { users: [...roster].map(([role, user]) => zones.has(role) ? { ...user, settings: { timeZone: zones.get(role) } } : user) } };
    const local = createClockifyEmulator(options);
    let calls = 0;
    let workspacePlan = first.plan, ownerSettings = options.settings;
    const sameKeys = (a, b) => isDeepStrictEqual(Object.keys(a).sort(), Object.keys(b).sort());
    async function dispatch({ operationId, method, role, plan, region, tokenType, settings: label, request }) {
        const current = settings[label];
        // The recording switched the plan or the owner's settings between requests: switch the twin's environment too.
        if (plan !== workspacePlan && local.plans.includes(plan)) {
            local.configure({ plan });
            workspacePlan = plan;
        }
        let unsupported = plan !== workspacePlan || region !== first.region || tokenType !== first.tokenType;
        let actor = local;
        if (role === "owner") {
            if (!isDeepStrictEqual(current, ownerSettings) && sameKeys(current, ownerSettings)) {
                local.configure({ settings: current });
                ownerSettings = current;
            }
            unsupported ||= !isDeepStrictEqual(current, ownerSettings);
        } else {
            actor = local.asUser(roster.get(role).id, { ...profile(current), ...(scope && { scope }) });
        }
        const query = new URLSearchParams();
        for (const [key, item] of Object.entries(request.query)) {
            for (const field of Array.isArray(item) ? item : [item]) query.append(key, field);
        }
        const target = request.path + (query.size ? "?" + query : "");
        const init = { method, ...(request.body !== undefined && {
            body: JSON.stringify(request.body), headers: { "Content-Type": "application/json" },
        }) };
        // Expense writes are multipart forms. The recording kept the form fields but withheld the free-text
        // notes, so rebuild the form from those fields with a distinct placeholder note for each write.
        if (["createExpense", "updateExpense"].includes(operationId) && request.body && typeof request.body === "object") {
            const form = new FormData();
            // The recorder keeps only a receipt's file name; send it as the file part a client uploads.
            for (const [key, value] of Object.entries(request.body)) {
                if (key === "file") form.append(key, new Blob(["receipt"], { type: "image/png" }), String(value));
                else form.append(key, String(value));
            }
            if (!form.has("notes")) form.append("notes", "Withheld note " + calls);
            init.body = form;
            delete init.headers;
        }
        calls++;
        const response = await actor.fetch(target, init);
        const text = await response.text();
        const last = response.headers.get("Last-Page")?.trim().toLowerCase();
        const lastPage = last === "true" || last === "false" ? last === "true" : undefined;
        return { status: response.status, lastPage, provenance: response.headers.get("X-Clockify-Emulator"),
            data: text && /json/i.test(response.headers.get("Content-Type") ?? "json") ? JSON.parse(text) : undefined,
            empty: !text, unsupported };
    }
    const actorId = role => role === "owner" ? local.userId : roster.get(role).id;
    return { dispatch, actorId, close: () => local.close(), calls: () => calls, options: structuredClone(options),
        seed: (row, action, mode, known) => observe(local, row, action, mode, value => ids(value, known)) };
}

/** With `seedFrom` (an action lookup), each scored exchange of an open-pool session seeds the state later requests see. */
export async function replay(record, run, accept, seedFrom) {
    for (const row of run.rows) {
        const label = row.settings;
        const value = run.settings?.[label];
        if (typeof label !== "string" || !value || typeof value !== "object" ||
            Array.isArray(value) || !Object.hasOwn(run.settings,label)) throw new Error("Unknown settings profile");
        if (row.role !== "owner" && !roster.has(row.role)) throw new Error("Unrecognised actor");
    }
    const known = new Map();
    const engine = sender(inputFor(run.rows[0], known), run.settings, run.recordedAt, recordedZones(run.rows), grants[run.environment]);
    try {
        for (const row of run.rows) {
            // The recorder states that the caller targets itself. Bind its redacted user ID to the local actor.
            const target = /\/user\/([^/]+)\//.exec(row.request.path)?.[1];
            if (target && row.entity?.subject === "self" && !known.has(target)) known.set(target, engine.actorId(row.role));
            const input = inputFor(row, known);
            const mode = projection(record, input, run.settings);
            mode.unretained = unretained(run.recordedAt, mode.reports);
            mode.bodyWithheld = withheldBody(row);
            const reply = await engine.dispatch(input);
            const projected = project(reply.data, reply.status, mode);
            const score = compare(row, { ...reply, ...projected }, mode);
            // An entry the caller creates for itself names the caller. Bind its redacted user ID to the local actor
            // so later requests by other roles that target this user reach the same local member.
            const owner = row.response?.userId;
            if (input.method === "POST" && row.status === 201 && /\/time-entries$/.test(row.request.path) &&
                typeof owner === "string" && !known.has(owner)) known.set(owner, engine.actorId(row.role));
            // A POST that created a record, alone or as a one-item list, binds the recorded ID to the local one.
            const single = value => Array.isArray(value) && value.length === 1 ? value[0] : value;
            const [made, seen] = [single(reply.data), single(row.response)];
            if (input.method === "POST" && (reply.status === 201 || (reply.status === 200 && row.status === 200 && !known.has(seen?.id))) &&
                !reply.unsupported && reply.provenance !== "unknown" && typeof made?.id === "string" &&
                typeof seen?.id === "string") {
                known.set(seen.id, made.id);
                // A created expense's receipt has its own ID, which later receipt downloads name.
                if (typeof made.fileId === "string" && typeof seen.fileId === "string" && made.fileId && seen.fileId) {
                    known.set(seen.fileId, made.fileId);
                }
            }
            accept({ input, reply, projected, score, rewritten:mode.rewritten, options: engine.options });
            if (seedFrom) engine.seed(row, seedFrom(row), mode, known);
        }
        if (engine.calls() !== run.rows.length) throw new Error("Incomplete dispatch");
        return engine.calls();
    } finally {
        await engine.close();
    }
}
