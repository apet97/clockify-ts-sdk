// Runs a file of probe questions through one transport: the developer workspace (probe-queue.mjs) or the twin.
// The usage text of probe-queue.mjs describes the question format.
import { readFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";

export const ROLES = ["owner", "admin", "team_manager", "project_manager", "member"];
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];
const QUESTION_KEYS = ["id", "about", "operation", "role", "method", "path", "params", "query", "body", "form", "needs", "before", "after",
    "answer", "entity", "undecided"];
const STEP_KEYS = ["operation", "role", "method", "path", "params", "query", "body", "form", "bind"];
const NEED_KEYS = ["kind", "role", "params", "body"];
const REFERENCES = ["ref", "user", "name", "missing"];
const objectId = /[0-9a-f]{24}/i;
const ok = (status) => status >= 200 && status < 300;
const plain = (value) => value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * What the script can make for a question: the create call with a body that Clockify accepts. A reference to a kind
 * (a project, a client) that nothing in the file has bound yet makes that record too.
 */
const NEEDS = {
    client: { path: "/clients", body: { name: { name: "client" } } },
    project: { path: "/projects", body: { name: { name: "project" }, isPublic: true } },
    task: { path: "/projects/{projectId}/tasks", params: { projectId: { ref: "project" } }, body: { name: { name: "task" } } },
    tag: { path: "/tags", body: { name: { name: "tag" } } },
    // The developer workspace refuses an entry without a project (forceProjects).
    entry: { path: "/time-entries", body: { projectId: { ref: "project" }, start: "2024-03-04T08:00:00Z", end: "2024-03-04T09:00:00Z", description: { name: "entry" } } },
    group: { path: "/user-groups", body: { name: { name: "group" } } },
    category: { path: "/expenses/categories", body: { name: { name: "category" } } },
    invoice: { path: "/invoices", body: { number: { name: "invoice" }, clientId: { ref: "client" }, currency: "USD",
        issuedDate: "2024-03-04T00:00:00Z", dueDate: "2024-03-14T00:00:00Z" } },
    holiday: { path: "/holidays", body: { name: { name: "holiday" }, datePeriod: { startDate: "2031-02-03", endDate: "2031-02-03" },
        occursAnnually: false, everyoneIncludingNew: false, users: { contains: "CONTAINS", ids: [{ user: "owner" }], status: "ALL" },
        userGroups: { contains: "CONTAINS", ids: [], status: "ALL" } } },
    policy: { path: "/time-off/policies", body: { name: { name: "policy" }, timeUnit: "DAYS", allowNegativeBalance: true, everyoneIncludingNew: false,
        color: "#8BC34A", approve: { requiresApproval: true, teamManagers: false, specificMembers: false, userIds: [] },
        users: { contains: "CONTAINS", ids: [{ user: "owner" }], status: "ALL" }, userGroups: { contains: "CONTAINS", ids: [], status: "ALL" } } },
    field: { path: "/custom-fields", body: { name: { name: "field" }, type: "TXT", entityType: "TIMEENTRY", status: "INVISIBLE" } },
};

/**
 * How each kind of record is removed. `make` lists the routes that create it, `first` the update Clockify needs before
 * the delete, `list` the read that shows it is gone when no read of one record exists. A task goes with its project.
 */
