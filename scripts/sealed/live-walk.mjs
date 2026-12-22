// Runs a generated walk (scripts/sealed/walk.mjs) on the developer workspace through the recording harness.
//
// Every request goes through checkTarget (scripts/live/developer-recording.mjs), so it reaches the pinned
// workspace only. A request is sent exactly as the recording retains it: a field or parameter that the
// redaction (projectEvidence) would drop or mask is left out before the call, so a replay repeats the same
// request. Every record the walk makes carries the walk's zz-sdk-test- prefix and is removed before the run
// ends, also when the run fails.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { setTimeout as wait } from "node:timers/promises";
import { parseEnv } from "node:util";

import { projectEvidence } from "../../testkit/cassettes.mjs";
import { DEVELOPER_WORKSPACE, createSession } from "../live/developer-recording.mjs";
import { verifyActorRole } from "../live/elevation.mjs";
import { ROLES } from "./walk.mjs";

const KEY_NAMES = { owner: "CLOCKIFY_OWNER_API_KEY", admin: "CLOCKIFY_ADMIN_API_KEY", team_manager: "CLOCKIFY_TEAM_MANAGER_API_KEY",
    project_manager: "CLOCKIFY_PROJECT_MANAGER_API_KEY", member: "CLOCKIFY_REGULAR_MEMBER_API_KEY" };
const ROOT = "/workspaces/{workspaceId}";
const identifier = /^[a-f0-9]{24}$/i;
const ok = (status) => status >= 200 && status < 300;
const DROP = Symbol("not retained");

function holdsRole(roster, userId, role) {
    try {
        return Boolean(verifyActorRole(roster, userId, role));
    } catch {
        return false;
    }
}

/** One API key per role, from the maintainer's key file or the environment. A role without a key is left out. */
export function roleKeys() {
    const file = homedir() + "/clockify-platform/.local/env.addon";
    const env = { ...process.env, ...(existsSync(file) && parseEnv(readFileSync(file, "utf8"))) };
    return Object.fromEntries(Object.entries(KEY_NAMES).map(([role, name]) => [role, env[name]?.trim()]).filter(([, key]) => key));
}

/**
 * A signal that aborts when the process is asked to end. The handlers stay, so a second interrupt or a closed terminal
 * does not end the process while it deletes the records of the walk.
 */
export function stopSignal() {
    const stop = new AbortController();
    for (const name of ["SIGINT", "SIGTERM", "SIGHUP"]) {
        process.on(name, () => {
            stop.abort();
            console.error("stopping: the records of the walk are deleted first");
        });
    }
    return stop.signal;
}

/** Writes what scripts/sealed/clean.mjs needs to find the records of a walk. Call it before the walk starts. */
export function noteWalk(file, { seed, prefix, window, steps }) {
    writeFileSync(file, JSON.stringify({ seed, steps: steps.length, prefix, window }, null, 2) + "\n");
}

/** The part of a sent value that the recording shows unchanged. An ID counts: the recording gives it an ordinal. */
function retained(sent, shown, dropped) {
    if (Array.isArray(sent)) {
        const items = sent.map((item, index) => retained(item, shown?.[index], dropped));
        return Array.isArray(shown) && !items.includes(DROP) ? items : DROP;
    }
    if (sent !== null && typeof sent === "object") {
        if (shown === null || typeof shown !== "object") return DROP;
        const kept = {};
        for (const [key, item] of Object.entries(sent)) {
            const value = Object.hasOwn(shown, key) ? retained(item, shown[key], dropped) : DROP;
            if (value === DROP) dropped.push(key);
            else kept[key] = value;
        }
        return kept;
    }
    return (typeof sent === "string" && identifier.test(sent)) || Object.is(sent, shown) ? sent : DROP;
}

/**
 * The request a walk step sends: references replaced by the IDs earlier answers gave, then cut down to what the
 * recording retains. `skip` names why a step cannot be sent.
 */
