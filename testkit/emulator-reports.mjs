// The report replies of the twin, computed from its state. The rules and shapes come from the complete replies in
// spec/evidence/recordings/report-surface-*.json (row.case names the request) unless a comment names another file.
import { overdue } from "./emulator-automatic-entries.mjs";
import { administers, holdsRole } from "./emulator-controls.mjs";
import { daysOff } from "./emulator-days-off.mjs";
import { listedFields, workingTime } from "./emulator-member-profiles.mjs";
import { heldByInvoice } from "./emulator-money.mjs";
import { membershipState } from "./emulator-people-rules.mjs";
import { approvalColumns, approvalOf, inApprovalState, numbered, recordedFormats } from "./emulator-report-approvals.mjs";
import { weekdays } from "./emulator-report-rules.mjs";
import {
    billableFilter, idFilter, localDate, localTime, lockedAt, peopleFilter, profile, readRequest, reportCurrencies, reportRange, reportRows, rowInterval, tagFilter, withinSecond,
    ratesShown, unrecordedField,
} from "./emulator-report-entries.mjs";
import { plain, refused, text, weekStartOf } from "./emulator-values.mjs";
import { pickColor, projectColor } from "./entry-shapes.mjs";
import { defaultReportPageSize, maxReportPageSize, skippedTime, zoneOffsetMs } from "./report-rows.mjs";

const day = 86_400_000;
const total = (rows, part) => rows.reduce((sum, row) => sum + part(row), 0);
const lower = (value) => String(value ?? "").toLowerCase();
const order = (a, b) => (a > b) - (a < b);
const wholePage = ({ page, pageSize }) => [page, pageSize].every((value) => Number.isSafeInteger(value) && value > 0);
const instantOf = (date) => date + "T00:00:00.000Z";

/** Clockify gives a group without a colour of its own one of these. No recording shows how it picks; the twin picks by ID. */
const palette = ["#F44336", "#FF9800", "#FBC02D", "#8BC34A", "#009688", "#03A9F4", "#536DFE", "#AA00FF", "#F48FB1", "#8D6E63"];
const noColor = "#C6D2D9";
const colorOf = (id) => pickColor(id, palette);
const colorOfProject = (project) => project ? projectColor(project) : noColor;

/** Amounts per currency in workspace order. Each currency is added separately and never converted. */
const byCurrency = (rows, measure, codes, round = (value) => value) => codes.filter((code) => rows.some((row) => row.currency === code))
    .map((currency) => ({ currency, amount: round(total(rows.filter((row) => row.currency === currency), (row) => row.values[measure])) }));

function reportTotals(rows, { measures, hidden, codes }) {
    if (!rows.length) return null;
    const value = (measure) => total(rows, (row) => row.values[measure]);
    return {
        _id: "", totalTime: total(rows, (row) => row.seconds), entriesCount: rows.length,
        totalBillableTime: measures.includes("EARNED") ? total(rows, (row) => row.billable ? row.seconds : 0) : 0,
        amounts: hidden ? [] : measures.map((type) => ({ type, value: value(type), amountByCurrency: byCurrency(rows, type, codes, Math.round) })),
        numOfCurrencies: codes.length, totalAmount: hidden ? 0 : value(measures[0]),
        totalAmountByCurrency: hidden ? {} : byCurrency(rows, measures[0], codes),
    };
}

/** A group's time and amounts: whole display amounts beside the unrounded amount of the first measure. */
function groupAmounts(rows, { measures, hidden, codes }) {
    const value = (measure) => total(rows, (row) => row.values[measure]);
    return { duration: total(rows, (row) => row.seconds), ...(hidden ? { amounts: [] } : { amount: value(measures[0]),
        amounts: measures.map((type) => ({ type, value: Math.round(value(type)), amountByCurrency: byCurrency(rows, type, codes, Math.round) })) }) };
}

// Detailed report.

const detailOrders = {
    ID: (row) => [row.entry.id], NATURAL: (row) => [row.entry.id], DATE: (row) => [row.start, row.entry.id], ZONED_DATE: (row) => [row.start, row.entry.id],
    DESCRIPTION: (row) => [lower(row.entry.description), row.entry.id], DURATION: (row) => [row.seconds, row.entry.id],
    USER: (row) => [lower(row.user.name), row.entry.id],
};
const compareKeys = (a, b) => a.reduce((result, value, index) => result || order(value, b[index]), 0);

const fieldsOfPeople = ({ state }) => state.customFields.filter(({ entityType }) => entityType === "USER");
/**
 * What a row shows of its person: the value that each field of people has now, also a field that is hidden, inactive or younger than the record
 * (live-user-field-values.json rows 24 to 26 and 33 to 50).
 */
const valuesOfPerson = (userId, state) => listedFields(userId, state).map(({ customFieldId, value }) => ({ customFieldId, value }));
/** Why the twin does not know these values: recorded are null and the default of a TXT field, and nobody had a value of his own. */
function unrecordedPerson(shown, ctx) {
    const fields = fieldsOfPeople(ctx), { memberProfiles } = ctx.state;
    if (shown.length && fields.some(({ type, workspaceDefaultValue }) => type !== "TXT" && workspaceDefaultValue != null)) {
        return refused("A report row is recorded with the default of a field of people only for the type TXT.", "seed.customFields");
    }
    const own = ({ user }) => {
        const saved = memberProfiles.find(({ id }) => id === user.id), field = fields.find(({ id }) => id === saved?.customFieldId);
        return field && (saved.value ?? field.workspaceDefaultValue) != null;
    };
    return shown.some(own) ? refused("No recording shows a report row of a person who has a value of his own in a custom field.", "seed.memberProfiles") : undefined;
}

