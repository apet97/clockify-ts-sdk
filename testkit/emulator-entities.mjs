// Clients, tags and user groups: Clockify's measured answer to each request, and the state change behind it.
// Measured in the developer workspace for the owner, admin, team manager and member (spec/evidence/recordings/directory-clients.json,
// repeats-core.json, directory-user-groups.json, write-errors-*.json). No one is a project manager there: that role's answers come
// from the elevation cassettes. Two workspace settings change these answers: who creates clients or tags, and whether only admins
// open the team page (capabilities-sweep-member-team-off-*.json).
import { inputLimitRefusal } from "@apet97/clockify115-sdk/input-limits";
import { administers, holdsRole } from "./emulator-controls.mjs";
import { find, malformedId, nameTaken, outside, plain, storedName, unseen } from "./emulator-values.mjs";

const flag = "java.lang.Boolean";
// `successes` names the row of each operation's first recorded success in `recording`. The request log cites it. `filters` names the
// list parameters that a recording shows at work, and `types` the JSON types that a recorded write has for each key of its body.
const kinds = {
    clients: { table: "clients", id: "clientId", label: "Client", flags: { archived: flag }, filters: ["archived"], ignored: ["strict-name-search"], // live-everyday-gaps.json rows 90 and 91
        types: { name: ["string", "null"], email: ["string", "null"], address: ["string", "null"], note: ["string", "null"], ccEmails: ["strings", "null"],
            currencyId: ["string", "null"], archived: ["boolean", "null"] },
        creation: ["onlyAdminsCreateProject", "whoCanCreateProjectsAndClients"],
        recording: "directory-clients.json", successes: { create: 0, update: 6, list: 7, get: 53, delete: 80 } },
    tags: { table: "tags", id: "tagId", label: "Tag", flags: { archived: flag, "strict-name-search": "boolean" },
        filters: ["archived", "strict-name-search", "excluded-ids"], types: { name: ["string", "null"], archived: ["boolean", "null"] },
        creation: ["onlyAdminsCreateTag", "whoCanCreateTags"],
        recording: "repeats-core.json", successes: { create: 0, update: 4, list: 1, get: 5, delete: 8 } },
    userGroups: { table: "groups", id: "groupId", label: "User group", flags: { includeTeamManagers: "boolean" }, filters: [],
        types: { name: ["string", "null"], userId: ["string", "null"] },
        recording: "directory-user-groups.json", successes: { create: 0, addMembers: 13, list: 26, update: 65, removeMember: 79, delete: 85 } },
};

const typeOf = value => value === null ? "null" : Array.isArray(value) ? value.every(item => typeof item === "string") ? "strings" : "array" : typeof value;

/** A body key that holds a JSON type no recorded write has for it. `types` lists the recorded ones. */
export function unseenType(body, types) {
    const key = Object.keys(types).find(name => body[name] !== undefined && !types[name].includes(typeOf(body[name])));
    return key && unseen(`No recorded write holds ${key} as ${typeOf(body[key])}. Recorded: ${types[key].join(", ")}.`, "body." + key);
}

/** A query parameter that is sent twice, outside the ones in `recorded`. */
export function unseenRepeat(query, recorded = []) {
    const key = Object.keys(query).find(name => Array.isArray(query[name]) && !recorded.includes(name));
    return key && unseen(`No recording sends ${key} more than once.`, "query." + key);
}

export const refused = (message, code = 501, status = 400) => ({ status, code, message });
export const denied = refused("Access Denied", 501, 403);
const hidden = refused("You don't have permission to perform this action.", 403, 403);
/** The name of a tag or a client as Clockify stores it. No recording has white space inside the name of a group. */
const nameOf = (table, name) => table === "groups" ? name.trim() : storedName(name);
const maxPageSize = 5000, maxInteger = 2 ** 31 - 1;

