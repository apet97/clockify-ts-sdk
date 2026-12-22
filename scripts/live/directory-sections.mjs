// The request lists of scripts/live/directory-probe.mjs, one section for each kind of record.
import { malformedIds } from "../model/recorded-path.mjs";

const archive = kind => ({ id, name }) => [["PUT", "/" + kind + "/" + id, { name, archived: true }]];
const restricted = ["team_manager", "project_manager", "member"];

async function clients({ call, make, actor, prefix: p, roles }) {
    const list = (role, name, query) => call(role, name, "GET", "/clients", { query: [["name", p], ...query] });
    const get = (role, name, id) => call(role, name, "GET", "/clients/" + id);
    const project = (name, body) => make("owner", name, "/projects", body, ({ id }) => [["PUT", "/projects/" + id, { archived: true }]]);
    const b = await make("owner", "create.contact", "/clients", { name: p + "bravo", email: "zz-b@example.com", address: "zz-street 2", note: "zz-note b", ccEmails: ["zz-cc@example.com"] }, archive("clients"));
    const a = await make("owner", "create.plain", "/clients", { name: p + "Alpha" }, archive("clients"));
    const c = await make("admin", "create.admin", "/clients", { name: p + "charlie", email: "zz-a@example.com", address: "zz-street 1", note: "zz-note a" }, archive("clients"));
    const d = await make("owner", "create.archived", "/clients", { name: p + "delta", archived: true }, archive("clients"));
    await make("owner", "create.other-case", "/clients", { name: p + "ALPHA" }, archive("clients"));
    await call("owner", "create.duplicate", "POST", "/clients", { body: { name: p + "Alpha" } });
    await call("owner", "archive", "PUT", "/clients/" + d, { body: { name: p + "delta", archived: true } });
    for (const query of [[], [["archived", "true"]], [["archived", "false"]], [["sort-order", "ASCENDING"]], [["sort-order", "DESCENDING"]],
        [["sort-column", "NAME"]], [["sort-column", "EMAIL"]], [["sort-column", "NOTE"]], [["sort-column", "EMAIL"], ["sort-order", "DESCENDING"]],
        [["sort-column", "NOTE"], ["sort-order", "DESCENDING"]], [["sort-column", "zz-unknown"]], [["sort-order", "zz-unknown"]],
        [["page", "0"]], [["page", "0"], ["page-size", "2"]], [["page", "1"], ["page-size", "2"]], [["page", "2"], ["page-size", "2"]], [["page", "3"], ["page-size", "2"]],
        [["page", "9"], ["page-size", "2"]], [["page", "-1"]], [["page", "zz"]], [["page-size", "0"]], [["page-size", "-1"]], [["page-size", "zz"]], [["page-size", "5001"]], [["archived", "zz"]],
        [["address", "zz-street"]], [["address", "zz-street 1"]], [["address", "ZZ-STREET 1"]], [["note", "zz-note"]], [["note", "note a"]], [["note", "NOTE A"]], [["zz-unknown", "1"]]]) {
        await list("owner", "list." + (query.map(pair => pair.join("=")).join("&") || "name"), query);
    }
    for (const name of [p.toUpperCase(), p + "alpha", p + "ALPHA", p.slice(3, -1), p + " "]) {
        await call("owner", "list.name." + name.replace(p, "").replace(p.toUpperCase(), "UPPER"), "GET", "/clients", { query: [["name", name]] });
    }
    for (const role of restricted) {
        await list(role, "restricted.unlinked", []);
        await get(role, "restricted.unlinked", a);
    }
    const open = await project("project.public", { name: p + "p-public", isPublic: true, clientId: a });
    const closed = await project("project.private", { name: p + "p-private", isPublic: false, clientId: b });
    const users = {};
    for (const role of roles) users[role] = await actor(role, open);
    for (const role of restricted) {
        await list(role, "restricted.public-project", []);
        await get(role, "restricted.public-project", a);
        await get(role, "restricted.private-project", b);
    }
    await call("owner", "member.of-private", "PATCH", "/projects/" + closed + "/memberships", { body: { memberships: [{ userId: users.member }, { userId: users.team_manager }] } });
    for (const role of ["team_manager", "member"]) {
        await list(role, "restricted.private-member", []);
        await get(role, "restricted.private-member", b);
        await call(role, "restricted.private-member.projects", "GET", "/projects", { query: [["name", p]] });
    }
    await call("owner", "archive.public-project", "PUT", "/projects/" + open, { body: { name: p + "p-public", archived: true, isPublic: true, clientId: a } });
    for (const role of ["team_manager", "member"]) {
        await list(role, "restricted.archived-project", []);
        await get(role, "restricted.archived-project", a);
    }
    await call("owner", "restore.public-project", "PUT", "/projects/" + open, { body: { name: p + "p-public", archived: false, isPublic: true, clientId: a } });
    await call("owner", "archive.client-in-use", "PUT", "/clients/" + a, { body: { name: p + "Alpha", archived: true } });
    await call("owner", "archive.client-in-use.project", "GET", "/projects/" + open);
    await list("member", "restricted.archived-client", []);
    await list("member", "restricted.archived-client.active", [["archived", "false"]]);
    await get("member", "restricted.archived-client", a);
    await call("member", "delete.in-use.member", "DELETE", "/clients/" + a);
    await call("owner", "delete.in-use", "DELETE", "/clients/" + a);
    await call("owner", "delete.in-use.project", "GET", "/projects/" + open);
    await get("owner", "delete.in-use.read", a);
    await get("member", "delete.in-use.read", a);
    const task = await make("owner", "task", "/projects/" + closed + "/tasks", { name: p + "task" }, ({ id, name }) => [["PUT", "/projects/" + closed + "/tasks/" + id, { name, status: "DONE" }]]);
    await call("owner", "update.archive-projects", "PUT", "/clients/" + b, { query: [["archive-projects", "true"], ["mark-tasks-as-done", "true"]], body: { name: p + "bravo", archived: true } });
    await call("owner", "update.archive-projects.project", "GET", "/projects/" + closed);
    await call("owner", "update.archive-projects.task", "GET", "/projects/" + closed + "/tasks/" + task);
    await call("owner", "update.name-only", "PUT", "/clients/" + b, { body: { name: p + "bravo 2" } });
    await get("owner", "update.name-only.read", b);
    await call("owner", "update.contact", "PUT", "/clients/" + c, { body: { name: p + "charlie", email: "zz-new@example.com", address: null, note: "" } });
    await get("owner", "update.contact.read", c);
    await call("owner", "update.taken", "PUT", "/clients/" + c, { body: { name: p + "delta" } });
    await call("owner", "update.taken-other-case", "PUT", "/clients/" + c, { body: { name: p + "DELTA" } });
    await call("owner", "update.unknown", "PUT", "/clients/ffffffffffffffffffffffff", { body: { name: p + "x" } });
    for (const role of ["owner", "admin", ...restricted]) await get(role, "read.unknown", "ffffffffffffffffffffffff");
    await call("owner", "update.cc-emails", "PUT", "/clients/" + c, { body: { name: p + "echo", email: "zz-new@example.com", ccEmails: ["zz-cc@example.com"], currencyId: "ffffffffffffffffffffffff" } });
    await get("owner", "update.cc-emails.read", c);
    await call("owner", "update.archive-only-projects", "PUT", "/clients/" + c, { query: [["archive-projects", "true"]], body: { name: p + "echo" } });
    for (const name of ["10", "9", "_u", " s", "f", "e", "\u00e9a", "eb", "-h", "(p)"]) await make("owner", "sort.create", "/clients", { name: p + name }, archive("clients"));
    await list("owner", "sort.name", [["page-size", "200"]]);
    await list("owner", "sort.name-descending", [["page-size", "200"], ["sort-order", "DESCENDING"]]);
    await list("owner", "sort.id", [["page-size", "200"], ["sort-column", "ID"]]);
    await list("owner", "sort.id-descending", [["page-size", "200"], ["sort-column", "ID"], ["sort-order", "DESCENDING"]]);
    for (const query of [["page", ""], ["page", "1.5"], ["page", "+1"], ["page", "02"], ["page", "99999999999"], ["page-size", ""], ["page-size", "+3"], ["archived", ""], ["archived", "TRUE"], ["archived", "1"], ["archived", "yes"],
        ["archived", "off"], ["sort-order", ""], ["sort-order", "descending"], ["sort-column", ""], ["sort-column", "name"]]) await list("owner", "list.form." + query.join("="), [query]);
    await list("owner", "list.form.two-faults", [["page-size", "0"], ["sort-order", "zz-unknown"]]);
    await list("owner", "list.form.two-conversions", [["page-size", "zz"], ["page", "zz"], ["sort-order", "zz-unknown"], ["archived", "zz"]]);
    await list("member", "list.form.role", [["page-size", "0"]]);
    for (const name of [p.replace("-", "."), p + "(p", p + "\u00c9A", p + "Ea", "", " "]) await call("owner", "list.name-text", "GET", "/clients", { query: [["name", name], ...(name.trim() ? [] : [["page-size", "200"]])] });
    for (const role of restricted) {
        await call(role, "create.role", "POST", "/clients", { body: { name: p + "role" } });
        await call(role, "create.role-taken", "POST", "/clients", { body: { name: p + "delta" } });
        await call(role, "update.role", "PUT", "/clients/" + c, { body: { name: p + "role" } });
        await call(role, "update.role-no-name", "PUT", "/clients/" + c, { body: {} });
        await call(role, "delete.role-unknown", "DELETE", "/clients/ffffffffffffffffffffffff");
    }
    const billed = await make("owner", "create.billed", "/clients", { name: p + "billed" }, archive("clients"));
    const invoice = await make("owner", "invoice", "/invoices", { number: p + "invoice", clientId: billed, currency: "USD", issuedDate: "2023-10-17T00:00:00Z", dueDate: "2023-10-20T00:00:00Z" });
    await call("owner", "archive.billed", "PUT", "/clients/" + billed, { body: { name: p + "billed", archived: true } });
    await call("owner", "delete.billed", "DELETE", "/clients/" + billed);
    await get("owner", "delete.billed.read", billed);
    await call("owner", "delete.billed.invoice", "GET", "/invoices/" + invoice);
}

