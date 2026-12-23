// Value checks and a row lookup shared by the emulator modules.
export const text = value => typeof value === "string" && value.trim() !== "";
export const instant = value => typeof value === "string" && Number.isFinite(Date.parse(value));
/** The text without each `part` at its end. A regular expression such as / +$/ takes quadratic time for a long run that is not at the end. */
function withoutEnd(text, part) {
    let end = text.length;
    while (text.endsWith(part, end)) end -= part.length;
    return text.slice(0, end);
}
/**
 * A time as Clockify writes it, `by` milliseconds later: in UTC, and with three, six or nine digits after the second when there are any. A text keeps the
 * digits after the millisecond, which a Date drops (live-time-forms.json rows 94 to 120, live-edges-of-a-period.json rows 63 to 71).
 */
export function stamp(time, by = 0) {
    const [second, parts] = new Date(new Date(time).getTime() + by).toISOString().slice(0, -1).split(".");
    const digits = withoutEnd((parts + (/:\d\d\.\d{3}(\d+)/.exec(time)?.[1] ?? "")).padEnd(9, "0"), "000");
    return second + (digits && "." + digits) + "Z";
}
export const plain = value => value !== null && typeof value === "object" && !Array.isArray(value);
/** Whether the value is an object without a key outside the list. */
export const only = (value, keys) => plain(value) && Object.keys(value).every(key => keys.includes(key));
export const find = (rows, id) => rows?.find(row => row.id === id);
/**
 * The first day of a person's week: the one of the member profile, else the one of the user's settings. GET /user shows it, and the weeks of approval
 * requests, of the totals of expenses and of a report's groups follow it. The lists of people, the managers of a person and the person in a time entry
 * show the settings themselves, which say MONDAY for a person whose profile says WEDNESDAY (live-addon-week-starts.json rows 0 to 4).
 */
export const weekStartOf = (userId, { users, memberProfiles }) => find(memberProfiles, userId)?.weekStart ?? find(users, userId)?.settings?.weekStart ?? "MONDAY";
/** An entry that Clockify makes itself, for a day off or a holiday. */
export const automatic = entry => ["TIME_OFF", "HOLIDAY"].includes(entry?.type);
/**
 * The name of a tag, a client, a project or a task as Clockify stores it: a run of white space is one space, each no-break space is one more, and none
 * stays at an end (input-limits.json rows 4 to 36, live-tag-spaces.json rows 10 to 18, live-tag-spaces-at-the-end.json rows 10 to 37). A narrow no-break
 * space stays as it is (row 30 of the last one). No recording has a figure space or a byte order mark in a name, and they stay too.
 */
export const storedName = name => withoutEnd(name.replace(/[^\S\u00a0\u2007\u202f\ufeff]+/gu, " ").replace(/\u00a0/gu, " ").replace(/^ +/u, ""), " ");
/** Whether another record has the name. Clockify compares the whole name in the same letter case (input-limits.json). */
export const nameTaken = (rows, name, current) =>
    typeof name === "string" && Boolean(rows?.some(row => row.id !== current?.id && row.name === name));
/** The project of each tuple of a list of new templates, or undefined when a template has no tuple or one names no project. */
export const templateProjects = (templates, projects) => {
    if (!Array.isArray(templates) || !templates.every(item => Array.isArray(item?.projectsAndTasks) && item.projectsAndTasks.length)) return undefined;
    const named = templates.flatMap(item => item.projectsAndTasks.map(tuple => find(projects, tuple?.projectId)));
    return named.every(Boolean) ? named : undefined;
};

/** The reports and the audit log have hosts of their own, and in a region the reports are at /report/v1. The first word of the path after the workspace tells them. */
const ownBases = new Map([["reports", ["/v1", "/report/v1"]], ["shared-reports", ["/v1", "/report/v1"]], ["audit-log", ["/v1"]]]);
/** The path of each base URL that Clockify has for the operation with this path. */
export const basePaths = path => ownBases.get(path.replace(/^\/workspaces\/[^/]+/, "").split("/")[1]) ?? ["/api/v1"];
/**
 * The path of an operation in the path of a URL, for the twin and for its add-on part. It cuts off a base path only where Clockify has the operation, so that
 * a wrong base URL matches nothing. /api/v1 is cut off for all: a client with one base URL, such as the address of `listen()`, sends every request there.
 * A path stays whole when a second base path follows, or the /api of the token exchange: the add-on part and the twin each call this, and the second call
 * would cut off the second one.
 */
export function operationPath(path) {
    const [, base, rest] = /^(\/(?:(?:api|report)\/)?v1)(\/.+)$/.exec(path) ?? [];
    return rest && !/^\/(?:api|v1|report\/v1)\//.test(rest) && (base === "/api/v1" || basePaths(rest).includes(base)) ? rest : path;
}

