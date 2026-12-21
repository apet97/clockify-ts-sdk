import { isDeepStrictEqual } from "node:util";
import { actorMatches, activeRosterUser, administers, holdsRole } from "./emulator-controls.mjs";
import { assertNever } from "./entry-shapes.mjs";
import { refused } from "./emulator-values.mjs";
import { maxAttendancePageSize, maxReportPage, maxReportPageSize, reportAmounts, reportGroup, reportRounder, reportTotals, wallClockInstant } from "./report-rows.mjs";

const recordedPageSize = 5;

const day = 86_400_000;
const tuesday = Date.parse("2026-12-01T00:00:00Z");
const minuteStart = "2026-12-01T10:00:00Z";
const minuteEnd = "2026-12-01T10:01:00Z";
const utc = (value, expected) => value === expected || value === expected.replace("Z", ".000Z");
const measures = ["HIDE_AMOUNT", "EARNED", "COST", "PROFIT"];
const text = (value) => typeof value === "string" && value.trim().length > 0 && value !== "redacted";
const zero = (rate) => rate?.currency === "USD" && rate.amount === 0;

function controlInput(verb, body, settings, role) {
    if (!["summary", "detailed", "weekly"].includes(verb) || !body ||
        settings.timeRoundingInReports !== false || typeof settings.onlyAdminsSeeBillableRates !== "boolean") return;
    const { amountShown, description, dateRangeStart, dateRangeEnd } = body;
    const userId = body.users?.ids?.[0], projectId = body.projects?.ids?.[0];
    const visible = administers(role) || !settings.onlyAdminsSeeBillableRates;
    const hidden = amountShown === "HIDE_AMOUNT";
    if (!text(description) || description === "Example" || !text(userId) || (body.projects && !text(projectId)) ||
        !measures.includes(amountShown) || (!hidden && !visible)) return;
    const start = verb === "weekly" ? tuesday - 2 * day : tuesday;
    const end = start + (verb === "weekly" ? 7 : 1) * day - 1;
    const iso = new Date(start).toISOString().replace(".000Z", "Z");
    if (!utc(dateRangeStart, iso) || dateRangeEnd !== new Date(end).toISOString()) return;
    const filters = {
        summary: { groups: ["PROJECT", projectId ? "USER" : "TASK"] },
        detailed: { page: 1, pageSize: recordedPageSize },
        weekly: { group: "USER", subgroup: "TIME" },
    };
    if (!isDeepStrictEqual(body, {
        amountShown, description, dateRangeStart, dateRangeEnd, rounding: false, timeZone: "UTC", exportType: "JSON",
        users: { ids: [userId], contains: "CONTAINS", status: "ALL" },
        ...(projectId && { projects: { ids: [projectId], contains: "CONTAINS" } }),
        [verb + "Filter"]: filters[verb],
    })) return;
    return { userId, projectId, visible, hidden, start, end, amountShown, description };
}

function totals({ hidden, amountShown }) {
    const usd = [{ currency: "USD", amount: 0 }];
    return {
        totalTime: 60, totalBillableTime: 0, entriesCount: 1, numOfCurrencies: 1,
        amounts: hidden ? [] : [{ type: amountShown, value: 0, amountByCurrency: usd }],
        totalAmount: 0, totalAmountByCurrency: hidden ? {} : usd,
    };
}

/** Record only visibility for the matching build receipt. Omit names, IDs and report contents. */
export function reportControl(verb, row, settings) {
    if (row.case !== "probe" || row.status !== 200 || row.method !== "POST") return;
    const input = controlInput(verb, row.request.body, settings, row.role);
    if (!input || input.amountShown !== row.entity?.measure) return;
    const report = row.response;
    if (report?.totals?.length !== 1) return;
    const total = { ...report.totals[0] };
    delete total._id;
    if (!isDeepStrictEqual(total, totals(input))) return;
    if (verb === "detailed") {
        const detail = report.timeentries?.[0];
        if (report.timeentries?.length !== 1 || row.lastPage !== true || detail.userId !== input.userId ||
            detail.timeInterval?.duration !== 60 || detail.billable !== false || detail.currency !== "USD" ||
            (input.hidden ? "amount" in detail : detail.amount !== 0 || detail.costRate !== 0)) return;
    } else {
        const group = report.groupOne?.[0];
        if (report.groupOne?.length !== 1 || group.duration !== 60 || group.children?.length !== 1 ||
            group.children[0].duration !== 60) return;
        if (verb === "weekly" && (Object.hasOwn(group, "amount") !== input.visible ||
            report.totalsByDay?.[2]?.duration !== (input.hidden ? 60 : 0) ||
            group.children[0].days?.[2]?.duration !== 60)) return;
    }
    return input.visible ? "visible" : "masked";
}