async function clientLinks({ call, make, send, actor, prefix: p }) {
    const { currencies } = (await send("owner", "GET", "")).data;
    const other = currencies.find(item => !item.isDefault)?.id;
    const put = (name, body) => call("owner", name, "PUT", "/clients/" + a, { body: { name: p + "Alpha", ...body } });
    const a = await make("owner", "create", "/clients", { name: p + "Alpha", currencyId: other }, archive("clients"));
    await make("owner", "create.taken-name", "/clients", { name: p + "taken" }, archive("clients"));
    await put("update.cc-emails", { email: "zz-a@example.com", ccEmails: ["zz-cc@example.com"] });
    await call("owner", "update.cc-emails.read", "GET", "/clients/" + a);
    await put("update.name-only", {});
    if (other) {
        await put("update.currency", { currencyId: other });
        await call("owner", "update.currency.read", "GET", "/clients/" + a);
        await put("update.currency-omitted", {});
    }
    await call("owner", "update.two-faults", "PUT", "/clients/" + a, { body: { name: p + "taken", currencyId: "ffffffffffffffffffffffff" } });
    await call("owner", "create.currency-unknown", "POST", "/clients", { body: { name: p + "x", currencyId: "ffffffffffffffffffffffff" } }).then(({ data }) => data?.id &&
        call("owner", "archive.currency-unknown", "PUT", "/clients/" + data.id, { body: { name: p + "x", archived: true } }).then(() => call("owner", "delete.currency-unknown", "DELETE", "/clients/" + data.id)));
    const open = await make("owner", "project.public", "/projects", { name: p + "public", isPublic: true }, ({ id }) => [["PUT", "/projects/" + id, { archived: true }]]);
    const closed = await make("owner", "project.private", "/projects", { name: p + "private", isPublic: false, clientId: a }, ({ id }) => [["PUT", "/projects/" + id, { archived: true }]]);
    const group = await make("owner", "group", "/user-groups", { name: p + "group" });
    await call("owner", "project.assign-group", "POST", "/projects/" + closed + "/memberships", { body: { userIds: [], userGroups: { ids: [group], contains: "CONTAINS", status: "ALL" }, remove: false } });
    const seen = async name => {
        await call("member", name + ".client", "GET", "/clients/" + a);
        await call("member", name + ".clients", "GET", "/clients", { query: [["name", p]] });
        await call("member", name + ".projects", "GET", "/projects", { query: [["name", p]] });
    };
    await seen("outside-group");
    const user = await actor("member", open);
    await call("owner", "group.add", "POST", "/user-groups/" + group + "/users", { body: { userId: user } });
    await seen("inside-group");
    await call("owner", "group.remove", "DELETE", "/user-groups/" + group + "/users/" + user);
    await seen("removed-from-group");
}