/** An entry without tags shows the list that it holds: [] in reports.json row 33, null in report-surface-detailed.json. */
function detailRow(row, approval, request, ctx, shown) {
    const { entry, project, client, task, tags, user, values, rate, cost } = row, { hidden, measures } = request;
    const own = (entry.customFieldValues ?? []).map(({ customFieldId, value = null }) => ({ customFieldId, value: typeof value === "number" ? String(value) : value }));
    const ofPerson = valuesOfPerson(entry.userId, ctx.state);
    return {
        _id: entry.id, description: entry.description ?? "", userId: entry.userId, timeInterval: rowInterval(row, request.timeZone), billable: row.billable,
        projectId: entry.projectId ?? null, taskId: entry.taskId ?? null, type: entry.type ?? "REGULAR", isLocked: row.locked,
        currency: row.currency, ...(tags.length ? { tags: tags.map(({ id, name }) => ({ name, _id: id })) } : { tagIds: entry.tagIds ?? null }),
        ...(!hidden && { amount: Math.round(values[measures[0]]), ...(measures[0] !== "PROFIT" && { rate: measures[0] === "COST" ? cost : rate }),
            earnedAmount: values.EARNED, earnedRate: rate, costAmount: values.COST, costRate: cost, profitAmount: values.PROFIT }),
        userName: user.name, userEmail: user.email,
        // Clockify adds these two to every row as soon as one row of the reply has a value for them.
        ...(shown.some((other) => other.invoicing) && { invoicingInfo: row.invoicing ?? {} }),
        ...(shown.some((other) => other.task) && { taskName: task?.name ?? null }),
        ...(project && { projectName: project.name, projectColor: colorOfProject(project), clientName: client?.name ?? "", clientId: project.clientId ?? "" }),
        // The values of the entry itself, which has none for a field that was made later (report-surface-attendance-expenses-shared.json row 70,
        // live-inactive-field-link.json rows 16 to 29). No recorded list is empty: without a value the row has no list (reports.json row 33).
        ...(own.length && { customFields: own }), ...(ofPerson.length && { userCustomFields: ofPerson }), ...approval,
    };
}

/** The approval columns of each row on the page, or the reason why one of them has none. */
function shownApprovals(shown, timeZone, body, ctx, held) {
    const columns = shown.map(({ approval }) => approvalColumns(approval, { timeZone, body, settings: profile(ctx) }, held));
    return columns.find((item) => typeof item === "string") ?? columns;
}

function detailedReport(body, page, headers, ctx) {
    const request = readRequest(body, ctx, { ...recordedFormats, userCustomFields: true });
    if (typeof request === "string") return request;
    const { page: number = 1, pageSize = defaultReportPageSize, sortColumn = "DATE", options, auditFilter, ...extra } = body.detailedFilter;
    // A page of 0 or -1 is the first one, and a page size of 0 gives all 8 entries of the recorded report (reports.json rows 38, 43 and 44).
    const window = { page: [0, -1].includes(number) ? 1 : number, pageSize: pageSize === 0 ? defaultReportPageSize : pageSize };
    // Clockify ignores types here, as it does in the body (live-break-reports.json rows 15 to 22).
    const unknown = Object.keys(extra).find((name) => name !== "types");
    if (unknown) return refused("No recording covers this key of detailedFilter.", "body.detailedFilter." + unknown);
    if (!wholePage(window)) return refused("detailedFilter is recorded with whole numbers: a page from -1 and a pageSize from 0.", "body.detailedFilter");
    if (options != null && !["EXCLUDE", "CALCULATE"].includes(options.totals)) return refused("Recorded options are totals EXCLUDE and CALCULATE.", "body.detailedFilter.options");
    const { withoutTask, withoutProject, duration, durationShorter } = auditFilter ?? {};
    if (duration != null && !Number.isSafeInteger(duration)) return refused("An audit filter is recorded with a whole number of seconds.", "body.detailedFilter.auditFilter.duration");
    const key = detailOrders[sortColumn];
    if (!key) return refused("No recording sorts a detailed report by " + sortColumn + ". Leave sortColumn out for the order by date.", "body.detailedFilter.sortColumn");
    const all = reportRows(body, request, ctx);
    if (typeof all === "string") return all;
    const rows = all.filter((row) => (duration == null || row.seconds < duration === durationShorter) && !(withoutTask && row.task) && !(withoutProject && row.project));
    if (pageSize === 0 && (window.page > 1 || rows.length > defaultReportPageSize)) {
        return refused("A pageSize of 0 is recorded for the first page of a report with 8 entries. Nothing shows a later page, or how many entries it gives of more than " +
            defaultReportPageSize + ".", "body.detailedFilter.pageSize");
    }
    rows.sort((a, b) => compareKeys(key(a), key(b)));
    if (request.descending) rows.reverse();
    const shown = page(rows, false, window, maxReportPageSize);
    const approvals = unrecordedPerson(shown, ctx) ?? shownApprovals(shown, request.timeZone, body, ctx, "TIMESHEET");
    if (typeof approvals === "string") return approvals;
    // The recorded rows without one of the two lists come from a workspace without any custom field.
    if (ctx.state.customFields.length && (!fieldsOfPeople(ctx).length || shown.some(({ entry }) => !entry.customFieldValues?.length))) headers["X-Clockify-Emulator-Evidence"] = "inferred";
    if (rows.some(({ start, end }) => withinSecond(start, end)) && (rows.length > 1 || request.timeZone !== "UTC" || request.round)) headers["X-Clockify-Emulator-Evidence"] = "inferred";
    return { totals: [options?.totals === "EXCLUDE" ? null : reportTotals(rows, request)],
        timeentries: shown.map((row, index) => detailRow(row, approvals[index], request, ctx, shown)) };
}

// Summary report. Each kind of group names its record (key), the text that orders it, and its own fields.

const monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const longDay = (date) => monthNames[Number(date.slice(5, 7)) - 1] + " " + Number(date.slice(8));
export const shift = (date, days) => new Date(Date.parse(date) + days * day).toISOString().slice(0, 10);
const named = (name) => ({ name, nameLowerCase: lower(name) });

/** The first and the last day of the week that holds a date. */
export function weekOf(date, weekStart) {
    const first = shift(date, -((new Date(date).getUTCDay() + 6 - weekdays.indexOf(weekStart) + 7) % 7));
    return [first, shift(first, 6)];
}
/** The name of a week from its first and its last day: "01/05/2017 - 07/05/2017". */
const weekName = (week) => week.map((date) => date.split("-").reverse().join("/")).join(" - ");

/** A user without a group sorts after every name: he comes first in the default, descending order. */
const highest = "\uffff";