export function requestFor(step, { bound, users, projector = projectEvidence(DEVELOPER_WORKSPACE, { reports: true, testWorkspace: true }) }) {
    let unbound = false;
    const fill = (value) => {
        if (Array.isArray(value)) return value.map(fill);
        if (value === null || typeof value !== "object") return value;
        if (Object.hasOwn(value, "ref") || Object.hasOwn(value, "user")) {
            const id = Object.hasOwn(value, "ref") ? bound.get(value.ref) : users.get(value.user);
            unbound ||= id === undefined;
            return id;
        }
        return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, fill(item)]));
    };
    const params = fill(step.params), query = fill(step.query), body = fill(step.body);
    if (unbound || (step.needs && !bound.has(step.needs))) return { skip: "unbound" };
    const tail = step.path.slice(ROOT.length).replace(/\{(\w+)\}/g, (_, name) => params[name]);
    const dropped = [];
    const search = new URLSearchParams();
    for (const [key, item] of Object.entries(query)) for (const value of [item].flat()) search.append(key, String(value));
    const sent = {};
    for (const [key, value] of search) sent[key] = Object.hasOwn(sent, key) ? [sent[key], value].flat() : value;
    const kept = retained(sent, projector.query(search), dropped);
    const content = body === undefined ? undefined : retained(body, projector.clean(body), dropped);
    if (step.scope?.length && !step.scope.some((key) => Object.hasOwn(kept, key) || Object.hasOwn(content ?? {}, key))) return { skip: "unscoped" };
    const line = new URLSearchParams();
    for (const [key, item] of Object.entries(kept)) for (const value of [item].flat()) line.append(key, value);
    return { method: step.method, tail: tail + (line.size ? "?" + line : ""), dropped,
        ...(content !== undefined && { body: content }) };
}

// The kinds that a run removes, in this order: a record goes before the records that it names.
const ITEMS = { expenses: "/expenses/", invoices: "/invoices/", assignments: "/scheduling/assignments/recurring/", sharedReports: "/shared-reports/",
    holidays: "/holidays/", policies: "/time-off/policies/", entries: "/time-entries/", groups: "/user-groups/", categories: "/expenses/categories/",
    customFields: "/custom-fields/", projects: "/projects/", tags: "/tags/", clients: "/clients/" };
const READABLE = new Set(["expenses", "invoices", "policies", "entries", "projects", "tags", "clients"]);
const kindOf = (tail) => (/^\/scheduling\/assignments\/[0-9a-f]{24}\/copy$/.test(tail) ? "assignments"
    : Object.keys(ITEMS).find((kind) => ITEMS[kind] === tail + "/"));
// Clockify deletes these records only after the request that archives them.
const ARCHIVE = {
    projects: (tail) => ["PUT", tail, { archived: true }],
    policies: (tail) => ["PATCH", tail, { status: "ARCHIVED" }],
    categories: (tail) => ["PATCH", tail + "/status", { archived: true }],
};
/** The records in an answer: one record, a list, or the lists inside an object. */
function recordsOf(data) {
    if (Array.isArray(data)) return data.filter((item) => typeof item?.id === "string");
    if (data === null || typeof data !== "object") return [];
    return typeof data.id === "string" ? [data] : Object.values(data).flatMap(recordsOf);
}

async function attempt(call) {
    for (const pause of [30_000, 0]) {
        try {
            return await call();
        } catch (error) {
            if (!pause || !/429/.test(error?.message)) return { status: 0 };
            await wait(pause);
        }
    }
}

/** Removes one record of the walk. True when the record is gone. */
async function remove(actor, kind, record) {
    const tail = ITEMS[kind] + record.id;
    if (ARCHIVE[kind]) await attempt(() => actor.send(...ARCHIVE[kind](tail)));
    let { status } = await attempt(() => actor.send("DELETE", tail + (kind === "assignments" ? "?seriesUpdateOption=ALL" : "")));
    if (!ok(status) && (kind === "tags" || kind === "clients")) {
        await attempt(() => actor.send("PUT", tail, { name: record.name, archived: true }));
        ({ status } = await attempt(() => actor.send("DELETE", tail)));
    }
    if (ok(status) || status === 404) return true;
    // The other kinds have no request that reads one record. The search that follows shows whether it is gone.
    if (!READABLE.has(kind)) return false;
    // Clockify answers 400 or 404 for a record that is gone. Any other refusal says nothing about the record.
    return [400, 404].includes((await attempt(() => actor.get(tail))).status);
}

