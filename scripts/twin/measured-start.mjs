// The twin that a recorded session starts with: its plan, its settings and the people who send the rows. measured.mjs sends the rows.
import { readFileSync } from "node:fs";

import { createClockifyEmulator } from "../../testkit/emulator.mjs";
import { colleagues, namedCallers, twinOfCallers } from "./callers.mjs";
import { addPerson, objectId, recordTables, sessionIds, workspaceId } from "./measured-ids.mjs";
import { grants } from "./replay.mjs";

const recording = name => JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/" + name, import.meta.url), "utf8"));
const nameOf = file => file.split("/").at(-1);

/**
 * The recordings that show who the people of the developer workspace are. None of them gets what it shows itself, because its rows would then be compared
 * with themselves.
 */
const profileFile = "live-member-profiles.json", choicesFile = "live-roles.json", thirdFile = "live-addon-week-starts.json", secondFile = "report-surface-people.json";
const shownBy = { profiles: [profileFile], choices: [choicesFile], colleagues: [choicesFile, "live-inactive-members.json"], secondMember: [secondFile] };
const shows = (file, what) => shownBy[what].includes(nameOf(file));
/**
 * What the people behind the four keys of the developer workspace had before each recording began. The same four send every live session, whose head
 * names only their IDs, time zones and rates. Their profiles give the name, the address and the own working time (rows 1 to 4 of the first
 * recording). Their own reads give what each chose for its pages, such as the dashboard (rows 0 to 3 of the second one). The first day of the week
 * in these reads is the one of the profile.
 * The third recording has the same values, and the first two take theirs from it. It has the profiles of the owner and the member only.
 */
const rowsOf = name => recording(name).rows;
const profilesOf = rows => Object.fromEntries(rows.map(row => [row.case.replace(/^(?:profile\.)?of-/, ""), row.response]));
const choicesOf = rows => Object.fromEntries(rows.map(({ role, response: { settings: { weekStart: _day, ...settings } } }) => [role, settings]));
const people = { profiles: profilesOf(rowsOf(profileFile).slice(1, 5)), choices: choicesOf(rowsOf(choicesFile).slice(0, 4)) };
const third = { profiles: profilesOf(rowsOf(thirdFile).slice(0, 2)), choices: choicesOf(rowsOf(thirdFile).filter(row => row.case === "own")) };
/** The rates of the developer workspace and of these people. All recordings that state them have the same. */
const developerRates = recording(profileFile).context.rates;
/** All settings of the developer workspace, as one recording has them. */
const developerSettings = recording("admin-domain-webhooks.json").context.workspaceSettings;
/**
 * The reports of 2026-12-22 have the rows of two people without a role. The head names the rows of the second one (context.secondMember), and one of these
 * recordings shows that person in rows 1 and 11.
 */
export const secondMember = "second_member";
const secondPerson = (rows => ({ ...rows[1].response.find(({ name }) => name === rows[11].response.name), ...rows[11].response }))(rowsOf(secondFile));

// A row that names an actor was sent by that caller instead: the owner prepares and removes the records of a role recording.
export const roleOf = (row, context) => (row.role ?? row.actor ?? context?.role ?? "owner").replaceAll("-", "_");
/** A new entry without a user belongs to the caller. */
const ownEntry = row => row.method === "POST" && row.status === 201 && /\/workspaces\/[^/]+\/time-entries$/.test(row.request?.path ?? row.path);

/**
 * The workspace settings the recording ran under. It states them directly, or as the first settings snapshot, which stands after the results of two
 * checks in the recordings of repeated requests. The recordings of invoices and expenses have a few of them beside each other. Some recordings of the
 * developer workspace state none or only a few: the others are those of developerSettings. A recording with snapshots names the changed setting in
 * each row, so it gets none here.
 */
function settingsOf({ environment, snapshots, context = {} }) {
    const plain = value => value && typeof value === "object" && !Array.isArray(value) ? value : undefined;
    const first = plain(context.settings) && Object.values(context.settings).find(plain);
    const stated = plain(context.workspaceSettings?.workspaceSettings) ?? plain(context.workspaceSettings) ?? plain(first?.workspaceSettings) ?? first;
    const settings = stated && Object.hasOwn(stated, "onlyAdminsCreateProject") ? stated : undefined;
    const few = Object.fromEntries(Object.entries(plain(context.settings) ?? {}).filter(([key]) => Object.hasOwn(developerSettings, key)));
    return environment === "developer" && !snapshots ? { ...developerSettings, ...few, ...settings } : settings;
}

