const id = (value) => typeof value === "string" && /^0{18}\d{6}$/.test(value);
export const baseRoles = Object.freeze(["owner", "team_manager", "project_manager", "member"]);

export function roleContext(role) {
    return role.includes("+") ? { roles: role.split("+") } : { role };
}

export const managerWrites = [
    "timeEntries.createForUser", "timeEntries.update", "timeEntries.updateForUser",
    "timeEntries.startTimer", "timeEntries.duplicate", "timeEntries.markInvoiced",
    "timeEntries.deleteMany", "timeEntries.delete", "expenses.create", "expenses.update", "expenses.delete",
];

function additionalTarget(rows, index, identities, target) {
    const rosters = rows.filter((r) => r.case === "managed-roster");
    if (rosters.length !== 2 || rows.indexOf(rosters[0]) >= index || rows.indexOf(rosters[1]) <= index) return false;
    if (!rosters.every((r) => {
        if (r.role !== "owner" || r.operationId !== "findWorkspaceUsers" || r.status !== 200 ||
            r.settings !== rows[index].settings || r.lastPage !== true || !Array.isArray(r.response)) return false;
        const users = r.response;
        const member = users.find((u) => u?.id === target);
        return member?.status === "ACTIVE" && Array.isArray(member.roles) && !member.roles.length &&
            users.every((u) => id(u?.id)) && new Set(users.map((u) => u.id)).size === users.length &&
            identities.every((actor) => users.some((u) => u.id === actor.response.userId));
    })) return false;
    const [before, after] = rosters.map((r) => r.response.map((u) => u.id).sort());
    return before.length === after.length && before.every((user, i) => user === after[i]);
}

export function managedTarget(run, index, action) {
    const { rows } = run;
    const row = rows[index];
    const { managedUser, subject } = row.entity;
    const seat = row.role;
    if (typeof managedUser !== "boolean" || !["team_manager", "team_manager+project_manager", "project_manager+team_manager"].includes(seat) ||
        subject !== "other") return false;
    const seated = baseRoles.map((name) => name === "team_manager" ? seat : name);
    const prior = rows.slice(0, index);
    const identities = prior.filter((r) => r.case === "identity-entry" && r.status === 201 &&
        r.operationId === "postWorkspacesWorkspaceIdTimeEntries" && r.settings === row.settings);
    const workspace = identities[0]?.response?.workspaceId;
    if (!id(workspace) || identities.length !== baseRoles.length ||
        !seated.every((name) => identities.some((r) => r.role === name)) ||
        !identities.every((r) => r.response?.workspaceId === workspace && id(r.response.userId)) ||
        new Set(identities.map((r) => r.response.userId)).size !== baseRoles.length) return false;
    const manager = identities.find((r) => r.role === seat).response.userId;
    const root = "/workspaces/" + workspace;
    let target;
    if (action === "timeEntries.createForUser") {
        target = row.request.path.split("/")[4];
        if (row.request.path !== root + "/user/" + target + "/time-entries") return false;
    } else if (action === "expenses.create") {
        target = row.request.body?.userId;
        if (row.request.path !== root + "/expenses") return false;
    } else if (["timeEntries.update", "timeEntries.delete", "expenses.update", "expenses.delete"].includes(action)) {
        const expense = action.startsWith("expenses.");
        const path = root + (expense ? "/expenses" : "/time-entries");
        const source = prior.findLast((r) => r.case === "managed-seed" && r.settings === row.settings &&
            r.method === "POST" && r.status === 201 && id(r.response?.id) &&
            r.response.workspaceId === workspace && row.request.path === path + "/" + r.response.id);
        target = source?.response.userId;
        if (source && source.request.path !== path && (expense || source.role !== "owner" ||
            source.request.path !== root + "/user/" + target + "/time-entries")) return false;
        if (expense && row.method === "PUT" && target !== row.request.body?.userId) return false;
    }
    if (!id(target) || target === manager) return false;
    const outside = !identities.some((r) => r.response.userId === target);
    if (outside && (managedUser || !additionalTarget(rows, index, identities, target))) return false;
    const checks = rows.filter((r) => r.case === "managed-relationship" &&
        r.request.path === root + "/users/" + target + "/managers");
    return checks.length === 2 && prior.includes(checks[0]) && !prior.includes(checks[1]) &&
        checks.every((r) => r.operationId === "findUserTeamManagers" && r.role === "owner" &&
            r.status === 200 && r.lastPage === true && r.settings === row.settings && Array.isArray(r.response) &&
            (!outside || r.response.length === 0) && r.response.every((m) => id(m?.id)) &&
            r.response.some((m) => m.id === manager) === managedUser);
}