// Refusals measured with the owner and role API keys (spec/evidence/recordings/reports.json). Each answers before any
// modeled report: a page size past the server's limit, a detailed request without detailedFilter, a range bound
// with an offset other than Z, an unknown weekly subgroup, and an amount report for a role that may not see rates.
const invalidDate = "Invalid date! dateRangeStart and dateRangeEnd must be present; dateRangeStart and dateRangeEnd must be in ISO " +
    "date format [1996-03-15T23:59:59.999Z]";
const offsetBound = (value) => typeof value === "string" && /[+-]\d{2}:?\d{2}$/.test(value) && !/[+-]00:?00$/.test(value);
export function reportRefusal(action, body, role, settings) {
    if (!body || typeof body !== "object" || Array.isArray(body)) return;
    const verb = action.split(".")[1];
    if (["summary", "detailed", "weekly"].includes(verb) && (offsetBound(body.dateRangeStart) || offsetBound(body.dateRangeEnd))) {
        return { status: 400, code: 501, message: invalidDate };
    }
    if (verb === "detailed") {
        if (body.detailedFilter === undefined) return { status: 400, code: 501, message: "Please provide detailed filter." };
        if (Number.isSafeInteger(body.detailedFilter?.pageSize) && body.detailedFilter.pageSize > maxReportPageSize) {
            return { status: 400, code: 400, message: "Maximum page size is 1,000" };
        }
    }
    if (verb === "attendance" && Number.isSafeInteger(body.attendanceFilter?.pageSize) && body.attendanceFilter.pageSize > maxAttendancePageSize) {
        return { status: 400, code: 501, message: "Maximum page size is 201" };
    }
    const sub = body.weeklyFilter?.subgroup;
    if (verb === "weekly" && body.weeklyFilter?.group === "PROJECT" && typeof sub === "string" && sub === "EARNED") {
        return { status: 400, code: 501, message: "Invalid sub group name" };
    }
    if (["summary", "detailed"].includes(verb) && body.amountShown === "EARNED" && settings?.onlyAdminsSeeBillableRates === true &&
        ["team_manager", "project_manager", "member"].includes(role)) {
        return { status: 403, code: 403, message: "You don't have a permission for that action" };
    }
}

function fixture(input, { view, state, userId, role, workspaceId, workspace }) {
    const user = state.users.find((u) => u.id === input.userId);
    const actor = state.users.find((u) => u.id === userId);
    if (!actorMatches(actor, role) || !activeRosterUser(user) || workspace.currencies?.length !== 1 ||
        workspace.currencies[0].code !== "USD" || workspace.currencies[0].isDefault !== true) return;
    const rows = view.read("entries").filter((entry) => entry.userId === input.userId &&
        (!input.projectId || entry.projectId === input.projectId) &&
        typeof entry.description === "string" && entry.description.toLowerCase().includes(input.description.toLowerCase()) &&
        Date.parse(entry.timeInterval.start) <= input.end &&
        (entry.timeInterval.end == null || Date.parse(entry.timeInterval.end) > input.start));
    if (rows.length !== 1) return;
    const [entry] = rows, interval = entry.timeInterval;
    if (entry.workspaceId !== workspaceId || entry.description !== input.description ||
        entry.projectId !== (input.projectId ?? null) || entry.approved || entry.invoiced || entry.approvalRequestId ||
        entry.approvalStatus || entry.customFieldValues?.length ||
        entry.billable !== false || entry.type !== "REGULAR" || entry.isLocked !== false ||
        interval.duration !== "PT1M" || !utc(interval.start, minuteStart) || !utc(interval.end, minuteEnd) ||
        !["America/Los_Angeles", "Europe/Belgrade"].includes(interval.timeZone)) return;
    const masked = input.hidden && entry.hourlyRate == null && entry.hourlyRate === entry.costRate;
    if (!masked && (!zero(entry.hourlyRate) || !zero(entry.costRate))) return;
    const project = input.projectId && view.read("projects").find((p) => p.id === input.projectId);
    if (input.projectId && (!project || project.workspaceId !== workspaceId || !text(project.name) ||
        project.archived !== false || project.public !== true)) return;
    const tag = Array.isArray(entry.tagIds) && entry.tagIds.length === 1 &&
        view.read("tags").find((t) => t.id === entry.tagIds[0]);
    if (entry.tagIds !== null && (!tag || !text(tag.name) || tag.archived !== false)) return;
    if (entry.taskId !== null && (!project || !view.read("tasks").some((task) =>
        task.id === entry.taskId && task.projectId === project.id && task.status === "ACTIVE"))) return;
    if (project && Boolean(entry.taskId) !== Boolean(tag)) return;
    return { entry, user, tag, project };
}