// groupLevel gives each group the fields of its latest entry. So the group without a task names the project of that entry, and an entry without a project
// leaves out every field of a project, also the empty name that the group without a client has otherwise (live-settings-no-project.json rows 37 and 40 to
// 42, live-group-without-client.json rows 15 to 21).
const groupKinds = {
    PROJECT: (row, { inClient }) => ({ key: row.project?.id ?? null, sort: row.project ? lower(row.project.name) : null, fields: { currency: row.currency,
        ...(row.project ? named(row.project.name) : { nameLowerCase: "" }), color: colorOfProject(row.project), ...(inClient ? { clientName: null } : row.project && { clientName: row.client?.name ?? "" }) } }),
    CLIENT: (row) => ({ key: row.client?.id ?? "", sort: lower(row.client?.name), fields: { currency: row.currency,
        ...(row.project && named(row.client?.name ?? "")), color: row.client ? colorOf(row.client.id) : noColor } }),
    TASK: (row) => ({ key: row.task?.id ?? null, sort: row.task ? lower(row.task.name) : null, fields: { currency: row.currency,
        ...(row.task ? named(row.task.name) : { nameLowerCase: "" }), ...(row.project && { projectName: row.project.name, projectColor: colorOfProject(row.project), clientName: row.client?.name ?? "" }),
        color: row.task ? colorOf(row.task.id) : noColor } }),
    USER: (row) => ({ key: row.user.id, sort: lower(row.user.name), fields: { hasMembership: true, ...named(row.user.name),
        sortingField: "1-name", color: colorOf(row.user.id) } }),
    TAG: (row) => {
        const name = row.tags.map((tag) => tag.name).join(", ");
        return { key: row.tags.length ? row.tags.map((tag) => tag.id) : null, sort: row.tags.length ? lower(name) : null,
            fields: { ...named(name), color: row.tags.length ? colorOf(row.tags[0].id) : noColor } };
    },
    USER_GROUP: (row, _request, { state }) => {
        const groups = state.groups.filter((group) => group.userIds?.includes(row.user.id)), name = groups.map((group) => group.name).join(", ");
        return { key: groups.map((group) => group.id), sort: groups.length ? lower(groups[0].name) : highest, fields: { name, color: groups.length ? colorOf(groups[0].id) : noColor } };
    },
    DATE: (row, { timeZone }) => {
        const date = localDate(row.start, timeZone);
        return { key: date, sort: date, fields: { name: date, color: colorOf(date) } };
    },
    WEEK: (row, { timeZone }, ctx) => {
        const { dateFormat } = profile(ctx), weekStart = weekStartOf(ctx.userId, ctx.state);
        if (!weekdays.includes(weekStart) || dateFormat !== "DD/MM/YYYY") {
            return refused("A group by week needs the caller's weekStart, and the date format DD/MM/YYYY in the caller's settings.", "seed.users");
        }
        const week = weekOf(localDate(row.start, timeZone), weekStart), name = weekName(week);
        return { key: name, sort: week[0], fields: { name, sortId: week.join(" - ").replaceAll("-", "/").replace(" / ", " - "), color: colorOf(name) } };
    },
    MONTH: (row, { timeZone, from, to }) => {
        const month = localDate(row.start, timeZone).slice(0, 7), next = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).toISOString().slice(0, 10);
        const [first, last] = [localDate(from, timeZone), localDate(to, timeZone)];
        const start = first > month + "-01" ? first : month + "-01", end = last < next ? last : next;
        const name = longDay(start) + " - " + longDay(end) + ", " + month.slice(0, 4);
        return { key: name, sort: month, fields: { name, monthSortValue: month, color: colorOf(name) } };
    },
    // The order counts an end mark after the text: in live-break-reports.json row 8 "work" comes before "work-free", and no text at all comes first.
    TIMEENTRY: (row) => ({ key: row.entry.description ?? "", sort: (row.entry.description ?? "") + highest, fields: { name: row.entry.description ?? "",
        color: row.entry.description ? colorOf(row.entry.description) : noColor } }),
};

/** One level of groups. Groups without a record sort before every name, so they come last in the default, descending order. */
function groupLevel(rows, kinds, request, ctx, parents, counts, depth = 0) {
    const [kind, ...rest] = kinds, groups = new Map();
    for (const row of rows.toSorted((a, b) => b.start - a.start)) {
        const group = groupKinds[kind](row, { ...request, inClient: "CLIENT" in parents }, ctx);
        if (typeof group === "string") return group;
        const id = JSON.stringify(group.key);
        if (!groups.has(id)) groups.set(id, { ...group, rows: [] });
        const items = groups.get(id).rows;
        items.push(row);
        // No recording has a group without a client whose latest entry has a project while an older one has none. Its name is inferred.
        if (kind === "CLIENT" && !row.project && items[0].project) request.headers["X-Clockify-Emulator-Evidence"] = "inferred";
    }
    const list = [...groups.values()].map((group) => ({ ...group, ...groupAmounts(group.rows, request) }));
    const { sortColumn = "GROUP", descending } = request;
    const byGroup = (a, b) => (a.sort !== null) - (b.sort !== null) || order(a.sort, b.sort) || order(JSON.stringify(a.key), JSON.stringify(b.key));
    const column = { GROUP: () => 0, DURATION: (row) => row.duration, AMOUNT: (row) => row.amount ?? 0 }[sortColumn];
    list.sort((a, b) => column(a) - column(b) || byGroup(a, b));
    if (descending) list.reverse();
    counts[depth] = (counts[depth] ?? 0) + list.length;
    const result = [];
    for (const { key, sort, fields, rows: items, duration, amount, amounts } of list) {
        const path = { ...parents, [kind]: key };
        const children = rest.length ? groupLevel(items, rest, request, ctx, path, counts, depth + 1) : undefined;
        if (typeof children === "string") return children;
        const sorted = !request.hidden && (kind === "TAG" || sortColumn === "AMOUNT");
        result.push({ _id: kind === "TIMEENTRY" ? path : key, ...fields, ...(["PROJECT", "TIMEENTRY"].includes(kind) && { workspaceCurrencyCode: request.codes[0] }),
            duration, amounts, ...(amount !== undefined && { amount }), ...(sorted && { sortValue: amount }), ...(children && { children }) });
        void sort;
    }
    return result;
}

/**
 * The older form of a summary, which a link gives for an empty exportType: the days with time as a chart, the latest first, the project as a donut chart, and
 * its estimate. Both recorded links have one project without an estimate, and show what was earned (live-empty-filters.json row 217, live-small-gaps.json row 25).
 */