/** Whether the caller may create this kind of record. Undefined where the recordings with these settings differ. */
function mayCreate({ creation }, { role, settings, scope }) {
    if (administers(role)) return true;
    if (!creation) return false;
    const [setting, policy] = creation;
    const only = settings.entityCreationPermissions?.[policy];
    // Either of the two reserves the creation, as for tasks (tasksReserved).
    if (settings[setting] !== true && !["ADMINS", "ADMINS_AND_PROJECT_MANAGERS"].includes(only)) return settings[setting] === false ? true : undefined;
    // A team manager's right is a part of its role that no request shows. A test states it in the scope.
    if (holdsRole(role, "team_manager")) return scope?.teamManagerCreation;
    return role === "member" || only === "ADMINS" ? false : undefined;
}

/**
 * A caller who is no administrator sees a public project, and a private one that names it or one of its groups as an active member. A
 * seeded membership without a status is active.
 */
export function seesProject(project, { groups = [] }, userId) {
    const own = new Set([userId, ...groups.filter(group => group.userIds?.includes(userId)).map(group => group.id)]);
    return project.public === true || Boolean(project.memberships?.some(row => own.has(row.userId) && (row.membershipStatus ?? "ACTIVE") === "ACTIVE"));
}

/** Whether the caller holds a role on a private project without being a member of it. No recording shows what it sees of the project. */
export const unseenProject = (project, seed, userId) => project.public !== true && !seesProject(project, seed, userId) &&
    Boolean(find(seed.users, userId)?.roles?.some(held => held.entities?.some(entity => entity.id === project.id)));

/**
 * Whether the caller reads every client. A caller that may create clients does. A project manager without that right was not
 * measured, and one with it was (capabilities-sweep-member-projects-off-20261214030447839.json rows 57 and 246).
 */
function readsAll(kind, ctx) {
    const may = kind.table !== "clients" || mayCreate(kind, ctx);
    if (may === true || !holdsRole(ctx.role, "project_manager")) return may;
    return ctx.role === "project_manager" && ctx.settings.onlyAdminsCreateProject === true &&
        ctx.settings.entityCreationPermissions?.whoCanCreateProjectsAndClients === "ADMINS_AND_PROJECT_MANAGERS" ? true : undefined;
}

/**
 * Without the right to create clients, a caller sees only the clients of the projects that it sees (directory-clients.json,
 * directory-client-links.json). Undefined where no recording decides: an unknown right, or a role on a private project.
 */
function seesClient(client, all, seed, userId) {
    if (all) return true;
    const linked = seed.projects.filter(project => project.clientId === client.id);
    if (linked.some(project => seesProject(project, seed, userId))) return true;
    return all === undefined || linked.some(project => unseenProject(project, seed, userId)) ? undefined : false;
}

const unseenClient = (all, { role, settings }) => all === false ?
    ["No recording shows the client of a private project to a manager who is not a member of it.", "seed.projects"] :
    typeof settings.onlyAdminsCreateProject !== "boolean" ? ["The setting onlyAdminsCreateProject decides which clients this role sees.", "settings.onlyAdminsCreateProject"] :
        holdsRole(role, "project_manager") ? ["No recording shows the clients to a project manager who may not create any.", "role"] :
            ["Whether a team manager creates clients decides which ones it sees. State it in the scope.", "scope.teamManagerCreation"];

const contact = { email: null, address: null, note: null };
const holdsContact = row => Object.keys(contact).some(key => row[key]);

/** A client as the caller reads it: with its currency code, and without the contact data where the caller sees only linked clients. */
function clientView(row, all, { role, workspace, settings }) {
    if (all === undefined && holdsContact(row)) return outside(...unseenClient(all, { role, settings }));
    if (!all) row = { ...row, ...contact };
    else if (!administers(role) && holdsContact(row)) {
        return outside("No recording shows whether a " + role + " who may create clients reads the email, address or note of one.", "seed.clients");
    }
    const code = workspace.currencies?.find(currency => currency.id === row.currencyId)?.code;
    return code ? { ...row, currencyCode: code } : row;
}

