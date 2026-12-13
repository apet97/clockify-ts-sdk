import { isDeepStrictEqual } from "node:util";

import { failRun, runElevation } from "./elevation.mjs";

const names = new Set([
    "id", "role", "roles", "features", "memberships", "projectIds", "userIds", "groupIds", "userGroupIds",
    "workspaceSettings", "workingDays", "entityCreationPermissions", "approvalRoles", "adminOnlyPages",
    "approvalSettings", "projects", "users", "groups", "createdAt", "updatedAt", "targetId", "timestamp",
    "projectId", "userId", "timeZone", "workspaces", "includeAll", "permission", "permissions", "manages",
]);
function describe(a, b, changes, prefix) {
    if (isDeepStrictEqual(a, b)) return;
    if (Array.isArray(a) && Array.isArray(b)) {
        if (isDeepStrictEqual(a.map((x) => JSON.stringify(x)).sort(), b.map((x) => JSON.stringify(x)).sort())) {
            changes.add(prefix + "-order");
        } else if (a.length === b.length) {
            a.forEach((item, i) => describe(item, b[i], changes, prefix));
        } else changes.add(prefix + "-size");
    } else if (a && b && typeof a === "object" && typeof b === "object") {
        for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
            describe(a[key], b[key], changes, prefix + "-" + (names.has(key) ? key : "other"));
        }
    } else changes.add(prefix + "-value");
}

// Identify volatile metadata paths only. Do not store account preferences, assignment details or membership IDs.
await runElevation("sync", "metadata", async ({ clients, workspaceId, workspace, mark, last }) => {
    const ws = clients.owner.workspace(workspaceId);
    const users = () => ws.users.list({ status: "ALL", "include-roles": true, "page-size": 200 });
    mark("metadata-order");
    const roster = await users();
    for (let check = 0; check < 2; check++) {
        const changed = new Set();
        const latest = await ws.workspaces.get();
        describe(workspace.features, latest.features, changed, "features");
        describe(workspace.workspaceSettings, latest.workspaceSettings, changed, "settings");
        for (const user of await users()) {
            describe(roster.find((row) => row.id === user.id)?.roles, user.roles, changed, "roles");
        }
        last().observed = [...changed].sort().join("_") || "equal";
        console.info(last().observed);
    }
}).catch(failRun);
