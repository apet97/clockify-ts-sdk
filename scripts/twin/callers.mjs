// The four people who send every session of the developer workspace, as the people of a twin.
import { roleBindings } from "../../testkit/emulator-environment.mjs";

/**
 * The ID of each caller in the twin. Clockify orders the people of a policy and of a holiday by the place of each ID in a Java HashSet, so
 * Java 21 chose IDs with the places of the real ones (live-rare-days.json, context.idBuckets). They also stand as the real ones do
 * (live-people-filters.json row 65).
 */
export const callerIds = { owner: "6a0000000000000000000001", team_manager: "6a0000000000000000000009", admin: "6a000000000000000000000e", member: "6a0000000000000000000070" };

/** A twin with these four people and nobody else. `create` makes it from the options. The twin has an owner and one member, and the others are copies of that member. */
export function twinOfCallers(create, options) {
    const twin = create({ ...options, userId: callerIds.owner }), { state, workspace } = twin, [owner, member] = state.users;
    const others = Object.entries(callerIds).filter(([role]) => role !== "owner").map(([role, id]) => ({ ...JSON.parse(JSON.stringify(member).replaceAll(member.id, id)),
        name: role, email: role + "@example.invalid", roles: roleBindings(role) }));
    state.users.splice(0, Infinity, owner, ...others);
    workspace.memberships = workspace.memberships?.filter(({ userId }) => userId !== member.id);
    return twin;
}
