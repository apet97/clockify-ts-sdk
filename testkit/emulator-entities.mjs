// Clients, tags and user groups: Clockify's measured answer to each request, and the state change behind it.
// Measured with every role key in the developer workspace (spec/evidence/recordings/directory-clients.json, directory-tags.json,
// directory-user-groups.json, write-errors-*.json). Two workspace settings change these answers: who creates clients or tags,
// and whether only admins open the team page (capabilities-sweep-member-team-off-*.json).
import { inputLimitRefusal } from "@apet97/clockify115-sdk/input-limits";
import { administers, holdsRole } from "./emulator-controls.mjs";
import { find, outside, plain } from "./emulator-values.mjs";

const flag = "java.lang.Boolean";
// `successes` names the row of each operation's first recorded success in `recording`. The request log cites it.
const kinds = {
    clients: { table: "clients", id: "clientId", label: "Client", flags: { archived: flag },
        creation: ["onlyAdminsCreateProject", "whoCanCreateProjectsAndClients"],
        recording: "directory-clients.json", successes: { create: 0, update: 6, list: 7, get: 53, delete: 80 } },
    tags: { table: "tags", id: "tagId", label: "Tag", flags: { archived: flag, "strict-name-search": "boolean" },
        creation: ["onlyAdminsCreateTag", "whoCanCreateTags"],
        recording: "directory-tags.json", successes: { create: 0, update: 7, list: 9, get: 46, delete: 72 } },
    userGroups: { table: "groups", id: "groupId", label: "User group", flags: { includeTeamManagers: "boolean" },
        recording: "directory-user-groups.json", successes: { create: 0, addMembers: 13, list: 26, update: 65, removeMember: 79, delete: 85 } },
};

export const refused = (message, code = 501, status = 400) => ({ status, code, message });
export const denied = refused("Access Denied", 501, 403);
const hidden = refused("You don't have permission to perform this action.", 403, 403);
// The measured refusals of the generated table come from the developer workspace, which did not have this setting.
const teamPageRow = "spec/evidence/cassettes/elevation/capabilities-sweep-member-team-off-20261214043658590.json#rows/1166";
const maxPageSize = 5000, maxInteger = 2 ** 31 - 1;

/** Whether the caller may create this kind of record. Undefined where the recordings with these settings differ. */
function mayCreate({ creation }, { role, settings, scope }) {
    if (administers(role)) return true;
    if (!creation) return false;
    const [setting, policy] = creation;
    if (settings[setting] === false) return true;
    if (settings[setting] !== true) return undefined;
    // A team manager's right is a part of its role that no request shows. A test states it in the scope.
    if (holdsRole(role, "team_manager")) return scope?.teamManagerCreation;
    return role === "member" || settings.entityCreationPermissions?.[policy] === "ADMINS" ? false : undefined;
}

/** A caller who is no administrator sees a public project, and a private one that names it or one of its groups as an active member. */
export function seesProject(project, { groups = [] }, userId) {
    const own = new Set([userId, ...groups.filter(group => group.userIds?.includes(userId)).map(group => group.id)]);
    return project.public === true || Boolean(project.memberships?.some(row => own.has(row.userId) && row.membershipStatus === "ACTIVE"));
}

/** Without the right to create clients, a caller sees only the clients of the projects that it sees (directory-clients.json, directory-client-links.json). */
const seesClient = (client, seed, userId) => seed.projects.some(project => project.clientId === client.id && seesProject(project, seed, userId));