function weeklyDays(start, includeTime, visible, all = false) {
    return Array.from({ length: 7 }, (_, i) => {
        const current = i === 2 && includeTime;
        const date = new Date(start + i * day).toISOString().slice(0, 10);
        const amounts = current ? [{ currency: visible ? "USD" : null, amount: 0 }] : [];
        return { date, duration: current ? 60 : 0, amount: 0, ...((current || all) && { amountByCurrency: amounts }) };
    });
}

const filters = ["users", "projects", "clients"];
const summaryGroups = [["PROJECT"], ["PROJECT", "USER"]];
const generalFields = ["dateRangeStart", "dateRangeEnd", "timeZone", "amountShown", "rounding", "exportType", "description", ...filters];
const recordedInstant = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
const wholeRate = (rate, codes) => codes.includes(rate?.currency) && Number.isSafeInteger(rate.amount) && rate.amount >= 0;
const stamp = (instant) => new Date(instant).toISOString().replace(".000Z", "Z");

function knownZone(timeZone) {
    try {
        return typeof timeZone === "string" && Boolean(new Intl.DateTimeFormat("en-US", { timeZone }));
    } catch {
        return false;
    }
}

function filterReason(name, filter) {
    const keys = name === "users" ? ["ids", "contains", "status"] : ["ids", "contains"];
    const extra = Array.isArray(filter?.ids) ? Object.keys(filter).find((key) => !keys.includes(key)) : undefined;
    if (extra !== undefined) {
        return refused("No recording covers the " + JSON.stringify(extra) + " key of the " + name + " filter.", "body." + name + "." + extra,
            keys.map(key => "body." + name + "." + key));
    }
    if (filter !== undefined && !(Array.isArray(filter?.ids) && filter.ids.length > 0 && filter.ids.every(text) &&
        filter.contains === "CONTAINS" && (filter.status === undefined || filter.status === "ALL"))) {
        return refused(name + " needs nonempty ids with contains CONTAINS" + (name === "users" ? " and an optional status ALL." : "."), "body." + name);
    }
}