async function tags({ call, make, actor, prefix: p }) {
    const list = (role, name, query) => call(role, name, "GET", "/tags", { query });
    const get = (role, name, id) => call(role, name, "GET", "/tags/" + id);
    const b = await make("owner", "create", "/tags", { name: p + "bravo" });
    const a = await make("member", "create.member", "/tags", { name: p + "Alpha" });
    const c = await make("team_manager", "create.team-manager", "/tags", { name: p + "charlie" });
    const d = await make("project_manager", "create.project-manager", "/tags", { name: p + "delta", archived: true });
    await make("admin", "create.other-case", "/tags", { name: p + "ALPHA" });
    for (const role of ["owner", "member"]) await call(role, "create.duplicate", "POST", "/tags", { body: { name: p + "Alpha" } });
    await call("owner", "archive", "PUT", "/tags/" + d, { body: { name: p + "delta", archived: true } });
    await call("owner", "create.duplicate-archived", "POST", "/tags", { body: { name: p + "delta" } });
    const named = ["name", p];
    for (const query of [[named], [named, ["archived", "true"]], [named, ["archived", "false"]], [named, ["sort-order", "ASCENDING"]], [named, ["sort-order", "DESCENDING"]],
        [named, ["sort-column", "NAME"]], [named, ["sort-column", "ID"]], [named, ["sort-column", "ID"], ["sort-order", "DESCENDING"]], [named, ["sort-column", "zz-unknown"]], [named, ["sort-order", "zz-unknown"]],
        [named, ["page", "0"]], [named, ["page", "0"], ["page-size", "2"]], [named, ["page", "1"], ["page-size", "2"]], [named, ["page", "2"], ["page-size", "2"]], [named, ["page", "9"], ["page-size", "2"]],
        [named, ["page", "-1"]], [named, ["page", "zz"]], [named, ["page-size", "0"]], [named, ["page-size", "-1"]], [named, ["page-size", "zz"]], [named, ["page-size", "5001"]], [named, ["archived", "zz"]],
        [named, ["excluded-ids", a]], [named, ["excluded-ids", a + "," + b]], [named, ["excluded-ids", a], ["excluded-ids", b]], [named, ["excluded-ids", "zz"]],
        [named, ["strict-name-search", "true"]], [named, ["strict-name-search", "false"]], [named, ["strict-name-search", "zz"]], [named, ["zz-unknown", "1"]],
        [["name", p + "Alpha"], ["strict-name-search", "true"]], [["name", p + "alpha"], ["strict-name-search", "true"]], [["name", p + "alpha"]], [["name", p.toUpperCase()]], [["name", p.slice(3, -1)]],
        [["name", p + "delta"], ["strict-name-search", "true"]]]) {
        await list("owner", "list." + query.map(([key, value]) => key + "=" + value.replaceAll(p, "").replaceAll(p.toUpperCase(), "UPPER").replaceAll(a, "<a>").replaceAll(b, "<b>")).join("&"), query);
    }
    for (const role of restricted) {
        await list(role, "list.role", [named]);
        await get(role, "get.role", b);
        await get(role, "get.archived", d);
        await get(role, "get.unknown", "ffffffffffffffffffffffff");
        await call(role, "update.role", "PUT", "/tags/" + b, { body: { name: p + "bravo x" } });
        await call(role, "update.role-no-name", "PUT", "/tags/" + b, { body: {} });
        await call(role, "delete.role", "DELETE", "/tags/" + b);
        await call(role, "delete.unknown", "DELETE", "/tags/ffffffffffffffffffffffff");
    }
    const project = await make("owner", "project", "/projects", { name: p + "project", isPublic: true }, ({ id }) => [["PUT", "/projects/" + id, { archived: true }]]);
    const entry = await make("owner", "entry", "/time-entries", { start: "2023-10-17T08:00:00Z", end: "2023-10-17T09:00:00Z", projectId: project, description: p + "entry", tagIds: [b, c] });
    const other = await make("member", "entry.member", "/time-entries", { start: "2023-10-17T08:00:00Z", end: "2023-10-17T09:00:00Z", projectId: project, description: p + "entry m", tagIds: [b] });
    await call("owner", "delete.in-use", "DELETE", "/tags/" + b);
    await call("owner", "delete.in-use.entry", "GET", "/time-entries/" + entry);
    await call("owner", "delete.in-use.entry-member", "GET", "/time-entries/" + other);
    await get("owner", "delete.in-use.read", b);
    await get("member", "delete.in-use.read", b);
    await call("owner", "archive.in-use", "PUT", "/tags/" + c, { body: { name: p + "charlie", archived: true } });
    await call("owner", "archive.in-use.entry", "GET", "/time-entries/" + entry);
    await call("owner", "delete.archived-in-use", "DELETE", "/tags/" + c);
    await call("owner", "delete.archived-in-use.entry", "GET", "/time-entries/" + entry);
    await call("owner", "update.taken", "PUT", "/tags/" + a, { body: { name: p + "delta" } });
    await call("owner", "update.taken-other-case", "PUT", "/tags/" + a, { body: { name: p + "DELTA" } });
    await call("owner", "update.name-only", "PUT", "/tags/" + d, { body: { name: p + "delta 2" } });
    await call("owner", "update.archived-null", "PUT", "/tags/" + d, { body: { name: p + "delta 3", archived: null } });
    await call("owner", "create.extra", "POST", "/tags", { body: { name: p + "Alpha 2", "zz-unknown": 1 } }).then(async ({ data }) => { if (data?.id) await call("owner", "cleanup.extra", "DELETE", "/tags/" + data.id); });
    void actor;
}

