// The callers of scripts/live/directory-probe.mjs: the key that each one sends, and the role that its person holds in the
// developer workspace. No one is a project manager there: the key of that name belongs to a second person without a role.
import { verifyActorRole } from "./elevation.mjs";

export const callers = {
    owner: { key: "owner", role: "owner" }, admin: { key: "admin", role: "admin" }, team_manager: { key: "team_manager", role: "team_manager" },
    second_member: { key: "project_manager", role: "member" }, member: { key: "member", role: "member" },
};

/** The labels of a row: the role of the caller, and the caller where another one holds the same role. */
export const labelOf = caller => ({ role: callers[caller].role, ...(callers[caller].role !== caller && { caller }) });

/** Throws when the user list of the workspace, read with its roles, shows another role for a caller. `ids` maps callers to user IDs. */
export function checkCallers(users, ids) {
    for (const [caller, id] of Object.entries(ids)) {
        try {
            verifyActorRole(users, id, callers[caller].role);
        } catch {
            throw new Error("The workspace does not show the role " + callers[caller].role + " for the caller " + caller + ".");
        }
    }
}