function generalRequest(verb, body, { workspace, userId, role, state, environment }) {
    const modeled = environment?.decisions === "model";
    if (body.amounts !== undefined) {
        return refused("Recordings of the amounts field keep only totals, so its row, group and per-currency amounts are unrecorded.", "body.amounts");
    }
    const extra = Object.keys(body).find((key) => !generalFields.includes(key) && key !== verb + "Filter");
    if (extra !== undefined) {
        return refused("No recording covers the report field " + JSON.stringify(extra) + " outside the one-minute control.", "body." + extra,
            [...generalFields, verb + "Filter"].map(key => "body." + key));
    }
    const { dateRangeStart, dateRangeEnd, rounding = false, exportType = "JSON" } = body;
    // A request without a zone reads in the caller's profile zone, as the recorded entry offsets show.
    const timeZone = body.timeZone ?? (modeled ? state.users.find(user => user.id === userId)?.settings?.timeZone : undefined);
    const settings = workspace.workspaceSettings, measure = body.amountShown ?? "EARNED";
    if (exportType !== "JSON") return refused("Recorded reports use exportType JSON.", "body.exportType");
    if (!knownZone(timeZone)) return refused("A report needs an IANA timeZone; no recording shows the default zone.", "body.timeZone");
    if (![dateRangeStart, dateRangeEnd].every((value) => recordedInstant.test(value))) {
        return refused("dateRangeStart and dateRangeEnd need instants such as 2026-12-01T00:00:00Z.",
            "body.dateRange" + (recordedInstant.test(dateRangeStart) ? "End" : "Start"));
    }
    const from = wallClockInstant(dateRangeStart, timeZone), to = wallClockInstant(dateRangeEnd, timeZone);
    if (!(from <= to)) return refused("dateRangeStart must not follow dateRangeEnd.", "body.dateRangeStart");
    // A workspace that states no round rule uses Clockify's default, nearest 15 minutes (read live from the
    // developer workspace, whose recordings omit the rule).
    const rule = settings.round ?? (modeled ? { round: "Round to nearest", minutes: "15" } : undefined);
    const round = rounding === true ? reportRounder(rule) : undefined;
    if (typeof rounding !== "boolean" || (rounding && (!round || settings.timeRoundingInReports !== false))) {
        return refused("rounding is recorded only with timeRoundingInReports false and the round rules nearest 10, nearest 15, up 15 and down 15 minutes.",
            typeof rounding !== "boolean" ? "body.rounding" : round ? "settings.timeRoundingInReports" : "settings.round");
    }
    const invalid = filters.map((name) => filterReason(name, body[name])).find(Boolean);
    if (invalid) return invalid;
    const currencies = workspace.currencies ?? [];
    const defaults = currencies.filter(row => row.isDefault === true);
    if (defaults.length !== 1 || currencies.some(row => typeof row?.code !== "string")) {
        return "General reports need workspace currencies with exactly one default.";
    }
    if (body.description !== undefined && typeof body.description !== "string") return refused("description must be text.", "body.description");
    const own = body.users?.ids.length === 1 && body.users.ids[0] === userId;
    if (!administers(role) && !modeled && (!own || measure !== "HIDE_AMOUNT" || body.clients)) {
        return refused("A non-admin role has recorded general reports only for its own rows with HIDE_AMOUNT and no clients filter; " +
            "the rows it sees for other users are unrecorded.", "role");
    }
    // The default currency first, then the others in workspace order.
    const codes = [defaults[0].code, ...currencies.filter(row => row !== defaults[0]).map(row => row.code)];
    const visible = administers(role) || settings.onlyAdminsSeeBillableRates !== true;
    return { from, to, round, measure, currency: codes, description: body.description, visible };
}

// With only admins seeing all entries, a member sees its own entries and, when everyone may see public projects'
// entries, entries on public projects. A project manager also sees what its entry permission grants (all entries,
// or public projects' entries, as its scope states) and entries on projects it manages. A team manager sees them
// all, as recorded.
function seesEntry(entry, project, { role, userId, state, workspace, scope }) {
    const settings = workspace.workspaceSettings ?? {};
    if (settings.onlyAdminsSeeAllTimeEntries !== true || administers(role) || holdsRole(role, "team_manager") ||
        entry.userId === userId) return true;
    const manager = holdsRole(role, "project_manager");
    // A project manager's entry permission is a per-user grant the caller supplies in its scope. Without it the
    // previous answer stands: every entry.
    if (manager && [undefined, "all"].includes(scope?.managerEntryVisibility)) return true;
    if ((settings.onlyAdminsSeePublicProjectsEntries === false || (manager && scope?.managerEntryVisibility === "public")) &&
        project?.public === true) return true;
    if (!holdsRole(role, "project_manager") || !project) return false;
    const binding = state.users.find(user => user.id === userId)?.roles?.find(item => item?.role === "PROJECT_MANAGER");
    return Array.isArray(binding?.entities) && binding.entities.some(item => item?.id === project.id);
}