async function groups({ call, make, actor, prefix: p, roles }) {
    const list = (role, name, query) => call(role, name, "GET", "/user-groups", { query });
    const b = await make("owner", "create", "/user-groups", { name: p + "bravo" });
    const a = await make("admin", "create.admin", "/user-groups", { name: p + "Alpha" });
    const c = await make("owner", "create.extra-fields", "/user-groups", { name: p + "charlie", userIds: ["ffffffffffffffffffffffff"] });
    await make("owner", "create.other-case", "/user-groups", { name: p + "ALPHA" });
    for (const name of [p + "Alpha", "", " ", p + "x".repeat(101 - p.length)]) await call("owner", "create.refused", "POST", "/user-groups", { body: { name } });
    for (const role of restricted) await call(role, "create.role", "POST", "/user-groups", { body: { name: p + "role" } });
    const project = await make("owner", "project", "/projects", { name: p + "project", isPublic: false }, ({ id }) => [["PUT", "/projects/" + id, { archived: true }]]);
    const open = await make("owner", "project.public", "/projects", { name: p + "public", isPublic: true }, ({ id }) => [["PUT", "/projects/" + id, { archived: true }]]);
    const users = {};
    for (const role of roles) users[role] = await actor(role, open);
    const add = (role, name, group, body) => call(role, name, "POST", "/user-groups/" + group + "/users", { body });
    const remove = (role, name, group, user) => call(role, name, "DELETE", "/user-groups/" + group + "/users/" + user);
    const unknown = "ffffffffffffffffffffffff";
    await add("owner", "add", b, { userId: users.member });
    await add("owner", "add.repeat", b, { userId: users.member });
    await add("admin", "add.second", b, { userId: users.team_manager });
    await add("owner", "add.unknown-user", b, { userId: unknown });
    await add("owner", "add.malformed-user", b, { userId: "zz" });
    await add("owner", "add.no-user", b, {});
    await add("owner", "add.unknown-group", unknown, { userId: users.member });
    for (const role of restricted) {
        await add(role, "add.role", b, { userId: users.member });
        await remove(role, "remove.role", b, users.member);
    }
    const named = ["name", p];
    for (const query of [[named], [named, ["includeTeamManagers", "true"]], [named, ["includeTeamManagers", "false"]], [named, ["includeTeamManagers", "zz"]], [named, ["sort-order", "DESCENDING"]], [named, ["sort-order", "zz-unknown"]],
        [named, ["sort-column", "ID"]], [named, ["sort-column", "ID"], ["sort-order", "DESCENDING"]], [named, ["sort-column", "NAME"]], [named, ["sort-column", "zz-unknown"]],
        [named, ["page", "0"]], [named, ["page", "0"], ["page-size", "2"]], [named, ["page", "1"], ["page-size", "2"]], [named, ["page", "2"], ["page-size", "2"]], [named, ["page", "9"], ["page-size", "2"]], [named, ["page", "-1"]], [named, ["page", "zz"]],
        [named, ["page-size", "0"]], [named, ["page-size", "-1"]], [named, ["page-size", "zz"]], [named, ["page-size", "5001"]], [named, ["zz-unknown", "1"]],
        [["name", p + "alpha"]], [["name", p.toUpperCase()]], [["name", p.slice(3, -1)]], [["name", p.replace("-", ".")]], [["name", p + "bravo"]], [["project-id", project]], [named, ["project-id", project]], [named, ["project-id", unknown]], [named, ["project-id", "zz"]]]) {
        await list("owner", "list." + query.map(([key, value]) => key + "=" + value.replaceAll(p, "").replaceAll(p.toUpperCase(), "UPPER").replaceAll(project, "<project>")).join("&"), query);
    }
    for (const role of restricted) await list(role, "list.role", [named]);
    await call("owner", "project.assign-group", "POST", "/projects/" + project + "/memberships", { body: { userIds: [], userGroups: { ids: [b], contains: "CONTAINS", status: "ALL" }, remove: false } });
    await call("owner", "project.assigned", "GET", "/projects/" + project);
    await list("owner", "list.assigned-project", [["project-id", project]]);
    await list("owner", "list.assigned-project-named", [named, ["project-id", project]]);
    await list("owner", "list.assigned-project-other-name", [["name", p + "alpha"], ["project-id", project]]);
    await call("owner", "rename", "PUT", "/user-groups/" + b, { body: { name: p + "bravo 2" } });
    await call("owner", "rename.same", "PUT", "/user-groups/" + b, { body: { name: p + "bravo 2" } });
    await call("owner", "rename.taken", "PUT", "/user-groups/" + b, { body: { name: p + "Alpha" } });
    await call("owner", "rename.taken-other-case", "PUT", "/user-groups/" + b, { body: { name: p + "CHARLIE" } });
    await call("owner", "rename.empty", "PUT", "/user-groups/" + b, { body: { name: "" } });
    await call("owner", "rename.none", "PUT", "/user-groups/" + b, { body: {} });
    await call("owner", "rename.long", "PUT", "/user-groups/" + b, { body: { name: p + "x".repeat(101 - p.length) } });
    await call("owner", "rename.unknown", "PUT", "/user-groups/" + unknown, { body: { name: p + "u" } });
    for (const role of restricted) {
        await call(role, "rename.role", "PUT", "/user-groups/" + b, { body: { name: p + "role" } });
        await call(role, "delete.role", "DELETE", "/user-groups/" + b);
    }
    await remove("owner", "remove", b, users.team_manager);
    await remove("owner", "remove.repeat", b, users.team_manager);
    await remove("owner", "remove.unknown-user", b, unknown);
    await remove("owner", "remove.malformed-user", b, malformedIds[0]);
    await remove("owner", "remove.unknown-group", unknown, users.member);
    await list("owner", "list.after-remove", [named]);
    await call("owner", "delete.with-member", "DELETE", "/user-groups/" + b);
    await call("owner", "delete.project", "GET", "/projects/" + project);
    await call("owner", "delete.repeat", "DELETE", "/user-groups/" + b);
    await call("owner", "delete.empty", "DELETE", "/user-groups/" + c);
    await list("owner", "list.after-delete", [named]);
    void a;
}

