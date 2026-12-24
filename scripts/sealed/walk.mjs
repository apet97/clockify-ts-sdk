// The scenario generator for sealed sets and the live differential.
//
// It knows two things: the corrected OpenAPI file and the role list. It must not import or read the twin
// (testkit/), the behaviour model (spec/model/) or a recording (spec/evidence/), so that no choice here
// can follow what the twin already handles. scripts/sealed/sealed.test.mjs runs it under a file-read
// allowlist to hold that.
//
// From a seed it builds one reproducible walk: create, read, update, filtered and paged list, delete, and requests
// that should be refused. Every role acts on records that the owner or the same role created. The walk holds
// requests only. It predicts no answer.
//
// The walk has two parts. The first half covers clients, projects, tasks, tags and time entries. It is step for step
// the walk that recorded set 1, so the scores of both sets on these families can be compared. The second half covers
// the other families. It comes last because its records would change the first half: a custom field, for example, is
// part of every time entry that is made after it. Left out, because a walk must not do it:
//   - Invites, user, role, rate, group member and member profile changes, and time-off balance changes: they change a user.
//   - Time-off requests, approvals, and publishing a schedule: they notify a person.
//   - Workspace rates, invoice settings, and a required custom field: they change the workspace for everybody.
//   - Webhook writes: a webhook sends requests to an address outside.
//   - Public shared reports: anybody with the link can read one.
//   - Invoice import, invoiced marks and invoice copies: they lock entries or make a record without the walk's name.
//   - Files, and the shared report view: the recording holds no file, and the view is not a route of the workspace.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { parse } from "yaml";

export const ROLES = Object.freeze(["owner", "admin", "team_manager", "project_manager", "member"]);

const SPEC = new URL("../../spec/corrected/clockify.corrected.openapi.yaml", import.meta.url);
const ROOT = "/workspaces/{workspaceId}";
const CORE = {
    clients: { list: "/clients", item: "/clients/{clientId}", id: "clientId" },
    projects: { list: "/projects", item: "/projects/{projectId}", id: "projectId" },
    tags: { list: "/tags", item: "/tags/{tagId}", id: "tagId" },
    tasks: { list: "/projects/{projectId}/tasks", item: "/projects/{projectId}/tasks/{taskId}", id: "taskId" },
    entries: { create: "/time-entries", list: "/user/{userId}/time-entries", item: "/time-entries/{timeEntryId}", id: "timeEntryId" },
};
// `reads: false`: the API has no request that reads one record. `whole`: the list has no filter that shows the walk's
// records only, so the runner sends it only in a workspace that holds no other record of the kind.
const WIDER = {
    customFields: { list: "/custom-fields", item: "/custom-fields/{customFieldId}", id: "customFieldId", reads: false },
    groups: { list: "/user-groups", item: "/user-groups/{groupId}", id: "groupId", reads: false },
    categories: { list: "/expenses/categories", item: "/expenses/categories/{categoryId}", id: "categoryId", reads: false },
    expenses: { list: "/expenses", item: "/expenses/{expenseId}", id: "expenseId", whole: true },
    invoices: { list: "/invoices", item: "/invoices/{invoiceId}", id: "invoiceId", whole: true },
    holidays: { list: "/holidays", item: "/holidays/{holidayId}", id: "holidayId", reads: false, whole: true },
    policies: { list: "/time-off/policies", item: "/time-off/policies/{policyId}", id: "policyId" },
    assignments: { create: "/scheduling/assignments/recurring", list: "/scheduling/assignments/all",
        item: "/scheduling/assignments/recurring/{assignmentId}", id: "assignmentId", reads: false, update: "PATCH" },
    sharedReports: { list: "/shared-reports", item: "/shared-reports/{sharedReportId}", id: "sharedReportId", reads: false, whole: true },
};
const KINDS = { ...CORE, ...WIDER };
// The body field or query parameter that names a record of another kind.
const REFERENCES = { clientId: "clients", projectId: "projects", taskId: "tasks", tagIds: "tags",
    clients: "clients", project: "projects", task: "tasks", tags: "tags" };