function reportRows(body, { from, to, round, measure, currency, description }, ctx) {
    const { view, state, workspace, workspaceId, environment } = ctx;
    const modeled = environment?.decisions === "model";
    const [users, projects, clients] = filters.map((name) => body[name]?.ids);
    const known = new Map(view.read("projects").map((project) => [project.id, project]));
    const tags = view.read("tags"), costs = workspace.workspaceSettings.isCostRateActive === true;
    const rows = [];
    const unrecorded = (reason, table = "entries") => refused(reason, "seed." + table);
    for (const entry of view.read("entries")) {
        const project = known.get(entry.projectId);
        if (description && !(typeof entry.description === "string" &&
            entry.description.toLowerCase().includes(description.toLowerCase()))) continue;
        if (entry.workspaceId !== workspaceId || (users && !users.includes(entry.userId)) ||
            (projects && !projects.includes(entry.projectId)) || (clients && !clients.includes(project?.clientId)) ||
            (modeled && !seesEntry(entry, project, ctx))) continue;
        const start = Date.parse(entry.timeInterval?.start);
        const end = entry.timeInterval?.end == null ? null : Date.parse(entry.timeInterval.end);
        if (start > to || (end !== null && end <= from)) continue;
        const id = "Entry " + entry.id, elapsed = (end - start) / 1000;
        if (end === null) return unrecorded(id + " is running; no recorded report contains a running entry.");
        if (start < from || end > to) return unrecorded(id + " crosses the report range; no recording shows how such an entry counts.");
        if (!Number.isSafeInteger(elapsed) || elapsed < 0 || start % 1000) return unrecorded(id + " needs whole-second start and end instants.");
        if (entry.type !== "REGULAR" || entry.isLocked !== false || typeof entry.billable !== "boolean" ||
            !(typeof entry.description === "string" || entry.description === null) || entry.approved || entry.invoiced ||
            entry.approvalRequestId || entry.approvalStatus || entry.customFieldValues?.length) {
            return unrecorded(id + " has type " + entry.type + "; recorded report rows are REGULAR, unlocked, unapproved and uninvoiced " +
                "entries with a boolean billable and no custom field values.");
        }
        if (!state.users.some((user) => user.id === entry.userId && user.status === "ACTIVE")) {
            return unrecorded(id + " belongs to no active workspace user.", "users");
        }
        if (entry.projectId != null && (project?.workspaceId !== workspaceId || project.archived !== false)) {
            return unrecorded(id + " has a missing or archived project; no recording shows its row.", "projects");
        }
        const tagIds = entry.tagIds ?? [];
        const tag = Array.isArray(tagIds) && tagIds.length === 1 && tags.find((row) => row.id === tagIds[0]);
        if (!Array.isArray(tagIds) || tagIds.length > 1 || (tagIds.length && !text(tag?.name))) {
            return unrecorded(id + " needs at most one known tag; no recording shows the order of several tags.");
        }
        if (measure !== "HIDE_AMOUNT" && (!wholeRate(entry.hourlyRate, currency) || !wholeRate(entry.costRate, currency) ||
            entry.hourlyRate.currency !== entry.costRate.currency ||
            (!entry.billable && entry.hourlyRate.amount !== 0) || (!costs && entry.costRate.amount !== 0))) {
            return unrecorded(id + " needs integer hourlyRate and costRate in one workspace currency (" + currency.join(", ") +
                ") for amounts, with hourlyRate 0 when it is not billable " +
                "and costRate 0 when cost rates are off.");
        }
        const seconds = round ? round(elapsed) : elapsed;
        const { value, fields } = reportAmounts(seconds, entry.billable, entry.hourlyRate?.amount, entry.costRate?.amount, measure);
        const rowCurrency = entry.hourlyRate?.currency ?? currency[0];
        rows.push({ start, seconds, value, billable: entry.billable, currency: rowCurrency, detail: {
            _id: entry.id, description: entry.description, userId: entry.userId,
            timeInterval: { start: stamp(start), end: stamp(start + seconds * 1000), duration: seconds,
                ...(entry.timeInterval.timeZone && { timeZone: entry.timeInterval.timeZone }) },
            billable: entry.billable, projectId: entry.projectId ?? null, taskId: entry.taskId ?? null,
            ...(tag ? { tags: [{ _id: tag.id, name: tag.name }] } : { tagIds: null }),
            approvalRequestId: null, type: "REGULAR", isLocked: false, currency: rowCurrency,
            ...((text(project?.clientId) || (modeled && typeof project?.clientId === "string")) && { clientId: project.clientId }), ...fields,
        } });
    }
    return rows.sort((a, b) => b.start - a.start);
}