async function fields({ call, make, prefix: p }) {
    const at = "/custom-fields", unknown = "ffffffffffffffffffffffff";
    const create = (name, body, role = "owner") => make(role, "create." + name, at, { name: p + name, ...body });
    const listed = (name, query, role = "owner") => call(role, "list." + name, "GET", at, { query: [["name", p], ...query] });
    const minimal = await create("minimal", { type: "TXT" });
    const plain = await create("Text", { type: "TXT", entityType: "TIMEENTRY", status: "VISIBLE", description: "zz-description", placeholder: "zz-placeholder", workspaceDefaultValue: "zz-default" });
    const invisible = await create("invisible", { type: "TXT", entityType: "TIMEENTRY", status: "INVISIBLE" }, "admin");
    const inactive = await create("inactive", { type: "TXT", entityType: "TIMEENTRY", status: "INACTIVE" });
    const number = await create("number", { type: "NUMBER", entityType: "TIMEENTRY", status: "INVISIBLE", workspaceDefaultValue: 5 });
    const single = await create("single", { type: "DROPDOWN_SINGLE", entityType: "TIMEENTRY", status: "INVISIBLE", allowedValues: ["zz-1", "zz-2", "zz-3"], workspaceDefaultValue: "zz-1" });
    const multiple = await create("multiple", { type: "DROPDOWN_MULTIPLE", entityType: "TIMEENTRY", status: "INVISIBLE", allowedValues: ["zz-1", "zz-2"], workspaceDefaultValue: ["zz-1"] });
    const checkbox = await create("checkbox", { type: "CHECKBOX", entityType: "TIMEENTRY", status: "INVISIBLE", workspaceDefaultValue: true });
    const link = await create("link", { type: "LINK", entityType: "TIMEENTRY", status: "INVISIBLE" });
    const user = await create("user", { type: "TXT", entityType: "USER", status: "VISIBLE", onlyAdminCanEdit: true });
    await create("user-number", { type: "NUMBER", entityType: "USER", status: "INVISIBLE" });
    await create("required", { type: "TXT", entityType: "TIMEENTRY", status: "INVISIBLE", required: true });
    await create("checkbox-plain", { type: "CHECKBOX", entityType: "TIMEENTRY", status: "INVISIBLE" });
    await create("TEXT", { type: "TXT", status: "INACTIVE" });
    for (const [name, body] of [["taken", { name: p + "Text", type: "TXT" }], ["short", { name: "z", type: "TXT" }], ["no-name", { type: "TXT" }], ["no-type", { name: p + "r1" }], ["type", { name: p + "r2", type: "zz-unknown" }],
        ["type-case", { name: p + "r3", type: "txt" }], ["status", { name: p + "r4", type: "TXT", status: "zz-unknown" }], ["entity-type", { name: p + "r5", type: "TXT", entityType: "zz-unknown" }],
        ["number-default", { name: p + "r6", type: "NUMBER", status: "INVISIBLE", workspaceDefaultValue: "zz-text" }], ["dropdown-default", { name: p + "r7", type: "DROPDOWN_SINGLE", status: "INVISIBLE", allowedValues: ["zz-1"], workspaceDefaultValue: "zz-9" }],
        ["dropdown-empty", { name: p + "r8", type: "DROPDOWN_SINGLE", status: "INVISIBLE" }], ["dropdown-repeat", { name: p + "r9", type: "DROPDOWN_SINGLE", status: "INVISIBLE", allowedValues: ["zz-1", "zz-1"] }],
        ["checkbox-default", { name: p + "r10", type: "CHECKBOX", status: "INVISIBLE", workspaceDefaultValue: "zz-text" }], ["text-default", { name: p + "r11", type: "TXT", status: "INVISIBLE", workspaceDefaultValue: 5 }],
        ["text-allowed", { name: p + "r12", type: "TXT", status: "INVISIBLE", allowedValues: ["zz-1"] }], ["link-default", { name: p + "r13", type: "LINK", status: "INVISIBLE", workspaceDefaultValue: "zz-not-a-link" }]]) {
        await make("owner", "create-other." + name, at, body);
    }
    for (const role of restricted) await call(role, "create.role", "POST", at, { body: { name: p + "role", type: "TXT" } });
    for (const query of [[], [["status", "VISIBLE"]], [["status", "INVISIBLE"]], [["status", "INACTIVE"]], [["status", "zz-unknown"]], [["entity-type", "TIMEENTRY"]], [["entity-type", "USER"]], [["entity-type", "USER"], ["entity-type", "TIMEENTRY"]],
        [["entity-type", "TIMEENTRY"], ["status", "VISIBLE"]], [["entity-type", "zz-unknown"]], [["page", "0"], ["page-size", "2"]], [["page", "1"], ["page-size", "2"]], [["page", "2"], ["page-size", "2"]], [["page", "99"], ["page-size", "2"]], [["page", "-1"], ["page-size", "2"]],
        [["page", "zz"]], [["page-size", "0"]], [["page-size", "-1"]], [["page-size", "200"]], [["page-size", "201"]], [["page-size", "5001"]], [["page-size", "zz"]], [["zz-unknown", "1"]]]) {
        await listed(query.map(pair => pair.join("=")).join("&") || "name", query);
    }
    await call("owner", "list.name.case", "GET", at, { query: [["name", p + "text"]] });
    await call("owner", "list.name.dot", "GET", at, { query: [["name", p.replace("-", ".")]] });
    for (const role of ["admin", ...restricted]) await listed("role", [], role);

    const project = await make("owner", "project", "/projects", { name: p + "project", isPublic: true }, ({ id }) => [["PUT", "/projects/" + id, { archived: true }]]);
    const hidden = await make("owner", "project.private", "/projects", { name: p + "private", isPublic: false }, ({ id }) => [["PUT", "/projects/" + id, { archived: true }]]);
    const own = "/projects/" + project + at;
    const onProject = (name, query = [], role = "owner", tail = own) => call(role, "project.list." + name, "GET", tail, { query: [["page-size", "200"], ...query] });
    const set = (name, field, body, role = "owner", tail = own) => call(role, "project.set." + name, "PATCH", tail + "/" + field, { body });
    const unset = (name, field, role = "owner", tail = own) => call(role, "project.remove." + name, "DELETE", tail + "/" + field);
    await onProject("before");
    for (const role of ["admin", ...restricted]) await onProject("role", [], role);
    await onProject("private-role", [], "member", "/projects/" + hidden + at);
    await onProject("unknown-project", [], "owner", "/projects/" + unknown + at);
    await onProject("status-visible", [["status", "VISIBLE"]]);
    await onProject("status-invisible", [["status", "INVISIBLE"]]);
    await onProject("status-inactive", [["status", "INACTIVE"]]);
    await onProject("entity-user", [["entity-type", "USER"]]);
    await set("default", plain, { status: "VISIBLE", defaultValue: "zz-project" });
    await set("status-only", invisible, { status: "VISIBLE" });
    await set("default-only", number, { defaultValue: 7 });
    await set("inactive", inactive, { status: "INACTIVE" });
    await set("inactive-field", inactive, { status: "VISIBLE", defaultValue: "zz-project" });
    await set("empty", link, {});
    await set("null", single, { status: "INVISIBLE", defaultValue: null });
    await set("not-allowed", single, { status: "INVISIBLE", defaultValue: "zz-9" });
    await set("allowed", single, { status: "INVISIBLE", defaultValue: "zz-2" });
    await set("list", multiple, { status: "INVISIBLE", defaultValue: ["zz-2"] });
    await set("list-text", multiple, { status: "INVISIBLE", defaultValue: "zz-2" });
    await set("checkbox", checkbox, { status: "INVISIBLE", defaultValue: false });
    await set("checkbox-text", checkbox, { status: "INVISIBLE", defaultValue: "zz-text" });
    await set("number-text", number, { status: "INVISIBLE", defaultValue: "zz-text" });
    await set("text-number", plain, { status: "VISIBLE", defaultValue: 5 });
    await set("status-unknown", plain, { status: "zz-unknown" });
    await set("user-field", user, { status: "VISIBLE", defaultValue: "zz-project" });
    await set("unknown-field", unknown, { status: "VISIBLE" });
    await set("unknown-project", plain, { status: "VISIBLE" }, "owner", "/projects/" + unknown + at);
    await set("second-project", plain, { status: "INVISIBLE", defaultValue: "zz-second" }, "owner", "/projects/" + hidden + at);
    for (const role of restricted) {
        await set("role", plain, { status: "VISIBLE" }, role);
        await unset("role", plain, role);
    }
    await onProject("after");
    await onProject("after-status-visible", [["status", "VISIBLE"]]);
    await onProject("after-status-invisible", [["status", "INVISIBLE"]]);
    await listed("after-projects", [["page-size", "200"]]);
    await unset("visible", plain);
    await unset("default", number);
    await unset("repeat", number);
    await unset("never-set", minimal);
    await unset("user-field", user);
    await unset("unknown-field", unknown);
    await unset("inactive-field", inactive);
    await onProject("after-remove");

    const update = (name, field, body, role = "owner") => call(role, "update." + name, "PUT", at + "/" + field, { body });
    await update("name-only", plain, { name: p + "Text 2" });
    await update("name-type", number, { name: p + "number", type: "NUMBER" });
    await update("status", minimal, { name: p + "minimal", type: "TXT", status: "INVISIBLE", required: true });
    await update("full", single, { name: p + "single", type: "DROPDOWN_SINGLE", allowedValues: ["zz-2", "zz-3"], status: "INVISIBLE", workspaceDefaultValue: "zz-3", description: "zz-d", placeholder: "zz-p", onlyAdminCanEdit: true });
    await update("allowed-omitted", single, { name: p + "single", type: "DROPDOWN_SINGLE" });
    await update("dropdown-default", multiple, { name: p + "multiple", type: "DROPDOWN_MULTIPLE", allowedValues: ["zz-1"], workspaceDefaultValue: ["zz-9"] });
    await update("type", link, { name: p + "link", type: "TXT" });
    await update("entity-type", link, { name: p + "link", type: "LINK", entityType: "USER" });
    await update("taken", link, { name: p + "user", type: "LINK" });
    await update("same", link, { name: p + "link", type: "LINK" });
    await update("status-unknown", link, { name: p + "link", type: "LINK", status: "zz-unknown" });
    await update("no-name", link, { type: "LINK" });
    await update("unknown", unknown, { name: p + "u", type: "TXT" });
    for (const role of restricted) {
        await update("role", link, { name: p + "role", type: "LINK" }, role);
        await call(role, "delete.role", "DELETE", at + "/" + link);
    }
    await listed("after-updates", [["page-size", "200"]]);
    await call("owner", "delete.visible", "DELETE", at + "/" + plain);
    await call("owner", "delete.repeat", "DELETE", at + "/" + plain);
    await onProject("after-delete");
}

