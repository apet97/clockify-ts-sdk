// Topics of whole-reply-probe.mjs that ask with the tokens of the project's own test add-on: its installation token, and a
// user token of each role, which the installation token buys. The same request goes out with an API key, for comparison.
import { claimsOf } from "./addon-token-probe.mjs";
import { checkUrl, installation } from "./addon-user-token-probe.mjs";
import { DEVELOPER_WORKSPACE } from "./developer-recording.mjs";
import { HOURS, PAGE, UNKNOWN, iso, noNotices, nowPlus, span } from "./whole-reply-helpers.mjs";

const DAY = 86_400, KEY = "API key", INSTALLATION = "installation token", USER = "user token";
/** Who asks, and with which credential. The installation token acts as the owner. */
const ADMINISTRATORS = [["owner", KEY], ["owner", INSTALLATION], ["owner", USER], ["admin", KEY], ["admin", USER]];
const LOWER = [["team_manager", KEY], ["team_manager", USER], ["member", KEY], ["member", USER]];
const EVERYONE = [...ADMINISTRATORS, ...LOWER];

/** The tokens stay in the memory of this process. `user` is the add-on's own user. */
async function addon(users) {
    const { authToken } = await installation(), claims = claimsOf(authToken), own = {};
    if (claims.workspaceId !== DEVELOPER_WORKSPACE) throw new Error("the installation token is not for the developer workspace");
    for (const [role, id] of Object.entries(users)) {
        const url = "https://developer.clockify.me/api/addon/user/" + id + "/token";
        checkUrl(url, new Set(Object.values(users)), "POST");
        const response = await fetch(url, { method: "POST", redirect: "error", headers: { "X-Addon-Token": authToken } });
        own[role] = (await response.text()).trim().replace(/^"|"$/g, "");
        if (!response.ok || own[role].split(".").length !== 3) throw new Error("the exchange for the " + role + " answered " + response.status);
    }
    return { user: claims.user, secrets: [authToken, ...Object.values(own)], tokenOf: (role, credential) => credential === INSTALLATION ? authToken : own[role] };
}

/** One submitted week of the member after the other, each with one entry of the run. What is still open at the end is withdrawn. */
async function submittedWeeks({ make, quiet, undo, name, users }, first) {
    const open = new Set(), base = "/approval-requests";
    const project = await make("project", "owner", "project", { name: name("approval"), isPublic: true, billable: true });
    let week = 0;
    undo.push(async () => { for (const id of open) await quiet("member", "PATCH", base + "/" + id, { body: { state: "WITHDRAWN_SUBMISSION" } }); });
    return {
        open,
        /** `call` records the submission too. */
        async submit(call) {
            const monday = Date.parse(first) + 7 * DAY * 1000 * week++;
            await make("entry", "member", "entry", { ...span(iso(monday + (DAY + 8 * HOURS) * 1000), 2 * HOURS), projectId: project.id, description: name("work"), billable: true });
            const { data } = await call("member", "submit", "POST", base, { body: { periodStart: iso(monday), period: "WEEKLY" } });
            if (data?.status?.state !== "PENDING" || data.owner?.userId !== users.member) throw new Error("the week was not submitted");
            open.add(data.id);
            return { id: data.id, start: iso(monday), end: iso(monday + 7 * DAY * 1000 - 1000) };
        },
    };
}

/**
 * Approval requests of the member, asked and decided with each credential. Nothing is approved here. The team manager
 * manages none of the people whose keys the run has, so it is refused like the member.
 */
async function approvals(run) {
    noNotices(run.roster);
    const { call, name } = run, base = "/approval-requests", weeks = await submittedWeeks(run, "2015-03-02T00:00:00Z"), note = name("note");
    const update = async ([role, credential], label, id, body) => {
        const answer = await call(role, "update." + label, "PATCH", base + "/" + id, { body, credential });
        if (/^(?:WITHDRAWN_SUBMISSION|REJECTED)$/.test(answer.data?.status?.state)) weeks.open.delete(id);
        return answer;
    };
    const list = ([role, credential], label, query) => call(role, "list." + label, "GET", base, { query, credential });
    const pending = { ...PAGE, status: "PENDING" }, first = await weeks.submit(call), second = await weeks.submit(call), { start, end } = first;

    for (const way of EVERYONE) {
        for (const [label, query] of Object.entries({ "no-query": undefined, pending, approved: { ...PAGE, status: "APPROVED" }, "withdrawn-approval": { ...PAGE, status: "WITHDRAWN_APPROVAL" },
            "pending-in-range": { ...pending, start, end }, "range-only": { start, end }, "page-2-of-1": { status: "PENDING", page: 2, "page-size": 1 }, "status-unknown": { status: "ZZ" } })) await list(way, label, query);
        for (const [label, id, body] of [["empty", first.id, {}], ["state-unknown", first.id, { state: "ZZ" }], ["pending", first.id, { state: "PENDING" }],
            ["never.reject", UNKNOWN, { state: "REJECTED" }], ["never.approve", UNKNOWN, { state: "APPROVED" }], ["never.empty", UNKNOWN, {}]]) await update(way, label, id, body);
    }
    for (const way of LOWER) await update(way, "reject", first.id, { state: "REJECTED", note });
    for (const [index, way] of ADMINISTRATORS.entries()) {
        const { id } = index ? await weeks.submit(call) : first;
        await update(way, "reject", id, { state: "REJECTED", note });
        await list(way, "after-reject", pending);
        await update(way, "reject-again", id, { state: "REJECTED" });
    }
    // Only the member may withdraw the member's submission.
    for (const way of [...ADMINISTRATORS, ...LOWER.slice(0, 2), ["member", USER]]) await update(way, "withdraw-submission", second.id, { state: "WITHDRAWN_SUBMISSION" });
    await update(["owner", INSTALLATION], "reject-withdrawn", second.id, { state: "REJECTED" });
    await list(["owner", INSTALLATION], "at-the-end", pending);
}