function detailedReport(body, page, ctx) {
    const request = generalRequest("detailed", body, ctx);
    if (typeof request === "string") return request;
    const filter = body.detailedFilter ?? {}, { page: number, pageSize } = filter;
    if (Object.keys(filter).length !== 2 || !Number.isSafeInteger(number) || number < 1 || number > maxReportPage ||
        !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > maxReportPageSize) {
        return refused("detailedFilter needs only page and pageSize, with pageSize from 1 to " + maxReportPageSize + ".", "body.detailedFilter");
    }
    const rows = reportRows(body, request, ctx);
    if (typeof rows === "string") return rows;
    if (rows.some((row, index) => index > 0 && row.start === rows[index - 1].start)) {
        return refused("Two entries start at the same instant; recorded reports show no order for them.", "seed.entries");
    }
    const totals = reportTotals(rows, request.measure, request.currency);
    if (!totals && !["HIDE_AMOUNT", "EARNED"].includes(request.measure)) {
        return refused("An empty detailed report is recorded only with HIDE_AMOUNT and EARNED.", "body.amountShown");
    }
    if (rows.length ? (number - 1) * pageSize >= rows.length : number !== 1) {
        return refused("No recording shows a page past the last entry.", "body.detailedFilter.page");
    }
    return { totals: [totals && { _id: "", ...totals }], timeentries: page(rows.map((row) => row.detail), false, filter, maxReportPageSize) };
}

function summaryReport(body, ctx) {
    const request = generalRequest("summary", body, ctx);
    if (typeof request === "string") return request;
    const filter = body.summaryFilter ?? {}, { groups } = filter;
    const modeled = ctx.environment?.decisions === "model";
    const known = modeled ? [...summaryGroups, ["PROJECT", "TASK"], ["DATE"]] : summaryGroups;
    if (Object.keys(filter).length !== 1 || !known.some((item) => isDeepStrictEqual(groups, item))) {
        return refused("summaryFilter needs only groups, either PROJECT or PROJECT and USER, outside the one-minute control.", "body.summaryFilter");
    }
    const rows = reportRows(body, request, ctx);
    if (typeof rows === "string") return rows;
    const { measure, currency } = request, totals = reportTotals(rows, measure, currency);
    // An empty report is recorded with HIDE_AMOUNT; model decisions give every measure that shape, as it carries no amounts.
    if (!totals) {
        return measure === "HIDE_AMOUNT" || modeled ? { totals: [], groupOne: [] } : refused("Only HIDE_AMOUNT records an empty report.", "body.amountShown");
    }
    if (!modeled && rows.some((row) => row.detail.projectId === null)) {
        return refused("No computed recording shows the summary group of entries without a project.", "seed.entries");
    }
    // A date group is one level per day of the report's range, latest first, carrying no currency.
    if (groups[0] === "DATE") {
        const first = Date.parse(String(body.dateRangeStart).slice(0, 10) + "T00:00:00Z");
        const byDay = Map.groupBy(rows, (row) =>
            new Date(first + Math.max(0, Math.floor((row.start - request.from) / day)) * day).toISOString().slice(0, 10));
        const groupOne = [...byDay].sort(([a], [b]) => b.localeCompare(a)).map(([date, items]) =>
            ({ ...reportGroup(items, measure, currency), _id: date, name: date }));
        return { totals: [{ _id: "", ...totals }], groupOne };
    }
    const projects = byName(rows, "projectId", ctx.view.read("projects"));
    const groupOne = projects?.map(({ id, name, items }) => {
        // A group of entries without a project has a null ID and no name, as recorded.
        const group = { currency: items[0].currency, ...reportGroup(items, measure, currency), _id: id, ...(id !== null && { name }) };
        if (groups.length === 1) return group;
        if (groups[1] === "TASK") {
            const children = byName(items, "taskId", ctx.view.read("tasks"))?.map((task) =>
                ({ currency: task.items[0].currency, ...reportGroup(task.items, measure, currency), _id: task.id,
                    ...(task.id !== null && { name: task.name }) }));
            return children && { ...group, children };
        }
        const children = byName(items, "userId", ctx.state.users)?.map((user) =>
            ({ ...reportGroup(user.items, measure, currency), _id: user.id, name: user.name }));
        return children && { ...group, children };
    });
    if (!groupOne?.every(Boolean)) return "Two summary groups share a name; no recording shows their order.";
    return { totals: [{ _id: "", ...totals }], groupOne };
}

/**
 * A weekly report computed from entries. Child day cells count every entry; parent and total day cells
 * count only priced entries unless amounts are hidden, as the recorded weekly reports show.
 */