async function fieldUse({ call, make, prefix: p }) {
    const at = "/custom-fields";
    const create = (name, body) => make("owner", "create." + name, at, { name: p + name, ...body });
    const update = (name, field, body) => call("owner", "update." + name, "PUT", at + "/" + field, { body });
    const project = await make("owner", "project", "/projects", { name: p + "project", isPublic: true }, ({ id }) => [["PUT", "/projects/" + id, { archived: true }]]);
    const text = await create("text", { type: "TXT", status: "VISIBLE" });
    const box = await create("box", { type: "CHECKBOX", status: "VISIBLE" });
    const single = await create("single", { type: "DROPDOWN_SINGLE", status: "INVISIBLE", allowedValues: ["zz-1", "zz-2"] });
    const multiple = await create("multiple", { type: "DROPDOWN_MULTIPLE", status: "INVISIBLE", allowedValues: ["zz-1", "zz-2"], workspaceDefaultValue: ["zz-1", "zz-2"] });
    const user = await create("user", { type: "TXT", entityType: "USER", status: "VISIBLE" });
    await create("user-hidden", { type: "TXT", entityType: "USER", status: "INVISIBLE" });
    for (const role of ["team_manager", "project_manager", "member"]) for (const query of [["entity-type", "USER"], ["status", "INVISIBLE"], ["status", "VISIBLE"], ["status", "zz-unknown"]]) {
        await call(role, "list.role." + query.join("="), "GET", at, { query: [["name", p], query] });
    }
    await call("owner", "list.name-empty", "GET", at, { query: [["name", ""]] });
    await call("owner", "list.status-form", "GET", at, { query: [["name", p], ["status", "visible"]] });
    await call("owner", "list.status-empty", "GET", at, { query: [["name", p], ["status", ""]] });
    await call("owner", "list.status-two", "GET", at, { query: [["name", p], ["status", "VISIBLE"], ["status", "INVISIBLE"]] });
    await update("required", text, { name: p + "text", type: "TXT", status: "VISIBLE", required: true });
    await update("required-omitted", text, { name: p + "text", type: "TXT", status: "VISIBLE" });
    await update("box", box, { name: p + "box", type: "CHECKBOX", status: "VISIBLE" });
    await update("box-required", box, { name: p + "box", type: "CHECKBOX", status: "VISIBLE", required: true });
    await update("box-default", box, { name: p + "box", type: "CHECKBOX", status: "VISIBLE", workspaceDefaultValue: true });
    await update("default-type", text, { name: p + "text", type: "TXT", status: "VISIBLE", workspaceDefaultValue: 5 });
    await update("default-other", single, { name: p + "single", type: "DROPDOWN_SINGLE", status: "INVISIBLE", allowedValues: ["zz-1", "zz-2"], workspaceDefaultValue: "zz-9" });
    await update("default-partly", multiple, { name: p + "multiple", type: "DROPDOWN_MULTIPLE", status: "INVISIBLE", allowedValues: ["zz-1", "zz-3"], workspaceDefaultValue: ["zz-1", "zz-9"] });
    await update("allowed-repeat", single, { name: p + "single", type: "DROPDOWN_SINGLE", status: "INVISIBLE", allowedValues: ["zz-1", "zz-1"] });
    await update("allowed-empty", single, { name: p + "single", type: "DROPDOWN_SINGLE", status: "INVISIBLE", allowedValues: [] });
    await call("owner", "project.set.partly", "PATCH", "/projects/" + project + at + "/" + multiple, { body: { status: "INVISIBLE", defaultValue: ["zz-1", "zz-9"] } });
    await call("owner", "project.set", "PATCH", "/projects/" + project + at + "/" + text, { body: { status: "VISIBLE", defaultValue: "zz-project" } });
    await call("owner", "project.set.status-again", "PATCH", "/projects/" + project + at + "/" + text, { body: { status: "INVISIBLE" } });
    await update("status-inactive", text, { name: p + "text", type: "TXT", status: "INACTIVE" });
    await call("owner", "project.list.status-inactive", "GET", "/projects/" + project + at, { query: [["status", "INACTIVE"]] });
    await update("status-visible", text, { name: p + "text", type: "TXT", status: "VISIBLE" });
    const entry = await make("owner", "entry", "/time-entries", { start: "2023-10-17T08:00:00Z", end: "2023-10-17T09:00:00Z", projectId: project, description: p + "entry",
        customFields: [{ customFieldId: text, sourceType: "TIMEENTRY", value: "zz-value" }] });
    await call("owner", "entry.read", "GET", "/time-entries/" + entry);
    await call("owner", "delete.in-use", "DELETE", at + "/" + text);
    await call("owner", "delete.in-use.entry", "GET", "/time-entries/" + entry);
    await call("owner", "delete.user-field", "DELETE", at + "/" + user);
}

