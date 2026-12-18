import { pathToFileURL } from "node:url";

import { startOfDayIn } from "@apet97/clockify115-sdk/dates";

import { failRun, runElevation } from "./elevation.mjs";

const walkPageSize = 200;
const maxWalkPages = 10;
const largerPageSizes = [201, 1000];
const boundDays = ["2025-01-15", "2025-07-16"];
const otherOffset = "+02:00";
const referenceMarginDays = 2;
const dayMs = 86_400_000;
const listNames = ["timeEntries.listForUser", "projects.list", "clients.list", "tags.list"];
const allowedQuery = {
    "workspaces.get": [],
    "users.list": ["include-roles", "page-size"],
    "timeEntries.listForUser": ["page", "page-size", "start", "end"],
    "projects.list": ["page", "page-size"],
    "clients.list": ["page", "page-size"],
    "tags.list": ["page", "page-size"],
};

const shiftDay = (day, days) => new Date(Date.parse(day + "T00:00:00Z") + days * dayMs).toISOString().slice(0, 10);
const startOf = (entry) => Date.parse(entry?.timeInterval?.start);
const sameIds = (rows, expected) => rows.length === expected.length && rows.every(({ id }) => expected.some((row) => row.id === id));

function zoneOffset(day, timeZone) {
    const minutes = (Date.parse(day + "T00:00:00Z") - Date.parse(startOfDayIn(day, timeZone))) / 60_000;
    const size = Math.abs(minutes);
    return (minutes < 0 ? "-" : "+") + String(Math.floor(size / 60)).padStart(2, "0") + ":" + String(size % 60).padStart(2, "0");
}

function wallClockOfUtc(bound, timeZone) {
    const instant = Date.parse(bound);
    const day = new Date(instant).toISOString().slice(0, 10);
    return Date.parse(startOfDayIn(day, timeZone)) + instant - Date.parse(day + "T00:00:00Z");
}

/**
 * Reads page sizes and entry-list bounds over existing records. The owner sends only the reads in `allowedQuery`.
 */