const REMOVALS = [
    { kind: "timeOffRequests", make: ["/time-off/policies/{policyId}/requests", "/time-off/policies/{policyId}/users/{userId}/requests"],
        item: (id, params) => "/time-off/policies/" + params.policyId + "/requests/" + id, list: () => undefined },
    { kind: "assignments", make: ["/scheduling/assignments/recurring"], item: (id) => "/scheduling/assignments/recurring/" + id, list: () => undefined },
    { kind: "sharedReports", make: ["/shared-reports"], item: (id) => "/shared-reports/" + id, list: () => "/shared-reports?pageSize=200" },
    { kind: "expenses", make: ["/expenses"], item: (id) => "/expenses/" + id },
    { kind: "invoices", make: ["/invoices", "/invoices/{invoiceId}/duplicate"], item: (id) => "/invoices/" + id },
    { kind: "entries", make: ["/time-entries", "/user/{userId}/time-entries", "/user/{userId}/time-entries/{timeEntryId}/duplicate"],
        item: (id) => "/time-entries/" + id },
    { kind: "webhooks", make: ["/webhooks"], item: (id) => "/webhooks/" + id },
    { kind: "holidays", make: ["/holidays"], item: (id) => "/holidays/" + id, list: () => "/holidays" },
    { kind: "policies", make: ["/time-off/policies"], item: (id) => "/time-off/policies/" + id,
        first: (id) => ["PATCH", "/time-off/policies/" + id, { status: "ARCHIVED" }] },
    { kind: "categories", make: ["/expenses/categories"], item: (id) => "/expenses/categories/" + id, list: () => "/expenses/categories?page-size=200",
        first: (id) => ["PATCH", "/expenses/categories/" + id + "/status", { archived: true }] },
    { kind: "projects", make: ["/projects", "/projects/from-template"], item: (id) => "/projects/" + id,
        first: (id) => ["PUT", "/projects/" + id, { archived: true }] },
    { kind: "templates", make: ["/templates"], item: (id) => "/templates/" + id },
    { kind: "tags", make: ["/tags"], item: (id) => "/tags/" + id },
    { kind: "clients", make: ["/clients"], item: (id) => "/clients/" + id,
        first: (id, { name }) => ["PUT", "/clients/" + id, { name, archived: true }] },
    { kind: "fields", make: ["/custom-fields"], item: (id) => "/custom-fields/" + id, list: () => "/custom-fields",
        first: (id, { name, type }) => ["PUT", "/custom-fields/" + id, { name, type, status: "INACTIVE" }] },
    { kind: "groups", make: ["/user-groups"], item: (id) => "/user-groups/" + id, list: () => "/user-groups?page-size=200" },
];

/** The POST routes that only read. They may name any record, and their answers hold records that the run did not make. */
const READS = [/^\/audit-log$/, /^\/reports\//, /^\/invoices\/info$/, /^\/users\/info$/, /^\/time-entries\/batch$/, /^\/time-off\/requests$/,
    /^\/webhooks\/\{webhookId\}\/logs$/, /^\/scheduling\/assignments\/(projects|user-filter)\/totals$/];
/** The POST routes that make a part of a record. It goes with that record. */
const PARTS = ["/projects/{projectId}/tasks", "/invoices/{invoiceId}/items", "/invoices/{invoiceId}/items/import", "/invoices/{invoiceId}/payments"];
/** The POST routes that change a record and make none. */
const CHANGES = ["/projects/{projectId}/memberships", "/user-groups/{groupId}/users"];
export const writes = ({ method, path }) => method !== "GET" && !(method === "POST" && READS.some((rule) => rule.test(path)));

/** Writes that the live rules forbid: they invite or change a person, change the workspace, touch an approval, or publish every draft assignment. */
const FORBIDDEN = [/^\/users(\/(?!info$).*)?$/, /^\/limited-users$/, /^\/member-profile\//, /^\/(cost|hourly)-rate$/, /^\/invoices\/settings$/,
    /^\/approval-requests/, /^\/scheduling\/assignments\/publish$/];

const catalog = JSON.parse(readFileSync(new URL("../../spec/surface/operation-parity.json", import.meta.url), "utf8"));
/** Each operation of the catalog that lies in a workspace, by its action ID. */
export const ROUTES = new Map(catalog.operations.filter((op) => op.path.startsWith("/workspaces/{workspaceId}"))
    .map(({ sdk, method, path, operationId }) => [sdk.replace(/^client\./, ""), { method, path, operationId }]));
const fail = (where, what) => { throw new TypeError(where + ": " + what); };