/** A required field: which updates set it, and what a project does with a field that is required or inactive there. */
async function fieldRequired({ call, make, prefix: p }) {
    const at = "/custom-fields";
    const create = (name, body) => make("owner", "create." + name, at, { name: p + name, status: "VISIBLE", ...body });
    const update = (name, [field, kind], body) => call("owner", "update." + name, "PUT", at + "/" + field, { body: { name: p + kind, status: "VISIBLE", ...body } });
    const project = await make("owner", "project", "/projects", { name: p + "project", isPublic: true }, ({ id }) => [["PUT", "/projects/" + id, { archived: true }]]);
    const onProject = (name, method, [field], body) => call("owner", "project." + name, method, "/projects/" + project + at + "/" + field, { body });
    const text = [await create("text", { type: "TXT" }), "text"], box = [await create("box", { type: "CHECKBOX" }), "box"];
    const hidden = [await create("hidden", { type: "TXT", status: "INVISIBLE" }), "hidden"];
    const user = [await create("user", { type: "TXT", entityType: "USER" }), "user"];
    const required = { type: "TXT", required: true };
    await update("required-description", text, { ...required, description: "zz-description" });
    await update("required-description-false", text, { ...required, description: "zz-description", onlyAdminCanEdit: false });
    await update("required-omitted", text, { type: "TXT", onlyAdminCanEdit: false });
    await update("required-admin", text, { ...required, onlyAdminCanEdit: true });
    await update("required-false", text, { ...required, onlyAdminCanEdit: false });
    await update("required-default", text, { ...required, onlyAdminCanEdit: false, workspaceDefaultValue: "zz-default" });
    await update("required-invisible", text, { ...required, onlyAdminCanEdit: false, status: "INVISIBLE" });
    await update("required-again", text, { ...required, onlyAdminCanEdit: false });
    await update("required-box", box, { type: "CHECKBOX", required: true, onlyAdminCanEdit: false });
    await update("required-user", user, { ...required, onlyAdminCanEdit: false });
    await onProject("set.required", "PATCH", text, { status: "VISIBLE", defaultValue: "zz-project" });
    await onProject("set.required-invisible", "PATCH", text, { status: "INVISIBLE" });
    await onProject("set.required-inactive", "PATCH", text, { status: "INACTIVE" });
    await onProject("remove.required", "DELETE", text);
    await onProject("set.box-inactive", "PATCH", box, { status: "INACTIVE" });
    await onProject("set.hidden-inactive", "PATCH", hidden, { status: "INACTIVE" });
    await call("owner", "project.list.inactive", "GET", "/projects/" + project + at, { query: [["status", "INACTIVE"]] });
    await call("owner", "project.list", "GET", "/projects/" + project + at);
    await onProject("set.hidden-inactive-default", "PATCH", hidden, { status: "INACTIVE", defaultValue: "zz-project" });
    await onProject("set.hidden-invisible", "PATCH", hidden, { status: "INVISIBLE" });
    await update("hidden-visible", hidden, { type: "TXT" });
    await call("owner", "list", "GET", at, { query: [["name", p]] });
    await update("dropdown-type", box, { type: "CHECKBOX", workspaceDefaultValue: "zz-text" });
    const [id] = malformedIds;
    await call("owner", "update.malformed", "PUT", at + "/" + id, { body: { name: p + "u", type: "TXT" } });
    await call("owner", "delete.malformed", "DELETE", at + "/" + id);
    await onProject("set.malformed", "PATCH", [id], { status: "VISIBLE" });
    await onProject("remove.malformed", "DELETE", [id]);
    await call("owner", "project.list.malformed", "GET", "/projects/" + id + at);
    await call("owner", "project.list.name", "GET", "/projects/" + project + at, { query: [["name", p + "te"]] });
    await update("required-default-open", text, { ...required, workspaceDefaultValue: "zz-default" });
    await update("required-default-admin", text, { ...required, workspaceDefaultValue: "zz-default", onlyAdminCanEdit: true });
    await onProject("set.required-invisible-workspace-default", "PATCH", text, { status: "INVISIBLE" });
    await onProject("set.required-invisible-default", "PATCH", text, { status: "INVISIBLE", defaultValue: "zz-project" });
    await call("member", "project.list.role-unknown", "GET", "/projects/000000000000000000000001" + at);
    await call("member", "project.list.role-status", "GET", "/projects/" + project + at, { query: [["status", "zz-unknown"]] });
}