/** The time zones of the callers, by role: from the head of the recording, or from the first entry that each one creates. */
const zonesOf = ({ rows, context = {} }) => context.timeZones ?? Object.fromEntries(rows.filter(ownEntry).map(row => [roleOf(row, context), row.response?.timeInterval?.timeZone])
    .filter(([, zone]) => /^\w+\/\w+/.test(zone)).toReversed());

/**
 * The people whose keys sent the rows, by role. The head of a recording names them, or namedCallers. For the other older recordings the accepted rows show
 * them: a caller reads its own profile, creates an entry without a user, has that entry in the list of its entries, is the one member of its new project, or
 * is the person in its new webhook or shared report. The probes of repeated requests, of input limits and of left-out fields put nobody but the caller into a
 * request that Clockify accepts, except for the person who gets a role or joins a group. A project manager is the person who gets that role. A role for which
 * this finds several people stays without a name.
 */
function callersOf(file, { producer, rows, context = {} }) {
    const named = context.callers ?? namedCallers[nameOf(file)];
    if (named) return named;
    const alone = /scripts\/live\/(?:repeat|input-limits|update-omission)[\w-]*\.mjs|\/raw-gap\d\//.test(producer), ofRole = context.role?.replaceAll("-", "_") ?? "owner";
    const makers = new Map(rows.filter(ownEntry).map(row => [row.response?.id, roleOf(row, context)]));
    const own = rows.filter(({ status }) => status < 300).flatMap(row => {
        const { path = "", query, body } = row.request ?? {}, role = roleOf(row, context);
        const [, person] = row.method === "GET" && /\/user\/([0-9a-f]{24})\/time-entries$/.exec(path) || [], shown = person && [row.response].flat().find(entry => makers.has(entry?.id));
        if (shown) return [[makers.get(shown.id), person]];
        if (row.method === "POST" && /\/projects$/.test(path) && row.response?.memberships?.length === 1 && !body?.memberships) return [[role, row.response.memberships[0].userId]];
        if (row.method === "GET" && /\/user$/.test(path)) return [[role, row.response?.id]];
        if (ownEntry(row) || row.method === "POST" && /\/(?:webhooks|shared-reports)$/.test(path)) return [[role, row.response?.userId]];
        if (!alone || role !== ofRole) return [];
        const [, id, part] = /(?<!\/user-groups\/[0-9a-f]{24})\/users?\/([0-9a-f]{24})(?:\/(roles)$)?/.exec(path) ?? [, /\/expenses$/.test(path) ? body?.userId ?? query?.["user-id"] : undefined];
        return part && !(role === "project_manager" && body?.role === "PROJECT_MANAGER") ? [] : [[role, id]];
    }).filter(([, id]) => objectId.test(id));
    const byRole = Map.groupBy(own, ([role]) => role);
    return Object.fromEntries([...byRole].filter(([, found]) => new Set(found.map(([, id]) => id)).size === 1).map(([, [pair]]) => pair));
}