const ownHosts = new Map([["reports", "reports.api.clockify.me"], ["shared-reports", "reports.api.clockify.me"], ["audit-log", "auditlog-api.api.clockify.me"]]);
/**
 * Why a host of Clockify does not have the operation at this URL, or undefined. A region, a subdomain and the developer environment have the reports at
 * /report/v1 of their one host, and no audit log. Any other host is an address of the twin itself, which takes each operation.
 */
export function misplaced(url, action) {
    const [, base, rest] = /^(\/(?:(?:api|report)\/)?v1)(\/.+)$/.exec(url.pathname) ?? [];
    if (!rest || !/(?:^|\.)clockify\.me$/.test(url.hostname)) return undefined;
    const bases = basePaths(rest), own = ownHosts.get(rest.replace(/^\/workspaces\/[^/]+/, "").split("/")[1]) ?? "api.clockify.me";
    const regional = bases.find(path => path !== "/v1"), global = /(?:^|\.)api\.clockify\.me$/.test(url.hostname);
    if (url.hostname === own ? base === bases[0] : !global && base === regional) return undefined;
    return `Clockify does not have ${action} at ${url.origin}${base}. Its base URL is https://${own}${bases[0]}` +
        `${regional ? `, or ${regional} on the host of a region or a subdomain` : ""}.`;
}

let noted;
/**
 * Says why the twin has no answer for the request in hand, and returns undefined, so that a decision that gives up
 * writes `return outside("No recording shows a page past the first.", "query.page")`. `parameter` names what decided:
 * `query.<name>`, `body.<field>`, `path.<name>`, `header.<name>`, `settings.<key>`, `scope.<key>`, `seed.<table>`, `role` or `plan`. `closest`
 * lists what the twin answers instead, only when a table of the twin says so. The first reason of a request stands.
 */
export function outside(reason, parameter, closest) {
    noted ??= { reason, ...(parameter !== undefined && { parameter }), ...(closest !== undefined && { closest }) };
}

/** The same for a rule that returns its answer: the reason of the 501, and the parameter that decides. */
export const unseen = (reason, parameter) => ({ why: { reason, parameter } });

/**
 * The reason and the parameter of a cost rate that no recording writes while cost rates are off. Clockify then refuses the one of a task and the one of
 * a project member (capabilities-sweep-cost-rates-off-20261214011217437.json rows 757 and 762). For every other cost rate that is not recorded.
 */
export const costRatesOff = ({ workspaceSettings }) => workspaceSettings?.isCostRateActive === false &&
    ["No recording writes this cost rate while cost rates are off.", "settings.isCostRateActive"];

/** Clockify's text for a word that is none of the known ones. `empty` says whether the field "can" or "can't" be empty. */
export const notInSet = (field, values, empty) => `You entered invalid value for field: [${field}]. This field ${empty} be empty and can be null. ` +
    `Make sure that every value representing: [${field}] must be from the following set: ${values.join(", ")}.`;

/**
 * What Clockify answers to an ID that is not 24 hexadecimal digits, or undefined for one that is, in small or capital letters.
 * It names the wrong length first, then the letter that is no digit (live-small-refusals.json rows 29, 37, 45, 53, 61, 69 and 77). No
 * recorded ID has two such letters. `message` is the text of a request that has its own. A request that was never recorded with such an ID
 * passes null.
 */
export function malformedId(id, parameter, message) {
    if (/^[0-9a-f]{24}$/i.test(id)) return undefined;
    if (message === null || typeof id !== "string") return unseen("No recording of this request has an ID that is not 24 hexadecimal digits.", parameter);
    if (message !== undefined || id.length !== 24) return { message: message ?? "state should be: hexString has 24 characters" };
    const [letter, another] = new Set(id.match(/[^0-9a-f]/gi));
    return another === undefined ? { message: `invalid hexadecimal character: [${letter}]` } :
        unseen("No recording shows which character Clockify names for an ID with two kinds of characters that are not hexadecimal.", parameter);
}

/**
 * The reason for a query or body that is no object, or that holds a key outside `keys`. It names that key, and gives the
 * keys that the twin answers as `closest`. `where` is `query` or `body`.
 */
export function unaccepted(where, value, keys, reason) {
    const key = plain(value) ? Object.keys(value).find(name => !keys.includes(name)) : undefined;
    return outside(key === undefined ? "This request is recorded only with a " + where + " object." :
        reason ?? "No recording of this request has the " + where + " key " + key + ".",
    key === undefined ? where : where + "." + key, keys.length ? keys.map(name => where + "." + name) : undefined);
}

/** Runs one decision. Returns its result and the reason it gave through `outside`, if it gave one. */
export function explained(decide) {
    const before = noted;
    noted = undefined;
    try {
        return [decide(), noted];
    } finally {
        noted = before;
    }
}

/** For a decision that answers with its reason as text: records the reason like `outside`, and returns the sentence. */
export function refused(reason, parameter, closest) {
    outside(reason, parameter, closest);
    return reason;
}