// A walk changes no membership, and a record is made by the request that names it.
const WITHHELD = new Set(["memberships", "tasks",
    // These make time entries by themselves, give balance to a user, or bind every entry of the workspace.
    "automaticTimeEntryCreation", "automaticAccrual", "negativeBalance", "required",
    // The OpenAPI file declares these fields of a shared report and a rate only since set 2 was recorded. A value drawn for one of
    // them would move every later value, and a seed would no longer give the same walk.
    "fixedDate", "visibleToUsers", "visibleToUserGroups", "includeApproved"]);
// The same for the custom fields of a new entry. An update of an entry had them already.
const withheld = (method, path, name) => name === "customFields" && method === "POST" && path === "/time-entries";
const TEXT = new Set(["name", "description", "note", "address"]);
// The fields of a body draw their values one after the other, in the order of the file. In the update of a client these three came
// last when set 1 was recorded. They stay last, wherever the file lists them, so that a seed gives the same walk.
const CLIENT_LAST = new Set(["archived", "ccEmails", "currencyId"]);
const PAGES = [1, 1, 2, 3], PAGE_SIZES = [1, 2, 3, 5, 10, 50, 200];
const SLOT_MS = 20 * 60_000, DAY_MS = 86_400_000;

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
        const content = resolve(op.requestBody)?.content;
        const body = resolve((content?.["application/json"] ?? content?.["multipart/form-data"])?.schema);
        return { operationId: op.operationId, method, path: ROOT + path,
            query: [...(item.parameters ?? []), ...(op.parameters ?? [])].map(resolve).filter((p) => p.in === "query")
                .map((p) => ({ name: p.name, schema: resolve(p.schema) ?? {} })),
            body: body && { required: body.required ?? [],
                properties: Object.fromEntries(Object.entries(body.properties ?? {}).filter(([name]) => !withheld(method, path, name))
                    .sort(([a], [b]) => path === CORE.clients.item ? CLIENT_LAST.has(a) - CLIENT_LAST.has(b) : 0)
                    .map(([k, v]) => [k, resolve(v)])) } };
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

    function emit(role, operation, intent, { params = {}, query, body, bind, scope, needs, whole } = {}) {
        steps.push({ role, intent, operationId: operation.operationId, method: operation.method, path: operation.path,
            params, query: query ?? {}, ...(body !== undefined && { body }), ...(bind && { bind }), ...(scope && { scope }),
            ...(needs && { needs }), ...(whole && { whole }) });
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
        const made = bodies[kind]?.(actor);
        const context = { actor, fixed: { ...(kind === "entries" && entryFields(actor, fixed, shape)), ...made, ...fixed } };
        const body = exact ? context.fixed : fields(operation.body, context);
        for (const name of drop ?? []) delete body[name];
        const record = { kind, type: made?.type, alias: kind + "-" + (records[kind].length + 1), by: actor, parent, name: body.name, number: body.number,
            project: body.projectId?.ref, running: kind === "entries" && body.end === undefined };
        if (!intent.startsWith("refuse")) records[kind].push(record);
        emit(actor, operation, intent, { params: parent ? { projectId: ref(parent) } : {}, body,
            ...(!intent.startsWith("refuse") && { bind: record.alias }) });
        return record;
    }
    const read = (actor, record, intent = "read") => emit(actor, op("GET", KINDS[record.kind].item), intent, { params: itemParams(record) });
    function update(actor, record, { intent = "update", fixed, drop } = {}) {
        const operation = op(KINDS[record.kind].update ?? "PUT", KINDS[record.kind].item);
        const context = { actor, fixed: { ...(record.kind === "entries" && entryFields(actor, fixed)), ...bodies[record.kind]?.(actor, record), ...fixed } };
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
        } else if (kind === "assignments") {
            Object.assign(query, span(-1, 40), { name: prefix });
            scope.push("name");
        } else if (kind === "expenses") {
            query["user-id"] = { user: of };
        } else if (!KINDS[kind].whole) {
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
        emit(actor, operation, intent, { params, query, ...(KINDS[kind].whole ? { whole: true } : { scope }) });
    }

    // The wider families. Their dates are days of the walk, and each record that needs people names the caller only.
    const day = (offset) => instant(origin - origin % DAY_MS + offset * DAY_MS);
    const span = (from, to) => ({ start: day(from), end: day(to) });
    const people = (actor) => ({ everyoneIncludingNew: false, users: { contains: "CONTAINS", ids: [{ user: actor }], status: "ACTIVE" },
        userGroups: { contains: "CONTAINS", ids: [], status: "ACTIVE" } });
    const place = (actor) => {
        const project = target("projects", actor), task = project && chance(0.4) && target("tasks", actor, (item) => item.parent === project);
        return { ...(project && { projectId: ref(project) }), ...(task && { taskId: ref(task) }) };
    };
    /** The fields that a random value cannot fill. `record` is the record that an update changes. */
    const bodies = {
        customFields: (actor, record) => {
            const type = record?.type ?? pick(["TXT", "NUMBER", "CHECKBOX", "LINK", "DROPDOWN_SINGLE", "DROPDOWN_MULTIPLE"]);
            return { type, ...(!record && { entityType: "TIMEENTRY" }),
                ...(type.startsWith("DROPDOWN") && { allowedValues: [text("option"), text("option")] }) };
        },
        categories: () => (chance(0.4) ? { hasUnitPrice: true, priceInCents: int(1, 5000), unit: text("unit") } : { hasUnitPrice: false }),
        expenses: (actor, record) => {
            // An archived category refuses the expense, so most expenses take another one.
            const category = target("categories", actor, (item) => !item.archived || chance(0.1)) ?? create("owner", "categories");
            return { userId: { user: actor }, categoryId: ref(category), date: day(int(0, 20)), amount: int(1, 5000), notes: text("notes"),
                ...(chance(0.6) && place(actor)),
                ...(record && { changeFields: [pick(["AMOUNT", "DATE", "CATEGORY", "NOTES", "PROJECT", "BILLABLE"])] }) };
        },
        invoices: (actor, record) => {
            const from = int(0, 20), client = target("clients", actor) ?? create("owner", "clients");
            return { ...(!record && { clientId: ref(client) }), currency: "USD", issuedDate: day(from), dueDate: day(from + int(0, 15)),
                number: text("number"), ...(record && chance(0.5) && { subject: text("subject") }),
                ...(record && chance(0.5) && { discountPercent: int(0, 20), taxPercent: int(0, 25), tax2Percent: int(0, 10) }) };
        },
        holidays: (actor) => {
            const from = int(0, 20);
            return { ...people(actor), datePeriod: { startDate: day(from).slice(0, 10), endDate: day(from + int(0, 3)).slice(0, 10) } };
        },
        // A policy that needs no approval: nobody is asked to decide.
        policies: (actor) => ({ ...people(actor), approve: { requiresApproval: false, specificMembers: false, teamManagers: false }, archived: false,
            timeUnit: pick(["DAYS", "HOURS"]) }),
        assignments: (actor, record) => {
            const from = int(0, 20);
            return { ...span(from, from + int(0, 5)), hoursPerDay: int(1, 8), ...(record ? { seriesUpdateOption: pick(["THIS_ONE", "ALL"]) }
                : { userId: { user: actor }, ...place(actor), recurringAssignment: { repeat: chance(0.3), weeks: int(1, 3) } }) };
        },
        sharedReports: (actor, record) => {
            const type = record?.type ?? pick(["SUMMARY", "DETAILED", "WEEKLY"]);
            return { type, isPublic: false, filter: { ...reportRange(type), exportType: "JSON_V1", ...reportFilter(type) } };
        },
    };
    // Clockify answers a weekly report for exactly seven days only, and an attendance report for whole days only.
    const reportRange = (type) => {
        const days = type === "WEEKLY" && chance(0.9) ? 6 : int(1, 24), whole = ["WEEKLY", "ATTENDANCE"].includes(type) && chance(0.9);
        return { dateRangeStart: day(0), dateRangeEnd: whole ? day(days).slice(0, 11) + "23:59:59.999Z" : day(days + 1) };
    };
    const reportFilter = (type) => ({
        SUMMARY: () => ({ summaryFilter: { groups: pick([["USER"], ["PROJECT"], ["PROJECT", "TASK"], ["CLIENT", "PROJECT"], ["TAG"], ["DATE", "USER"]]) } }),
        DETAILED: () => ({ detailedFilter: { page: 1, pageSize: pick(PAGE_SIZES), sortColumn: pick(["DATE", "USER", "DURATION"]) } }),
        WEEKLY: () => ({ weeklyFilter: { group: pick(["PROJECT", "USER"]), subgroup: "TIME" } }),
    })[type]();

    const named = (kind) => op("POST", createPath(kind)).body.required.includes("name");
    const itemMethods = (kind) => ["GET", KINDS[kind].update ?? "PUT", "DELETE"].slice(KINDS[kind].reads === false ? 1 : 0);
    const refusals = {
        "missing-field": (actor, kind) => WIDER[kind]
            ? create(actor, kind, { intent: "refuse:missing-field", drop: [pick(op("POST", createPath(kind)).body.required)] })
            : named(kind)
            ? create(actor, kind, { intent: "refuse:missing-field", drop: ["name"] })
            : update(actor, target(kind, actor) ?? create("owner", kind), { intent: "refuse:missing-field", drop: ["start"] }),
        "unknown-id": (actor, kind) => {
            const parent = kind === "tasks" ? target("projects", actor) : undefined;
            if (kind === "tasks" && !parent) return;
            const method = pick(itemMethods(kind));
            const operation = op(method, KINDS[kind].item);
            emit(actor, operation, "refuse:unknown-id", {
                params: { ...(parent && { projectId: ref(parent) }), [KINDS[kind].id]: unknownId() },
                ...(operation.body && { body: fields(operation.body, { actor, fixed: kind === "entries" ? entryFields(actor) : bodies[kind]?.(actor) ?? {} }) }) });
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
            } else if (kind === "projects" || kind === "invoices") {
                create(actor, kind, { intent: "refuse:unknown-reference", fixed: { clientId: unknownId() } });
            } else if (kind === "expenses" || kind === "assignments") {
                const field = kind === "expenses" ? pick(["categoryId", "projectId"]) : "projectId";
                create(actor, kind, { intent: "refuse:unknown-reference", fixed: { [field]: unknownId() } });
            }
        },
        "end-before-start": (actor, kind) => {
            if (kind === "holidays") return void create(actor, kind, { intent: "refuse:end-before-start",
                fixed: { datePeriod: { startDate: day(9).slice(0, 10), endDate: day(2).slice(0, 10) } } });
            if (kind === "assignments") return void create(actor, kind, { intent: "refuse:end-before-start", fixed: span(9, 2) });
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

    const send = (actor, method, path, intent, extra) => emit(actor, op(method, path), intent, extra);
    /** The requests that only one family has. */
    const extras = {
        customFields(actor, field) {
            const project = target("projects", actor);
            if (!project) return;
            const params = { projectId: ref(project) }, item = "/projects/{projectId}/custom-fields/{customFieldId}";
            send(actor, "GET", "/projects/{projectId}/custom-fields", "project-fields", { params });
            send(actor, "PATCH", item, "project-field", { params: { ...params, customFieldId: ref(field) }, body: { status: pick(["VISIBLE", "INVISIBLE", "INACTIVE"]) } });
            if (chance(0.5)) send(actor, "DELETE", item, "project-field-reset", { params: { ...params, customFieldId: ref(field) } });
        },
        categories(actor, category, last) {
            for (const archived of last ? [true] : chance(0.8) ? [true, false] : [true]) {
                category.archived = archived;
                send(actor, "PATCH", "/expenses/categories/{categoryId}/status", "archive", { params: { categoryId: ref(category) }, body: { archived } });
            }
        },
        invoices(actor, invoice) {
            const params = { invoiceId: ref(invoice) }, item = "/invoices/{invoiceId}";
            for (let count = int(1, 3); count > 0; count--) {
                send(actor, "POST", item + "/items", "add-item", { params, body: { description: text("line"), itemType: pick(["Service", "Service", "Product", text("type")]),
                    quantity: int(1, 5) * 100, unitPrice: int(1, 9000), applyTaxes: pick(["TAX1", "TAX2", "TAX1TAX2", "NONE"]) } });
            }
            if (chance(0.5)) send(actor, "DELETE", item + "/items/{order}", "delete-item", { params: { ...params, order: pick([1, 1, 2, 9]) } });
            send(actor, "POST", item + "/payments", "add-payment", { params, body: { amount: int(1, 9000), paymentDate: day(int(0, 20)) } });
            const payment = "payment-" + ++names;
            send(actor, "GET", item + "/payments", "payments", { params, bind: payment });
            if (chance(0.5)) send(actor, "DELETE", item + "/payments/{paymentId}", "delete-payment", { params: { ...params, paymentId: { ref: payment } } });
            send(actor, "PATCH", item + "/status", "status", { params, body: { invoiceStatus: pick(["UNSENT", "SENT", "PAID", "VOID"]) } });
            send(actor, "POST", "/invoices/info", "filter", { body: { invoiceNumber: chance(0.3) ? invoice.number : prefix, strictSearch: false, page: 1,
                pageSize: pick(PAGE_SIZES), ...(chance(0.4) && { statuses: [pick(["UNSENT", "PAID", "VOID"])] }) }, scope: ["invoiceNumber"] });
            if (chance(0.3)) send(actor, "GET", "/invoices/settings", "settings");
        },
        holidays(actor) {
            send(actor, "GET", "/holidays/in-period", "in-period", { query: { "assigned-to": { user: actor }, ...span(int(-1, 9), int(10, 25)) }, scope: ["start"] });
        },
        policies(actor, policy, last) {
            send(actor, "GET", "/time-off/balance/policy/{policyId}", "balances", { params: { policyId: ref(policy) } });
            send(actor, "GET", "/time-off/balance/user/{userId}", "balances", { params: { userId: { user: actor } } });
            send(actor, "POST", "/time-off/requests", "requests", { body: { ...span(-1, 25), users: [{ user: actor }], page: 1, pageSize: pick(PAGE_SIZES) } });
            for (const status of last ? ["ARCHIVED"] : chance(0.8) ? ["ARCHIVED", "ACTIVE"] : ["ARCHIVED"]) {
                send(actor, "PATCH", "/time-off/policies/{policyId}", "archive", { params: { policyId: ref(policy) }, body: { status } });
            }
        },
        assignments(actor, assignment) {
            const window = span(-1, 40), params = { assignmentId: ref(assignment) }, project = target("projects", actor);
            if (project) send(actor, "GET", "/scheduling/assignments/projects/totals/{projectId}", "project-totals", { params: { projectId: ref(project) }, query: window });
            send(actor, "POST", "/scheduling/assignments/projects/totals", "projects-totals", { body: { ...window, search: prefix, page: 1, pageSize: 10 } });
            send(actor, "GET", "/scheduling/assignments/users/{userId}/totals", "user-totals", { params: { userId: { user: actor } }, query: window });
            send(actor, "POST", "/scheduling/assignments/user-filter/totals", "users-totals", { body: { ...window, page: 1, pageSize: 10,
                userFilter: { contains: "CONTAINS", ids: [{ user: actor }], status: "ACTIVE" } } });
            if (chance(0.4)) send(actor, "PUT", "/scheduling/assignments/series/{assignmentId}", "series", { params, body: { repeat: true, weeks: int(1, 3) } });
            if (chance(0.4)) send(actor, "POST", "/scheduling/assignments/{assignmentId}/copy", "copy", { params,
                body: { userId: { user: actor }, seriesUpdateOption: "THIS_ONE" } });
        },
    };
    /** The reports and the reads of records that a walk must not make. */
    const reads = {
        reports(actor) {
            const reporting = (type) => {
                const common = { ...reportRange(type), exportType: "JSON_V1", timeZone: "UTC",
                    ...(chance(0.5) && { users: { contains: "CONTAINS", ids: [{ user: chance(0.7) ? actor : "owner" }], status: "ALL" } }),
                    ...(chance(0.3) && target("projects", actor) && { projects: { contains: "CONTAINS", ids: [ref(target("projects", actor))], status: "ALL" } }),
                    ...(chance(0.3) && { billable: chance(0.5) }), ...(chance(0.3) && { amountShown: pick(["EARNED", "COST", "PROFIT", "HIDE_AMOUNT"]) }) };
                if (type === "EXPENSE") return send(actor, "POST", "/reports/expenses/detailed", "report", { body: { ...common, page: 1, pageSize: pick([1, 5, 50]) } });
                if (type === "ATTENDANCE") {
                    return send(actor, "POST", "/reports/attendance", "report", { body: { ...common, attendanceFilter: { page: 1, pageSize: pick([5, 50]) },
                        users: { contains: "CONTAINS", ids: [{ user: actor }], status: "ALL" } } });
                }
                send(actor, "POST", "/reports/" + type.toLowerCase(), "report", { body: { ...common, ...reportFilter(type) } });
            };
            for (const type of ["SUMMARY", "DETAILED", "WEEKLY", pick(["EXPENSE", "ATTENDANCE"])]) reporting(type);
        },
        webhooks(actor) {
            const hook = "webhook-" + ++names;
            send(actor, "GET", "/webhooks", "list", { bind: hook });
            send(actor, "GET", "/webhooks/{webhookId}", "read", { params: { webhookId: { ref: hook } } });
            send(actor, "GET", "/webhooks/{webhookId}", "refuse:unknown-id", { params: { webhookId: unknownId() } });
        },
        profiles(actor) {
            for (const of of [{ user: actor }, { user: "owner" }, unknownId()]) {
                send(actor, "GET", "/member-profile/{userId}", typeof of === "string" ? "refuse:unknown-id" : "read", { params: { userId: of } });
            }
        },
    };
    function widerLifecycle(actor, kind) {
        const record = create(actor, kind);
        if (KINDS[kind].reads !== false) read(actor, record);
        list(actor, kind);
        update(actor, record);
        extras[kind]?.(actor, record, true);
        remove(actor, record);
        if (KINDS[kind].reads !== false) read(actor, record, "read-after-delete");
    }
    function widerShared(actor, kind) {
        const record = target(kind, actor, (item) => item.by === "owner");
        if (KINDS[kind].reads !== false) read(actor, record);
        update(actor, record);
        extras[kind]?.(actor, record);
        list(actor, kind, { of: "owner" });
        if (chance(0.4)) remove(actor, record);
    }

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
    const half = Math.ceil(size / 2);
    while (steps.length < half) {
        const actor = pick(ROLES), kind = pick(kinds);
        // The owner keeps a stock of records for the other roles to act on.
        if (records[kind].filter((record) => record.by === "owner" && !record.spent).length < 3) create("owner", kind);
        episodes[pick(menu)](actor, kind);
    }

    // The wider half. A record that the cut above left out of the walk is not named again.
    steps.length = half;
    const sent = new Set(steps.map((step) => step.bind));
    for (const kind of Object.keys(CORE)) records[kind] = records[kind].filter((record) => sent.has(record.alias));
    const widerMenu = [widerLifecycle, widerLifecycle, widerShared, widerShared, episodes.lists, episodes.refusals];
    const families = [...Object.keys(WIDER), "expenses", "invoices", "assignments", "reports", "reports", "webhooks", "profiles"];
    while (steps.length < size) {
        const actor = pick(ROLES), family = pick(families);
        if (reads[family]) reads[family](actor);
        else {
            if (records[family].filter((record) => record.by === "owner" && !record.spent).length < 2) create("owner", family);
            pick(widerMenu)(actor, family);
        }
    }
    return { seed, prefix, window: { start: instant(origin), end: instant(origin + (slots + 1) * SLOT_MS) }, steps: steps.slice(0, size) };
}