function checkValues(value, where) {
    if (typeof value === "string" && objectId.test(value)) fail(where, "a question holds no ID. Use {\"ref\": …}, {\"user\": …} or {\"missing\": n}.");
    if (Array.isArray(value)) value.forEach((item) => checkValues(item, where));
    else if (plain(value)) Object.values(value).forEach((item) => checkValues(item, where));
}

function checkKeys(value, allowed, where) {
    if (!plain(value)) fail(where, "expected an object.");
    const extra = Object.keys(value).find((key) => !allowed.includes(key));
    if (extra !== undefined) fail(where, "unknown key " + extra + ". Known keys: " + allowed.join(", ") + ".");
}

/** The step with its method, path and operation filled in and checked against the catalog. */
function checkedStep(step, keys, where) {
    checkKeys(step, keys, where);
    const known = step.operation === undefined ? undefined : ROUTES.get(step.operation) ?? fail(where, "unknown operation " + step.operation + ".");
    const method = step.method ?? known?.method;
    const path = step.path ?? known?.path.slice("/workspaces/{workspaceId}".length);
    if (!METHODS.includes(method) || typeof path !== "string" || (path !== "" && !path.startsWith("/"))) {
        fail(where, "give an operation, or a method with a path below the workspace, for example GET /tags.");
    }
    const [name, op] = known ? [step.operation, known] :
        [...ROUTES].find(([, item]) => item.method === method && item.path === "/workspaces/{workspaceId}" + path) ??
        fail(where, "no operation has " + method + " " + path + ". Write the path as in the catalog, with {names} for the IDs.");
    if (op.method !== method || op.path !== "/workspaces/{workspaceId}" + path) fail(where, step.operation + " is " + op.method + " " + op.path + ".");
    if (method !== "GET" && FORBIDDEN.some((rule) => rule.test(path)) && path !== "/users/info") {
        fail(where, "the live rules forbid this write: it changes a person, an approval or the workspace.");
    }
    if (method === "POST" && writes({ method, path }) && ![...PARTS, ...CHANGES].includes(path) && !removalOf(path)) {
        fail(where, "the script cannot remove a record that POST " + path + " makes.");
    }
    const role = step.role ?? "owner";
    if (!ROLES.includes(role)) fail(where, "unknown role " + role + ".");
    for (const [, param] of path.matchAll(/\{(\w+)\}/g)) if (step.params?.[param] === undefined) fail(where, "params." + param + " is missing.");
    if (step.body !== undefined && step.form !== undefined) fail(where, "give body or form, not both.");
    checkValues([step.params, step.query, step.body, step.form], where);
    return { ...step, role, method, path, operation: name, operationId: op.operationId };
}

/** The kind of a reference such as {"ref":"e1"}. A body {"name":{"name":"tag"}} is no reference: its value is one. */
function refOf(value) {
    const [key, more] = plain(value) ? Object.keys(value) : [];
    return more === undefined && REFERENCES.includes(key) && !plain(value[key]) ? key : undefined;
}
/** The values of one kind of reference inside a value: the names it needs, or the roles whose user it names. */
const referred = (value, kind) => Array.isArray(value) ? value.flatMap((item) => referred(item, kind)) : !plain(value) ? [] :
    refOf(value) === kind ? [value[kind]] : Object.values(value).flatMap((item) => referred(item, kind));
const inStep = ({ params, query, body, form }, kind) => [params, query, body, form]
    .flatMap((value) => plain(value) ? Object.values(value).flatMap((item) => referred(item, kind)) : referred(value, kind));
const refsOf = (step) => inStep(step, "ref").map((name) => name.split(".")[0]);