const truths = { true: true, on: true, yes: true, 1: true, false: false, off: false, no: false, 0: false };
const truth = value => truths[value?.toLowerCase()];
const first = value => (Array.isArray(value) ? value[0] : value) || undefined;
const conversion = (key, type, value) => refused(`Method parameter '${key}': Failed to convert value of type 'java.lang.String' ` +
    `to required type '${type}'; ${type === "java.lang.Integer" ? `For input string: "${value}"` : `Invalid boolean value [${value}]`}`, 3000);
const choices = { "sort-column": ["ID", "NAME"], "sort-order": ["ASCENDING", "DESCENDING"] };

/** The refusal of a page or a page size that is no number of Java. */
export function numberRefusal(query) {
    const key = ["page", "page-size"].find(name => first(query[name]) !== undefined &&
        (!/^[+-]?\d+$/.test(first(query[name])) || Math.abs(Number(first(query[name]))) > maxInteger));
    return key && conversion(key, "java.lang.Integer", first(query[key]));
}

/** The refusal of a page size that no list has. */
export function sizeRefusal(query) {
    const size = Number(first(query["page-size"]) ?? 1);
    if (size < 1) return refused("Page size must be a positive value");
    if (size > maxPageSize) return refused("Page size cannot be larger than 5,000.");
}

/** The list parameters are checked in this order: first the form of each one, then the page size, then the sort. */
function listRefusal({ table, flags }, query, seed) {
    const unread = numberRefusal(query);
    if (unread) return unread;
    for (const [key, type] of Object.entries(flags)) {
        const value = first(query[key]);
        if (value !== undefined && truth(value) === undefined) return conversion(key, type, value);
    }
    const badSize = sizeRefusal(query);
    if (badSize) return badSize;
    for (const [key, values] of Object.entries(choices)) {
        const value = first(query[key]);
        if (value === undefined || values.includes(value.toUpperCase())) continue;
        const [name, can] = table === "tags" ? [key, "can"] : [key.replace(/-./, text => text[1].toUpperCase()), "can't"];
        return refused(`You entered invalid value for field: [${name}]. This field ${can} be empty and ${can} be null. ` +
            `Make sure that every value representing: [${name}] must be from the following set: ${values.join(", ")}.`);
    }
    if (table === "groups" && first(query["project-id"]) && !find(seed.projects, first(query["project-id"]))) {
        return refused("Project doesn't belong to Workspace");
    }
}

function memberRefusal(verb, { userId }, body, { seed, role, workspaceId }, group) {
    if (!administers(role)) return denied;
    if (!group) return refused("User group doesn't belong to Workspace");
    if (verb === "removeMember") return find(seed.users, userId) ? undefined : refused(`USER with ID '${userId}' not found`, 501, 404);
    if (body.userId == null) return refused("Some users do not belong to workspace with id " + workspaceId);
    const malformed = malformedId(body.userId, "body.userId");
    if (malformed) return malformed.message ? refused(malformed.message) : malformed;
    return find(seed.users, body.userId) ? undefined : refused("User doesn't belong to Workspace");
}

/**
 * Clockify's answer to one request: a refusal with its status, code and message, or the status of the success. `recorded` is
 * the HTTP status of a recorded decision, or null. `unseen` gives the reason of a 501. Undefined leaves the request to the other
 * rules of the twin.
 */
