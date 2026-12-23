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

const person = place => String(place).padStart(24, "0");
/**
 * The callers of six older recordings, whose rows do not show them by a rule. The refusals in effects-r13-effect.json rows 19, 23, 27 and 31 name the person
 * who sends the row. In the others the owner gives a policy or a project to these people, and the rows after it read that with their keys. The two people of
 * directory-clients.json and of omit-defaults-roles.json get the same, so nothing changes when they are the other way round.
 */
export const namedCallers = {
    "effects-r13-effect.json": { admin: person(7), team_manager: person(8), project_manager: person(9), member: person(10) },
    "probe-reads-by-id.json": { member: person(4) },
    "directory-client-links.json": { member: person(11) },
    "probe-project-lists.json": { owner: person(5), member: person(21) },
    "directory-clients.json": { team_manager: person(11), member: person(12) },
    "omit-defaults-roles.json": { team_manager: person(11), member: person(13) },
};

const recording = name => JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/" + name + ".json", import.meta.url), "utf8"));
const { context: { callers }, rows: { 8: { response: people } } } = recording("live-roles"), [{ response: memberships }] = recording("live-inactive-members").rows;
/**
 * The ten people of the workspace by name: who administers it (live-roles.json row 8) and who has left it. The second recording has no names. It lists
 * the same people in the same order: the four callers stand at the same places, and so does the person who has left it in the first recording too.
 */
const roster = new Map(people.map(({ name, roles }, place) => [name, {
    administers: roles.some(({ role }) => role === "WORKSPACE_ADMIN"),
    left: memberships[place].memberships.some(({ membershipStatus }) => membershipStatus === "INACTIVE") }]));
/**
 * The six who are not callers, in the order of that list. A session asks for their managers in this order, in its rows managers.of-person-1 to 6. In
 * 48 recordings the names that they show for 6 of these people, and the places of 30 of their IDs in a Java HashSet, all agree with it.
 */
const others = people.filter(({ id }) => !Object.values(callers).includes(id)).map(({ name }) => name);
/** The third administrator. The ID has the place of the real one, and stands between those of the two others as the real one does. */
const administratorId = "6a0000000000000000000007";

/** What the recordings say about the people of a session who are not its callers. A person has one name in every recording. */
export function colleagues(rows) {
    const names = new Map(), note = (id, name) => id && /^Person \d+$/.test(name) && names.set(id, name);
    const walk = value => {
        if (value === null || typeof value !== "object") return;
        note(value.userId, value.userName);
        note(value.id ?? value._id, value.name);
        Object.values(value).forEach(walk);
    };
    for (const { case: title, request, response } of rows) {
        const [, place] = /^managers\.of-person-(\d)$/.exec(title) ?? [];
        if (place) note(request.path.split("/").at(-2), others[place - 1]);
        walk(response);
    }
    // A session that changes the rate of a person puts it back at its end, and that reply shows the rates of everybody (live-open-person-rate.json row 27).
    const rated = rows.findLast(({ request, response }) => /\/users\/[0-9a-f]{24}\/hourly-rate$/.test(request.path) && Array.isArray(response?.memberships))?.response.memberships;
    return id => {
        const memberships = rated?.filter(({ userId }) => userId === id), name = names.get(id), { administers = false, left = false } = roster.get(name) ?? {};
        return { name, roles: administers ? [{ role: "WORKSPACE_ADMIN" }] : [], membershipStatus: left ? "INACTIVE" : "ACTIVE", ...(administers && { id: administratorId }), ...(memberships?.length && { memberships }) };
    };
}