function olderForm({ totals, groupTotals, groupOne }, rows, request, kinds, headers, { workspaceId }) {
    const project = groupOne.length === 1 && rows[0].project;
    if (kinds.join() !== "PROJECT" || !project || [project.timeEstimate, project.budgetEstimate].some((estimate) => estimate?.active) || request.measures.join() !== "EARNED") {
        return refused("With an empty exportType a link is recorded for a summary by project that has one project without an estimate, and shows what was earned.", "query.exportType");
    }
    const days = [...Map.groupBy(rows, (row) => localDate(row.start, request.timeZone))].sort(([a], [b]) => order(b, a));
    const chart = days.map(([date, items]) => {
        const { totalTime, totalBillableTime, totalAmount, totalAmountByCurrency } = reportTotals(items, request);
        return { _id: date, currencySet: totalAmountByCurrency.map(({ currency }) => currency), totalTime, totalBillableTime, entriesCount: 0,
            earned: totalAmount, earnedByCurrency: totalAmountByCurrency, totalAmount, totalAmountByCurrency, workspaceId };
    });
    // The recorded days have an amount each, and the later one has more time. The recorded entries have the same date in UTC.
    if (chart.some(({ totalAmount, totalTime }, index) => !totalAmount || totalTime >= chart[index - 1]?.totalTime) ||
        rows.some((row) => localDate(row.start, "UTC") !== localDate(row.start, request.timeZone))) headers["X-Clockify-Emulator-Evidence"] = "inferred";
    return { totals, chart, donutChart: groupOne.map(({ duration, _id, name, color, clientName }) => ({ duration, _id, name, color, clientName })), groupTotals,
        groupOne: groupOne.map((group) => ({ ...group, estimate: { amount: 0, type: "NONE" } })) };
}

/** Why a report has no names for its days, weeks or months: a format or a locale may write them, and no recording shows them with a number for one. */
function unnamedDates(body, groups) {
    const [key] = groups.some((name) => ["DATE", "WEEK", "MONTH"].includes(name)) ? numbered(body) : [];
    return key && refused("No recording shows the name of a day, a week or a month with a number for " + key + ".", "body." + key);
}

function summaryReport(body, headers, ctx, older) {
    const request = readRequest(body, ctx);
    if (typeof request === "string") return request;
    const { groups, sortColumn = "GROUP", summaryChartType, ...extra } = body.summaryFilter, unnamed = unnamedDates(body, groups);
    if (unnamed) return unnamed;
    void summaryChartType;
    if (Object.keys(extra).length || !["GROUP", "DURATION", "AMOUNT"].includes(sortColumn)) {
        return refused("summaryFilter is recorded with groups, summaryChartType, and sortColumn GROUP, DURATION or AMOUNT.", "body.summaryFilter");
    }
    const rows = reportRows(body, request, ctx, request.hidden ? [] : ratesShown(request));
    if (typeof rows === "string") return rows;
    if (!rows.length) {
        return older ? refused("No recording opens an empty report with an empty exportType.", "query.exportType") : { totals: [], donutChart: [], groupTotals: {}, groupOne: [] };
    }
    if (rows.some(({ start, end }) => withinSecond(start, end))) headers["X-Clockify-Emulator-Evidence"] = "inferred";
    const counts = [], groupOne = groupLevel(rows, groups, { ...request, sortColumn, headers }, ctx, {}, counts);
    if (typeof groupOne === "string") return groupOne;
    const names = ["groupOneTotalCount", "groupTwoTotalCount", "groupThreeTotalCount"];
    const result = { totals: [reportTotals(rows, request)], donutChart: [], groupTotals: Object.fromEntries(counts.map((count, index) => [names[index], count])), groupOne };
    return older ? olderForm(result, rows, request, groups, headers, ctx) : result;
}

// Weekly report.

/**
 * A row per user or project, its projects or users, and seven day cells. A child's cell counts every entry. The cell of
 * a parent and of the totals counts a day only when that day has an amount, or when the request hides amounts.
 */
function weeklyReport(body, headers, ctx) {
    const request = readRequest(body, ctx);
    if (typeof request === "string") return request;
    const { timeZone, from, measures, hidden, visible, codes } = request, measure = measures[0];
    const rows = reportRows(body, request, ctx, visible ? ratesShown(request) : []);
    if (typeof rows === "string") return rows;
    if (rows.some(({ start, end }) => withinSecond(start, end))) headers["X-Clockify-Emulator-Evidence"] = "inferred";
    const dayOf = new Map(rows.map((row) => [row, localDate(row.start, timeZone)]));
    const first = localDate(from, timeZone), dates = Array.from({ length: 7 }, (_, index) => shift(first, index));
    // The end belongs to the range. An entry that starts at midnight of the eighth day counts in the totals and in its group, and only totalsByDay gets
    // an eighth day for it (live-attendance-more.json row 61).
    const later = [...new Set(dayOf.values())].filter((date) => !dates.includes(date));
    const label = (list) => visible ? list : list.map((item) => ({ ...item, currency: null, amount: 0 }));
    const cells = (items, { nested = false, totals = false } = {}) => (totals ? [...dates, ...later] : dates).map((date) => {
        const inDay = items.filter((row) => dayOf.get(row) === date), amount = total(inDay, (row) => row.values[measure]);
        if (!inDay.length || !(nested || hidden || amount !== 0)) return { date, duration: 0, amount: 0, ...(totals && { amountByCurrency: [] }) };
        return { date, duration: total(inDay, (row) => row.seconds), amount: visible ? Math.round(amount) : 0,
            amountByCurrency: label(byCurrency(inDay, measure, codes, Math.round)) };
    });
    // The group without a project has no fields of its own: reads-uncalled-admin.json row 2.
    const fields = { USER: ({ user }) => ({ _id: user.id, ...named(user.name) }), PROJECT: ({ project, client }) => project
        ? { _id: project.id, ...named(project.name), color: colorOfProject(project), clientName: client?.name ?? "" } : { _id: null } };
    const group = (items, kind, options) => ({ ...fields[kind](items[0]), ...groupAmounts(items, request),
        ...(hidden && visible && { amount: total(items, (row) => row.values[measure]) }), days: cells(items, options) });
    const split = (items, kind) => {
        const list = [...Map.groupBy(items, (row) => (kind === "USER" ? row.user.id : row.project?.id) ?? null).values()];
        const name = ([row]) => kind === "USER" ? lower(row.user.name) : row.project ? lower(row.project.name) : "";
        const turn = request.descending ? -1 : 1;
        return list.sort((a, b) => turn * order(name(a), name(b)) || order(fields[kind](a[0])._id, fields[kind](b[0])._id));
    };
    const outer = body.weeklyFilter.group, inner = outer === "USER" ? "PROJECT" : "USER";
    return { totals: [reportTotals(rows, request)], totalsByDay: cells(rows, { totals: true }),
        groupOne: split(rows, outer).map((items) => ({ ...group(items, outer), children: split(items, inner).map((part) => group(part, inner, { nested: true })) })) };
}