export function entityAnswer({ action, params }, { query, body }, ctx, recorded) {
    const [resource, verb] = action.split(".");
    const kind = kinds[resource];
    if (!kind) return undefined;
    const { seed, role, userId, workspace, settings } = ctx;
    const { table, label } = kind;
    const success = { status: verb === "create" ? 201 : 200, source: `spec/evidence/recordings/${kind.recording}#/rows/${kind.successes[verb]}` };
    const absent = refused(`${label} doesn't belong to Workspace`);
    const record = find(seed[table], params[kind.id]);
    // Only the list of tags is recorded with a repeated parameter (live-five-gaps.json rows 13 and 14).
    const repeat = unseenRepeat(query, action === "tags.list" ? ["excluded-ids"] : []);
    if (repeat) return repeat;
    if (table === "groups" && verb === "list" && role === "member") {
        if (!Array.isArray(settings.adminOnlyPages)) return unseen("The setting adminOnlyPages decides whether a member lists the user groups.", "settings.adminOnlyPages");
        if (settings.adminOnlyPages.includes("TEAM")) return denied;
    }
    if (verb === "list") return listRefusal(kind, query, seed) ?? success;
    if (verb === "get") {
        if (!record) return absent;
        const all = readsAll(kind, ctx), seen = seesClient(record, all, seed, userId);
        return seen === undefined ? unseen(...unseenClient(all, ctx)) : seen ? success : hidden;
    }
    const writes = verb !== "delete" && verb !== "removeMember";
    if (writes && !plain(body)) return undefined;
    const wrongType = writes && unseenType(body, kind.types);
    if (wrongType) return wrongType;
    if (verb.endsWith("Member") || verb.endsWith("Members")) return memberRefusal(verb, params, body, ctx, record) ?? success;
    if (writes) {
        const refusedInput = inputLimitRefusal(action, body);
        // The refusal of an empty email address (1045) is recorded for the owner only, so it comes after the role below.
        const limit = refusedInput?.code === 1045 ? undefined : refusedInput;
        // The missing name of a group comes before the role (write-refusals-repeat-people.json). A name of a wrong length is recorded for the owner
        // only (directory-user-groups.json rows 5 to 7).
        if (limit && table === "groups" && typeof body.name === "string" && !administers(role)) {
            return unseen("No recording shows whether Clockify reads the length of a user group's name before it refuses the role.", "body.name");
        }
        if (limit) return refused(limit.message, limit.code, limit.status);
        if (!body.name?.trim()) return refused(`${label} name is required`);
    }
    const allowed = verb === "create" ? mayCreate(kind, ctx) ?? (recorded === null ? undefined : recorded < 400) : administers(role);
    if (allowed === undefined) return undefined;
    if (!allowed) return denied;
    if (verb !== "create" && !record) return absent;
    if (verb === "delete") return table === "clients" && record.archived !== true ? refused("Cannot delete an active client") : success;
    // An empty text is no address, and null is none given (live-empty-texts.json rows 74 to 79).
    if (table === "clients" && body.email === "") return refused("Provided email address is not valid", 1045);
    // Only the update of an active client is recorded with null in these two (live-null-fields.json rows 97 and 98).
    const cleared = table === "clients" && ["archived", "ccEmails"].find(key => body[key] === null && (verb === "create" || (key === "archived" && record.archived)));
    if (cleared) return unseen(`${verb === "create" ? "No recording creates a client" : "No recording updates an archived client"} with ${cleared} null.`, "body." + cleared);
    if (table === "clients" && body.currencyId != null) {
        // An update must name a currency of the workspace. A create ignores an unknown one (directory-client-links.json row 6).
        const currency = find(workspace.currencies, body.currencyId);
        if (!workspace.currencies) return unseen("The twin needs the currencies of the workspace to answer a write with a currency.", "body.currencyId");
        if (verb === "update" && !currency) return refused("CURRENCY doesn't belong to Workspace");
        if (verb === "create" && currency && !currency.isDefault) {
            return unseen("No recording creates a client with a currency of the workspace that is not the default one.", "body.currencyId");
        }
    }
    const name = nameOf(table, body.name);
    // A group is refused its own name too.
    if (nameTaken(seed[table], name, table === "groups" ? undefined : record)) return refused(`${label} with name '${name}' already exists`);
    return success;
}

const order = (a, b) => a < b ? -1 : a > b ? 1 : 0;

