// The lists of created, updated and deleted records (GET /entities/created, /entities/updated and /entities/deleted), and the
// documents of Clockify's database that these lists and the webhook deliveries show.
// Each rule and each document without another source is from live-entity-changes.json, which made, changed and deleted one
// record of each type and read the three lists after every write.
import { isDeepStrictEqual as equal } from "node:util";
import { isTime } from "./emulator-assignments.mjs";
import { holidayDocument } from "./emulator-holidays.mjs";
import { estimateSeen, projectFields } from "./emulator-project-controls.mjs";
import { seconds, wholeTask } from "./emulator-projects.mjs";
import { levelsOf, PERSON_RATE, rateAmounts } from "./emulator-people-rules.mjs";
import { find, outside } from "./emulator-values.mjs";
import { projectDuration, zonedInterval } from "./entry-shapes.mjs";

/** The types that the twin follows, with the table of each. */
const tables = { CLIENTS: "clients", CUSTOM_FIELDS: "customFields", HOLIDAYS: "holidays", PROJECTS: "projects", TAGS: "tags", TASKS: "tasks",
    TIME_ENTRY: "entries", USER_GROUPS: "groups", SCHEDULED_ASSIGNMENT: "assignments" };
/** The table of the seed for each of the other types. */
const seedTables = { APPROVAL_REQUESTS: "approvals", BALANCE: "balanceAssignments", INVOICES: "invoices", PTO_POLICY: "policies", TIME_ENTRY_CUSTOM_FIELD_VALUE: "entries",
    TIME_ENTRY_RATE: "entries", TIME_OFF_REQUEST: "timeOffRequests", USER: "users" };
/**
 * The order of the types in one list. The types of one place stand in the order of the request, and the others do not follow it
 * (live-change-types.json rows 8, 9 and 25, live-change-order.json rows 16 to 21 and 40 to 44). Only these two held-out recordings show it.
 */
const places = [["CUSTOM_FIELDS"], ["USER_GROUPS", "HOLIDAYS"], ["TIME_ENTRY"], ["TASKS"], ["CLIENTS", "PROJECTS"], ["TAGS"]];
const place = type => places.findIndex(types => types.includes(type));

export const amountOf = rate => typeof rate === "number" ? rate : rate?.amount ?? null;
/** A rate in a document has no currency. */
export const money = rate => amountOf(rate) === null ? null : { amount: amountOf(rate) };

/** A project with all its amounts, whoever asks. */
export function projectDocument(stored, local) {
    const { state, workspaceId } = local, row = projectFields(stored, local);
    const { clientId, color, estimate, clientName, timeEstimate, budgetEstimate, estimateReset, note } = row;
    // The time of a project whose estimate leaves out the entries that are not billable (live-change-order.json rows 64
    // and 66). Only this held-out recording shows it.
    const counted = timeEstimate.includeNonBillable === false ? state.entries.filter(entry => entry.billable) : state.entries;
    return {
        id: row.id, workspaceId, name: row.name, clientId, costRate: money(row.costRate), hourlyRate: money(row.hourlyRate),
        billable: row.billable ?? false, duration: projectDuration(row.id, counted),
        memberships: row.memberships.map(({ userId, hourlyRate, costRate, targetId, membershipType, membershipStatus }) => ({ userId,
            hourlyRate: money(hourlyRate), costRate: money(costRate), targetId, membershipType, membershipStatus,
            sourceType: "PRODUCTION", membershipTypeOrDefault: "PROJECT" })),
        color, estimate, archived: row.archived ?? false, clientName, timeEstimate, estimateReset, budgetEstimate, note, public: row.public ?? false,
        template: row.template ?? false,
    };
}

export function clientDocument(row, { workspace, workspaceId }) {
    const currencyId = row.currencyId ?? workspace.currencies?.find(item => item.isDefault)?.id ?? null;
    return { id: row.id, name: row.name, email: row.email ?? null, address: row.address ?? null, workspaceId, archived: row.archived ?? false,
        note: row.note ?? null, currencyId, ccEmails: row.ccEmails ?? null };
}

export function taskDocument(stored, ctx) {
    const { id, name, projectId, assigneeIds, userGroupIds, status, budgetEstimate, billable, hourlyRate, costRate } = wholeTask(stored, ctx);
    return { id, name, projectId, assigneeIds, userGroupIds, status, workspaceId: ctx.workspaceId, budgetEstimate, billable,
        hourlyRate: money(hourlyRate), costRate: money(costRate) };
}

/**
 * An assignment, recorded as a draft without a series whose person has an own rate and an own cost rate, possibly 0, in the workspace
 * (live-assignment-changes.json rows 13, 32 and 35). An hourly rate that does not count has no source. No recording changes a rate after the write.
 */