// Expense report.

/** The columns of an exported report, which every reply lists. Clockify gives them in two orders that alternate within one recording (live-empty-report-filters.json rows 40 and 41). */
const exportFields = ["DATE", "TIME", "USER", "EMAIL", "PROJECT", "CLIENT", "TASK", "CATEGORY", "CATEGORY_UNIT", "CATEGORY_NO_OF_UNITS", "NOTE", "BILLABLE",
    "AMOUNT", "EXPENSE_TOTAL", "BILLABLE_TOTAL", "INVOICED", "INVOICE_ID", "RECEIPTS", "APPROVAL", "APPROVED_BY", "DATE_OF_APPROVAL", "DATE_OF_CREATION"];
/** An ID as the expense report writes it: the time of creation that its first eight digits hold, in seconds and in milliseconds (reads-uncalled-admin.json row 5; the recordings mask the IDs). */
const idParts = (id) => {
    const timestamp = /^[\da-f]{24}$/i.test(id) ? Number.parseInt(id.slice(0, 8), 16) : undefined;
    return timestamp === undefined ? undefined : { timestamp, date: timestamp * 1000 };
};
const expenseOrders = {
    ID: (row) => [row.expense.id], DATE: (row) => [row.at, row.expense.id], AMOUNT: (row) => [row.expense.total, row.at, row.expense.id],
    PROJECT: (row) => [lower(row.project?.name), row.at, row.expense.id], USER: (row) => [lower(row.user.name), row.at, row.expense.id],
    CATEGORY: (row) => [lower(row.category.name), row.at, row.expense.id],
};

function expenseRow({ expense, user, project, client, task, category, invoice, locked }, approval, currency, { state, workspaceId }) {
    const { id, userId, date, projectId, taskId, categoryId, notes, billable, fileId, quantity, total: amount } = expense;
    // Clockify gives the file ID as the file's address, and two empty texts without a file (live-submissions.json row 11). A seeded expense
    // names its file in fileName.
    const fileName = state.receipts?.get(fileId)?.name ?? expense.fileName, ofPerson = valuesOfPerson(userId, state);
    return {
        _id: id, workspaceId, userId, date, projectId: projectId || null, taskId: taskId || null, categoryId, notes: notes ?? "", billable: billable === true,
        fileId: fileId || "", fileUrl: fileId || "", ...(fileId && fileName && { fileName }), quantity, fileNameUrl: "", userName: user.name, userEmail: user.email, userStatus: user.status,
        ...(task && { taskName: task.name }), ...(project && { projectName: project.name, projectColor: colorOfProject(project) }), ...(client && { clientName: client.name }),
        categoryName: category.name, categoryUnit: category.unit ?? "", categoryHasUnitPrice: category.hasUnitPrice === true, amount, isLocked: locked,
        // An import calls its expenses invoiced by hand, and its time entries not (live-invoiced.json rows 81 and 83).
        invoicingInfo: invoice ? { invoiceId: invoice.id, manuallyInvoiced: true, invoiceNumber: invoice.number } : { invoiceId: null, manuallyInvoiced: false }, ...approval, currency, ...(ofPerson.length && { userCustomFields: ofPerson }),
    };
}

/** Expenses of the range with a total for all of them. */
function expenseReport(body, page, ctx) {
    const { state, view, role, workspace } = ctx, window = { page: body.page ?? 1, pageSize: body.pageSize ?? defaultReportPageSize };
    const unrecorded = unrecordedField(body, { dateRangeType: true }, numbered(body, ["userLocale"])), range = unrecorded ?? reportRange(body, ctx), codes = reportCurrencies(ctx);
    const reason = [range, codes].find((item) => typeof item === "string");
    if (reason) return reason;
    if (!wholePage(window)) return refused("An expense report needs a page and pageSize of 1 or more.", "body.page");
    // The setting hides no expense from a member or a team manager (live-settings-entries.json rows 43, 48, 53, 76, 81 and 86).
    if (role === "project_manager" && workspace.workspaceSettings.onlyAdminsSeeAllTimeEntries === true) {
        return refused("No recording shows the expenses that a project manager sees when only admins see all time entries.", "settings.onlyAdminsSeeAllTimeEntries");
    }
    // While only administrators change the billable status, a member's report has no column for it (live-settings-billable-expense.json rows 22 and 24).
    const hidesBillable = workspace.workspaceSettings.onlyAdminsCanChangeBillableStatus === true && !administers(role);
    if (hidesBillable && role !== "member") return refused("No recording shows the columns of a team manager or a project manager while only admins may change the billable status.", "settings.onlyAdminsCanChangeBillableStatus");
    const tests = ["projects", "clients", "tasks", "categories"].map((name) => idFilter(name, body[name])), people = peopleFilter(body, ctx), selected = billableFilter(body.billable);
    const invalid = [...tests, people, selected].find((test) => typeof test === "string");
    if (invalid) return invalid;
    const [inProject, inClient, inTask, inCategory] = tests, find = (rows, id) => rows.find((record) => record.id === id);
    const [projects, clients, tasks] = ["projects", "clients", "tasks"].map((table) => view.read(table)), note = lower(body.note);
    const rows = [];
    // The date of an expense is a day in UTC, whatever the time zone of the report (live-open-expense-days.json rows 23 to 26), and the preset of the dates changes
    // nothing (live-open-expense-presets.json row 16).
    const from = range.from + zoneOffsetMs(range.from, range.timeZone), to = range.to + zoneOffsetMs(range.to, range.timeZone);
    for (const expense of state.expenses) {
        const project = find(projects, expense.projectId), at = Date.parse(expense.date);
        const row = { expense, at, project, client: find(clients, project?.clientId), task: find(tasks, expense.taskId), user: find(state.users, expense.userId),
            category: find(state.expenseCategories, expense.categoryId), invoice: heldByInvoice(state, expense.id) };
        const kept = at >= from && at <= to && people(expense.userId) && inProject(expense.projectId || null) && inClient(project?.clientId || null) &&
            inTask(expense.taskId || null) && inCategory(expense.categoryId) && lower(expense.notes).includes(note) && (body.withoutNote !== true || !expense.notes) && selected(expense);
        if (!kept) continue;
        if (!row.user || !row.category || !Number.isFinite(expense.total)) return refused("Expense " + expense.id + " needs a known user and category, and a total.", "seed.expenses");
        if (expense.invoiced || expense.invoiceId) return refused("Expense " + expense.id + " is marked as invoiced; no recording shows its row.", "seed.expenses");
        const locked = lockedAt(at, expense.locked === true, "Expense " + expense.id, "expenses", ctx);
        if (typeof locked === "string") return locked;
        const approval = approvalOf(expense, ctx);
        if (typeof approval === "string") return approval;
        if (!["ALL", undefined, null].includes(body.invoicingState) && Boolean(row.invoice) !== (body.invoicingState === "INVOICED")) continue;
        if (inApprovalState(body.approvalState, approval)) rows.push({ ...row, approval, locked });
    }
    if (rows.length && numbered(body).length) return refused("The recorded expense report with a number for userLocale holds no expense.", "body.userLocale");
    const key = expenseOrders[body.sortColumn ?? "DATE"];
    if (!key) return refused("Recorded expense reports sort by ID, PROJECT, USER, CATEGORY, DATE or AMOUNT.", "body.sortColumn");
    rows.sort((a, b) => compareKeys(key(a), key(b)));
    if (body.sortOrder !== "ASCENDING") rows.reverse();
    const [currency] = codes, sum = (list) => total(list, (row) => row.expense.total), all = sum(rows), billable = sum(rows.filter((row) => row.expense.billable));
    const shown = page(rows, false, window, Infinity), approvals = unrecordedPerson(shown, ctx) ?? shownApprovals(shown, range.timeZone, body, ctx, "EXPENSE");
    if (typeof approvals === "string") return approvals;
    const currencies = codes.map((code) => ({ _id: idParts(ctx.workspace.currencies.find((row) => row.code === code).id), workspaceId: idParts(ctx.workspaceId), code }));
    return { totals: rows.length ? { _id: currency, expensesCount: rows.length, totalAmount: all, totalAmountBillable: billable, numOfCurrencies: codes.length,
        totalAmountByCurrency: [{ currency, amount: all }], totalAmountBillableByCurrency: [{ currency, amount: billable }], workspaceCurrencies: currencies } : {},
    expenses: shown.map((row, index) => expenseRow(row, approvals[index], currency, ctx)),
    reportName: null, exportFields: hidesBillable ? exportFields.filter((name) => name !== "BILLABLE") : exportFields, customFields: [] };
}