/** The rows a list request asks for. A name filter finds a part of the name in any letter case; the sort ignores the case too. */
function listed(rows, { table, filters, ignored = [] }, query) {
    if (rows.some(row => typeof row.name !== "string" || row.name === "redacted")) {
        if (first(query.name)) return outside("The twin filters on name only when each seeded record holds it as text that is not redacted.", "seed." + table);
    }
    const skipped = new Set([query["excluded-ids"] ?? []].flat().flatMap(ids => ids.split(",")));
    const archived = truth(first(query.archived)), strict = truth(first(query["strict-name-search"]));
    const name = first(query.name), needle = name?.toLowerCase();
    const drops = {
        archived: row => archived !== undefined && row.archived !== archived,
        "strict-name-search": row => strict === true && needle !== undefined && row.name !== name,
        "excluded-ids": row => skipped.has(row.id),
    };
    rows = rows.filter(row => needle === undefined || row.name.toLowerCase().includes(needle));
    const undecided = Object.keys(drops).find(key => ![...filters, ...ignored].includes(key) && rows.some(drops[key]));
    if (undecided) return outside(`No recording shows whether this list uses ${undecided}, and here the parameter decides the answer.`, "query." + undecided);
    const matches = row => !filters.some(key => drops[key](row));
    const key = first(query["sort-column"])?.toUpperCase() === "ID" ? row => row.id : row => String(row.name).toLowerCase();
    const sign = first(query["sort-order"])?.toUpperCase() === "DESCENDING" ? -1 : 1;
    return rows.filter(matches).sort((a, b) => sign * order(key(a), key(b)));
}