/** The list that shows a record: each role reads its own shared reports. */
const listOf = ({ kind, role }) => (kind === "sharedReports" ? kind + " of " + role : kind);

/**
 * `found`: every record that still carries the walk's prefix. A search that Clockify does not answer counts as a
 * record that is left, because nothing then shows that the kind is clean. `absent` tells whether a list that was read
 * to its end does not hold a record's ID. The lists of the kinds that have no read of one record take no name filter,
 * so they also show a record without the walk's prefix.
 */
async function leftovers(actors, walk, users) {
    const found = [], listed = new Map(), unread = new Set();
    const pages = async (role, kind, tail, text) => {
        const list = listOf({ kind, role }), ids = listed.get(list) ?? new Set();
        listed.set(list, ids);
        for (let page = 1; page <= 25; page++) {
            const sized = tail + (tail.includes("?") ? "&" : "?") + (kind === "sharedReports" ? "pageSize" : "page-size") + "=200&page=" + page;
            const { status, data } = await attempt(() => actors[role].get(sized));
            if (status !== 200) break;
            const records = recordsOf(data);
            for (const item of records) {
                ids.add(item.id);
                if (typeof item[text] === "string" && item[text].startsWith(walk.prefix)) found.push({ kind, id: item.id, name: item.name, role });
            }
            if (records.length < 200) return;
        }
        unread.add(list);
        found.push({ kind, id: "unread " + list, role });
    };
    for (const kind of ["projects", "tags", "clients"]) {
        for (const archived of [false, true]) await pages("owner", kind, ITEMS[kind].slice(0, -1) + "?name=" + walk.prefix + "&archived=" + archived, "name");
    }
    for (const archived of [false, true]) await pages("owner", "categories", "/expenses/categories?archived=" + archived, "name");
    for (const kind of ["groups", "customFields"]) await pages("owner", kind, ITEMS[kind].slice(0, -1), "name");
    await pages("owner", "policies", "/time-off/policies?status=ALL&name=" + walk.prefix, "name");
    await pages("owner", "holidays", "/holidays", "name");
    await pages("owner", "invoices", "/invoices", "number");
    const start = new Date(Date.parse(walk.window.start) - 2 * 86_400_000).toISOString().slice(0, 19) + "Z";
    const end = new Date(Date.parse(walk.window.end) + 86_400_000).toISOString();
    const far = new Date(Date.parse(walk.window.start) + 60 * 86_400_000).toISOString().slice(0, 19) + "Z";
    await pages("owner", "assignments", "/scheduling/assignments/all?start=" + start + "&end=" + far, "projectName");
    for (const role of Object.keys(actors)) await pages(role, "sharedReports", "/shared-reports", "name");
    // An answer that was lost can hide the user of a role, and the record that the role made. The owner then searches
    // the records of every active user.
    const searched = new Map([...users].map(([role, user]) => [user, role]));
    if (Object.keys(actors).some((role) => !users.has(role))) {
        await pages("owner", "users", "/users?status=ACTIVE", "id");
        for (const user of listed.get("users")) if (!searched.has(user)) searched.set(user, "owner");
    }
    for (const [user, role] of searched) {
        await pages(role, "entries", "/user/" + user + "/time-entries?start=" + walk.window.start + "&end=" + end, "description");
        await pages("owner", "expenses", "/expenses?user-id=" + user, "notes");
    }
    const absent = (record) => !READABLE.has(record.kind) && !unread.has(listOf(record)) && listed.get(listOf(record))?.has(record.id) === false;
    return { found, absent };
}