// Attendance report: one row for each person and day, or for each week while overtime is counted by the week. A day belongs to the time zone of
// the request (live-break-reports.json row 10), else to the one of the caller.

/** What the person's member profile says about the working week, else the workspace's settings, else Clockify's default of eight hours from Monday to Friday. */
function scheduleOf(user, { state, workspace }) {
    const { workCapacity, workingDays } = workspace.workspaceSettings;
    const time = workingTime(user.id, state, { workCapacity: workCapacity ?? "PT8H", workingDays });
    if (typeof time === "string") return time;
    return (date) => time.days.includes(weekdays[(new Date(date).getUTCDay() + 6) % 7]) ? time.seconds : 0;
}

/** Administrators see every active person, a team manager himself and the people he manages, and others themselves. */
function attendees(ctx) {
    const { state, role, userId } = ctx, active = state.users.filter((user) => user.status === "ACTIVE" && membershipState(user.id, ctx) === "ACTIVE");
    if (administers(role)) return active;
    if (!holdsRole(role, "team_manager")) return active.filter((user) => user.id === userId);
    const managed = state.users.find((user) => user.id === userId)?.roles?.find((item) => item?.role === "TEAM_MANAGER")?.entities;
    if (!Array.isArray(managed)) return refused("An attendance report of a team manager needs the people he manages: roles[].entities of the seeded caller.", "seed.users");
    const ids = new Set(managed.filter((item) => item.membershipStatus !== "INACTIVE").map((item) => item.id));
    return active.filter((user) => user.id === userId || ids.has(user.id));
}

/** Hours times 100, as an attendance filter counts them. */
const hundredths = (part) => (row) => part(row) / 36;
const clock = (key) => (row) => row[key]?.slice(11, 16) ?? null;
const undertime = (row) => row.remainingCapacity;
const attendanceFilters = {
    workFilters: hundredths((row) => row.totalDuration), breakFilters: hundredths((row) => row.break), overtimeFilters: hundredths((row) => row.overtime),
    undertimeFilters: hundredths(undertime), capacityFilters: hundredths((row) => row.capacity), balanceFilters: hundredths((row) => row.balance),
    startFilters: clock("zonedStart"), endFilters: clock("zonedEnd"),
};
const attendanceOrders = {
    USER: () => 0, DATE: (row) => row.date, WORK: (row) => row.totalDuration, BREAK: (row) => row.break, CAPACITY: (row) => row.capacity, OVERTIME: (row) => row.overtime,
    UNDERTIME: undertime, BALANCE: (row) => row.balance, TIME_OFF: (row) => row.timeOff, START: (row) => clock("zonedStart")(row) ?? "", END: (row) => clock("zonedEnd")(row) ?? "",
};
const comparisons = { LARGER_THAN: (a, b) => a > b, SMALLER_THAN: (a, b) => a < b, EXACTLY: (a, b) => a === b };

function attendanceFilter(filter) {
    const used = Object.keys(attendanceFilters).filter((name) => filter[name]?.length);
    const tests = used.map((name) => {
        const [{ filtrationType, value }] = filter[name], timed = /^(start|end)/.test(name);
        const wanted = timed ? value : Number(value), read = attendanceFilters[name];
        if (filter[name].length > 1 || !Object.hasOwn(comparisons, filtrationType) || (timed && (filtrationType === "EXACTLY" || !/^\d\d:\d\d$/.test(value)))) {
            return refused("An attendance filter is recorded with one comparison: LARGER_THAN, SMALLER_THAN or, for a duration, EXACTLY.", "body.attendanceFilter." + name);
        }
        return (row) => read(row) !== null && comparisons[filtrationType](read(row), wanted);
    });
    return tests.find((test) => typeof test === "string") ?? ((row) => tests.every((test) => test(row)));
}

/**
 * The entries that Clockify writes for a day off. Attendance counts them as time off and not as work, and they belong to the hours of the day
 * (live-time-off-entries.json row 52, live-attendance-more.json rows 67 and 69).
 */
const absences = ["TIME_OFF", "HOLIDAY"];