function weeklyReport(body, ctx) {
    const request = generalRequest("weekly", body, ctx);
    if (typeof request === "string") return request;
    const filter = body.weeklyFilter ?? {};
    if (Object.keys(filter).length !== 2 || !["USER", "PROJECT"].includes(filter.group) || filter.subgroup !== "TIME") {
        return refused("weeklyFilter needs group USER or PROJECT and subgroup TIME.", "body.weeklyFilter");
    }
    const rows = reportRows(body, request, ctx);
    if (typeof rows === "string") return rows;
    const { measure, currency: codes, from, to, visible } = request;
    const hidden = measure === "HIDE_AMOUNT";
    const count = Math.max(1, Math.round((to - from + 1) / day));
    if (count > 31) return refused("Weekly reports are recorded for one week.", "body.dateRangeEnd");
    const first = Date.parse(String(body.dateRangeStart).slice(0, 10) + "T00:00:00Z");
    const dates = Array.from({ length: count }, (_, i) => new Date(first + i * day).toISOString().slice(0, 10));
    const index = (row) => Math.min(count - 1, Math.max(0, Math.floor((row.start - from) / day)));
    const priced = (row) => hidden || row.value !== 0;
    const label = (code) => visible ? code : null;
    const sum = (items, part) => items.reduce((total, row) => total + part(row), 0);
    const amounts = (items, all) => (all ? codes : codes.filter(code => items.some(row => (row.currency ?? codes[0]) === code)))
        .map(code => ({ currency: label(code), amount: Math.round(sum(items.filter(row => (row.currency ?? codes[0]) === code), row => row.value)) }));
    const cells = (items, counted, totals = false) => dates.map((date, i) => {
        const inDay = items.filter(row => index(row) === i && counted(row));
        if (!inDay.length) return { date, duration: 0, amount: 0, ...(totals && { amountByCurrency: [] }) };
        return { date, duration: sum(inDay, row => row.seconds), amount: Math.round(sum(inDay, row => row.value)),
            amountByCurrency: amounts(inDay, totals) };
    });
    const group = (items) => {
        const { duration, amounts: shown, amount } = reportGroup(items, measure, codes);
        return { duration, amounts: shown, ...((visible || !hidden) && { amount: hidden ? sum(items, row => row.value) : amount }) };
    };
    const [outer, inner] = filter.group === "USER" ? ["userId", "projectId"] : ["projectId", "userId"];
    const records = key => key === "userId" ? ctx.state.users : ctx.view.read("projects");
    const parents = byName(rows, outer, records(outer));
    const groupOne = parents?.map(({ id, name, items }) => {
        const children = byName(items, inner, records(inner))?.map(child => ({ ...group(child.items), _id: child.id,
            ...(child.id !== null && { name: child.name }), days: cells(child.items, () => true) }));
        return children && { ...group(items), _id: id, ...(id !== null && { name }), days: cells(items, priced), children };
    });
    if (!groupOne?.every(Boolean)) return "Two weekly groups share a name; no recording shows their order.";
    const totals = reportTotals(rows, measure, codes);
    return { totals: [totals && { _id: "", ...totals }], totalsByDay: cells(rows, priced, true), groupOne };
}

function byName(rows, key, records) {
    const groups = [...Map.groupBy(rows, (row) => row.detail[key] ?? null)].map(([id, items]) =>
        ({ id, name: id === null ? null : records.find((record) => record.id === id)?.name, items }));
    if (groups.some(group => group.id !== null && typeof group.name !== "string")) return null;
    // Named groups by descending name; the group without a record comes last.
    groups.sort((a, b) => (a.name === null) - (b.name === null) || (a.name < b.name) - (a.name > b.name));
    return groups.some((group, index) => index > 0 && group.name === groups[index - 1].name) ? null : groups;
}

/** Answer a recorded one-minute control, or compute a general report from local state. A string names the missing fact. */
export function report({ verb, query, body, page }, ctx, control) {
    if (Object.keys(query).length) return refused("Recorded reports send no query parameters.", "query." + Object.keys(query)[0]);
    const input = controlInput(verb, body, ctx.workspace.workspaceSettings, ctx.role);
    const records = control && input && control === (input.visible ? "visible" : "masked") && fixture(input, ctx);
    if (records) return minuteReport(verb, input, records, page);
    switch (verb) {
        case "detailed": return detailedReport(body, page, ctx);
        case "summary": return summaryReport(body, ctx);
        case "weekly": return ctx.environment?.decisions === "model" ? weeklyReport(body, ctx) :
            "Weekly reports are answered only for the recorded one-minute control.";
        case "attendance": return ctx.environment?.decisions === "model" ? attendanceReport(body, ctx) :
            "Attendance reports have no modeled answer.";
        default: return assertNever(verb);
    }
}