export function createListProbe() {
    function beforeRequest({ role, op, url, dataSent }) {
        const keys = allowedQuery[op.name];
        if (role !== "owner" || !keys || dataSent !== undefined ||
            [...url.searchParams.keys()].some((key) => !keys.includes(key))) throw new Error("unexpected_list_request");
    }
    async function listed(ctx, mark, request) {
        ctx.mark(mark);
        const rows = await request();
        if (!Array.isArray(rows) || rows.some((row) => typeof row?.id !== "string")) throw new Error("unexpected_list_reply");
        ctx.last().response = listLength(rows);
        ctx.last().observed = "rows-" + rows.length;
        return rows;
    }
    async function pageSizes(ctx, name, read) {
        const label = name.split(".")[0].toLowerCase();
        const walked = [];
        let complete = false;
        for (let page = 1; page <= maxWalkPages && !complete; page++) {
            const rows = await listed(ctx, "page-walk-" + label, () => read({ page, "page-size": walkPageSize }));
            walked.push(...rows);
            complete = ctx.last().lastPage === true;
            if (!complete && (ctx.last().lastPage !== false || rows.length !== walkPageSize)) throw new Error("unexpected_list_walk");
        }
        if (!complete || new Set(walked.map(({ id }) => id)).size !== walked.length) throw new Error("incomplete_list_walk");
        if (walked.length <= Math.min(...largerPageSizes)) throw new Error("too_few_list_rows");
        const result = { total: walked.length };
        for (const size of largerPageSizes) {
            const rows = await listed(ctx, "page-size-" + label, () => read({ page: 1, "page-size": size }));
            if (size >= walked.length) ctx.last().observed += sameIds(rows, walked) ? "-all" : "-other";
            result[size] = { rows: rows.length, lastPage: ctx.last().lastPage ?? null };
        }
        return result;
    }
    async function bounds(ctx, ws, userId, timeZone, day) {
        const window = { "page-size": walkPageSize };
        const reference = await listed(ctx, "bounds-reference", () => ws.timeEntries.listForUser({ userId, ...window,
            start: shiftDay(day, -referenceMarginDays) + "T00:00:00Z", end: shiftDay(day, referenceMarginDays) + "T23:59:59Z" }));
        if (ctx.last().lastPage !== true || !reference.length || reference.some((row) => !Number.isFinite(startOf(row)))) {
            throw new Error("unconfirmed_bounds_reference");
        }
        ctx.last().response = listStarts(reference);
        const verdicts = {};
        for (const suffix of ["Z", otherOffset, zoneOffset(day, timeZone)]) {
            const start = day + "T00:00:00" + suffix, end = day + "T23:59:59" + suffix;
            const rows = await listed(ctx, "bounds-window", () => ws.timeEntries.listForUser({ userId, ...window, start, end }));
            const inside = (lower, upper) => reference.filter((row) => startOf(row) >= lower && startOf(row) <= upper);
            const given = sameIds(rows, inside(Date.parse(start), Date.parse(end)));
            const wall = sameIds(rows, inside(wallClockOfUtc(start, timeZone), wallClockOfUtc(end, timeZone)));
            const verdict = given && wall ? "ambiguous" : wall ? "wall-clock-of-utc" : given ? "as-given" : "neither";
            ctx.last().response = listStarts(rows);
            ctx.last().observed = verdict;
            verdicts[day + suffix] = verdict;
        }
        ctx.mark("bounds-zoneless");
        try {
            const rows = await ws.timeEntries.listForUser({ userId, ...window, start: day + "T00:00:00", end: day + "T23:59:59" });
            ctx.last().response = listLength(rows);
            verdicts[day] = ctx.last().observed = "accepted";
        } catch (error) {
            if (error?.statusCode !== 400 || ctx.last().status !== 400) throw error;
            verdicts[day] = ctx.last().observed = "http-400";
        }
        return verdicts;
    }
    async function execute(ctx) {
        const { clients, workspaceId, mark, last } = ctx;
        const ws = clients.owner.workspace(workspaceId);
        mark("lists-roster");
        const users = await ws.users.list({ "include-roles": true, "page-size": walkPageSize });
        const owners = Array.isArray(users) ? users.filter((user) => user?.roles?.some((item) => item?.role === "WORKSPACE_OWN")) : [];
        if (last().lastPage === false || owners.length !== 1 || typeof owners[0].id !== "string" ||
            typeof owners[0].settings?.timeZone !== "string") throw new Error("unconfirmed_list_owner");
        last().response = listLength(users);
        const [{ id: userId, settings: { timeZone } }] = owners;
        const reads = {
            "timeEntries.listForUser": (query) => ws.timeEntries.listForUser({ userId, ...query }),
            "projects.list": (query) => ws.projects.list(query),
            "clients.list": (query) => ws.clients.list(query),
            "tags.list": (query) => ws.tags.list(query),
        };
        const sizes = {};
        for (const name of listNames) sizes[name] = await pageSizes(ctx, name, reads[name]);
        const windows = {};
        for (const day of boundDays) Object.assign(windows, await bounds(ctx, ws, userId, timeZone, day));
        return { sizes, windows };
    }
    return { beforeRequest, execute };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    if (process.argv.length !== 3 || process.argv[2] !== "--readonly") failRun(new Error("invalid_list_flags"));
    else {
        const { execute, beforeRequest } = createListProbe();
        await runElevation("lists", "readonly", async (ctx) => {
            console.info("List checks", JSON.stringify(await execute(ctx)));
        }, { beforeRequest, roles: ["owner"] }).catch(failRun);
    }
}

export function listLength(rows) {
    return { length: Array.isArray(rows) ? rows.length : null };
}

export function listStarts(rows) {
    return { starts: rows.map(row => row.timeInterval?.start ?? null).sort() };
}