/** What the work of a day, or of a week, has above its capacity and lacks to it. */
const settled = ({ capacity, totalDuration }) => ({ overtime: Math.max(0, totalDuration - capacity), remainingCapacity: Math.max(0, capacity - totalDuration),
    balance: totalDuration - capacity });

/** The row of one day, or a reason. `off` is the time off of the day. More hours off than working time make the capacity negative (row 54). */
function attendanceDay(user, date, { full, off, entries, zone }) {
    if (off?.seconds && !full) return refused("No recording shows the attendance of hours off on a day without work.", "seed.timeOffRequests");
    const timeOff = off ? full * off.share + off.seconds : 0, written = entries.find((entry) => absences.includes(entry.type));
    if (written && !off) return refused("An entry of type " + written.type + " is recorded in attendance on a day with approved time off or a holiday.", "seed.entries");
    const capacity = full - timeOff, done = entries.filter((entry) => entry.timeInterval.end), at = (entry, key) => Date.parse(entry.timeInterval[key]);
    const seconds = (rows) => rows.reduce((sum, entry) => sum + Math.floor((at(entry, "end") - at(entry, "start")) / 1000), 0);
    const rests = seconds(done.filter((entry) => entry.type === "BREAK")), work = seconds(done.filter((entry) => !["BREAK", ...absences].includes(entry.type)));
    const edge = (pick, key) => done.length ? localTime(pick(...done.map((entry) => at(entry, key))), zone) : null;
    return { user, date, capacity, totalDuration: work, break: rests, timeOff, toil: 0, ...settled({ capacity, totalDuration: work }),
        hasRunningEntry: done.length < entries.length, zonedStart: edge(Math.min, "start"), zonedEnd: edge(Math.max, "end") };
}

const attendanceSums = ["capacity", "totalDuration", "break", "timeOff", "toil", "overtime", "remainingCapacity", "balance"];
const summed = (rows) => Object.fromEntries(attendanceSums.map((key) => [key, total(rows, (row) => row[key])]));

const groupHeads = {
    USER: ({ id, name }) => ({ _id: id, name, userName: name }),
    DATE: (date) => ({ _id: instantOf(date), date: instantOf(date), name: instantOf(date) }),
    WEEK: (date) => ({ _id: weekName([date, shift(date, 6)]), name: weekName([date, shift(date, 6)]) }),
};

/** The rows of each group with its key: people by name, weeks and days from the last to the first. */
const grouped = (rows, kind) => [...Map.groupBy(rows, (row) => kind === "USER" ? row.user : row.date)].sort(kind === "USER" ?
    ([a], [b]) => order(lower(a.name), lower(b.name)) || order(a.id, b.id) : ([a], [b]) => order(b, a));

/** The groups of an attendance report with overtime by the day. */
const attendanceGroups = (rows, [kind, inner], outer) => grouped(rows, kind).map(([key, items]) => ({
    ...groupHeads[kind](key), ...summed(items),
    ...((kind === "USER" || outer) && { hasRunningEntry: items.some((row) => row.hasRunningEntry) }), ...((kind === "DATE" || outer) && { match: true }),
    ...(outer && { zonedStart: items[0].zonedStart, zonedEnd: items[0].zonedEnd }),
    ...(inner && { children: attendanceGroups(items, [inner], kind) }),
}));

/**
 * The weeks of each person while overtime is counted by the week: seven days each from the first day of the report, whatever weekday that is.
 * Overtime, missing time and balance come from the whole week (live-settings-overtime.json rows 18 and 34).
 */
function personWeeks(rows, first) {
    const startOf = ({ date }) => shift(first, 7 * Math.floor((Date.parse(date) - Date.parse(first)) / day / 7));
    return [...Map.groupBy(rows, (row) => row.user.id + " " + startOf(row)).values()].map((days) => ({ user: days[0].user, date: startOf(days[0]), ...summed(days),
        ...settled(summed(days)), hasRunningEntry: days.some((row) => row.hasRunningEntry), days }));
}

/**
 * The groups of an attendance report with overtime by the week. A day has no overtime, missing time or balance of its own (rows 22 and 30), and only
 * the day of one person has a start and an end (live-settings-overtime-groups.json row 20).
 */
function weekGroups(weeks, [kind, ...inner], person = kind === "USER") {
    if (kind !== "DATE") {
        return grouped(weeks, kind).map(([key, items]) => ({ ...groupHeads[kind](key), ...summed(items), hasRunningEntry: items.some((week) => week.hasRunningEntry),
            ...(inner.length && { children: weekGroups(items, inner, person) }) }));
    }
    return grouped(weeks.flatMap((week) => week.days), kind).map(([date, days]) => {
        const { capacity, totalDuration, break: rest, timeOff } = summed(days), [{ hasRunningEntry, zonedStart, zonedEnd }] = days;
        return { ...groupHeads.DATE(date), capacity, totalDuration, break: rest, timeOff, toil: [], match: true, ...(person && { hasRunningEntry, zonedStart, zonedEnd }) };
    });
}

