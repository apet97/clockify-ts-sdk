// These are the one-minute controls from capability-core and capability-manager.
// A permission answer alone cannot determine the shape or contents of a report.
import { isDeepStrictEqual } from "node:util";

const day = 86_400_000;
const tuesday = Date.parse("2026-12-01T00:00:00Z");
const minuteStart = "2026-12-01T10:00:00Z";
const minuteEnd = "2026-12-01T10:01:00Z";
const utc = (value, expected) => value === expected || value === expected.replace("Z", ".000Z");
const measures = ["HIDE_AMOUNT", "EARNED", "COST", "PROFIT"];
const text = (value) => typeof value === "string" && value.trim().length > 0 && value !== "redacted";
const zero = (rate) => rate?.currency === "USD" && rate.amount === 0;
const active = (user) => user?.status === "ACTIVE" && Array.isArray(user.roles) && text(user.name);

function controlInput(verb, body, settings, role) {
    if (!["summary", "detailed", "weekly"].includes(verb) || !body ||
        settings.timeRoundingInReports !== false || typeof settings.onlyAdminsSeeBillableRates !== "boolean") return;
    const { amountShown, description, dateRangeStart, dateRangeEnd } = body;
    const userId = body.users?.ids?.[0], projectId = body.projects?.ids?.[0];
    const visible = role === "owner" || !settings.onlyAdminsSeeBillableRates;
    const hidden = amountShown === "HIDE_AMOUNT";
    if (!text(description) || description === "Example" || !text(userId) || (body.projects && !text(projectId)) ||
        !measures.includes(amountShown) || (!hidden && !visible)) return;
    const start = verb === "weekly" ? tuesday - 2 * day : tuesday;
    const end = start + (verb === "weekly" ? 7 : 1) * day - 1;
    const iso = new Date(start).toISOString().replace(".000Z", "Z");
    if (!utc(dateRangeStart, iso) || dateRangeEnd !== new Date(end).toISOString()) return;
    const filters = {
        summary: { groups: ["PROJECT", projectId ? "USER" : "TASK"] },
        detailed: { page: 1, pageSize: 5 },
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

// Build-only. Attach a visibility marker to this exact compiled receipt, never
// an ID, name, report response or general rule about a role's right to see rates.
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

function actorMatches(actor, role) {
    if (!active(actor)) return false;
    const roles = actor.roles.map((binding) => binding?.role);
    // The standalone seeder names its owner role OWNER. Roster recordings
    // use WORKSPACE_OWN. Both explicitly include WORKSPACE_ADMIN.
    if (role === "owner") return roles.length === 2 && roles.includes("WORKSPACE_ADMIN") &&
        (roles.includes("WORKSPACE_OWN") || roles.includes("OWNER"));
    if (role === "member") return roles.length === 0;
    if (role === "project_manager") return isDeepStrictEqual(roles, ["PROJECT_MANAGER"]);
    if (role === "team_manager") return isDeepStrictEqual(roles, ["TEAM_MANAGER"]);
    return false;
}

function fixture(input, { view, state, userId, role, workspaceId, workspace }) {
    const user = state.users.find((u) => u.id === input.userId);
    const actor = state.users.find((u) => u.id === userId);
    if (!actorMatches(actor, role) || !active(user) || workspace.currencies?.length !== 1 ||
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
    // The visible monetary controls were all explicit zero USD rates. Never
    // fill an absent rate from a user, project or workspace default.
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

export function report({ verb, query, body }, ctx, headers, control) {
    if (!control || Object.keys(query).length) return;
    const input = controlInput(verb, body, ctx.workspace.workspaceSettings, ctx.role);
    if (!input || control !== (input.visible ? "visible" : "masked")) return;
    const records = fixture(input, ctx);
    if (!records) return;
    const { entry, user, tag, project } = records;
    const { visible, hidden, start, amountShown } = input;
    const total = totals(input);
    const base = { duration: 60, amounts: total.amounts, ...(!hidden && { amount: 0 }) };
    if (verb === "summary") {
        const group = { ...base, _id: entry.projectId, currency: "USD", ...(project && { name: project.name }) };
        const child = project ? { ...base, _id: user.id, name: user.name } : { ...base, _id: null, currency: "USD" };
        return { totals: [total], groupOne: [{ ...group, children: [child] }] };
    }
    if (verb === "detailed") {
        headers["Last-Page"] = "true";
        const detail = {
            _id: entry.id, userId: user.id, description: entry.description,
            timeInterval: { start: minuteStart, end: minuteEnd, timeZone: entry.timeInterval.timeZone, duration: 60 },
            projectId: entry.projectId, taskId: entry.taskId, billable: false, isLocked: false, approvalRequestId: null,
            currency: "USD", type: "REGULAR", ...(tag ? { tags: [{ _id: tag.id, name: tag.name }] } : { tagIds: null }),
            ...(!hidden && { amount: 0, costAmount: 0, profitAmount: 0, costRate: 0, ...(amountShown !== "PROFIT" && { rate: 0 }) }),
        };
        return { totals: [total], timeentries: [detail] };
    }
    // For a visible zero-rate measure the project child retained the
    // minute, but both the parent and the top-level days reported zero.
    const group = { ...base, ...(visible && { amount: 0 }) };
    const child = { ...group, _id: entry.projectId, days: weeklyDays(start, true, visible), ...(project && { name: project.name }) };
    const parent = { ...group, _id: user.id, name: user.name, days: weeklyDays(start, hidden, visible), children: [child] };
    return { totals: [total], totalsByDay: weeklyDays(start, hidden, visible, true), groupOne: [parent] };
}