/** A client as the caller reads it: with its currency code, and without the contact data where the caller sees only linked clients. */
function clientView(row, all, role, workspace) {
    const contact = { email: null, address: null, note: null };
    if (!all) row = { ...row, ...contact };
    else if (!administers(role) && Object.keys(contact).some(key => row[key])) {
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

/** The list parameters are checked in this order: first the form of each one, then the page size, then the sort. */
function listRefusal({ table, flags }, query, seed) {
    for (const key of ["page", "page-size"]) {
        const value = first(query[key]);
        if (value !== undefined && (!/^[+-]?\d+$/.test(value) || Math.abs(Number(value)) > maxInteger)) return conversion(key, "java.lang.Integer", value);
    }
    for (const [key, type] of Object.entries(flags)) {
        const value = first(query[key]);
        if (value !== undefined && truth(value) === undefined) return conversion(key, type, value);
    }
    const size = Number(first(query["page-size"]) ?? 1);
    if (size < 1) return refused("Page size must be a positive value");
    if (size > maxPageSize) return refused("Page size cannot be larger than 5,000.");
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
    if (body?.userId == null) return refused("Some users do not belong to workspace with id " + workspaceId);
    if (!/^[0-9a-f]{24}$/i.test(body.userId)) return refused("state should be: hexString has 24 characters");
    return find(seed.users, body.userId) ? undefined : refused("User doesn't belong to Workspace");
}

/**
 * Clockify's answer to one request: a refusal with its status, code and message, or the status of the success. `recorded` is
 * the HTTP status of a recorded decision, or null. Undefined leaves the request to the other rules of the twin.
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
    if (table === "groups" && verb === "list" && role === "member" && settings.adminOnlyPages?.includes("TEAM")) return { ...denied, source: teamPageRow };
    if (verb === "list") return listRefusal(kind, query, seed) ?? success;
    if (verb === "get") {
        if (!record) return absent;
        const all = table !== "clients" || mayCreate(kind, ctx);
        if (all === undefined) return undefined;
        return all || seesClient(record, seed, userId) ? success : hidden;
    }
    if (verb.endsWith("Member") || verb.endsWith("Members")) return memberRefusal(verb, params, body, ctx, record) ?? success;
    if (verb !== "delete") {
        if (!plain(body)) return undefined;
        const limit = inputLimitRefusal(action, body);
        if (limit) return refused(limit.message, limit.code, limit.status);
        if (typeof body.name !== "string" || !body.name.trim()) return refused(`${label} name is required`);
        if (table === "groups" && body.name.trim().length > 100) return refused("User group name cannot be longer than 100");
    }
    const allowed = verb === "create" ? mayCreate(kind, ctx) ?? (recorded === null ? undefined : recorded < 400) : administers(role);
    if (allowed === undefined) return undefined;
    if (!allowed) return denied;
    if (verb !== "create" && !record) return absent;
    if (verb === "delete") return table === "clients" && record.archived !== true ? refused("Cannot delete an active client") : success;
    // A create ignores a currency, and an update must name one of the workspace.
    if (table === "clients" && verb === "update" && body.currencyId != null && !find(workspace.currencies, body.currencyId)) {
        return refused("CURRENCY doesn't belong to Workspace");
    }
    const name = body.name.trim();
    // A group is refused its own name too.
    if (seed[table].some(row => (row !== record || table === "groups") && row.name === name)) return refused(`${label} with name '${name}' already exists`);
    return success;
}

const order = (a, b) => a < b ? -1 : a > b ? 1 : 0;

/** The rows a list request asks for. A name filter finds a part of the name in any letter case; the sort ignores the case too. */
function listed(rows, { table }, query) {
    if (rows.some(row => typeof row.name !== "string" || row.name === "redacted")) {
        if (first(query.name)) return outside("The twin filters on name only when each seeded record holds it as text that is not redacted.", "seed." + table);
    }
    const skipped = new Set([query["excluded-ids"] ?? []].flat().flatMap(ids => ids.split(",")));
    const archived = truth(first(query.archived)), strict = truth(first(query["strict-name-search"]));
    const name = first(query.name), needle = name?.toLowerCase();
    const matches = row => (archived === undefined || row.archived === archived) && !skipped.has(row.id) &&
        (needle === undefined || (strict ? row.name === name : row.name.toLowerCase().includes(needle)));
    const key = first(query["sort-column"])?.toUpperCase() === "ID" ? row => row.id : row => String(row.name).toLowerCase();
    const sign = first(query["sort-order"])?.toUpperCase() === "DESCENDING" ? -1 : 1;
    return rows.filter(matches).sort((a, b) => sign * order(key(a), key(b)));
}

/** The state change or the read behind a success of `entityAnswer`. */
export function entityRequest({ verb, params, body, query, page }, resource, ctx) {
    const { state, view, workspace, workspaceId, userId, hooks, nextId, role, scope } = ctx;
    const kind = kinds[resource], { table } = kind;
    const clients = table === "clients";
    const all = !clients || mayCreate(kind, { role, settings: workspace.workspaceSettings, scope }) !== false;
    const shown = row => clients ? clientView(row, all, role, workspace) : row;
    const id = params[kind.id];
    if (verb === "list") {
        let rows = view.read(table);
        if (!all) rows = rows.filter(row => seesClient(row, state, userId));
        const project = table === "groups" && find(state.projects, first(query["project-id"]));
        if (project) rows = rows.filter(row => project.memberships?.some(member => member.userId === row.id));
        rows = listed(rows, kind, query);
        rows &&= page(rows, false, { page: Math.max(1, Number(first(query.page) ?? 1)), "page-size": first(query["page-size"]) })?.map(shown);
        return rows?.every(Boolean) ? rows : undefined;
    }
    if (verb === "get") {
        const row = find(view.read(table), id);
        return row ? shown(row) : ctx.notVisible;
    }
    const current = find(state[table], id);
    const relink = (name, holds, change) => {
        for (const row of state[name].filter(holds)) view.write(name, row.id, { ...row, ...change(row) });
    };
    if (verb === "delete") {
        if (current.teamManagers?.length) return outside("No recording deletes a group that has team managers.", "seed.groups");
        const holder = table === "groups" && ["policies", "holidays", "sharedReports", "tasks"].find(name => state[name].some(row =>
            [row.userGroupIds, row.userGroups?.ids, row.visibleToUserGroups].some(ids => Array.isArray(ids) && ids.includes(id))));
        if (holder) return outside("No recording deletes a group that a record in " + holder + " names.", "seed." + holder);
        return () => {
            view.write(table, id, null);
            // Clockify takes the deleted record out of the records that name it.
            if (clients) {
                relink("projects", row => row.clientId === id, () => ({ clientId: "" }));
                relink("invoices", row => row.clientId === id, () => ({ clientId: null, clientName: null, clientAddress: null }));
            } else if (table === "tags") {
                relink("entries", row => row.tagIds?.includes(id), row => ({ tagIds: row.tagIds.filter(tag => tag !== id) }));
            } else {
                relink("projects", row => row.memberships?.some(member => member.userId === id),
                    row => ({ memberships: row.memberships.filter(member => member.userId !== id) }));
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
    const record = { ...current, name: body.name.trim(), workspaceId };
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
    return () => {
        record.id ??= nextId();
        view.write(table, record.id, record);
        if (clients && truth(first(query["archive-projects"])) && record.archived) {
            const projects = state.projects.filter(row => row.clientId === record.id).map(row => row.id);
            relink("projects", row => projects.includes(row.id), () => ({ archived: true }));
            if (truth(first(query["mark-tasks-as-done"]))) relink("tasks", row => projects.includes(row.projectId), () => ({ status: "DONE" }));
        }
        if (table === "tags" && !current) hooks.newTag(record);
        // A create answers with the currency code, as a read does. An update answers without it.
        return current ? record : clients ? clientView(record, all, "owner", workspace) : record;
    };
}