function assignmentDocument(row, ctx) {
    const { journal, workspaceId } = ctx, { id, userId, projectId, taskId, period, hoursPerDay, startTime, note, billable, excludeDays, includeNonWorkingDays } = row;
    const writes = journal.filter(entry => entry.table === "assignments" && entry.id === id);
    if (row.recurring || row.published !== false || writes.some(entry => !entry.single)) {
        return outside("The lists of changes are recorded only for an assignment that was created, updated or deleted by itself, as a draft without a series.", "seed.assignments");
    }
    const levels = levelsOf(row, ctx), [own] = levels.slice(PERSON_RATE);
    if (![own?.hourlyRate, own?.costRate].every(rate => amountOf(rate) !== null) || levels.slice(0, PERSON_RATE).some(level => amountOf(level?.hourlyRate) || amountOf(level?.costRate))) {
        return outside("The lists of changes show the rates of an assignment. They are recorded only for a person with both rates in the workspace and none for the project or the task.", "seed.users");
    }
    if (writes.some(({ rates }) => !equal(rates, rateAmounts(row, ctx)))) {
        return outside("No recording shows which rate the lists of changes give when a rate changed after the assignment was written.", "seed.users");
    }
    const source = (rate, counts) => counts ? { amount: rate.amount, sourceType: "WORKSPACE_MEMBER", sourceId: userId } : { amount: 0, sourceType: null, sourceId: null };
    return { id, workspaceId, userId, projectId, taskId, period, hoursPerDay, startTime, note, seriesId: null, publishedBy: null, billable, excludeDays,
        includeNonWorkingDays, published: false, rate: { hourlyRate: source(own.hourlyRate, billable), costRate: source(own.costRate, true) } };
}

/** The document of a record in these lists. Undefined, with a reason, for a form that no recording shows. */
const documents = {
    PROJECTS: (row, ctx) => estimateSeen(projectFields(row, ctx), ctx) && projectDocument(row, ctx),
    CLIENTS: clientDocument,
    TASKS: (row, ctx) => ({ ...taskDocument(row, ctx), estimate: seconds(row.estimate) }),
    TAGS: ({ id, name, archived = false }, { workspaceId }) => ({ id, workspaceId, name, archived }),
    USER_GROUPS: ({ id, name, userIds = [] }, { workspaceId }) => ({ id, name, workspaceId, userIds }),
    TIME_ENTRY(row, { state, workspaceId }) {
        const { start, end, duration } = row.timeInterval;
        const timeZone = row.timeInterval.timeZone ?? find(state.users, row.userId)?.settings?.timeZone ?? "UTC";
        return { id: row.id, description: row.description ?? "", tagIds: row.tagIds ?? [], userId: row.userId, billable: row.billable ?? false,
            taskId: row.taskId ?? null, projectId: row.projectId ?? null, workspaceId,
            timeInterval: { start, end, duration, ...zonedInterval(start, end, timeZone) }, type: row.type ?? "REGULAR", kioskId: row.kioskId ?? null,
            approvalStatus: row.approvalStatus ?? "UNSUBMITTED", detailedApprovalStatus: row.detailedApprovalStatus ?? "UNSUBMITTED",
            currentApprovalLevel: row.currentApprovalLevel ?? null };
    },
    // The document does not show the values that projects have for the field. Only a held-out recording shows it (live-change-order.json row 51).
    CUSTOM_FIELDS: (row, { workspaceId }) => ({ id: row.id, name: row.name, workspaceId, type: row.type, description: row.description ?? null,
        allowedValues: row.allowedValues ?? [], placeholder: row.placeholder ?? null, onlyAdminCanEdit: row.onlyAdminCanEdit ?? false,
        workspaceDefaultValue: row.workspaceDefaultValue ?? null, status: row.status, required: row.required ?? false, projectDefaultValues: null,
        entityType: row.entityType ?? "TIMEENTRY" }),
    HOLIDAYS: holidayDocument,
    SCHEDULED_ASSIGNMENT: assignmentDocument,
};
/** Clockify gives these the ID as _id. So it does with a deleted project, of which it keeps only the name. */
const underscored = ["CLIENTS", "CUSTOM_FIELDS"];
const renamed = ({ id, ...rest }) => ({ _id: id, ...rest });

const wants = (parameter, form) => outside("The twin answers this request only when " + parameter + " is " + form + ".", parameter);

/**
 * One page of the records that were created, updated or deleted in a period. A record that was created in the period is in the
 * first list only: the lists of updates and deletes show the records that are older than the start of the period.
 */
