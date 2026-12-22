// The four people who send every session of the developer workspace, as the people of a twin, and what is known of the six others.
import { readFileSync } from "node:fs";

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

const rowsOf = name => JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/" + name + ".json", import.meta.url), "utf8")).rows;
const [{ response: memberships }] = rowsOf("live-inactive-members");
/**
 * The ten people of the workspace by name: who administers it (live-roles.json row 8) and who has left it. The second recording has no names. It lists
 * the same people in the same order: the four callers stand at the same places, and so does the person who has left it in the first recording too.
 */
const roster = new Map(rowsOf("live-roles")[8].response.map(({ name, roles }, place) => [name, {
    administers: roles.some(({ role }) => role === "WORKSPACE_ADMIN"),
    left: memberships[place].memberships.some(({ membershipStatus }) => membershipStatus === "INACTIVE") }]));
/** The third administrator. The ID has the place of the real one, and stands between those of the two others as the real one does. */
const administratorId = "6a0000000000000000000007";

/**
 * What a recording says about the people who are not its callers. A person has one name in every recording. When a recording names everybody who has
 * not left the workspace, a person without a name in it is one of those who have.
 */
export function colleagues(rows) {
    const names = new Map(), note = (id, name) => id && /^Person \d+$/.test(name) && names.set(id, name);
    const walk = value => {
        if (value === null || typeof value !== "object") return;
        note(value.userId, value.userName);
        note(value.id ?? value._id, value.name);
        Object.values(value).forEach(walk);
    };
    rows.forEach(({ response }) => walk(response));
    const named = new Set(names.values()), everybody = [...roster].every(([name, { left }]) => left || named.has(name));
    return id => {
        const name = names.get(id), { administers = false, left = name === undefined && everybody } = roster.get(name) ?? {};
        return { name, roles: administers ? [{ role: "WORKSPACE_ADMIN" }] : [], membershipStatus: left ? "INACTIVE" : "ACTIVE", ...(administers && { id: administratorId }) };
    };
}