/** Removes these records of the walk, a record before the records that it names. Returns the ones that are left. */
async function clear(actors, records) {
    const left = [];
    for (const kind of Object.keys(ITEMS)) {
        for (const record of records.filter((item) => item.kind === kind && !item.id.startsWith("unread"))) {
            const own = ["entries", "expenses", "assignments", "sharedReports"].includes(kind) && record.role !== "owner";
            const gone = (own && await remove(actors[record.role], kind, record)) || await remove(actors.owner, kind, record);
            if (!gone) left.push(record);
        }
    }
    return left;
}

async function cleanup(actors, walk, users, made) {
    let deleted = 0;
    const clearAndCount = async (records) => {
        const left = await clear(actors, records);
        deleted += records.filter((record) => !record.id.startsWith("unread")).length - left.length;
        return left;
    };
    const unique = (records) => [...new Map(records.map((record) => [record.id, record])).values()];
    const tracked = await clearAndCount(made);
    const failed = await clearAndCount(unique([...(await leftovers(actors, walk, users)).found, ...tracked]));
    const { found, absent } = await leftovers(actors, walk, users);
    // A record whose delete failed is left, whatever its name is, unless the last search shows that it is gone.
    const left = unique([...failed.filter((record) => !absent(record)), ...found]).length;
    return { deleted, left };
}

/** The roles whose key the workspace accepts, and the reason for each other role. */
async function keyedRoles(service, keys) {
    if (!keys.owner) throw new Error("missing_owner_key");
    const roles = [], excluded = {};
    for (const role of ROLES) {
        if (!keys[role]) excluded[role] = "no key";
        else if ((await attempt(() => service.as(role, keys[role]).get(""))).status === 200) roles.push(role);
        else excluded[role] = "key refused";
    }
    if (!roles.includes("owner")) throw new Error("owner_key_refused");
    return { roles, excluded, cleaners: Object.fromEntries(roles.map((role) => [role, service.as(role, keys[role])])) };
}

/** Removes the records of a walk whose own cleanup did not finish. `walk` holds the prefix and the window of noteWalk. */
export async function cleanWalk({ walk, keys, open = createSession }) {
    // Everything that starts with the prefix is deleted, so it must be the prefix of one walk.
    if (!/^zz-sdk-test-[a-z0-9]+-$/.test(walk?.prefix) || !(Date.parse(walk.window?.start) <= Date.parse(walk.window?.end))) throw new Error("not_a_walk");
    const { cleaners } = await keyedRoles(open({ key: keys.owner, feature: "developer-walk", quiet: true }), keys);
    return cleanup(cleaners, walk, new Map(), []);
}

/**
 * Runs the walk with one key per role. Returns the recording (`run`), the walk step behind each recorded row
 * (`steps`, undefined for a context row), the roles that took part and the cleanup result. Row content stays in `run`.
 */