/**
 * An attendance report has a row per user and day of the range. As recorded, an administrator or team manager
 * gets the totals with the period; anyone else sees only their own days, latest first, grouped under themselves.
 */
function attendanceReport(body, { state, userId, role }) {
    const fields = ["attendanceFilter", "dateRangeStart", "dateRangeEnd"];
    const extra = Object.keys(body ?? {}).find(key => !fields.includes(key));
    if (!body || extra !== undefined) {
        return refused("Attendance reports are recorded with only a date range and a first page.", extra === undefined ? undefined : "body." + extra,
            fields.map(key => "body." + key));
    }
    const filter = body.attendanceFilter;
    if (filter !== undefined && (filter?.page !== 1 || !Number.isSafeInteger(filter.pageSize) || filter.pageSize < 1 ||
        Object.keys(filter).length !== 2)) return refused("Attendance reports are recorded on their first page only.", "body.attendanceFilter");
    const from = Date.parse(body.dateRangeStart), to = Date.parse(body.dateRangeEnd);
    if (!Number.isFinite(from) || !Number.isFinite(to) || to < from || to - from > 366 * 86_400_000) {
        return refused("An attendance report needs a valid date range of at most a year.", "body.dateRange" + (Number.isFinite(from) ? "End" : "Start"));
    }
    const days = [];
    for (let at = Date.parse(body.dateRangeStart.slice(0, 10) + "T00:00:00Z"); at <= to; at += 86_400_000) {
        days.push(new Date(at).toISOString().slice(0, 10));
    }
    if (administers(role) || holdsRole(role, "team_manager")) {
        const users = state.users.filter(user => user.status === "ACTIVE");
        return { totals: { entriesCount: users.length * days.length, period: { start: days[0], end: days.at(-1) } } };
    }
    const user = state.users.find(row => row.id === userId);
    if (!user) return refused("The caller is not a workspace user.", "seed.users");
    const children = days.reverse().map(date => ({ _id: date + "T00:00:00.000Z", date: date + "T00:00:00.000Z", name: date }));
    return { totals: { entriesCount: days.length }, groupOne: [{ _id: user.id, name: user.name ?? "", children }] };
}

function minuteReport(verb, input, { entry, user, tag, project }, page) {
    const { visible, hidden, start, amountShown } = input;
    const total = { _id: "", ...totals(input) };
    const base = { duration: 60, amounts: total.amounts, ...(!hidden && { amount: 0 }) };
    if (verb === "summary") {
        const group = { ...base, _id: entry.projectId, currency: "USD", ...(project && { name: project.name }) };
        const child = project ? { ...base, _id: user.id, name: user.name } : { ...base, _id: null, currency: "USD" };
        return { totals: [total], groupOne: [{ ...group, children: [child] }] };
    }
    if (verb === "detailed") {
        const detail = {
            _id: entry.id, userId: user.id, description: entry.description,
            timeInterval: { start: minuteStart, end: minuteEnd, timeZone: entry.timeInterval.timeZone, duration: 60 },
            projectId: entry.projectId, taskId: entry.taskId, billable: false, isLocked: false, approvalRequestId: null,
            currency: "USD", type: "REGULAR", ...(tag ? { tags: [{ _id: tag.id, name: tag.name }] } : { tagIds: null }),
            // A row with a project names the project's client, an empty string when it has none.
            ...(project && { clientId: project.clientId ?? "" }),
            ...(!hidden && { amount: 0, costAmount: 0, profitAmount: 0, costRate: 0, ...(amountShown !== "PROFIT" && { rate: 0 }) }),
        };
        return { totals: [total], timeentries: page([detail]) };
    }
    const group = { ...base, ...(visible && { amount: 0 }) };
    const child = { ...group, _id: entry.projectId, days: weeklyDays(start, true, visible), ...(project && { name: project.name }) };
    const parent = { ...group, _id: user.id, name: user.name, days: weeklyDays(start, hidden, visible), children: [child] };
    return { totals: [total], totalsByDay: weeklyDays(start, hidden, visible, true), groupOne: [parent] };
}
