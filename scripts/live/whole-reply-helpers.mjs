// Shared parts of whole-reply-probe.mjs and its topics.
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname } from "node:path";

/**
 * The directory that stands while somebody changes a setting of the workspace. settings-session.mjs keeps the baseline of the
 * settings beside it, so it is not in the temp folder, which a restart empties.
 */
export const LOCK = process.env.CLOCKIFY_SETTINGS_LOCK || homedir() + "/.clockify-live/settings.lock";
export const makeLockFolder = () => mkdirSync(dirname(LOCK), { recursive: true });
/** Fails with EEXIST while somebody else holds the lock. rmdirSync(LOCK) gives it back. */
export function takeLock() {
    makeLockFolder();
    mkdirSync(LOCK);
}
export const PAGE = { "page-size": "200" };
/** The ID of a record that never existed. */
export const UNKNOWN = "0123456789abcdef01234567";
export const ALL_ROLES = ["owner", "admin", "team_manager", "member"];
export const HOURS = 3600;

export const iso = (ms) => new Date(ms).toISOString().replace(".000Z", "Z");
/** An interval that starts at `start` and lasts `seconds`. */
export const span = (start, seconds) => ({ start, end: iso(Date.parse(start) + seconds * 1000) });
/** The time in `ms` milliseconds, in whole seconds. */
export const nowPlus = (ms) => iso(Math.floor((Date.now() + ms) / 1000) * 1000);
export const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** A filter of people, projects or groups by their IDs. */
export const oneOf = (...ids) => ({ ids, contains: "CONTAINS", status: "ALL" });
/** The range of a report over whole days. */
export const reportOf = (start, days, users) => ({ dateRangeStart: start + "T00:00:00.000Z", dateRangeEnd: new Date(Date.parse(start) + days * 24 * HOURS * 1000 - 1).toISOString(), timeZone: "UTC", exportType: "JSON", amountShown: "EARNED", ...(users && { users }) });

/** Stops when the range holds an entry or an expense already: a report shows every record of its range. */
export async function emptyRange(quiet, start, days, ids) {
    const range = reportOf(start, days, oneOf(...ids));
    const { data } = await quiet("owner", "POST", "/reports/detailed", { body: { ...range, detailedFilter: { page: 1, pageSize: 50 } } });
    const { data: spent } = await quiet("owner", "POST", "/reports/expenses/detailed", { body: { ...range, page: 1, pageSize: 50 } });
    if (data.timeentries?.length !== 0 || (spent.expenses ?? spent.expenseReport ?? []).length) throw new Error("the range of the report is not empty");
}

/** Stops when one of the four people has a running timer: a new timer stops the one that runs. */
export async function noTimers(quiet, users) {
    const { data } = await quiet("owner", "GET", "/time-entries/status/in-progress", { query: PAGE });
    if (data.some(({ userId }) => Object.values(users).includes(userId))) throw new Error("one of the four people has a running timer");
}

/** Stops when an answer to a request could reach a person by email. */
export function noNotices(roster) {
    for (const { settings } of roster) {
        for (const key of ["pto", "approval", "alerts", "reminders", "scheduling"]) if (settings?.[key]) throw new Error("a person has the notices " + key + " on");
    }
}

export const READS = "`reads` holds, for each path, when a read left, when its reply came (both in milliseconds after the arrival of the write's reply) and 1 when it showed the write.";
/**
 * Reads by ID and by list while a write is on its way and for 600 ms after it, every 15 ms, then once more after 1 and 2
 * seconds. `reads` of the write's row says for each read when it left, when its reply came (both in milliseconds after the
 * arrival of the write's reply) and whether it showed the write (1) or not (0).
 */
export async function watch(quiet, write, paths) {
    const seen = Object.fromEntries(Object.keys(paths).map((key) => [key, []])), reads = [];
    let answer;
    const job = write().then((value) => { answer = value; });
    const read = (key) => {
        const request = paths[key](answer);
        if (request) reads.push(quiet(request.role ?? "owner", "GET", request.tail, { query: request.query }).then((got) => seen[key].push([got.sentMs, got.receivedMs, request.shows(got) ? 1 : 0])));
    };
    for (let i = 0; !answer || Date.now() < answer.receivedMs + 600; i++) {
        read(Object.keys(paths)[i % 2]);
        await pause(15);
    }
    await job;
    for (const ms of [1_000, 2_000]) {
        await pause(answer.receivedMs + ms - Date.now());
        Object.keys(paths).forEach(read);
    }
    await Promise.all(reads);
    const at = answer.receivedMs;
    answer.row.reads = Object.fromEntries(Object.entries(seen).map(([key, list]) => [key, list.sort((a, b) => a[0] - b[0]).map(([left, came, shown]) => [left - at, came - at, shown])]));
    return answer;
}