/** The questions of a JSONL text. A blank line and a line that starts with // are skipped. */
export function parseQuestions(text) {
    const bound = new Set(), made = new Map();
    // Clockify refuses a second record with the name of the first one.
    const numbered = (kind, body) => {
        const count = (made.get(kind) ?? 0) + 1;
        made.set(kind, count);
        return count === 1 ? body : Object.fromEntries(Object.entries(body).map(([key, value]) =>
            [key, refOf(value) === "name" ? { name: value.name + "-" + count } : value]));
    };
    const questions = text.split("\n").map((line, index) => [line.trim(), index + 1]).filter(([line]) => line && !line.startsWith("//"))
        .map(([line, number]) => {
            let raw;
            try { raw = JSON.parse(line); } catch { fail("line " + number, "not valid JSON."); }
            const where = "line " + number + (typeof raw?.id === "string" ? " (" + raw.id + ")" : "");
            const question = checkedStep(raw, QUESTION_KEYS, where);
            if (typeof raw.id !== "string" || !/^[a-z0-9][a-z0-9.-]*$/.test(raw.id)) fail(where, "id needs lower-case letters, digits, dots and dashes.");
            if (raw.answer !== undefined && raw.answer !== "page") fail(where, "answer is \"page\" or absent.");
            const needs = [];
            const need = (bind, spec) => {
                checkKeys(spec, NEED_KEYS, where + " needs." + bind);
                const base = NEEDS[spec.kind] ?? fail(where, "unknown kind " + spec.kind + ". Known kinds: " + Object.keys(NEEDS).join(", ") + ".");
                const params = { ...base.params, ...spec.params }, body = { ...numbered(spec.kind, base.body), ...spec.body };
                for (const kind of refsOf({ params, body })) if (!bound.has(kind) && NEEDS[kind]) need(kind, { kind });
                needs.push(checkedStep({ role: spec.role, method: "POST", path: base.path, params, body, bind }, STEP_KEYS, where + " needs." + bind));
                bound.add(bind);
            };
            for (const [bind, spec] of Object.entries(raw.needs ?? {})) need(bind, typeof spec === "string" ? { kind: spec } : spec);
            const steps = (key) => (raw[key] ?? []).map((step, index) => checkedStep(step, STEP_KEYS, where + " " + key + "[" + index + "]"));
            const parsed = { ...question, needs, before: steps("before"), after: steps("after") };
            for (const step of [...parsed.before, parsed, ...parsed.after]) {
                const open = refsOf(step).find((name) => !bound.has(name));
                if (open !== undefined) fail(where, "nothing binds " + open + " before this step.");
                if (step.bind) bound.add(step.bind);
            }
            return parsed;
        });
    const seen = new Set();
    for (const { id } of questions) seen.has(id) ? fail(id, "two questions have this id.") : seen.add(id);
    return questions;
}

/** The params, query, body or form a step sends: its fields hold references, and it is never one itself. */
const filledFields = (value, known) => plain(value) ?
    Object.fromEntries(Object.entries(value).map(([key, item]) => [key, filled(item, known)])) : filled(value, known);

/** A value with each reference replaced by what this run knows. */
function filled(value, known) {
    if (Array.isArray(value)) return value.map((item) => filled(item, known));
    if (!plain(value)) return value;
    switch (refOf(value)) {
        case "ref": {
            const [name, ...path] = value.ref.split(".");
            if (!known.bound.has(name)) throw new Error("nothing is bound to " + name);
            const found = (path.length ? path : ["id"]).reduce((item, key) => item?.[key], known.bound.get(name));
            if (found === undefined) throw new Error("the answer bound to " + name + " has no " + (path.join(".") || "id"));
            return found;
        }
        case "user": {
            if (!known.users[value.user]) throw new Error("no user holds the role " + value.user);
            return known.users[value.user];
        }
        case "name": return known.prefix + value.name;
        case "missing": return "ffff" + String(value.missing).padStart(20, "0");
        default: return filledFields(value, known);
    }
}

/** The roles whose key or user ID the questions need. */
export function rolesOf(questions) {
    const steps = questions.flatMap((question) => [...question.needs, ...question.before, question, ...question.after]);
    return ROLES.filter((role) => role === "owner" || steps.some((step) => step.role === role ||
        inStep(step, "user").includes(role)));
}