/** Starts the twin of a recording, with the callers of its rows and without a record of its own. */
export function startSession(file, run) {
    const context = run.context ?? {}, { plan = "ENTERPRISE" } = context, settings = settingsOf(run), developer = run.environment === "developer";
    // The recorder leaves the billing period out of the plan. The developer workspace shows ENTERPRISE_YEAR_2021 (plan-workspace-20261220.json).
    const planName = developer && plan === "ENTERPRISE" ? "ENTERPRISE_YEAR_2021" : plan;
    const options = { role: "owner", plan: planName, workspaceId, rateLimit: false, decisions: run.decisions ?? "model",
        now: run.recordedAt ?? "2026-12-20T12:00:00Z",
        ...(settings && { settings }) };
    const twin = developer && context.callers ? twinOfCallers(createClockifyEmulator, options) : createClockifyEmulator(options);
    // The twin starts with records of its own: a tag, three projects, a policy and more. No recorded workspace has them, and each list and
    // each total would show them. Its people stay, because the callers of the recording take their places.
    for (const table of recordTables) if (twin.state[table]) twin.state[table].length = 0;
    const ids = sessionIds(twin);

    // The callers by role: the twin's client with each key, which holds a copy of the settings and of its roles, and each ID in the recording.
    const actors = new Map(), callers = new Map(), scope = grants[run.environment];
    let second;
    const actor = role => {
        if (role === "owner") return twin;
        if (!actors.has(role)) actors.set(role, role !== secondMember ? twin.asRole(role, scope && { scope })
            : twin.asUser(second ??= addPerson(twin, ids.fresh("5eed"), shows(file, "secondMember") ? {} : secondPerson), { settings: twin.workspace.workspaceSettings, ...(scope && { scope }) }));
        return actors.get(role);
    };
    const zones = zonesOf(run), rates = context.rates ?? (developer ? developerRates : {});
    Object.assign(twin.workspace, structuredClone(rates.workspace));
    for (const [role, id] of Object.entries(callersOf(file, run))) {
        const local = actor(role).userId, person = twin.state.users.find(user => user.id === local);
        const choices = (shows(file, "choices") ? third : people).choices[role], profile = (shows(file, "profiles") ? third : people).profiles[role];
        if (developer) Object.assign(person.settings, structuredClone(choices));
        if (zones[role]) person.settings.timeZone = zones[role];
        Object.assign(person.memberships.find(({ membershipType }) => membershipType === "WORKSPACE"), structuredClone(rates[role]));
        if (developer && profile) {
            const { name, email, workCapacity, workingDays, weekStart } = profile;
            Object.assign(person, { name, email });
            twin.state.memberProfiles.push({ id: local, workCapacity, workingDays, weekStart });
        }
        ids.nameCaller(id, local);
        callers.set(role, id);
        // The team manager of the developer workspace manages two people, and neither of them is a caller (live-roles.json row 8).
        if (role === "team_manager" && developer) {
            person.roles.find(binding => binding.role === "TEAM_MANAGER").entities = [];
            actors.delete(role);
        }
    }
    ids.leaveMissing(run.rows);
    const others = developer && !shows(file, "colleagues") ? colleagues(run.rows) : undefined;

    // A recording of a changed setting names the values before the change (context.baseline), and marks the rows of that time.
    let before = false;
    return {
        twin, ids, actor,
        /** Who sends a row with this role, for the binding of its IDs. */
        sender: role => ({ recorded: callers.get(role), local: actor(role).userId, administers: role === "owner" || role === "admin", others }),
        /** Gives the workspace the settings of the row's time. */
        settle(row) {
            const baseline = row.settings === "baseline";
            if (!context.baseline || baseline === before) return;
            before = baseline;
            for (const [path, value] of Object.entries(context.baseline)) {
                const keys = path.split("."), last = keys.pop(), at = tree => keys.reduce((item, key) => item[key], tree);
                at(twin.workspace.workspaceSettings)[last] = structuredClone(baseline ? value : at(settings)[last]);
            }
            actors.clear();
        },
        /** Learns about the people from the answer of a row. Returns whether it showed somebody whom the team manager managed before the recording. */
        learnPeople(row, status) {
            const path = row.request?.path ?? "", { response } = row;
            if (/\/users\/[0-9a-f]{24}\/roles$/.test(path) && status < 300) actors.clear();
            const answer = Array.isArray(response) && response.length === 1 ? response[0] : response;
            if (ownEntry(row) && objectId.test(answer?.userId)) callers.set(roleOf(row, context), answer.userId);
            // The rows after a list of managers know whom the team manager manages. The list itself is compared without it.
            const [, managed] = /\/users\/([0-9a-f]{24})\/managers$/.exec(path) ?? [], person = ids.known.get(managed), manager = callers.get("team_manager");
            if (!person || !Array.isArray(response) || !response.some(({ id }) => id === manager)) return false;
            const { entities } = twin.state.users.find(({ id }) => id === ids.known.get(manager)).roles.find(binding => binding.role === "TEAM_MANAGER");
            const learned = !entities.some(({ id }) => id === person);
            // One of the two managed people has left the workspace (live-roles.json row 8).
            if (learned) entities.push({ id: person, name: "", source: null, membershipStatus: others?.(managed).membershipStatus ?? "ACTIVE" });
            actors.delete("team_manager");
            return learned;
        },
    };
}