/** The state change or the read behind a success of `entityAnswer`. */
export function entityRequest({ verb, params, body, query, page }, resource, ctx) {
    const { state, view, workspace, workspaceId, userId, hooks, nextId, role, scope } = ctx;
    const kind = kinds[resource], { table } = kind;
    const clients = table === "clients";
    const settings = workspace.workspaceSettings;
    const all = readsAll(kind, { role, settings, scope });
    const managed = row => row?.teamManagers?.length ? outside("No recording shows a user group that has team managers.", "seed.groups") : row;
    const shown = row => clients ? clientView(row, all, { role, workspace, settings }) : managed(row);
    const id = params[kind.id];
    if (verb === "list") {
        let rows = view.read(table);
        const project = table === "groups" && find(state.projects, first(query["project-id"]));
        if (project) rows = rows.filter(row => project.memberships?.some(member => member.userId === row.id));
        rows = listed(rows, kind, query);
        if (clients && rows) {
            const seen = rows.map(row => seesClient(row, all, state, userId));
            if (seen.includes(undefined)) return outside(...unseenClient(all, { role, settings }));
            rows = rows.filter((_, at) => seen[at]);
        }
        rows &&= page(rows, false, { page: first(query.page), "page-size": first(query["page-size"]) })?.map(shown);
        return rows?.every(Boolean) ? rows : undefined;
    }
    if (verb === "get") {
        const row = find(view.read(table), id);
        return row ? shown(row) : ctx.notVisible;
    }
    const current = find(state[table], id);
    if (current && !managed(current)) return undefined;
    const relink = (name, holds, change, write = view.writeUnlisted) => {
        for (const row of state[name].filter(holds)) write(name, row.id, { ...row, ...change(row) });
    };
    if (verb === "delete") {
        // A private report that names only this group: Clockify then shows it to every administrator (live-group-shared-report.json rows 31 to 37). The
        // three people whom it names there are the three administrators of that workspace (live-roles.json row 8).
        const onlyFor = row => row.isPublic !== true && !row.visibleToUsers?.length && row.visibleToUserGroups?.length === 1 && row.visibleToUserGroups[0] === id;
        const holder = table === "groups" && ["policies", "holidays", "sharedReports", "tasks"].find(name => state[name].some(row => !(name === "sharedReports" && onlyFor(row)) &&
            [row.userGroupIds, row.userGroups?.ids, row.visibleToUserGroups].some(ids => Array.isArray(ids) && ids.includes(id))));
        // Clockify deletes such a group (capabilities-sweep-kiosk-on-domains-20261214092448714.json row 465, a holiday).
        if (holder) return outside("No recording shows what a record in " + holder + " holds after the group that it names was deleted.", "seed." + holder);
        const orphans = table === "groups" && state.sharedReports.some(onlyFor);
        const administrators = orphans && state.users.filter(user => user.roles?.some(row => row?.role === "WORKSPACE_ADMIN")).map(user => user.id);
        if (orphans && !administrators.length) return outside("A shared report of this group goes to the administrators, and the seeded roster has none.", "seed.users");
        return () => {
            view.write(table, id, null);
            // Clockify takes the deleted record out of the records that name it, and that is no update of them
            // (live-change-links.json rows 34 and 35, a tag and a client). For a group of a project only a held-out recording shows it
            // (live-change-order.json).
            if (clients) {
                // A project of the seed can hold the name of its client too (directory-clients.json row 81).
                relink("projects", row => row.clientId === id, row => ({ clientId: "", ...(row.clientName && { clientName: "" }) }));
                relink("invoices", row => row.clientId === id, () => ({ clientId: null, clientName: null, clientAddress: null }));
            } else if (table === "tags") {
                relink("entries", row => row.tagIds?.includes(id), row => ({ tagIds: row.tagIds.filter(tag => tag !== id) }));
            } else {
                relink("projects", row => row.memberships?.some(member => member.userId === id),
                    row => ({ memberships: row.memberships.filter(member => member.userId !== id) }));
                relink("sharedReports", onlyFor, () => ({ visibleToUsers: administrators, visibleToUserGroups: null }));
                // The deletion of a group counts as an update of every holiday (live-entity-changes.json row 76).
                for (const row of state.holidays) view.write("holidays", row.id, row);
            }
            return current;
        };
    }
    if (verb === "addMembers" || verb === "removeMember") {
        const others = (current.userIds ?? []).filter(member => member !== (params.userId ?? body.userId));
        const record = { ...current, userIds: verb === "removeMember" ? others :
            current.userIds?.includes(body.userId) ? current.userIds : [...others, body.userId] };
        return () => {
            view.write(table, id, record);
            return record;
        };
    }
    const record = { ...current, name: nameOf(table, body.name), workspaceId };
    if (table === "groups") {
        record.userIds ??= [];
        record.teamManagers ??= [];
    } else {
        // An update replaces the record: what the body leaves out goes back to its empty value. A create ignores `archived`.
        record.archived = current ? body.archived === true : false;
    }
    if (clients) {
        const held = find(workspace.currencies ?? [], current?.currencyId);
        if (held && !held.isDefault && !body.currencyId) {
            return outside("No recording shows the currency of a client after an update without currencyId, when it is not the default one.", "body.currencyId");
        }
        const currency = (current && (body.currencyId ?? current.currencyId)) || workspace.currencies?.find(row => row.isDefault)?.id;
        Object.assign(record, { email: body.email ?? null, address: body.address ?? null, note: body.note ?? null,
            ccEmails: current ? body.ccEmails ?? null : null }, currency && { currencyId: currency });
    }
    const [cascade, done] = ["archive-projects", "mark-tasks-as-done"].map(key => clients && truth(query[key]) === true);
    const projects = cascade || done ? state.projects.filter(row => row.clientId === record.id).map(row => row.id) : [];
    // Recorded only for a client that the same update archives (directory-clients.json row 85).
    if (projects.length && !(cascade && record.archived)) {
        return outside("A client's projects are recorded to follow an update only with archive-projects=true and archived true.",
            cascade ? "body.archived" : "query.mark-tasks-as-done");
    }
    return () => {
        record.id ??= nextId();
        view.write(table, record.id, record);
        if (cascade) {
            relink("projects", row => projects.includes(row.id), () => ({ archived: true }), view.write);
            if (done) relink("tasks", row => projects.includes(row.projectId), () => ({ status: "DONE" }), view.write);
        }
        if (table === "tags" && !current) hooks.newTag(record);
        // A create answers with the currency code, as a read does. An update answers without it.
        return current ? record : clients ? clientView(record, true, { role: "owner", workspace }) : record;
    };
}