const idsIn = (value) => JSON.stringify(value ?? null).match(new RegExp(objectId, "g")) ?? [];

/** The request of a step. A write may name only a record of this run, a role's own user or an ID that names nothing. */
function requestOf(step, known) {
    const params = filledFields(step.params ?? {}, known), query = filledFields(step.query ?? {}, known);
    const body = filledFields(step.form ?? step.body, known);
    const path = step.path.replace(/\{(\w+)\}/g, (_, name) => encodeURIComponent(params[name]));
    const search = new URLSearchParams();
    for (const [key, item] of Object.entries(query)) for (const value of [item].flat()) search.append(key, String(value));
    if (writes(step)) {
        const free = new Set([...known.made.map((record) => record.id), ...known.own, ...Object.values(known.users)]);
        if (idsIn([params, query, body]).some((id) => !free.has(id) && !id.startsWith("ffff0000"))) {
            throw new Error("this write names a record that the run did not make");
        }
    }
    // This route names no entry: it stops the timer that the user has.
    if (step.method === "PATCH" && step.path === "/user/{userId}/time-entries" &&
        !known.made.some(({ kind, data }) => kind === "entries" && data.userId === params.userId && data.timeInterval?.end === null)) {
        throw new Error("this write stops a timer that the run did not make");
    }
    if (step.method === "POST" && typeof body?.name === "string" && body.name.trim() && !body.name.trim().startsWith("zz-")) {
        throw new Error("name the record with {\"name\": \"…\"}, so that it starts with zz-");
    }
    return { params, query, body, path, tail: path + (search.size ? "?" + search : "") };
}

function formOf(fields) {
    const form = new FormData();
    for (const [key, value] of Object.entries(fields)) {
        if (key === "file") form.append(key, new Blob(["receipt"], { type: "image/png" }), String(value));
        else for (const item of [value].flat()) form.append(key, String(item));
    }
    return form;
}

const removalOf = (path) => REMOVALS.find((removal) => removal.make.includes(path));

/**
 * Asks each question through `send(role, method, tail, body)`, which returns `{ status, data, headers }`. Returns one
 * item per request (`rows`), the questions that could not be asked (`failed`) and the records that are left (`left`).
 */
export async function runQuestions({ questions, send, users, prefix, onRow = () => {} }) {
    const known = { prefix, users, bound: new Map(), made: [], own: new Set() };
    // The creates whose record has no known ID. `sure`: Clockify answered that it made the record.
    const rows = [], failed = [], lost = [];
    async function run(step, part, question) {
        if (!known.users[step.role]) throw new Error("no user holds the role " + step.role);
        const { params, query, body, path, tail } = requestOf(step, known);
        const removal = step.method === "POST" ? removalOf(step.path) : undefined;
        const lose = (sure) => lost.push({ removal, sure, named: JSON.stringify(body ?? null).includes(prefix) });
        let answer;
        try {
            answer = await send(step.role, step.method, tail, step.form ? formOf(body) : body);
        } catch (error) {
            // The reply of a write is lost: the record may exist. The clean-up looks for it by its name.
            if (removal) lose(false);
            throw error;
        }
        const { status, data } = answer;
        rows.push({ question: question.id, part, step, params, query, body, path, answer });
        onRow(rows.at(-1));
        const created = [data].flat().filter((item) => typeof item?.id === "string");
        if (step.method === "POST" && ok(status)) {
            if (PARTS.includes(step.path)) for (const item of created) known.own.add(item.id);
            if (removal) for (const item of created) known.made.push({ ...removal, id: item.id, role: step.role, params, data: item });
            if (removal && !created.length) lose(true);
        }
        if (step.bind) {
            // Only the twin answers with 501, and its message names what it holds no recording of.
            if (!ok(status) || data === null) throw new Error("the step that binds " + step.bind + " answered " + status + (status === 501 ? ": " + data?.message : ""));
            known.bound.set(step.bind, data);
        }
    }
    try {
        for (const question of questions) {
            try {
                for (const need of question.needs) await run(need, "need", question);
                for (const step of question.before) await run(step, "before", question);
                await run(question, "ask", question);
            } catch (error) {
                failed.push({ question: question.id, reason: String(error?.message).replace(new RegExp(objectId, "g"), "<id>") });
            }
            // The steps after a question restore what it changed, so they run also when the question failed.
            for (const step of question.after) {
                await run(step, "after", question).catch((error) =>
                    failed.push({ question: question.id, reason: "after: " + String(error?.message).replace(new RegExp(objectId, "g"), "<id>") }));
            }
        }
    } finally {
        known.left = await cleanUp({ send, made: known.made, lost, prefix, users });
    }
    return { rows, failed, left: known.left, removed: known.made.filter(({ id }) => !known.left.some((item) => item.id === id)).length };
}