/** The limit of visible fields: which fields count, and which requests it refuses. */
async function fieldLimit({ call, make, prefix: p }) {
    const at = "/custom-fields", visible = { type: "TXT", status: "VISIBLE" };
    const create = (name, body) => make("owner", "create." + name, at, { name: p + name, ...body });
    const count = async name => {
        for (const type of ["TIMEENTRY", "USER"]) await call("owner", name + "." + type, "GET", at, { query: [["entity-type", type], ["status", "VISIBLE"]] });
    };
    const project = await make("owner", "project", "/projects", { name: p + "project", isPublic: true }, ({ id }) => [["PUT", "/projects/" + id, { archived: true }]]);
    const hidden = await create("hidden", { type: "TXT", status: "INVISIBLE" });
    const link = await create("link", { type: "LINK", status: "INVISIBLE" });
    const single = await create("single", { type: "DROPDOWN_SINGLE", status: "INVISIBLE", allowedValues: ["zz-1"] });
    const onProject = (name, field, body) => call("owner", "project." + name, "PATCH", "/projects/" + project + at + "/" + field, { body });
    await onProject("set.link-number", link, { defaultValue: 5 });
    await onProject("set.single-number", single, { defaultValue: 5 });
    await onProject("set.single-list", single, { defaultValue: ["zz-1"] });
    await count("before");
    const made = [];
    for (let i = 0; i < 6 && !made.includes(undefined); i++) made.push(await create("visible-" + i, visible));
    await count("full");
    await create("user", { ...visible, entityType: "USER" });
    await create("invisible", { type: "TXT", status: "INVISIBLE" });
    await call("owner", "create.taken", "POST", at, { body: { name: p + "hidden", ...visible } });
    await call("member", "create.role", "POST", at, { body: { name: p + "role", ...visible } });
    await call("owner", "update.hidden-visible", "PUT", at + "/" + hidden, { body: { name: p + "hidden", ...visible } });
    await call("owner", "update.visible", "PUT", at + "/" + made[0], { body: { name: p + "visible-0b", ...visible } });
    await onProject("set.hidden-visible", hidden, { status: "VISIBLE" });
    await call("owner", "project.list", "GET", "/projects/" + project + at);
}

export const sections = {
    clients: { description: "Clients in the developer workspace, where only admins create projects and clients: the list parameters, what each role sees, a client that projects use, and the updates.", run: clients },
    "client-links": { description: "Clients in the developer workspace: additional emails, the currency, and what a member of a user group on a private project sees.", run: clientLinks },
    tags: { description: "Tags in the developer workspace: creates by each role, the list parameters, the refusals of each role, and a tag that time entries use.", run: tags },
    groups: { description: "User groups in the developer workspace: creates, renames, members, the list parameters, a group on a project, and the refusals of each role.", run: groups },
    fields: { description: "Custom fields in the developer workspace: each type and status, the list parameters, the settings of a project, the updates, and the refusals of each role.", run: fields },
    "field-use": { description: "Custom fields in the developer workspace: the lists of each role, the defaults that an update keeps or drops, and a field that a time entry uses.", run: fieldUse },
    "field-required": { description: "Custom fields in the developer workspace: the updates that make a field required, and the statuses that a project gives to a field.", run: fieldRequired },
    "field-limit": { description: "Custom fields in the developer workspace: the limit of visible fields, the fields that count and the requests that it refuses.", run: fieldLimit },
};