export async function runWalk({ walk, keys, feature, signal, open = createSession }) {
    const session = open({ key: keys.owner, feature, quiet: true });
    // Key checks and cleanup go through a second session, so the recording holds the walk only.
    const service = open({ key: keys.owner, feature, quiet: true });
    const { roles, excluded, cleaners } = await keyedRoles(service, keys);
    const actors = Object.fromEntries(roles.map((role) => [role, session.as(role, keys[role])]));
    const projector = projectEvidence(DEVELOPER_WORKSPACE, { reports: true, testWorkspace: true });
    const bound = new Map(), users = new Map(), seen = new Map(), made = [], steps = [];
    const skipped = { role: 0, unbound: 0, unscoped: 0, crowded: 0 }, withheld = {};
    const { rows } = session.cassette();
    let roster, stopped, lost = 0, dropped = 0;
    try {
        // Context rows show the workspace the walk runs in: its settings as each role reads them, its custom fields and its webhooks, and later the
        // list of people and the profile of each role's user.
        session.mark("context");
        for (const role of roles) {
            if ((await actors[role].get("")).status !== 200) throw new Error("workspace_not_read");
        }
        await actors.owner.get("/custom-fields");
        // That list has the fields of time entries only. A project with its details also shows the fields of people.
        await actors.owner.get("/custom-fields?entity-type=USER");
        if (walk.steps.some((step) => step.path === ROOT + "/webhooks")) await actors.owner.get("/webhooks");
        // A list without a filter is sent only when it shows the walk's own records, so the kind must be empty now.
        const crowded = new Set();
        for (const path of new Set(walk.steps.filter((step) => step.whole).map((step) => step.path))) {
            const { status, data } = await actors.owner.get(path.slice(ROOT.length));
            if (status !== 200 || recordsOf(data).length) crowded.add(path);
        }
        session.mark("walk");
        for (const step of walk.steps) {
            if (signal?.aborted) throw new Error("interrupted");
            if (!actors[step.role]) { skipped.role++; continue; }
            if (step.whole && crowded.has(step.path)) { skipped.crowded++; continue; }
            const request = requestFor(step, { bound, users, projector });
            if (request.skip) { skipped[request.skip]++; continue; }
            for (const name of request.dropped) withheld[name] = (withheld[name] ?? 0) + 1;
            const tail = request.tail.split("?")[0], index = rows.length;
            const { status, data } = await actors[step.role].send(request.method, request.tail, request.body).catch(async (error) => {
                // A lost connection leaves a row without an answer. The walk goes on; a fourth loss stops it.
                if (!/fetch failed/.test(error?.message) || ++lost > 3) throw error;
                await wait(5_000);
                return {};
            });
            if (rows.length > index) steps[index] = step;
            const answered = ok(status) ? recordsOf(data) : [], id = answered[0]?.id;
            if (request.method === "POST" && kindOf(tail)) made.push(...answered.map((item) => ({ kind: kindOf(tail), id: item.id, name: item.name, role: step.role })));
            if (request.method === "DELETE" && ok(status)) {
                const at = made.findIndex((record) => tail === ITEMS[record.kind] + record.id);
                if (at >= 0) made.splice(at, 1);
            }
            if (step.bind && id) bound.set(step.bind, id);
            if (id && tail === "/time-entries" && request.method === "POST" && !users.has(step.role) && typeof data.userId === "string") {
                // The first entry a role makes names its user. The roster must show exactly that role for it.
                session.mark("context");
                roster ??= (await actors.owner.get("/users?include-roles=true&page-size=200")).data;
                seen.set(step.role, data.userId);
                const holds = holdsRole(roster, data.userId, step.role);
                // The profile shows the week start of the person, which the twin cannot know. No step reads a profile before this row.
                if (holds) await actors.owner.get("/member-profile/" + data.userId);
                session.mark("walk");
                if (holds) users.set(step.role, data.userId);
                else {
                    // A key whose user holds another role would put rows under a wrong label: its rows are dropped.
                    for (let at = rows.length - 1; at >= 0; at--) {
                        if (rows[at].role === step.role) { rows.splice(at, 1); steps.splice(at, 1); }
                    }
                    delete actors[step.role];
                    roles.splice(roles.indexOf(step.role), 1);
                    excluded[step.role] = "its user does not hold exactly this role";
                    // Its records go now, and not at the end of the walk: a later report would count a person whom no row shows.
                    const own = made.filter((record) => record.role === step.role), left = await clear(cleaners, own);
                    for (const record of own.filter((item) => !left.includes(item))) { made.splice(made.indexOf(record), 1); dropped++; }
                }
            }
        }
    } catch (error) {
        stopped = String(error?.message).replace(/[a-f0-9]{24}/gi, "<id>");
        if (/429/.test(stopped)) await wait(60_000);
    }
    const result = await cleanup(cleaners, walk, seen, made);
    result.deleted += dropped;
    return { run: session.cassette(), steps, roles, excluded, skipped, withheld, cleanup: result, secrets: [...Object.values(keys), ...seen.values()],
        ...(stopped && { stopped }) };
}

export const cleanupLine = ({ deleted, left }) =>
    left ? "cleanup INCOMPLETE: " + left + " records left, " + deleted + " deleted" : "cleanup complete: " + deleted + " records deleted, 0 left";