/** An expense that was just deleted, read with each credential of the owner. */
async function expenses({ call, make, name, users }) {
    const project = await make("project", "owner", "project", { name: name("project"), isPublic: true, billable: true });
    const category = await make("category", "owner", "category", { name: name("category") });
    const spent = () => ({ amount: 12.5, date: "2015-03-03T00:00:00Z", notes: name("spent"), userId: users.member, categoryId: category.id, projectId: project.id, billable: true });
    const reads = async (label, id) => {
        for (const [role, credential] of [["owner", INSTALLATION], ["owner", KEY], ["owner", USER], ["member", KEY], ["member", USER]]) {
            await call(role, label + ".get", "GET", "/expenses/" + id, { credential });
            await call(role, label + ".list", "GET", "/expenses", { query: PAGE, credential });
            await call(role, label + ".list-of-member", "GET", "/expenses", { query: { ...PAGE, "user-id": users.member }, credential });
        }
    };
    for (const [label, credential] of [["by-key", KEY], ["by-installation", INSTALLATION]]) {
        const expense = await make("expense", "member", "expense", spent());
        await reads(label + ".before", expense.id);
        await call("owner", label + ".delete", "DELETE", "/expenses/" + expense.id, { credential });
        await reads(label + ".after", expense.id);
        await call("owner", label + ".delete-again", "DELETE", "/expenses/" + expense.id, { credential });
    }
    for (const [role, credential] of EVERYONE) await call(role, "never.get", "GET", "/expenses/" + UNKNOWN, { credential });
}

/**
 * Where an add-on can read the first day of a person's week. An approval request covers the week of its person, and the
 * owner's week starts on another day than the one of the workspace. Read only.
 */
async function weekStarts({ call, users }) {
    const four = Object.values(users), keep = (list) => list.filter(({ id }) => four.includes(id)).map(({ id, settings: { weekStart, timeZone } }) => ({ id, settings: { weekStart, timeZone } }));
    for (const [role, credential] of EVERYONE) {
        for (const who of ["owner", "member"]) await call(role, "profile.of-" + who, "GET", "/member-profile/" + users[who], { credential });
        await call(role, "list", "GET", "/users", { query: PAGE, credential, all: true, keep });
        await call(role, "info", "POST", "/users/info", { body: { pageSize: 200 }, credential, all: true, keep });
        await call(role, "own", "GET", "/user", { outside: true, credential });
    }
    await call("owner", "profile.never", "GET", "/member-profile/" + UNKNOWN, { credential: INSTALLATION });
}

/**
 * Private projects, read and used by people who are not in them. The memberships of each project stand before and after the
 * requests, so the file shows who is outside and that no request changed it.
 */