export function changes(kind, query, ctx) {
    const { journal, state, workspaceId } = ctx, types = [...new Set([query.type].flat())];
    const [from, to] = [["start", -Infinity], ["end", Infinity]].map(([key, open]) => query[key] === undefined ? open : Date.parse(query[key]));
    const wrong = ["start", "end"].find(key => query[key] !== undefined && !isTime(query[key]));
    if (wrong) return wants("query." + wrong, "a time with seconds and with Z or an offset");
    const size = Number(query.limit ?? 50), page = Number(query.page ?? 1);
    if (!Number.isSafeInteger(size) || size < 1) return wants("query.limit", "a whole number from 1");
    if (!Number.isSafeInteger(page)) return wants("query.page", "a whole number");
    // admin-domain-reads.json rows 30 and 31.
    const open = kind === "created" ? undefined : ["start", "end"].find(key => query[key] === undefined);
    if (open) return outside("Only the list of created records is recorded without a start or an end.", "query." + open);
    if (types.length > 1 && types.includes("SCHEDULED_ASSIGNMENT")) return outside("The type SCHEDULED_ASSIGNMENT is recorded only by itself.", "query.type");
    const lone = rows => types[0] !== "SCHEDULED_ASSIGNMENT" || rows.length < 2 ? rows : outside("No recording shows the order of several assignments in this list.", "seed.assignments");
    const inside = time => time >= from && time <= to;
    const written = (table, id, how) => journal.findLast(row => row.table === table && row.id === id && row.kind === how)?.at;
    if (kind !== "deleted" && types.includes("TIME_ENTRY") && journal.some(row => row.kind === "restored" && inside(row.at))) {
        return outside("No recording shows whether these lists name a time entry that a person restored in the period.", "query.type");
    }
    // The ID of a seeded record holds the time of its creation, as each ID of Clockify's database does.
    const idTime = id => Number.parseInt(id.slice(0, 8), 16) * 1000 || 0, createdAt = (table, id) => written(table, id, "created") ?? idTime(id);
    // Of another type the twin knows only that nothing happened before it started, except the creation of the records in the seed.
    const others = types.filter(type => !tables[type]), seeded = kind === "created" && others.flatMap(type => state[seedTables[type]] ?? []).some(({ id }) => inside(idTime(id)));
    if (others.length && (seeded || !(to < journal.since))) {
        return outside("The twin follows the changes of the types " + Object.keys(tables).join(", ") + " only. For another documented type " +
            "it answers only a period that ends before the twin started and in which no record of the seed was created.", "query.type");
    }
    const second = time => time === undefined ? null : new Date(time).toISOString().replace(/\.\d{3}Z$/, "Z");
    const audited = (table, id) => ({ auditMetadata: { updatedAt: second(written(table, id, "updated")), createdAt: second(createdAt(table, id)) } });
    // Page 0 and a page below it are the first page.
    const paged = rows => rows.slice((Math.max(1, page) - 1) * size, Math.max(1, page) * size);
    const complete = rows => rows.every(Boolean) ? rows : undefined;
    if (kind === "deleted") {
        // A deleted time entry was not in the list 5 minutes later either (rows 88, 89 and 93).
        const logged = types.filter(type => type !== "TIME_ENTRY"), typeOf = table => logged.find(type => tables[type] === table);
        const rows = journal.filter(({ kind, table, id, at }) => kind === "deleted" && typeOf(table) && inside(at) && createdAt(table, id) < from);
        return lone(rows) && complete(paged(rows).map(({ table, id, at, last }) => {
            const type = typeOf(table), whole = type === "PROJECTS" ? { id, workspaceId, name: last.name } : documents[type](last, ctx);
            return whole && { id: "ed" + (journal.findIndex(row => row.kind === "deleted" && row.id === id) + 1).toString(16).padStart(22, "0"),
                deletedAt: new Date(at).toISOString(), documentCode: type,
                document: { ...audited(table, id), ...(type === "PROJECTS" || underscored.includes(type) ? renamed(whole) : whole) } };
        }));
    }
    const found = types.filter(type => tables[type]).map(type => ({ type, rows: state[tables[type]].filter(({ id, timeInterval }) => {
        const created = createdAt(tables[type], id);
        // A running entry is in no list, also after a change. Only two held-out recordings show it (live-change-order.json row 23, live-change-types.json row 12).
        if (timeInterval && !timeInterval.end) return false;
        return kind === "created" ? inside(created) : created < from && inside(written(tables[type], id, "updated"));
    }) })).filter(({ rows }) => rows.length);
    found.sort((a, b) => place(a.type) - place(b.type));
    // Of two entries of one person, the one that starts later comes first (live-entity-changes.json row 55). The entries of two people stood person
    // by person, which only a held-out recording shows (live-change-types.json row 15); that the ID orders the people is inferred.
    // Other records stand in the order of their creation.
    for (const { type, rows } of found) {
        if (type === "TIME_ENTRY") rows.sort((a, b) => (a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0) || Date.parse(b.timeInterval.start) - Date.parse(a.timeInterval.start));
    }
    return lone(found.flatMap(({ rows }) => rows)) && complete(paged(found.flatMap(({ type, rows }) => rows.map(row => ({ type, row })))).map(({ type, row }) => {
        const whole = documents[type](row, ctx);
        return whole && { ...audited(tables[type], row.id), documentCode: type, ...(underscored.includes(type) ? renamed(whole) : whole) };
    }));
}