function attendanceReport(body, page, headers, ctx) {
    const { view, role, workspace } = ctx, settings = workspace.workspaceSettings, filter = body.attendanceFilter;
    const window = { page: filter.page ?? 1, pageSize: filter.pageSize ?? defaultReportPageSize };
    if (!wholePage(window)) return refused("attendanceFilter needs a page and pageSize of 1 or more.", "body.attendanceFilter");
    const zone = body.timeZone ?? profile(ctx).timeZone;
    // Only the people choose the rows here. Clockify takes every filter of the time and changes nothing for it: projects, clients, tasks, tags, description,
    // withoutDescription, customFields, approvalState and invoicingState (live-open-attendance-filters.json rows 21 to 33), billable
    // (live-attendance-by-billable.json rows 16 to 18) and a preset of dates (live-open-existing-reports.json rows 22 to 25).
    if (body.archived === true) return refused("No recording filters an attendance report by archived.", "body.archived");
    if (!text(zone)) return refused("Without timeZone an attendance report counts days in the time zone of the caller, and the seeded caller has none.", "body.timeZone");
    const period = settings.overtimeCalculationPeriod ?? "DAILY", weekly = period === "WEEKLY";
    if (!weekly && period !== "DAILY") return refused("An attendance report is recorded with overtime by the day and by the week.", "settings.overtimeCalculationPeriod");
    const people = attendees(ctx), chosen = peopleFilter(body, ctx), tags = tagFilter(body.tags), kept = attendanceFilter(filter), unrecorded = unrecordedField(body, { dateRangeType: true });
    const invalid = [unrecorded, people, chosen, tags, kept].find((item) => typeof item === "string");
    if (invalid) return invalid;
    // A project manager's own days are recorded for a request without groups or people: the row that answeredReport cites.
    const extra = role === "project_manager" && (weekly ? "settings.overtimeCalculationPeriod" : filter.groups?.length ? "body.attendanceFilter.groups" :
        ["body.users", "body.userGroups"].find((name) => body[name.slice(5)] != null));
    if (extra) return refused("No recording shows a project manager's attendance report with " + extra + ".", extra);
    // A member always gets his own days, whatever groups he asks for: report-surface-people.json.
    const oversees = administers(role) || holdsRole(role, "team_manager"), wanted = oversees && filter.groups?.length ? filter.groups : undefined;
    const recorded = weekly ? ["USER", "WEEK", "DATE"] : ["USER", "DATE"];
    if (wanted && (wanted.length > 2 || new Set(wanted).size !== wanted.length || !wanted.every((name) => recorded.includes(name)))) {
        return refused("Attendance groups are recorded with one or two different ones of " + recorded.join(", ") + ".", "body.attendanceFilter.groups");
    }
    const asked = wanted ?? (oversees && weekly ? ["WEEK"] : undefined), groups = asked ?? (oversees ? undefined : ["USER", ...(weekly ? ["WEEK"] : []), "DATE"]);
    const { sortColumn = "USER", hasTimeOff } = filter, unnamed = groups && unnamedDates(body, groups);
    if (unnamed) return unnamed;
    if (groups && (filter.sortColumn != null || body.sortOrder != null || weekly && hasTimeOff != null || Object.keys(attendanceFilters).some((name) => filter[name]?.length))) {
        return refused("No recording sorts or filters grouped attendance in this way.", "body.attendanceFilter");
    }
    if (weekly && (profile(ctx).dateFormat ?? "DD/MM/YYYY") !== "DD/MM/YYYY") {
        return refused("The names of weeks are recorded for a caller with the date format DD/MM/YYYY.", "seed.users");
    }
    const sorted = attendanceOrders[sortColumn];
    if (!sorted) return refused("No recording sorts attendance by " + sortColumn + ".", "body.attendanceFilter.sortColumn");
    const [first, last] = [body.dateRangeStart, body.dateRangeEnd].map((value) => value.slice(0, 10)), rows = [];
    const dates = Array.from({ length: Math.round((Date.parse(last) - Date.parse(first)) / day) + 1 }, (_, index) => shift(first, index));
    const byDay = Map.groupBy(view.read("entries"), (entry) => entry.userId + " " + localDate(Date.parse(entry.timeInterval.start), zone));
    const active = new Set(ctx.state.projects.filter((project) => !project.archived).map(({ id }) => id));
    for (const user of people.filter((person) => chosen(person.id))) {
        const capacity = scheduleOf(user, ctx), off = daysOff(user, dates, profile(ctx).timeZone ?? "UTC", ctx), unknown = [capacity, off].find((item) => typeof item === "string");
        if (unknown) return unknown;
        for (const date of dates) {
            const entries = byDay.get(user.id + " " + date) ?? [];
            if (entries.length > 1 && entries.some((entry) => !entry.timeInterval.end)) {
                return refused("No recording shows a day with a running timer and other entries.", "seed.entries");
            }
            // The entry of row 236 has a project that is not archived. In a detailed report the flag leaves out those of an archived one.
            if (body.archived === false && entries.some(({ projectId }) => !active.has(projectId))) {
                return refused("No recording shows whether an attendance report with archived false counts an entry without a project or of an archived one.", "body.archived");
            }
            if (entries.some(({ timeInterval: { start, end } }) => withinSecond(Date.parse(start), Date.parse(end)))) headers["X-Clockify-Emulator-Evidence"] = "inferred";
            const row = attendanceDay(user, date, { full: capacity(date), off: off.get(date), entries, zone });
            if (typeof row === "string") return row;
            // live-attendance-days.json rows 26 and 27: a Saturday inside an absence has no time off. A group adds the days that are left
            // (live-attendance-more.json rows 55 to 58).
            if (kept(row) && (hasTimeOff == null || hasTimeOff === row.timeOff > 0)) rows.push(row);
        }
    }
    if (!rows.length) return { totals: {}, ...(oversees && !asked ? { entities: page([], false, window, Infinity) } : { groupOne: page([], false, window, Infinity) }) };
    if (groups) {
        const counted = weekly ? personWeeks(rows, first) : rows, list = (weekly ? weekGroups : attendanceGroups)(counted, groups);
        return { totals: { ...summed(counted), entriesCount: asked ? list.length : counted.length }, groupOne: page(list, false, window, Infinity) };
    }
    const ascending = body.sortOrder === "ASCENDING", turn = ascending ? 1 : -1, byName = (a, b) => order(lower(a.user.name), lower(b.user.name)) || order(a.user.id, b.user.id);
    rows.sort((a, b) => (sortColumn === "USER" ? turn * byName(a, b) : turn * order(sorted(a), sorted(b)) || byName(a, b)) || order(b.date, a.date));
    return { totals: { ...summed(rows), entriesCount: rows.length, period: { start: first, end: last } },
        entities: page(rows, false, window, Infinity).map(({ user, date, ...row }) => ({ ...row, date: instantOf(date), name: user.name, userId: user.id, userName: user.name })) };
}

export function report({ kind, query, body, page, headers, older }, ctx) {
    if (Object.keys(query).length) return refused("Recorded reports send no query parameters.", "query." + Object.keys(query)[0]);
    if (!plain(body)) return refused("A report needs a body.", "body");
    const late = kind === "expenses" ? undefined : overdue(ctx.state, ctx.now());
    if (late) return refused(...late);
    const result = kind === "detailed" ? detailedReport(body, page, headers, ctx) :
        kind === "summary" ? summaryReport(body, headers, ctx, older) :
        kind === "weekly" ? weeklyReport(body, headers, ctx) :
        kind === "attendance" ? attendanceReport(body, page, headers, ctx) : expenseReport(body, page, ctx);
    if (typeof result === "object") {
        const { timeZone } = reportRange(body, ctx);
        if ([body.dateRangeStart, body.dateRangeEnd].some((bound) => skippedTime(bound, timeZone))) headers["X-Clockify-Emulator-Evidence"] = "inferred";
    }
    return result;
}