async function outsideProjects({ call, make, claim, name, users }) {
    const day = { value: Date.parse("2016-09-05T08:00:00Z") }, claimed = async (kind, answer) => { const { data } = await answer; if (data?.id) claim(kind, data.id, data.name ?? data.description); };
    const secret = async (role, label, people = []) => {
        const project = await make("project", role, "project." + label, { name: name(label), isPublic: false, billable: true }), task = await make("task", role, "task." + label, { name: name(label + "-task") }, { tail: "/projects/" + project.id + "/tasks" });
        if (people.length) await call(role, "people." + label, "POST", "/projects/" + project.id + "/memberships", { body: { userIds: people, remove: false } });
        return { label, role, at: "/projects/" + project.id, project, task };
    };
    const alone = await secret("owner", "of-owner"), shared = await secret("owner", "of-owner-with-member", [users.member]), theirs = await secret("admin", "of-admin");
    const outside = [[alone, [["admin", KEY], ["admin", USER], ["team_manager", KEY], ["member", KEY]]], [shared, [["admin", KEY], ["admin", USER], ["team_manager", KEY]]], [theirs, [["owner", KEY], ["owner", INSTALLATION], ["owner", USER]]]];
    for (const [{ label, role: maker, at, project, task }, askers] of outside) {
        await call(maker, label + ".before", "GET", at);
        for (const [role, credential] of askers) {
            const ask = (what, method, tail, options) => call(role, label + "." + what, method, tail, { ...options, credential });
            await ask("project", "GET", at);
            await ask("project.hydrated", "GET", at, { query: { hydrated: "true" } });
            await ask("tasks", "GET", at + "/tasks", { query: { "is-active": "true", page: "1", "page-size": "200" } });
            await ask("task", "GET", at + "/tasks/" + task.id);
            await ask("projects", "GET", "/projects", { query: { archived: "false", "page-size": "200" } });
            await ask("projects.by-name", "GET", "/projects", { query: { archived: "false", name: project.name } });
            const work = () => ({ ...span(iso(day.value += HOURS * 2_000), HOURS), projectId: project.id, taskId: task.id, description: name("work") });
            await claimed("entry", ask("entry.for-member", "POST", "/user/" + users.member + "/time-entries", { body: work() }));
            await claimed("entry", ask("entry.own", "POST", "/time-entries", { body: work() }));
            await claimed("task", ask("task.create", "POST", at + "/tasks", { body: { name: name("task-" + role + "-" + credential.replaceAll(" ", "-")) } }));
            await ask("task.update", "PUT", at + "/tasks/" + task.id, { body: { name: task.name } });
        }
        await call(maker, label + ".after", "GET", at);
    }
}

/** Only the installation token, which stays in the memory of this process. */
async function installedAddon() {
    const { authToken } = await installation(), claims = claimsOf(authToken);
    if (claims.workspaceId !== DEVELOPER_WORKSPACE) throw new Error("the installation token is not for the developer workspace");
    return { user: claims.user, secrets: [authToken], tokenOf: () => authToken };
}

/** The add-on starts a timer of its own user, whom the list of people does not hold. */
async function ownTimer({ call, make, claim, quiet, name, roster }) {
    const { user } = claimsOf((await installation()).authToken), entries = "/user/" + user + "/time-entries";
    if (!/^[0-9a-f]{24}$/.test(user) || roster.some(({ id }) => id === user)) throw new Error("the token acts as a person of the workspace");
    const credential = INSTALLATION, running = { "in-progress": "true" };
    const { status, data: before } = await quiet("owner", "GET", entries, { credential, query: running });
    if (status !== 200 || before.length) throw new Error("the timers of the add-on's own user: status " + status + ", " + before?.length + " running");
    // The workspace asks for a project in each entry.
    const project = await make("project", "owner", "project", { name: name("project"), isPublic: true, billable: true });
    const { data } = await call("owner", "timer.start", "POST", entries, { credential, body: { start: nowPlus(0), projectId: project.id, description: name("timer") } });
    if (!data?.id) return;
    claim("entry", data.id, name("timer")); // so the script removes it
    throw new Error("Clockify started the timer: the topic has no steps for it");
}

/** The list of time entries of the add-on's own user, whom the list of people does not hold. */
async function ownEntries({ call, roster }) {
    const { user } = claimsOf((await installation()).authToken);
    if (!/^[0-9a-f]{24}$/.test(user) || roster.some(({ id }) => id === user)) throw new Error("the token acts as a person of the workspace");
    await call("owner", "entries", "GET", "/user/" + user + "/time-entries", { credential: INSTALLATION, query: PAGE });
}

export const topics = {
    "addon-own-entries": { addon: installedAddon, run: ownEntries, description: "The list of time entries of the add-on's own user, whom the list of people does not hold, read with the installation token of the add-on." },
    "addon-own-timer": { addon: installedAddon, run: ownTimer, description: "A timer of the add-on's own user, whom the list of people does not hold: started with the installation token of the add-on. Clockify refuses the start, so the run has no timer to stop. The project is made with an API key." },
    "addon-approvals": { addon, run: approvals, description: "Approval requests of a member, asked and decided with the installation token of an add-on, with a user token of each role and with the API key of each role. " +
        "The change to APPROVED is left out: an approved request that is withdrawn stays in the list of withdrawn approvals for good, so a run could not remove it. An API key's change to APPROVED is recorded elsewhere. " +
        "The state WITHDRAWN_APPROVAL is left out for the same reason since the first run, in which the owner's API key set it on a pending request and Clockify answered 200." },
    "addon-week-starts": { addon, run: weekStarts, description: "The first day of a person's week, read with the installation token of an add-on, with a user token of each role and with the API key of each role: in the member profile, in the two lists of people and in the caller's own user. The lists are cut down to the four people, their week start and their time zone." },
    "outside-projects": { addon, run: outsideProjects, description: "Private projects, read and used by people who are not in them, with an API key and with a user token: the project, its tasks, the lists, entries on it and tasks in it. The first and the last row of each project show its members." },
    "addon-expenses": { addon, run: expenses, description: "An expense of a member before and after its deletion, read with the installation token of an add-on, with a user token and with the API key." },
};
