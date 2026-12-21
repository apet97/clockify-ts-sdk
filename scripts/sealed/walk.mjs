// The scenario generator for sealed sets and the live differential.
//
// It knows two things: the corrected OpenAPI file and the role list. It must not import or read the twin
// (testkit/), the behaviour model (spec/model/) or a recording (spec/evidence/), so that no choice here
// can follow what the twin already handles. scripts/sealed/sealed.test.mjs runs it under a file-read
// allowlist to hold that.
//
// From a seed it builds one reproducible walk over clients, projects, tasks, tags and time entries: create,
// read, update, filtered and paged list, delete, and requests that should be refused. Every role acts on
// records that the owner or the same role created. The walk holds requests only. It predicts no answer.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { parse } from "yaml";

export const ROLES = Object.freeze(["owner", "admin", "team_manager", "project_manager", "member"]);

const SPEC = new URL("../../spec/corrected/clockify.corrected.openapi.yaml", import.meta.url);
const ROOT = "/workspaces/{workspaceId}";
const KINDS = {
    clients: { list: "/clients", item: "/clients/{clientId}", id: "clientId" },
    projects: { list: "/projects", item: "/projects/{projectId}", id: "projectId" },
    tags: { list: "/tags", item: "/tags/{tagId}", id: "tagId" },
    tasks: { list: "/projects/{projectId}/tasks", item: "/projects/{projectId}/tasks/{taskId}", id: "taskId" },
    entries: { create: "/time-entries", list: "/user/{userId}/time-entries", item: "/time-entries/{timeEntryId}", id: "timeEntryId" },
};
// The body field or query parameter that names a record of another kind.
const REFERENCES = { clientId: "clients", projectId: "projects", taskId: "tasks", tagIds: "tags",
    clients: "clients", project: "projects", task: "tasks", tags: "tags" };
// A walk changes no membership, and a record is made by the request that names it.
const WITHHELD = new Set(["memberships", "tasks"]);
const TEXT = new Set(["name", "description", "note", "address"]);
const PAGES = [1, 1, 2, 3], PAGE_SIZES = [1, 2, 3, 5, 10, 50, 200];
const SLOT_MS = 20 * 60_000;

function operations() {
    const doc = parse(readFileSync(SPEC, "utf8"));
    const resolve = (node) => {
        if (node?.$ref) return resolve(node.$ref.split("/").slice(1).reduce((at, key) => at[key], doc));
        if (!node?.allOf) return node;
        const parts = [...node.allOf.map(resolve), { ...node, allOf: undefined }];
        return { type: "object", properties: Object.assign({}, ...parts.map((part) => part.properties)),
            required: [...new Set(parts.flatMap((part) => part.required ?? []))] };
    };
    return (method, path) => {
        const item = doc.paths[ROOT + path], op = item[method.toLowerCase()];
        const body = resolve(op.requestBody?.content?.["application/json"]?.schema);
        return { operationId: op.operationId, method, path: ROOT + path,
            query: [...(item.parameters ?? []), ...(op.parameters ?? [])].map(resolve).filter((p) => p.in === "query")
                .map((p) => ({ name: p.name, schema: resolve(p.schema) ?? {} })),
            body: body && { required: body.required ?? [],
                properties: Object.fromEntries(Object.entries(body.properties ?? {}).map(([k, v]) => [k, resolve(v)])) } };
    };
}