const itemsOf = (data) => Array.isArray(data) ? data : plain(data) ? Object.values(data).find(Array.isArray) ?? [] : [];

/** Removes each record and reads back that it is gone. Returns the records that are left. */
async function cleanUp({ send, made, lost, prefix, users }) {
    const quiet = (...args) => send(...args).catch(() => ({ status: 0, data: null }));
    const left = [];
    for (const [removal, items] of Map.groupBy(lost, (item) => item.removal)) {
        const starts = (item) => [item?.name, item?.description, item?.number, item?.notes].some((text) => typeof text === "string" && text.startsWith(prefix));
        const list = removal.list ? removal.list() : removal.make[0] + "?page-size=200";
        const tails = removal.kind === "entries" ? Object.values(users).map((user) => "/user/" + user + "/time-entries?page-size=200&description=" + prefix) :
            list === undefined ? [] : [list];
        let found = 0, read = tails.length > 0;
        for (const tail of tails) {
            const { status, data } = await quiet("owner", "GET", tail);
            if (!ok(status)) read = false;
            for (const item of itemsOf(data).filter(starts)) {
                if (made.some((record) => record.id === item.id)) continue;
                made.push({ ...removal, id: item.id, role: "owner", params: {}, data: item });
                found++;
            }
        }
        // A record that the search cannot show counts as left: without a list, without a name of this run, or not found although it was made.
        const unnamed = items.filter((item) => !item.named).length, sure = items.filter((item) => item.named && item.sure).length;
        const open = read ? unnamed + Math.max(0, sure - found) : Math.max(0, items.length - found);
        for (let count = 0; count < open; count++) left.push({ kind: removal.kind, id: "unknown" });
    }
    const gone = async (record) => {
        if (!record.list) {
            const { status } = await quiet("owner", "GET", record.item(record.id, record.params));
            return status === 400 || status === 404;
        }
        const tail = record.list();
        if (tail === undefined) return undefined;
        const { status, data } = await quiet("owner", "GET", tail);
        return ok(status) && !itemsOf(data).some((item) => item?.id === record.id);
    };
    for (const removal of REMOVALS) {
        for (const record of made.filter((item) => item.kind === removal.kind)) {
            const tail = record.item(record.id, record.params);
            let deleted;
            for (const role of new Set([record.role, "owner"])) {
                if (record.first) await quiet(role, ...record.first(record.id, record.data));
                deleted = ok((await quiet(role, "DELETE", tail)).status);
                if (deleted) break;
            }
            // Without a read that shows the record, the answer of the delete is the only evidence.
            if (!(await gone(record) ?? deleted)) left.push({ kind: record.kind, id: record.id });
        }
    }
    return left;
}

/** Waits 30 seconds after a 429 and sends the request again: Clockify did not run it. */
export function patient(send, pause = 30_000) {
    return async (...args) => {
        for (let tries = 0; ; tries++) {
            const answer = await send(...args);
            if (answer.status !== 429 || tries === 5) return answer;
            await wait(pause);
        }
    };
}
