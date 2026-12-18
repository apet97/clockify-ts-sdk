import { readFileSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { entryListBounds } from "@apet97/clockify115-sdk/dates";
import { minorUnits, parseDuration, projectId, timeEntryId, userId, workspaceId } from "@apet97/clockify115-sdk/domain";
import { callOperation, operations } from "@apet97/clockify115-sdk/operations";
import { reportQuery } from "@apet97/clockify115-sdk/report-query";
import { detailedEntries, detailedFilter, summaryFilter, weeklyFilter } from "@apet97/clockify115-sdk/reports";

import { referenceSection } from "./capability-reference.mjs";
import { period } from "./elevation-report-data.mjs";
import { confirmSettings, failRun, roleNames, runElevation } from "./elevation.mjs";

const SUBJECT_SETTLE_MS = 1_500;
const SUPPLEMENT_CLEANUP_SETTLE_MS = 2_000;

const measures = ["HIDE_AMOUNT", "EARNED", "COST", "PROFIT"];
const kinds = ["summary", "detailed", "weekly"];
const amountShapes = [
    { amountShown: "EARNED" }, { amountShown: "COST" }, { amountShown: "PROFIT" },
    { amounts: ["EARNED", "COST"] }, { amounts: ["COST"] }, { amountShown: "COST", amounts: ["EARNED", "COST"] },
];
const hourly = minorUnits(7200);
const cost = minorUnits(4800);
const since = "2026-01-01T00:00:00Z";
const samples = [
    { date: "2026-12-01", billable: true },
    { date: "2026-12-02", billable: false },
];
const samplePlan = (short) => [{
    name: "measures",
    entries: samples.map(({ date, billable }) => ({
        role: "owner", billable, start: date + "T10:00:00Z",
        end: date + (short ? (billable ? "T10:22:29Z" : "T10:30:01Z") : "T11:00:00Z"),
    })),
}];
const orderEntry = (role, from, to, billable) => ({
    role, billable, start: "2026-12-01T" + from + ":00Z", end: "2026-12-01T" + to + ":00Z",
});
const orderPlan = [
    { name: "order-c", entries: [orderEntry("owner", "08:30", "10:00", false), orderEntry("member", "08:40", "08:50", true)] },
    { name: "order-a", entries: [orderEntry("owner", "08:00", "08:25", false), orderEntry("member", "08:00", "08:35", true)] },
    { name: "order-d", entries: [orderEntry("owner", "11:20", "12:30", true), orderEntry("member", "10:00", "10:10", false)] },
    { name: "order-b", entries: [orderEntry("owner", "10:05", "11:15", false), orderEntry("member", "09:00", "09:50", true)] },
];
const orderGroups = [["PROJECT"], ["PROJECT", "USER"]];
const orderFilter = [2, 0, 1, 3];
const bounds = entryListBounds({
    start: period.from + "T00:00:00.000Z",
    end: new Date(Date.parse(period.through) + 86400000).toISOString(),
});
const reportRange = {
    dateRangeStart: period.from + "T00:00:00.000Z", dateRangeEnd: period.through + "T23:59:59.999Z",
    timeZone: period.timeZone, rounding: false,
};
const pastRange = { ...reportRange, dateRangeStart: "2026-01-01T00:00:00.000Z", dateRangeEnd: "2026-11-30T23:59:59.999Z" };
const emptyWeek = { ...reportRange, dateRangeStart: "2019-01-07T00:00:00.000Z", dateRangeEnd: "2019-01-13T23:59:59.999Z" };
const readOnlyShapes = [
    { amountShown: "EARNED" }, { amountShown: "COST" }, { amountShown: "PROFIT" }, { amountShown: "HIDE_AMOUNT" },
    { amounts: ["EARNED", "COST"] }, { amounts: ["COST", "EARNED"] }, { amounts: ["COST"] }, { amounts: ["PROFIT"] },
    { amounts: ["EARNED", "COST", "PROFIT"] }, { amountShown: "COST", amounts: ["EARNED", "COST"] },
];
const groupedShapes = [{ amountShown: "COST" }, { amounts: ["COST"] }, { amounts: ["EARNED", "COST"] }];
const readOnlyOperations = new Set(["workspaces.get", "reports.detailed", "reports.summary", "reports.weekly"]);
const shapeLabel = (shape) => Object.entries(shape).flat(2).join("-").toLowerCase();
const day = (ms) => new Date(ms).toISOString().slice(0, 10);

const numeric = (amount) => Number.isFinite(amount) ? amount : null;
const usd = (rate) => rate?.currency === "USD" ? numeric(rate.amount) : null;

async function read({ calls, last }, operation, request) {
    const before = calls();
    let result;
    try {
        result = await request();
    } catch (error) {
        if (![400, 403, 404, 422].includes(error?.statusCode) || last()?.status !== error.statusCode) throw error;
        last().observed = "http-" + error.statusCode;
    }
    if (calls() !== before + 1 || last().operationId !== operation) throw new Error("unexpected_measure_request");
    return result;
}

function diagnostics(kind, result) {
    const amounts = result.amounts.byCurrency.find((row) => row.currency === "USD")?.amounts;
    const rows = [...(result.data.totals ?? []), ...(result.data.groupOne ?? []), ...detailedEntries(result.data)];
    const other = ["cost", "profit", "costAmount", "profitAmount"].filter((key) => rows.some((row) => Number.isFinite(row?.[key])));
    const data = {
        entries: numeric(result.totals.entriesCount), seconds: numeric(result.totals.seconds),
        billable: numeric(result.totals.billableSeconds),
        usd: amounts ?? {}, unknown: result.amounts.unknown.length, other,
    };
    if (kind === "detailed") {
        data.rows = detailedEntries(result.data).map((row) => [
            typeof row.billable === "boolean" ? row.billable : null,
            numeric(row.timeInterval?.duration), numeric(row.rate), numeric(row.costRate), numeric(row.amount),
        ]);
    }
    return data;
}

async function reports(context, role, id, author, ids) {
    const { workspaceId: scope, clients, mark, last } = context;
    const ws = clients[role].workspace(scope);
    const subject = role === "owner" ? "self" : "other";
    mark("entry-rates", { entity: { subject } });
    const entries = await read(context, "getWorkspacesWorkspaceIdUserUserIdTimeEntries", () =>
        ws.timeEntries.listForUser({ userId: author, ...bounds, project: id, page: 1, "page-size": 200 }));
    if (entries) {
        if (!Array.isArray(entries) || entries.some((row) => !ids.includes(row.id) || row.workspaceId !== scope ||
            row.projectId !== id || row.userId !== author)) throw new Error("unexpected_measure_entries");
        const rates = ids.map((key) => {
            const row = entries.find((entry) => entry.id === key);
            return row ? [usd(row.hourlyRate), usd(row.costRate)] : null;
        });
        const complete = rates.every((pair, index) => pair?.[0] === (samples[index].billable ? hourly : 0) && pair[1] === cost);
        last().observed = "entries-" + entries.length + (complete ? "-seed-rates" : "-unknown-or-different-rates");
        console.info(role, "raw entry USD rates", JSON.stringify(rates));
    }

    const query = reportQuery(ws, period).where({ users: [author], projects: [id] }).rounding(false);
    for (const kind of kinds) {
        for (const measure of measures) {
            mark("probe", { entity: { subject, measure, visibility: "public" } });
            const operation = "generate" + kind[0].toUpperCase() + kind.slice(1) + "Report";
            const result = await read(context, operation, () => query.amounts(measure)[kind]());
            const body = last().request.body;
            if (body?.amountShown !== measure || body.rounding !== false || body.timeZone !== period.timeZone ||
                body.projects?.ids?.length !== 1 || body.users?.ids?.length !== 1 || !body[kind + "Filter"]) {
                throw new Error("unexpected_measure_filter");
            }
            if (!result) continue;
            const data = diagnostics(kind, result);
            last().observed = "entries-" + (data.entries ?? "unknown") + "-usd-" + (data.usd[measure] ?? "unavailable")
                + (data.other.length ? "-additional-" + data.other.join("-") : "");
            console.info(role, kind, measure, JSON.stringify(data));
        }
    }
}

function measureScope(context) {
    const { workspace, last } = context;
    const scope = workspaceId(context.workspaceId);
    if (scope !== workspace.id || !workspace.currencies?.some((item) => item.isDefault && item.code === "USD")) {
        throw new Error("expected_usd_workspace");
    }
    if (workspace.workspaceSettings?.isCostRateActive !== true) throw new Error("cost_rates_not_enabled");
    const { round, timeRoundingInReports } = workspace.workspaceSettings;
    if (round?.round !== "Round to nearest" || round?.minutes !== "15" || timeRoundingInReports !== false) {
        throw new Error("rounding_profile_not_restored");
    }
    last().observed = "round-nearest-minutes-15-restored";
    return scope;
}

async function probeMeasures(context, comparison, scope = measureScope(context), plan = samplePlan(false)) {
    const { clients, prefix, mark, last } = context;
    const ws = clients.owner.workspace(scope);
    const ids = [], fixtures = [], projects = [], authors = {};
    try {
        for (const { name: suffix, entries } of plan) {
            const name = prefix + suffix;
            mark("measure-project");
            const project = await ws.projects.create({
                name, isPublic: true, billable: true, hourlyRate: { amount: hourly, since }, costRate: { amount: cost, since },
            });
            if (project.workspaceId !== scope || project.name !== name || !project.public) {
                throw new Error("unexpected_measure_project");
            }
            const id = projectId(project.id);
            projects.push({ id, name });
            last().observed = usd(project.hourlyRate) === hourly && usd(project.costRate) === cost
                ? "seed-rates" : "unknown-or-different-rates";
            if (comparison && (last().status !== 201 || last().observed !== "seed-rates" || project.archived !== false ||
                project.billable !== true)) throw new Error("unconfirmed_measure_project");
            for (const { role, billable, start, end } of entries) {
                const label = billable ? "billable" : "nonbillable";
                const description = prefix + label;
                mark("measure-" + label);
                const body = { projectId: id, description, billable, start, end };
                const entry = await clients[role].workspace(scope).timeEntries.create(body);
                if (entry.workspaceId !== scope || entry.projectId !== id || entry.description !== description) {
                    throw new Error("unexpected_measure_entry");
                }
                const key = timeEntryId(entry.id);
                const actor = userId(entry.userId);
                if (ids.includes(key)) throw new Error("reused_measure_entry");
                ids.push(key);
                fixtures.push({ id: key, author: actor, scope, body, role });
                authors[role] ??= actor;
                if (comparison) checkEntry(entry, fixtures.at(-1));
                if (authors[role] !== entry.userId || entry.billable !== billable ||
                    parseDuration(entry.timeInterval.duration) !== (Date.parse(body.end) - Date.parse(body.start)) / 1000) {
                    throw new Error("changed_measure_sample");
                }
            }
        }
        if (comparison) return await comparison(context, ws, fixtures);
        for (const role of roleNames) await reports(context, role, projects[0].id, authors.owner, ids);
    } finally {
        mark("cleanup");
        let failed = false;
        for (const fixture of fixtures) {
            const target = { timeEntryId: fixture.id };
            try {
                if (comparison) checkEntry(await ws.timeEntries.get(target), fixture);
                await ws.timeEntries.delete(target);
            }
            catch { failed = true; }
        }
        if (comparison && failed) throw new Error("measure_entry_cleanup_failed");
        for (const { id, name } of projects) {
            if (comparison) {
                const project = await ws.projects.get({ projectId: id });
                if (project.id !== id || project.workspaceId !== scope || project.name !== name ||
                    project.archived !== false || project.duration !== "PT0S") throw new Error("changed_measure_project");
            }
            const archived = await ws.projects.update({ projectId: id, name, archived: true });
            if (comparison && (archived.id !== id || archived.name !== name || archived.workspaceId !== scope ||
                archived.archived !== true)) throw new Error("measure_project_cleanup_failed");
            await ws.projects.delete({ projectId: id });
        }
        if (failed) throw new Error("measure_entry_cleanup_failed");
    }
}

function sameMeasureSettings(ctx) {
    const source = new URL("../../spec/evidence/cassettes/elevation/reports-measures-20261213050121455.json", import.meta.url);
    const sample = JSON.parse(readFileSync(source, "utf8"));
    const initial = sample.rows[0];
    confirmSettings({
        workspace: { id: ctx.workspaceId, featureSubscriptionType: initial.plan, workspaceSettings: sample.settings[initial.settings] },
        project: ctx.project,
    }, ctx.workspace);
}

const validId = (v) => typeof v === "string" && /^[a-f0-9]{24}$/.test(v);
const roles = { owner: "WORKSPACE_OWN", team_manager: "TEAM_MANAGER", project_manager: "PROJECT_MANAGER" };

export function createSubjectMeasureProbe(verify = false, { supplement = false } = {}) {
    let pending;
    function beforeRequest({ role, op, url, dataSent }) {
        const expected = pending;
        pending = undefined;
        if (!expected && op.name === "workspaces.get" && op.method === "GET" && role === "owner" &&
            !url.search && dataSent === undefined) return;
        url.searchParams.sort();
        if (!expected || role !== expected.role || op.name !== expected.name || op.method !== expected.method ||
            url.href !== expected.url || !isDeepStrictEqual(dataSent, expected.body)) throw new Error("unexpected_measure_scope");
    }
    async function execute(ctx) {
        const scope = measureScope(ctx);
        if (!supplement) sameMeasureSettings(ctx);
        else {
            const settings = ctx.workspace.workspaceSettings;
            if ((referenceSection(ctx) !== "reports" && ctx.observations?.().feature !== "capabilities-validation") ||
                verify || settings.forceTasks ||
                settings.forceTags || settings.lockTimeEntries || settings.automaticLock ||
                settings.timeTrackingMode !== "DEFAULT") throw new Error("unexpected_measure_profile");
        }
        if (!/^zz-sdk-test-\d{17}-$/.test(ctx.prefix)) throw new Error("invalid_measure_prefix");
        async function send(role, name, input = {}, request) {
            const op = operations().get(name);
            const path = { workspaceId: scope, ...input.path };
            if (pending || !roleNames.includes(role) || !Object.values(path).every(validId)) throw new Error("invalid_target");
            const url = new URL(op.server + op.path.replace(/\{(\w+)\}/g, (_, key) => path[key]));
            for (const [key, value] of Object.entries(input.query ?? {})) url.searchParams.set(key, String(value));
            url.searchParams.sort();
            pending = { role, name, method: op.method, url: url.href, body: structuredClone(input.body) };
            try {
                const result = await (request ? request() : callOperation(ctx.clients[role], name, { workspaceId: scope, ...input }));
                if (pending) throw new Error("missing_measure_wire_check");
                return result;
            } finally {
                pending = undefined;
            }
        }
        return await subjects(ctx, send, verify, supplement);
    }
    return { execute, beforeRequest };
}

function checkEntry(row, fixture) {
    const { id, author, scope, body } = fixture;
    const interval = row?.timeInterval;
    if (row?.id !== id || row.userId !== author || row.workspaceId !== scope || row.projectId !== body.projectId ||
        row.description !== body.description || typeof body.billable !== "boolean" || row.billable !== body.billable ||
        row.taskId || row.tagIds?.length ||
        Date.parse(interval?.start) !== Date.parse(body.start) || Date.parse(interval?.end) !== Date.parse(body.end) ||
        parseDuration(interval.duration) !== (Date.parse(body.end) - Date.parse(body.start)) / 1000) {
        throw new Error("unexpected_subject_entry");
    }
}

function reportBody(kind, measure, fixture) {
    const filters = {
        summary: summaryFilter(["PROJECT"]), detailed: detailedFilter({ page: 1, pageSize: 50 }), weekly: weeklyFilter("USER"),
    };
    return {
        ...reportRange, ...(measure && { amountShown: measure }),
        users: { ids: [fixture.author], contains: "CONTAINS" },
        projects: { ids: [fixture.body.projectId], contains: "CONTAINS" },
        [kind + "Filter"]: filters[kind],
    };
}

const each = (items, pick) => Array.isArray(items) ? items.map((item) => item === null ? null : pick(item)) : undefined;

export function amountTotals(response) {
    return { totals: each(response?.totals, ({ totalTime, totalBillableTime, entriesCount, amounts, totalAmount }) => ({
        totalTime, totalBillableTime, entriesCount,
        amounts: each(amounts, ({ type, value, amountByCurrency }) => ({
            type, value, amountByCurrency: each(amountByCurrency, ({ currency, amount }) => ({ currency, amount })),
        })),
        totalAmount,
    })) };
}

export function orderKeys(groups) {
    if (!Array.isArray(groups)) return undefined;
    const ranks = (key) => {
        const sorted = groups.map((group) => group?.[key]).sort();
        return groups.map((group) => sorted.indexOf(group?.[key]) + 1);
    };
    const names = ranks("name"), ids = ranks("_id");
    return groups.map((group, index) => ({
        rank: index + 1, nameRank: names[index], idRank: ids[index],
        amount: numeric(group?.amount), duration: numeric(group?.duration),
        ...(Array.isArray(group?.children) && { children: orderKeys(group.children) }),
    }));
}

const orderCandidates = ["idRank", "nameRank", "duration", "amount"].flatMap((key) => [[key, 1, "-asc"], [key, -1, "-desc"]]);

function sortedBy(lists) {
    return orderCandidates.filter(([key, sign]) => lists.every((groups) => groups.every((group, index) =>
        Number.isFinite(group[key]) && (index === 0 || sign * (group[key] - groups[index - 1][key]) >= 0))))
        .map(([key, , order]) => key + order);
}

function sameGroups(groups, expected, depth) {
    return Array.isArray(groups) && groups.length === expected.size &&
        new Set(groups.map((group) => group?._id)).size === groups.length &&
        groups.every((group) => {
            const want = expected.get(group?._id);
            return want?.seconds === group.duration && (depth < 2 || sameGroups(group.children, want.children, depth - 1));
        });
}

function checkComparison(kind, measure, result, reports) {
    const usdMinor = { EARNED: hourly, COST: 2 * cost, PROFIT: hourly - 2 * cost }[measure];
    const { computed, reported, amounts, differences } = result;
    const calculated = computed[measure.toLowerCase()];
    if (result.kind !== kind || result.money !== "matched" || result.warnings.length ||
        amounts.mixed || amounts.unknown.length || amounts.byCurrency.length !== 1 ||
        amounts.byCurrency[0].currency !== "USD" || amounts.byCurrency[0].amounts[measure] !== usdMinor ||
        calculated?.length !== 1 || usd(calculated[0]) !== usdMinor ||
        reported.entriesCount !== 2 || reported.seconds !== 7200 ||
        computed.entriesCount !== 2 || computed.seconds !== 7200 || computed.billableSeconds !== 3600) {
        throw new Error("unexpected_measure_totals");
    }
    const earnedCheck = measure !== "EARNED" && reported.billableSeconds === 0;
    if (earnedCheck) {
        if (reports !== 2 || result.time !== "different" || !isDeepStrictEqual(differences, [{
            field: "billableSeconds", reported: 0, computed: 3600, delta: -3600,
            explanation: "matches-earned-billable-time", earnedBillableSeconds: 3600,
        }])) throw new Error("missing_earned_comparison");
    } else if (reports !== 1 || reported.billableSeconds !== 3600 || result.time !== "matched" || differences.length) {
        throw new Error("unexpected_measure_time");
    }
    return { earnedCheck, observed: "entries-2-seconds-7200-billable-" + reported.billableSeconds +
        "-computed-billable-3600-usd-minor-" + usdMinor + (earnedCheck ? "-delta-minus-3600-matches-earned-billable-time" : "") };
}

export function createComparisonMeasureProbe(mode = "comparison") {
    const readOnly = mode.endsWith("-readonly");
    const plan = readOnly ? [] : mode === "summary-order" ? orderPlan : samplePlan(mode === "rounded");
    const writers = new Set(plan.flatMap(({ entries }) => entries.map(({ role }) => role)));
    let active;
    function beforeRequest(wire) {
        if (wire.role !== "owner" && (!writers.has(wire.role) || wire.op.name !== "timeEntries.create")) {
            throw new Error("unexpected_measure_reader");
        }
        if (readOnly && !readOnlyOperations.has(wire.op.name)) throw new Error("unexpected_measure_request");
        if (active) active(wire);
        else if (wire.op.name.startsWith("reports.")) throw new Error("unexpected_measure_request");
    }
    async function exactReport(ctx, kind, body, request) {
        let pending = true;
        active = ({ op, url, dataSent }) => {
            if (!pending || op.name !== "reports." + kind || url.search || !isDeepStrictEqual(dataSent, body)) {
                throw new Error("unexpected_measure_filter");
            }
            pending = false;
        };
        try {
            return await read(ctx, operations().get("reports." + kind).operationId, request);
        } finally {
            active = undefined;
        }
    }
    async function roundingControls(ctx, query, fixture) {
        let reports = 0;
        for (const kind of kinds) for (const measure of measures) for (const rounding of [false, true]) {
            ctx.mark("round-" + kind + "-" + measure.toLowerCase() + (rounding ? "-on" : "-off"));
            const result = await exactReport(ctx, kind, { ...reportBody(kind, measure, fixture), rounding },
                () => query.rounding(rounding).amounts(measure)[kind]());
            if (!result || result.totals.entriesCount !== 2 || !Number.isSafeInteger(result.totals.seconds)) {
                throw new Error("unconfirmed_rounded_entries");
            }
            const data = diagnostics(kind, result);
            ctx.last().observed = "nearest-15-seconds-" + data.seconds + "-billable-" + (data.billable ?? "unknown") +
                "-usd-" + (data.usd[measure] ?? "unavailable");
            console.info(kind, measure, rounding, JSON.stringify(data));
            reports++;
        }
        return { reports, entries: 2, seconds: 3150, billableSeconds: 1349 };
    }
    async function amountColumns(ctx, ws, fixture) {
        for (const shape of amountShapes) {
            const body = { ...reportBody("detailed", undefined, fixture), ...shape };
            ctx.mark("detailed-" + shapeLabel(shape));
            const result = await exactReport(ctx, "detailed", body, () => ws.reports.detailed(structuredClone(body)));
            const row = ctx.last();
            if (result !== undefined) row.response = amountTotals(row.response);
            console.info("detailed", JSON.stringify(shape), row.status, JSON.stringify(row.response));
        }
        return { reports: amountShapes.length, entries: 2, seconds: 7200, billableSeconds: 3600 };
    }
    async function readOnlyAmounts(ctx, ws) {
        let reports = 0, week;
        async function send(kind, label, body) {
            ctx.mark("readonly-" + kind + "-" + label);
            const result = await exactReport(ctx, kind, body, () => ws.reports[kind](structuredClone(body)));
            const row = ctx.last();
            if (result !== undefined) row.response = amountTotals(row.response);
            console.info(kind, label, row.status, JSON.stringify(row.response));
            reports++;
            return result;
        }
        const page = { detailedFilter: detailedFilter({ page: 1, pageSize: 50 }) };
        for (const shape of readOnlyShapes) {
            const result = await send("detailed", shapeLabel(shape), { ...pastRange, ...shape, ...page });
            if (week) continue;
            const start = Date.parse(detailedEntries(result ?? {}).find((row) => row.billable === true && row.costRate > 0)
                ?.timeInterval?.start);
            if (!Number.isFinite(start) || !(result.totals?.[0]?.totalBillableTime > 0)) throw new Error("unconfirmed_readonly_range");
            week = { dateRangeStart: day(start - 6 * 86400000) + "T00:00:00.000Z", dateRangeEnd: day(start) + "T23:59:59.999Z" };
        }
        for (const shape of groupedShapes) {
            await send("summary", shapeLabel(shape), { ...pastRange, ...shape, summaryFilter: summaryFilter(["PROJECT"]) });
        }
        for (const shape of groupedShapes) {
            await send("weekly", shapeLabel(shape), { ...pastRange, ...week, ...shape, weeklyFilter: weeklyFilter("USER") });
        }
        await send("detailed", "empty-week", { ...emptyWeek, amountShown: "EARNED", ...page });
        return { reports, week };
    }
    async function readOnlyOrder(ctx, ws) {
        const orders = {};
        for (const groups of orderGroups) for (const measure of measures) {
            const body = { ...pastRange, amountShown: measure, summaryFilter: summaryFilter(groups) };
            const mark = "readonly-order-" + groups.join("-").toLowerCase() + "-" + measure.toLowerCase();
            ctx.mark(mark);
            const result = await exactReport(ctx, "summary", body, () => ws.reports.summary(structuredClone(body)));
            const row = ctx.last();
            if (result !== undefined) {
                row.response = { groupOne: orderKeys(result.groupOne) };
                const top = row.response.groupOne ?? [];
                row.observed = (groups.length > 1 ? [[top], top.map((group) => group.children ?? [])] : [[top]])
                    .map((lists) => sortedBy(lists).join("+") || "none").join("-children-");
            }
            orders[mark] = row.observed;
            console.info("summary", groups.join(">"), measure, row.status, row.observed);
        }
        return orders;
    }
    async function summaryOrder(ctx, ws, fixtures) {
        const total = (items) => items.reduce((sum, { body }) => sum + (Date.parse(body.end) - Date.parse(body.start)) / 1000, 0);
        const tree = (items, key, next) => new Map([...Map.groupBy(items, key)].map(([id, group]) =>
            [id, { seconds: total(group), ...(next && { children: tree(group, next) }) }]));
        const expected = tree(fixtures, ({ body }) => body.projectId, ({ author }) => author);
        const ids = orderFilter.map((index) => [...expected.keys()][index]);
        const counts = { reports: 0, complete: 0, incomplete: 0, refused: 0 };
        for (const groups of orderGroups) for (const measure of measures) {
            const body = {
                ...reportRange, amountShown: measure, projects: { ids, contains: "CONTAINS" }, summaryFilter: summaryFilter(groups),
            };
            ctx.mark("order-" + groups.join("-").toLowerCase() + "-" + measure.toLowerCase());
            const result = await exactReport(ctx, "summary", body, () => ws.reports.summary(structuredClone(body)));
            const row = ctx.last();
            counts.reports++;
            if (result === undefined) counts.refused++;
            else {
                row.response = { groupOne: orderKeys(result.groupOne) };
                row.observed = sameGroups(result.groupOne, expected, groups.length) ? "complete" : "incomplete";
                counts[row.observed]++;
            }
            console.info("summary", groups.join(">"), measure, row.status, JSON.stringify(row.response));
        }
        return counts;
    }
    async function compare(ctx, ws, fixtures) {
        const { mark, last } = ctx;
        mark("comparison-roster");
        const users = await ws.users.list({ "include-roles": true, "page-size": 200 });
        const owners = users.filter((user) => user.roles?.some((role) => role.role === roles.owner));
        if (last().lastPage === false || owners.length !== 1 || fixtures.some(({ role, author }) => role === "owner"
            ? author !== owners[0].id : users.find((user) => user.id === author)?.roles?.length !== 0)) {
            throw new Error("wrong_measure_actor");
        }
        mark("comparison-rates");
        for (const group of Map.groupBy(fixtures, ({ author, body }) => author + body.projectId).values()) {
            const [{ author, body: { projectId: project } }] = group;
            const entries = await ws.timeEntries.listForUser({ userId: author, ...bounds, project, page: 1, "page-size": 200 });
            if (!Array.isArray(entries) || entries.length !== group.length || last().lastPage === false) {
                throw new Error("unexpected_measure_entries");
            }
            for (const sample of group) {
                const entry = entries.find((row) => row.id === sample.id);
                checkEntry(entry, sample);
                const expectedHourly = sample.body.billable ? hourly : 0;
                if (usd(entry.hourlyRate) !== expectedHourly || usd(entry.costRate) !== cost) {
                    throw new Error("unconfirmed_measure_rates");
                }
            }
            last().observed = "entries-" + group.length + "-usd-billable-hourly-" + hourly + "-nonbillable-hourly-0-cost-" + cost;
        }
        if (mode === "summary-order") return summaryOrder(ctx, ws, fixtures);

        const [fixture] = fixtures;
        const { author, body: { projectId: project } } = fixture;
        const query = reportQuery(ws, period).where({ users: [author], projects: [project] }).rounding(false);
        if (mode === "rounded") return roundingControls(ctx, query, fixture);
        if (mode === "amounts") return amountColumns(ctx, ws, fixture);
        const counts = { comparisons: 0, earnedChecks: 0, entries: 2, seconds: 7200, billableSeconds: 3600 };
        for (const kind of kinds) for (const measure of ["EARNED", "COST", "PROFIT"]) {
            mark("comparison-" + kind + "-" + measure.toLowerCase());
            let reports = 0, pages = 0;
            active = ({ op, url, dataSent }) => {
                if (op.name === "reports." + kind) {
                    const control = reports === 1 && measure !== "EARNED" && pages > 0;
                    if ((reports && !control) || url.search ||
                        !isDeepStrictEqual(dataSent, reportBody(kind, control ? "EARNED" : measure, fixture))) {
                        throw new Error("unexpected_measure_filter");
                    }
                    reports++;
                } else {
                    const expected = new URLSearchParams({ ...bounds, page: String(++pages), "page-size": "200" });
                    expected.sort();
                    url.searchParams.sort();
                    if (reports !== 1 || op.name !== "timeEntries.listForUser" || dataSent !== undefined ||
                        !url.pathname.endsWith("/user/" + author + "/time-entries") ||
                        url.searchParams.toString() !== expected.toString()) throw new Error("unexpected_measure_entries");
                }
            };
            try {
                const result = await query.amounts(measure).reconcile(kind, { compareEarned: true });
                const { earnedCheck, observed } = checkComparison(kind, measure, result, reports);
                last().observed = observed;
                counts.comparisons++;
                if (earnedCheck) counts.earnedChecks++;
            } finally {
                active = undefined;
            }
        }
        return counts;
    }
    async function execute(ctx) {
        const { prefix, mark, last } = ctx;
        if (!/^zz-sdk-test-\d{17}-$/.test(prefix)) throw new Error("invalid_measure_prefix");
        const scope = measureScope(ctx);
        const ws = ctx.clients.owner.workspace(scope);
        if (readOnly) return (mode === "amounts-readonly" ? readOnlyAmounts : readOnlyOrder)(ctx, ws);
        mark("comparison-listeners");
        const hooks = await ws.webhooks.list();
        if (hooks.workspaceWebhookCount !== 0 || !Array.isArray(hooks.webhooks) || hooks.webhooks.length) {
            throw new Error("unexpected_measure_listener");
        }
        async function absent() {
            mark("comparison-absence");
            for (const { name } of plan) for (const archived of [false, true]) {
                const rows = await ws.projects.list({ name: prefix + name, archived, "page-size": 1 });
                if (!Array.isArray(rows) || rows.length || last().lastPage === false) throw new Error("measure_project_present");
            }
        }
        await absent();
        const counts = await probeMeasures(ctx, compare, scope, plan);
        await absent();
        mark("comparison-settings-confirmed");
        const final = await ws.workspaces.get();
        confirmSettings(ctx, final);
        measureScope({ ...ctx, workspace: final });
        return counts;
    }
    return { execute, beforeRequest };
}

function confirmedReport(kind, measure, result, fixture) {
    const { entriesCount, seconds, billableSeconds } = result.totals;
    if (entriesCount !== 1 || seconds !== 3600 || billableSeconds === undefined || billableSeconds > seconds) return false;
    const rows = kind === "detailed" ? detailedEntries(result.data) : result.data.groupOne;
    if (rows?.length !== 1 || !rows[0]) return false;
    const group = rows[0];
    const id = group._id ?? group.id ?? group.get_id;
    if (kind === "detailed") {
        if (id !== fixture.id || group.userId !== fixture.author || group.projectId !== fixture.body.projectId ||
            group.timeInterval?.duration !== seconds || group.billable !== true) return false;
    } else if (kind === "weekly") {
        if (id !== fixture.author || group.duration !== seconds || group.children?.length !== 1 ||
            group.children[0]?._id !== fixture.body.projectId) return false;
    } else if (id !== fixture.body.projectId || group.duration !== seconds) return false;
    if (measure === "HIDE_AMOUNT") return true;
    const { byCurrency, unknown, mixed } = result.amounts;
    return !result.amountsHidden && !mixed && !unknown.length && byCurrency.length === 1 &&
        byCurrency[0].currency === "USD" && Number.isFinite(byCurrency[0].amounts[measure]);
}

async function subjectReports(ctx, send, role, fixture, verify, observations) {
    const { workspace, clients, mark, last } = ctx;
    const { scope, author, body } = fixture;
    const ws = clients[role].workspace(scope);
    const subject = role === fixture.role ? "self" : "other";
    const query = reportQuery(ws, period).where({ users: [author], projects: [body.projectId] }).rounding(false);
    for (const kind of kinds) {
        const action = "reports." + kind;
        for (const measure of measures) {
            const entity = { subject, measure, visibility: "public" };
            const predicted = verify && ws.can(action, {
                role, plan: workspace.featureSubscriptionType, settings: workspace.workspaceSettings, entity,
            });
            mark("measure-attempt", { entity });
            const result = await read(ctx, operations().get(action).operationId, () =>
                send(role, action, { body: reportBody(kind, measure, fixture) }, () => query.amounts(measure)[kind]()));
            const row = last();
            if (row.role !== role) throw new Error("wrong_measure_actor");
            let status = row.status === 403 ? "restricted" : "unknown";
            if (result) {
                const data = diagnostics(kind, result);
                row.observed = "seconds-" + (data.seconds ?? "unknown") + "-billable-" + (data.billable ?? "unknown")
                    + "-usd-" + (data.usd[measure] ?? "unavailable");
                if (confirmedReport(kind, measure, result, fixture)) status = "supported";
                else row.case = "unconfirmed-report";
            }
            observations.push({ row, status, predicted });
        }
    }
}

async function subjects(ctx, send, verify, supplement) {
    const { workspaceId: scope, prefix, mark, last } = ctx;
    const name = prefix + "measure-subjects";
    const owner = (action, input) => send("owner", action, input);
    const entries = [], observations = [];
    mark("measure-listeners");
    const hooks = await owner("webhooks.list");
    if (hooks.workspaceWebhookCount !== 0 || !Array.isArray(hooks.webhooks) || hooks.webhooks.length) {
        throw new Error("unexpected_measure_listener");
    }
    mark("measure-roster");
    const roster = await owner("users.list", { query: { "include-roles": true, "page-size": 200 } });
    if (!Array.isArray(roster) || last().lastPage === false || roster.some((r) => !validId(r?.id)) ||
        new Set(roster.map((r) => r.id)).size !== roster.length) throw new Error("invalid_measure_roster");
    const issued = new Set([scope, ...roster.map((r) => r.id)]);
    async function absent() {
        mark("measure-absence");
        for (const archived of [false, true]) {
            const items = await owner("projects.list", { query: { name, archived, "page-size": 1 } });
            if (!Array.isArray(items) || items.length || last().lastPage === false) throw new Error("measure_project_present");
        }
    }
    await absent();
    mark("measure-project");
    const project = await owner("projects.create", { body: {
        name, isPublic: true, billable: true, hourlyRate: { amount: hourly, since }, costRate: { amount: cost, since },
    } });
    const id = projectId(project.id);
    if (issued.has(id) || project.workspaceId !== scope || project.name !== name || last().status !== 201) {
        throw new Error("unconfirmed_measure_project");
    }
    issued.add(id);
    const path = { projectId: id };
    const hours = count => count ? "PT" + count + "H" : "PT0S";
    async function projectTotal(marker) {
        mark(marker);
        const info = await owner("projects.get", { path });
        if (info.id !== id || info.workspaceId !== scope || info.name !== name || info.public !== true ||
            info.archived !== false || info.billable !== true || info.clientId ||
            usd(info.hourlyRate) !== hourly || usd(info.costRate) !== cost) throw new Error("changed_measure_project");
        return info.duration;
    }
    async function confirmSubjects(remaining) {
        const pending = new Map(remaining.map(f => [f.id, f]));
        for (const fixture of remaining) {
            mark("measure-source-confirm");
            checkEntry(await owner("timeEntries.get", { path: { timeEntryId: fixture.id } }), fixture);
        }
        mark("measure-source-total");
        const body = reportBody("detailed", "EARNED", remaining[0]);
        delete body.users;
        const report = await owner("reports.detailed", { body });
        const totals = report?.totals;
        const rows = report?.timeentries ?? report?.timeEntries;
        if (last().status !== 200 || last().lastPage === false || !Array.isArray(rows) ||
            rows.length !== pending.size || !Array.isArray(totals) || totals.length !== 1 ||
            totals[0]?.entriesCount !== pending.size || totals[0].totalTime !== pending.size * 3600 ||
            totals[0].totalBillableTime !== pending.size * 3600) throw new Error("unconfirmed_measure_sources");
        for (const entry of rows) {
            const fixture = pending.get(entry?._id);
            if (!fixture || entry.projectId !== id || entry.userId !== fixture.author ||
                entry.description !== fixture.body.description || entry.type !== "REGULAR" ||
                entry.isLocked !== false || entry.billable !== true || entry.approvalRequestId ||
                entry.taskId || entry.tags?.length || entry.tagIds?.length ||
                Date.parse(entry.timeInterval?.start) !== Date.parse(fixture.body.start) ||
                Date.parse(entry.timeInterval?.end) !== Date.parse(fixture.body.end) ||
                entry.timeInterval.duration !== 3600) throw new Error("changed_measure_source");
            pending.delete(entry._id);
        }
        if (pending.size) throw new Error("incomplete_measure_sources");
    }
    let delayed;
    async function checkProject(expected = 0, previous) {
        for (const delay of [0, 750, 1500, 3000, 5000, 7500, 10000, 15000, 30000, 30000, 45000]) {
            if (delay) await wait(delay);
            const duration = await projectTotal("measure-project-check");
            if (duration === hours(expected)) {
                delayed = undefined;
                if (previous !== undefined && await projectTotal("measure-total-confirm") !== duration) {
                    throw new Error("unstable_measure_total");
                }
                return;
            }
            if (previous === undefined || (duration !== hours(previous) && duration !== delayed)) {
                throw new Error("changed_measure_project");
            }
            if (expected > 0 && delay >= 3000) {
                const remaining = entries.slice(-expected);
                if (remaining.length !== expected) throw new Error("missing_measure_sources");
                await confirmSubjects(remaining);
                await wait(SUBJECT_SETTLE_MS);
                await confirmSubjects(remaining);
                delayed = duration;
                return;
            }
        }
        throw new Error("unconfirmed_measure_total");
    }
    async function rates(role, fixture) {
        mark("entry-rates", { entity: { subject: role === fixture.role ? "self" : "other" } });
        const rows = await read(ctx, "getWorkspacesWorkspaceIdUserUserIdTimeEntries", () =>
            send(role, "timeEntries.listForUser", {
                path: { userId: fixture.author }, query: { ...bounds, project: id, page: 1, "page-size": 200 },
            }));
        if (!rows && role !== "owner") return;
        if (!Array.isArray(rows) || rows.length !== 1 || last().lastPage === false) throw new Error("unexpected_subject_rows");
        checkEntry(rows[0], fixture);
        const seeded = usd(rows[0].hourlyRate) === hourly && usd(rows[0].costRate) === cost;
        last().observed = seeded ? "seed-rates" : "unknown-or-different-rates";
        if (!seeded && role === "owner") throw new Error("unconfirmed_subject_rates");
    }
    try {
        await checkProject();
        for (const role of roleNames) {
            const date = "2026-12-0" + (entries.length + 1);
            const body = { projectId: id, description: prefix + "billable-" + role.replace("_", "-"), billable: true,
                start: date + "T10:00:00Z", end: date + "T11:00:00Z" };
            mark("measure-billable");
            const row = await send(role, "timeEntries.create", { body });
            const fixture = { id: timeEntryId(row.id), author: userId(row.userId), body, scope, role };
            if (last().status !== 201 || issued.has(fixture.id)) throw new Error("unexpected_subject_id");
            checkEntry(row, fixture);
            issued.add(fixture.id);
            entries.push(fixture);
            const actorRoles = roster.find((item) => item.id === fixture.author)?.roles?.map((item) => item.role);
            if (!actorRoles || (role === "member" ? actorRoles.length !== 0 : !actorRoles.includes(roles[role])) ||
                entries.some((entry) => entry !== fixture && entry.author === fixture.author)) throw new Error("wrong_measure_actor");
            await rates("owner", fixture);
            if (role !== "owner") await rates(role, fixture);
            if (supplement) await checkProject(entries.length, entries.length - 1);
        }
        for (const fixture of entries) {
            await subjectReports(ctx, send, fixture.role, fixture, verify, observations);
            if (fixture.role === "member") await subjectReports(ctx, send, "owner", fixture, verify, observations);
            if (supplement && fixture.role === "owner") {
                for (const peer of roleNames.filter((item) => item !== "owner")) {
                    await subjectReports(ctx, send, peer, fixture, verify, observations);
                }
            }
        }
    } finally {
        let failed = false;
        let remaining = entries.length;
        for (const fixture of entries) {
            const ref = { path: { timeEntryId: fixture.id } };
            try {
                mark("measure-cleanup");
                checkEntry(await owner("timeEntries.get", ref), fixture);
                await owner("timeEntries.delete", ref);
                remaining--;
                if (supplement) await checkProject(remaining, remaining + 1);
            } catch { failed = true; }
        }
        if (failed) throw new Error("subject_entry_cleanup_failed");
        await checkProject();
        mark("measure-project-cleanup");
        const archived = await owner("projects.update", { path, body: { name, archived: true } });
        if (archived.id !== id || archived.name !== name || archived.workspaceId !== scope || !archived.archived) {
            throw new Error("subject_project_cleanup_failed");
        }
        await owner("projects.delete", { path });
        if (supplement) await wait(SUPPLEMENT_CLEANUP_SETTLE_MS);
        await absent();
    }
    mark("measure-settings-confirmed");
    const final = await owner("workspaces.get");
    confirmSettings(ctx, final);
    measureScope({ ...ctx, workspace: final });
    const counts = { supported: 0, restricted: 0, unknown: 0, mismatches: 0 };
    for (const { row, status, predicted } of observations) {
        counts[status]++;
        if (status !== "unknown") row.case = verify ? "measure-verified" : "probe";
        else if (supplement) row.case = "core-unconfirmed";
        if (verify && status !== "unknown" && predicted.status !== status) counts.mismatches++;
    }
    if (counts.mismatches) throw new Error("measure_predictions_changed");
    return counts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const flags = process.argv.slice(2);
    if (!flags.length) {
        await runElevation("reports", "measures", probeMeasures).catch(failRun);
    } else if (flags.length === 1 && ["--comparison", "--rounded", "--amounts", "--summary-order", "--amounts-readonly",
        "--summary-order-readonly"].includes(flags[0])) {
        const mode = flags[0].slice(2);
        const { execute, beforeRequest } = createComparisonMeasureProbe(mode);
        await runElevation("reports", "measures-" + mode, async (ctx) => {
            console.info("Measure comparison", await execute(ctx));
        }, { beforeRequest }).catch(failRun);
    } else if (flags.includes("--subjects") && flags.every((flag) => ["--subjects", "--verify"].includes(flag))) {
        const verify = flags.includes("--verify");
        const { execute, beforeRequest } = createSubjectMeasureProbe(verify);
        await runElevation("reports", verify ? "measures-subjects-verify" : "measures-subjects", async (ctx) => {
            console.info("Report subject observations", await execute(ctx));
        }, { beforeRequest }).catch(failRun);
    } else failRun(new Error("invalid_measure_flags"));
}