export function generateWalk({ seed, steps: size }) {
    if (typeof seed !== "string" || !seed || !Number.isSafeInteger(size) || size < 1) throw new Error("expected a seed and a step count");
    const op = operations();
    const digest = (text) => createHash("sha256").update(text).digest();
    let draws = 0;
    const random = () => digest(seed + "/" + draws++).readUIntBE(0, 6) / 2 ** 48;
    const int = (low, high) => low + Math.floor(random() * (high - low + 1));
    const chance = (p) => random() < p;
    const pick = (list) => list[int(0, list.length - 1)];
    const unknownId = () => digest(seed + "/id/" + draws++).toString("hex").slice(0, 24);

    const tag = digest(seed).toString("hex").slice(0, 8);
    const prefix = "zz-sdk-test-" + tag + "-";
    const origin = Date.UTC(2033, int(0, 10), int(1, 18));
    const instant = (ms) => new Date(ms).toISOString().replace(".000Z", "Z");
    const records = Object.fromEntries(Object.keys(KINDS).map((kind) => [kind, []]));
    const steps = [];
    let names = 0, slots = 0;
    const text = (label) => prefix + label + "-" + ++names;

    /** Records of a kind that the owner or the actor created. A record that a delete named is chosen rarely. */
    function candidates(kind, actor, test = () => true) {
        const own = records[kind].filter((record) => (record.by === "owner" || record.by === actor) && test(record));
        const fresh = own.filter((record) => !record.spent);
        return fresh.length && !(own.length > fresh.length && chance(0.15)) ? fresh : own;
    }
    const target = (kind, actor, test) => {
        const list = candidates(kind, actor, test);
        return list.length ? pick(list) : undefined;
    };
    const ref = (record) => ({ ref: record.alias });

    function value(name, schema, context) {
        const kind = REFERENCES[name];
        if (kind === "tasks") {
            const task = context.project && target("tasks", context.actor, (item) => item.parent === context.project);
            return task && ref(task);
        }
        if (kind && schema.type === "array") {
            const list = candidates(kind, context.actor);
            return list.length ? [...new Set(Array.from({ length: int(1, 2) }, () => pick(list)))].map(ref) : undefined;
        }
        if (kind) {
            const record = target(kind, context.actor);
            if (record && kind === "projects") context.project = record;
            return record && ref(record);
        }
        if (schema.enum) return pick(schema.enum);
        if (schema.type === "boolean") return chance(0.5);
        if (schema.type === "integer") return int(schema.minimum ?? 0, 5000);
        if (schema.type === "object" && schema.properties) return fields(schema, { actor: context.actor });
        // A free string gets a value only when the walk has a rule for it. Dates are set for entries alone.
        if (schema.type !== "string") return undefined;
        if (TEXT.has(name)) return text(name);
        if (schema.pattern?.includes("[0-9a-fA-F]{6}")) return "#" + digest(seed + "/color/" + draws++).toString("hex").slice(0, 6);
        return undefined;
    }

    /** A body from the schema: every required field, each other field half of the time. */
    function fields(schema, context, always = []) {
        const body = {};
        // A task belongs to a project, so the project is chosen first.
        const order = Object.keys(schema.properties ?? {}).sort((a, b) => (a === "taskId") - (b === "taskId"));
        for (const name of order) {
            if (WITHHELD.has(name) || Object.hasOwn(context.fixed ?? {}, name)) continue;
            if (!(schema.required ?? []).includes(name) && !always.includes(name) && !chance(0.5)) continue;
            const item = value(name, schema.properties[name], context);
            if (item !== undefined) body[name] = item;
        }
        return { ...body, ...context.fixed };
    }

    function emit(role, operation, intent, { params = {}, query, body, bind, scope, needs } = {}) {
        steps.push({ role, intent, operationId: operation.operationId, method: operation.method, path: operation.path,
            params, query: query ?? {}, ...(body !== undefined && { body }), ...(bind && { bind }), ...(scope && { scope }),
            ...(needs && { needs }) });
    }
    const itemParams = (record) => ({ ...(record.parent && { projectId: ref(record.parent) }), [KINDS[record.kind].id]: ref(record) });
    const createPath = (kind) => KINDS[kind].create ?? KINDS[kind].list;

    /** The times of a new entry: its own slot in the walk's days of 2033, so no two entries overlap. */
    function interval() {
        const start = origin + slots++ * SLOT_MS;
        return { start: instant(start), end: instant(start + int(5, 15) * 60_000) };
    }
    /**
     * Every entry body carries the walk's prefix in its description and times in the walk's days. A workspace can
     * require a project, a task and a tag on an entry (the force* settings in the spec), so a full entry names them.
     */
    function entryFields(actor, fixed, shape = chance(0.6) ? "full" : "plain") {
        const base = { ...(!fixed?.start && interval()), description: text("entry") };
        const project = shape === "full" && target("projects", actor);
        if (!project) return base;
        const task = target("tasks", actor, (item) => item.parent === project), label = target("tags", actor);
        return { ...base, projectId: ref(project), ...(task && { taskId: ref(task) }), ...(label && { tagIds: [ref(label)] }) };
    }

    function create(actor, kind, { intent = "create", fixed, drop, parent, shape, exact = false } = {}) {
        const operation = op("POST", createPath(kind));
        if (kind === "tasks" && !parent) parent = target("projects", actor);
        if (kind === "tasks" && !parent) return undefined;
        const context = { actor, fixed: { ...(kind === "entries" && entryFields(actor, fixed, shape)), ...fixed } };
        const body = exact ? context.fixed : fields(operation.body, context);
        for (const name of drop ?? []) delete body[name];
        const record = { kind, alias: kind + "-" + (records[kind].length + 1), by: actor, parent, name: body.name,
            project: body.projectId?.ref, running: kind === "entries" && body.end === undefined };
        if (!intent.startsWith("refuse")) records[kind].push(record);
        emit(actor, operation, intent, { params: parent ? { projectId: ref(parent) } : {}, body,
            ...(!intent.startsWith("refuse") && { bind: record.alias }) });
        return record;
    }
    const read = (actor, record, intent = "read") => emit(actor, op("GET", KINDS[record.kind].item), intent, { params: itemParams(record) });
    function update(actor, record, { intent = "update", fixed, drop } = {}) {
        const operation = op("PUT", KINDS[record.kind].item);
        const context = { actor, fixed: { ...(record.kind === "entries" && entryFields(actor, fixed)), ...fixed } };
        const body = fields(operation.body, context);
        for (const name of drop ?? []) delete body[name];
        if (typeof body.name === "string" && !intent.startsWith("refuse")) record.name = body.name;
        emit(actor, operation, intent, { params: itemParams(record), body });
    }
    function remove(actor, record, intent = "delete") {
        emit(actor, op("DELETE", KINDS[record.kind].item), intent, { params: itemParams(record) });
        record.spent = true;
    }

    /** A list that shows the walk's own records only: `scope` names the filters that confine it. */
    function list(actor, kind, { intent = "list", of = actor, fixed = {}, parent } = {}) {
        const operation = op("GET", KINDS[kind].list);
        const context = { actor };
        const params = {}, query = {}, scope = [];
        const known = new Map(operation.query.map((p) => [p.name, p.schema]));
        if (kind === "tasks") {
            parent ??= target("projects", actor);
            if (!parent) return;
            params.projectId = ref(parent);
        } else if (kind === "entries") {
            params.userId = { user: of };
            const from = int(0, Math.max(0, slots - 1));
            const filters = {
                start: () => { query.start = instant(origin + from * SLOT_MS); },
                window: () => {
                    query.start = instant(origin + from * SLOT_MS);
                    query.end = instant(origin + (from + int(1, 40)) * SLOT_MS);
                },
                project: () => { query.project = value("project", known.get("project"), context); },
                task: () => { query.task = value("task", known.get("task"), { actor, project: target("projects", actor) }); },
                tags: () => { query.tags = value("tags", known.get("tags"), context); },
                description: () => { query.description = prefix; },
                "in-progress": () => { query["in-progress"] = true; },
            };
            const chosen = [...new Set(Array.from({ length: int(1, 3) }, () => pick(Object.keys(filters))))];
            for (const name of chosen) filters[name]();
            for (const name of Object.keys(query)) if (query[name] === undefined) delete query[name];
            if (!Object.keys(query).length) filters.window();
            scope.push(...Object.keys(query));
        } else {
            const exact = known.has("strict-name-search") && chance(0.3) && target(kind, actor, (record) => record.name);
            query.name = exact ? exact.name : prefix;
            if (exact) query["strict-name-search"] = true;
            scope.push("name");
        }
        for (const [name, schema] of known) {
            if (Object.hasOwn(query, name) || name === "page" || name === "page-size" || !chance(0.2)) continue;
            // An entry list is confined above. A free date or text filter is left to that choice.
            if (kind === "entries" && (schema.format === "date-time" || schema.type === "string" && !schema.enum)) continue;
            const item = TEXT.has(name) ? prefix : value(name, schema, context);
            if (item !== undefined) query[name] = item;
        }
        if (chance(0.6)) query["page-size"] = pick(PAGE_SIZES);
        if (chance(0.4)) query.page = pick(PAGES);
        Object.assign(query, fixed);
        emit(actor, operation, intent, { params, query, scope });
    }

    const named = (kind) => op("POST", createPath(kind)).body.required.includes("name");
    const refusals = {
        "missing-field": (actor, kind) => named(kind)
            ? create(actor, kind, { intent: "refuse:missing-field", drop: ["name"] })
            : update(actor, target(kind, actor) ?? create("owner", kind), { intent: "refuse:missing-field", drop: ["start"] }),
        "unknown-id": (actor, kind) => {
            const parent = kind === "tasks" ? target("projects", actor) : undefined;
            if (kind === "tasks" && !parent) return;
            const method = pick(["GET", "PUT", "DELETE"]);
            const operation = op(method, KINDS[kind].item);
            emit(actor, operation, "refuse:unknown-id", {
                params: { ...(parent && { projectId: ref(parent) }), [KINDS[kind].id]: unknownId() },
                ...(method === "PUT" && { body: fields(operation.body, { actor, fixed: kind === "entries" ? entryFields(actor) : {} }) }) });
        },
        "duplicate-name": (actor, kind) => {
            const twin = named(kind) && target(kind, actor, (record) => record.name);
            if (twin) create(actor, kind, { intent: "refuse:duplicate-name", fixed: { name: twin.name }, parent: twin.parent });
        },
        "unknown-reference": (actor, kind) => {
            if (kind === "tasks") {
                emit(actor, op("POST", KINDS.tasks.list), "refuse:unknown-reference",
                    { params: { projectId: unknownId() }, body: { name: text("name") } });
            } else if (kind === "entries") {
                const field = pick(["projectId", "taskId", "tagIds"]);
                create(actor, kind, { intent: "refuse:unknown-reference", shape: "full",
                    fixed: { [field]: field === "tagIds" ? [unknownId()] : unknownId() } });
            } else if (kind === "projects") {
                create(actor, kind, { intent: "refuse:unknown-reference", fixed: { clientId: unknownId() } });
            }
        },
        "end-before-start": (actor, kind) => {
            if (kind !== "entries") return;
            const { start, end } = interval();
            create(actor, kind, { intent: "refuse:end-before-start", shape: "full", fixed: { start: end, end: start } });
        },
        "task-of-another-project": (actor, kind) => {
            const task = kind === "entries" && target("tasks", actor);
            const other = task && target("projects", actor, (project) => project !== task.parent);
            if (other) create(actor, kind, { intent: "refuse:task-of-another-project", shape: "plain",
                fixed: { projectId: ref(other), taskId: ref(task) } });
        },
        page: (actor, kind) => list(actor, kind, { intent: "refuse:page", fixed: pick([{ page: 0 }, { "page-size": 0 }, { "page-size": 5001 }]) }),
    };

    const episodes = {
        lifecycle(actor, kind) {
            const record = create(actor, kind);
            if (!record) return;
            read(actor, record);
            list(actor, kind, { parent: record.parent });
            update(actor, record);
            read(actor, record);
            if (kind === "projects" && chance(0.6)) update(actor, record, { intent: "archive", fixed: { archived: true } });
            remove(actor, record);
            read(actor, record, "read-after-delete");
        },
        shared(actor, kind) {
            const record = target(kind, actor, (item) => item.by === "owner") ?? create("owner", kind);
            if (!record) return;
            read(actor, record);
            if (chance(0.7)) update(actor, record);
            list(actor, kind, { of: "owner", parent: record.parent });
            if (chance(0.3)) remove(actor, record);
            if (chance(0.5)) read("owner", record, "read-back");
        },
        lists(actor, kind) {
            for (let count = int(3, 5); count > 0; count--) list(actor, kind, { of: chance(0.7) ? actor : "owner" });
        },
        refusals(actor, kind) {
            for (let count = int(2, 4); count > 0; count--) refusals[pick(Object.keys(refusals))](actor, kind);
        },
        timer(actor) {
            const { start, end } = interval();
            const running = create(actor, "entries", { intent: "start-timer", fixed: { start } });
            list(actor, "entries", { fixed: { "in-progress": true } });
            read(actor, running);
            // Stopping names the user, not the entry. It is sent only when this walk's timer started.
            emit(actor, op("PATCH", KINDS.entries.list), "stop-timer", { params: { userId: { user: actor } }, body: { end },
                needs: running.alias });
            list(actor, "entries", { fixed: { "in-progress": true } });
            read(actor, running);
        },
    };

    // The owner makes the first records. Then every role makes one entry: its answer names the caller's user.
    // That entry names a public project, a task and a tag, so a workspace that requires one of them accepts it.
    const shared = create("owner", "projects", { fixed: { isPublic: true } });
    for (const kind of ["clients", "clients", "projects", "projects", "tags", "tags", "tags"]) create("owner", kind);
    for (const project of records.projects.slice(0, 2)) create("owner", "tasks", { parent: project });
    for (const role of ROLES) {
        create(role, "entries", { shape: "plain", exact: true,
            fixed: { projectId: ref(shared), taskId: ref(records.tasks[0]), tagIds: [ref(records.tags[0])] } });
    }

    const menu = [["lifecycle", 4], ["shared", 4], ["lists", 3], ["refusals", 3], ["timer", 1]].flatMap(([name, weight]) => Array(weight).fill(name));
    const kinds = ["entries", "entries", "entries", "clients", "projects", "tasks", "tags"];
    while (steps.length < size) {
        const actor = pick(ROLES), kind = pick(kinds);
        // The owner keeps a stock of records for the other roles to act on.
        if (records[kind].filter((record) => record.by === "owner" && !record.spent).length < 3) create("owner", kind);
        episodes[pick(menu)](actor, kind);
    }
    return { seed, prefix, window: { start: instant(origin), end: instant(origin + (slots + 1) * SLOT_MS) }, steps: steps.slice(0, size) };
}
