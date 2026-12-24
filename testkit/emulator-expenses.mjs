import { inApprovedWeek, recordedChange } from "./emulator-approval-records.mjs";
import { administers, holdsRole, mayManage, rosterAssignment } from "./emulator-controls.mjs";
import { categoryView } from "./emulator-categories.mjs";
import { seesProject } from "./emulator-entities.mjs";
import { absent, cents, dated, decimal, denied, first, heldByInvoice, invalidChoice, pageRefusal, refusal, required } from "./emulator-money.mjs";
import { find, only, outside, stamp, weekStartOf } from "./emulator-values.mjs";

const nonempty = value => typeof value === "string" && value.trim() !== "";
const maxNotesLength = 3000;
const validNotes = value => nonempty(value) && value.length <= maxNotesLength;
const table = "seed.expenses";
const noBody = () => outside("This request is recorded only without a body.", "body");
const unlocked = "This request is recorded only when lockTimeEntries and automaticLock are null in the settings.";
const noAnswer = "The twin holds no response for this operation.";

function date(value) {
    if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(value)) return false;
    const ms = Date.parse(value);
    return Number.isFinite(ms) && new Date(ms).toISOString() === value.slice(0, -1) + ".000Z";
}

function one(rows, id) {
    if (!nonempty(id)) return;
    const matches = rows?.filter(item => item.id === id);
    if (matches?.length === 1) return matches[0];
}

/** The parts of a multipart body, or undefined for another body. A number and a flag are read; a part that repeats is a list. */
export async function expenseForm(bytes, contentType) {
    if (!/^multipart\/form-data\s*;/i.test(contentType)) return;
    const data = await new Response(bytes, { headers: { "content-type": contentType } }).formData();
    const fields = Object.create(null);
    for (const [key, value] of data) {
        // A receipt arrives as one file part named "file"; every other part is text.
        if ((key === "file") === (typeof value === "string") || (Object.hasOwn(fields, key) && key !== "changeFields")) return;
        const part = key === "file" ? { name: value.name, type: value.type, bytes: new Uint8Array(await value.arrayBuffer()) } : value;
        fields[key] = Object.hasOwn(fields, key) ? [fields[key], part].flat() : part;
    }
    const amount = decimal(fields.amount);
    if (typeof amount === "number") fields.amount = amount;
    if (Object.hasOwn(flags, fields.billable)) fields.billable = flags[fields.billable];
    return fields;
}

function noUnitPrice(category, workspaceId) {
    return nonempty(category?.name) && category.archived === false &&
        (category.workspaceId === undefined || category.workspaceId === workspaceId) &&
        only(category, ["id", "workspaceId", "name", "archived", "hasUnitPrice", "priceInCents", "unit"]) &&
        [undefined, false].includes(category.hasUnitPrice) && [undefined, 0].includes(category.priceInCents) &&
        [undefined, ""].includes(category.unit);
}

export function expenseInput(verb, body, redacted = false) {
    const fields = ["amount", "billable", "categoryId", "userId", "date"];
    if (verb === "update") fields.push("changeFields");
    if (!redacted) fields.push("notes");
    return body != null && fields.every(key => Object.hasOwn(body, key)) &&
        only(body, verb === "create" ? [...fields, "file"] : fields) && (body.file === undefined || body.file?.bytes instanceof Uint8Array) &&
        body.amount === 1 && body.billable === false && date(body.date) && nonempty(body.categoryId) &&
        nonempty(body.userId) && (redacted || validNotes(body.notes)) &&
        (verb !== "update" || body.changeFields === "NOTES");
}

// A read also shows an expense with a receipt; no recording edits or deletes one.
function simpleTarget(item, verb) {
    return only(item, ["id", "workspaceId", "userId", "categoryId", "date", "notes", "quantity", "total", "billable",
        "projectId", "taskId", "fileId", "locked"]) && date(item.date) && item.quantity === 1 &&
        (item.fileId === null || (verb === "get" && nonempty(item.fileId))) && (item.notes === undefined || validNotes(item.notes));
}

export function expenseFacts(verb, params, request, { seed, settings, role }, redacted = false) {
    const { query = {}, body = {} } = request;
    const active = id => rosterAssignment(seed.users ?? [], id, params.workspaceId);
    if (verb === "list") {
        if (request.body !== undefined) return noBody();
        if ((only(query, ["page-size"]) && query["page-size"] === "5") ||
            (administers(role) && settings.expensesEnabled === true && only(query, ["page-size", "user-id"]) &&
                query["page-size"] === "200" && active(query["user-id"]))) {
            return { facts: {} };
        }
        return outside("The list is recorded with page-size 5 alone. An administrator with expenses on also has page-size 200 " +
            "with the user-id of a roster member.", "query.page-size");
    }
    if (Object.keys(query).length) return outside("No recording of this request has a query parameter.", "query." + Object.keys(query)[0]);
    if (settings.lockTimeEntries !== null) return outside(unlocked, "settings.lockTimeEntries");
    if (settings.automaticLock !== null) return outside(unlocked, "settings.automaticLock");
    if (verb === "create" || verb === "update") {
        if (!expenseInput(verb, body, redacted)) {
            return outside("The recorded write has amount 1, billable false, a date in whole UTC seconds, notes, categoryId and userId. " +
                "An update also has changeFields NOTES.", "body");
        }
    } else if (request.body !== undefined) return noBody();
    else if (!["get", "delete", "downloadReceipt"].includes(verb)) return outside("The twin holds no recorded case for this operation.");
    const target = verb === "create" ? body : one(seed.expenses, params.expenseId);
    if (!target) return outside("The seed does not hold one expense with the ID of the path.", "path.expenseId");
    if (!active(target.userId)) {
        return outside("The seed roster has no active member with the user ID of the expense.", verb === "create" ? "body.userId" : table);
    }
    if (target.billable !== false) return outside("Only an expense with billable false is recorded.", table);
    const facts = { billable: false, project: false };
    if (verb !== "create") {
        if (target.workspaceId !== params.workspaceId || target.projectId !== null || target.taskId !== null ||
            target.locked !== false) {
            return outside("The seed expense is recorded only with this workspace's ID, projectId null, taskId null and locked false.", table);
        }
        if (verb === "downloadReceipt") {
            if (nonempty(target.fileId) && target.fileId === params.fileId) {
                return { userId: target.userId, facts: { ...facts, receipt: true } };
            }
            return outside("The seed expense has no receipt with the file ID of the path.", "path.fileId");
        }
        if (!simpleTarget(target, verb)) {
            return outside("The seed expense is recorded only with the measured fields, quantity 1, a date in whole UTC seconds and " +
                "valid notes. Only a read shows one with a receipt.", table);
        }
        facts.locked = false;
    }
    if (!noUnitPrice(one(seed.expenseCategories, target.categoryId), params.workspaceId)) {
        return outside("The expense is recorded only with an active seed category that has no unit price.", "seed.expenseCategories");
    }
    if (verb === "update") {
        for (const key of ["userId", "categoryId", "date"]) {
            if (body[key] !== target[key]) return outside("The update is recorded only with the " + key + " of the seed expense.", "body." + key);
        }
        if (!validNotes(target.notes)) return outside("The update is recorded only for a seed expense that has notes.", table);
        if (body.notes === target.notes) return outside("The update is recorded only with notes that differ from the seed expense.", "body.notes");
    }
    return { userId: target.userId, facts };
}

// Readable recordings of the answers below: money-expenses.json, live-expense-writes.json and live-manager-expenses.json in spec/evidence/recordings, and
// write-errors-expenses-roles.json for the refusals of an empty body.
const flags = { true: true, false: false };
const changes = ["USER", "DATE", "PROJECT", "TASK", "CATEGORY", "NOTES", "AMOUNT", "BILLABLE", "FILE"];
const receipts = ["image/png", "application/pdf"];
const forbidden = refusal("You don't have permission to perform this action.", 403, 403);
const missing = expenseId => refusal("EXPENSE with ID '" + expenseId + "' not found", 404);
const listOf = value => absent(value) ? [] : [value].flat().flatMap(item => item.split(","));

/** The type that Clockify reads from the content of a file, or undefined for content that no recording shows. */
function contentType(bytes) {
    const head = Buffer.from(bytes.subarray(0, 8)).toString("latin1");
    if (head.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
    if (head.startsWith("%PDF-")) return "application/pdf";
    return bytes.length && bytes.every(byte => byte === 9 || byte === 10 || byte === 13 || (byte >= 32 && byte < 127)) ? "text/plain" : undefined;
}

/**
 * What a download gives. Clockify writes each receipt again: a PNG came back with its length and other bytes, a PDF with more bytes, and a PDF without
 * an object with none (live-expense-receipts.json rows 17, 20 and 47). The twin does not know the new bytes and gives the uploaded ones, but for that
 * last case.
 */
const written = ({ bytes }) => contentType(bytes) === "application/pdf" && !Buffer.from(bytes).includes(" obj") ? [] : [bytes];

// Both the declared type and the content must be a type that Clockify takes; the refusal names the content.
function receiptRefusal(file) {
    if (!file) return;
    const found = contentType(file.bytes);
    const declared = file.type.split(";")[0];
    // live-expense-receipts.json row 50, live-invoiced-cases.json rows 54 to 56.
    if (!file.bytes.length) return [...receipts, "image/jpeg"].includes(declared) ? undefined : outside("An empty receipt is recorded only as a PNG, a JPEG and a PDF.", "body.file");
    if (!found || ![...receipts, "text/plain"].includes(declared)) {
        return outside("Receipts are recorded only as PNG, PDF and plain text files.", "body.file");
    }
    return receipts.includes(found) && receipts.includes(declared) ? undefined :
        refusal("Uploading files of type " + found + " is not allowed", 400, 4015);
}

/** Whether the form has a number or a flag in a spelling that no recording shows. Says so. */
export function unreadForm({ amount, billable }) {
    if (typeof amount === "string" && amount !== "" && !decimal(amount)?.status) {
        outside("An amount is recorded only as a plain number, and as a word, which Clockify refuses.", "body.amount");
        return true;
    }
    // Java also reads these words, in any letter case, as a flag.
    if (typeof billable !== "string" || !/^(true|on|yes|1|false|off|no|0|)$/i.test(billable.trim())) return false;
    outside("The billable flag is recorded only as true or false, and as another word, which Clockify refuses.", "body.billable");
    return true;
}

function formRefusal(verb, body) {
    return first(
        required(body.userId, verb === "create" ? "User ID is required" : "{validation.expense.userid_required}"),
        required(body.amount, "Amount is required"),
        () => typeof body.amount === "string" ? refusal("Failed to convert value of type 'java.lang.String' to required type 'java.lang.Double'; For input string: \"" + body.amount + "\"") : undefined,
        () => typeof body.billable === "string" ? refusal("Failed to convert value of type 'java.lang.String' to required type 'java.lang.Boolean'; Invalid boolean value [" + body.billable + "]") : undefined,
        dated(body.date, "date"),
        () => body.notes?.length > maxNotesLength ? refusal("Expense note cannot be longer than 3000 characters") : undefined,
        ...listOf(body.changeFields).map(field => () => changes.includes(field) ? undefined : changes.includes(field.toUpperCase()) ?
            refusal("No enum constant com.clockify.adapter.http.expense.ExpenseChangeField." + field) : invalidChoice("changeFields", changes)),
        () => receiptRefusal(body.file));
}

/** The records that a write names. An archived category is refused only for a new expense, an archived project never. */
function referenceRefusal(verb, body, state, inactive) {
    const category = find(state.expenseCategories, body.categoryId);
    if (absent(body.categoryId)) return refusal("EXPENSE_CATEGORY with ID 'null' not found.", 404);
    if (!category) return refusal("Category doesn't belong to Workspace");
    if (verb === "create" && category.archived === true) return refusal("Archived category cannot be used");
    if (body.projectId && !find(state.projects, body.projectId)) return refusal("Project doesn't belong to Workspace");
    if (!find(state.users, body.userId)) return refusal("User doesn't belong to Workspace");
    if (inactive(body.userId)) return outside("No recording gives an expense to a user without an active role.", "seed.users");
    // The task may belong to any project of the workspace, and needs no project.
    if (body.taskId && !find(state.tasks, body.taskId)) return refusal("Task doesn't belong to Workspace");
}

/** Whether the user sees the project, or undefined when the twin cannot tell. */
function visible(project, state, userId) {
    if (!project || seesProject(project, state, userId)) return Boolean(project);
    return project.public === false && Array.isArray(project.memberships) && !project.userGroups?.length ? false : undefined;
}

/**
 * The refusal of an expense request. Undefined admits it, unless the check gave a reason through `outside`. Every role reads
 * each expense; a member or a team manager writes only their own, and only on a project that they see. A project manager
 * gets an answer only where a recording has one: live-expense-writes.json and live-manager-expenses.json have no project manager.
 */
export function expenseRefusal(verb, params, { query = {}, body = {} }, { state, workspaceId, userId, role, settings, scope, recorded }) {
    const own = id => administers(role) || id === userId;
    const inactive = id => find(state.users, id) && !rosterAssignment(state.users, id, workspaceId);
    const noRole = () => outside("The user of the expense has no active role in the twin.", "seed.users");
    // A team manager reads the expense of a user whom they do not manage and is refused the rest, with canManagerEditUsersTime on and off: rows 27 to 38 of
    // live-manager-expenses.json and live-settings-manager-expenses.json. For a managed user only the recorded decisions say what is allowed.
    const refused = (holder, answer) => !holdsRole(role, "team_manager") || !mayManage(userId, holder, state, scope) ? answer :
        outside("What a team manager may do for another user is known only for the recorded requests. Say in the seed whom the TEAM_MANAGER role covers, as entities.",
            "scope.managedUser");
    const unmeasured = () => role === "project_manager" &&
        (outside("This request is recorded for a member and a team manager, and not for a project manager.", "role"), true);
    if (verb === "list") {
        const wanted = query["user-id"];
        if (settings.expensesEnabled === false) return denied;
        if (own(wanted) && inactive(wanted)) return noRole();
        const invalid = pageRefusal(query["page-size"]);
        if (invalid || wanted === undefined) return invalid;
        if (own(wanted)) return find(state.users, wanted) ? undefined : forbidden;
        return unmeasured() ? undefined : refused(wanted, forbidden);
    }
    const write = ["create", "update"].includes(verb), current = find(state.expenses, params.expenseId);
    const invalid = write && formRefusal(verb, body);
    if (invalid) return invalid;
    if (settings.expensesEnabled === false) return denied;
    if (verb !== "create" && !current) return verb === "get" ? refusal("Expense doesn't belong to Workspace") : missing(params.expenseId);
    if (verb === "get") return;
    if (verb === "downloadReceipt") {
        // The recorded decision for a manager does not say whom the manager covers.
        if (own(current.userId) && recorded !== 200 && unmeasured()) return;
        if (own(current.userId) || (recorded === 200 && scope?.managedUser)) return current.fileId === params.fileId ? undefined : forbidden;
        return refused(current.userId, forbidden);
    }
    if (settings.automaticLock != null) return outside("This request is recorded only when automaticLock is null in the settings.", "settings.automaticLock");
    const early = [...(current ? [current] : []), ...(write ? [body] : [])].map(item => lockedOn(item.date, settings));
    if (current && (((current.locked || current.isLocked) && !early[0]) || current.invoiced || ![undefined, null, "UNSUBMITTED"].includes(current.approvalStatus))) {
        return outside("No recording writes to an expense that is locked, submitted or invoiced.", table);
    }
    if (inApprovedWeek(current ?? body, state)) return outside("No recording writes to an expense in an approved week.", "seed.approvals");
    const named = listOf(body.changeFields), changed = { ...current, ...(named.includes("USER") && { userId: body.userId }), ...(named.includes("DATE") && { date: body.date }) };
    if (current && !recordedChange([[current, verb === "delete" ? undefined : changed]], state)) return;
    const holder = (current ?? body).userId;
    if (!own(holder)) {
        if (recorded === 200) return;
        // For a managed user the setting counts. While it is off, each write is refused as for any other user
        // (capabilities-sweep-reference-managed-20261214020604807.json rows 153, 158 and 161). While it is on, the manager deletes the expense and gets another
        // refusal for a new and a changed one (capabilities-sweep-manager-edit-82-20261216043026323.json rows 2193, 2198 and 2201, without a project).
        return settings.canManagerEditUsersTime === false ? denied : refused(holder, denied);
    }
    if (inactive(holder)) return noRole();
    if (!administers(role) && early.includes(true)) {
        if (unmeasured()) return;
        if (verb === "update" && !early[1]) return outside("No recording moves an expense out of the locked time below administrator.", "body.date");
        if (verb === "update" && !early[0] && !named.includes("DATE")) return outside("No recording sends a locked date that the update does not change.", "body.date");
        const rows = { create: [182, 190], update: [184, 192], delete: [226, 230] }[verb];
        return { ...refusal(verb === "update" ? "Can't set expense to locked date." : "Can't edit locked expense.", 403, 1006),
            source: "spec/evidence/recordings/live-settings-lock.json#/rows/" + rows[Number(holdsRole(role, "team_manager"))] };
    }
    if (!write) return;
    const problem = referenceRefusal(verb, body, state, inactive);
    if (problem) return problem;
    const moves = verb === "create" || named.includes("PROJECT");
    if (verb === "update" && moves && !body.projectId) return refusal("ProjectId cannot be null or empty.", 400, 404);
    if (administers(role)) return;
    if (body.userId !== userId) {
        if (unmeasured()) return;
        return named.includes("USER") ? forbidden : outside("A member or manager is recorded only with their own user ID in the update.", "body.userId");
    }
    const seen = visible(find(state.projects, moves ? body.projectId : current.projectId), state, userId);
    if (seen === undefined) return outside("The twin does not know if this caller sees the project of the expense.", "seed.projects");
    if (!seen) {
        // Without a project the refusal is recorded for a project manager too.
        if (verb === "create" && body.projectId && unmeasured()) return;
        return verb === "create" ? refusal("User assigned to expense does not have permissions to view the expense's project", 403, 403) :
            outside("The refusal text is not recorded for a member or manager who changes an expense without a project that they see.", "body.projectId");
    }
    // While only administrators change the billable flag, a team manager still does and a member does not (live-settings-billable.json rows 45 and 63).
    if (settings.onlyAdminsCanChangeBillableStatus !== true) return;
    if (named.includes("BILLABLE")) return unmeasured() || role !== "member" ? undefined : forbidden;
    // A member's new expense gets the flag of the project. For a project manager no recording shows which flag counts.
    if (verb === "create" && (body.billable === true) !== (find(state.projects, body.projectId)?.billable === true)) unmeasured();
}

/**
 * While only administrators change the billable flag, a member's new expense has the flag of its project, whatever the member sends, and no reply
 * about an expense shows the flag to the member. The expense report does (live-settings-billable-expense.json rows 13 to 26). A later change by the
 * member keeps the flag of the expense, also when it moves to a project with the other one (live-settings-billable-changes.json rows 18 to 38).
 * A team manager and the administrators set the flag and see it (live-settings-billable.json rows 62 to 100).
 */
const flagFromProject = ({ role, workspace }) => role === "member" && workspace.workspaceSettings?.onlyAdminsCanChangeBillableStatus === true;
const seenBy = ctx => flagFromProject(ctx) ? ({ billable: _hidden, ...row }) => row : row => row;

/** An amount is a count of units for a category with a unit price, and money otherwise. The total is in cents. */
function priced({ categoryId, amount }, state) {
    const category = find(state.expenseCategories, categoryId);
    return category?.hasUnitPrice ? { quantity: amount, total: cents(amount * category.priceInCents) } : { quantity: 1, total: cents(amount * 100) };
}

/** What each value of changeFields takes from the body. An amount or a category sets both the quantity and the total. */
const taken = {
    USER: body => ({ userId: body.userId }), DATE: body => ({ date: stamp(body.date) }), PROJECT: body => ({ projectId: body.projectId }),
    TASK: body => ({ taskId: body.taskId || null }), NOTES: body => ({ notes: body.notes ?? null }), BILLABLE: body => ({ billable: body.billable === true }),
    CATEGORY: (body, state) => ({ categoryId: body.categoryId, ...priced(body, state) }), AMOUNT: priced, FILE: () => ({}),
};

const dayMs = 86_400_000;
const weekdays = ["SUNDAY", "MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY"];
const dayOf = time => Math.floor(time / dayMs) * dayMs;
const dayText = time => new Date(time).toISOString().slice(0, 10);
/**
 * The place of a day in a Java HashMap, which decides the order of the weeks in the list. Lists of two to nine weeks agree with its 16 places, and two weeks with
 * the same place stand by date (live-open-expense-days.json rows 27 and 28, and row 9 of reads-role-owner-nulls.json and of reads-role-member-nulls.json).
 */
const placeOf = (time, places) => {
    const [year, month, day] = dayText(time).split("-").map(Number), hash = (year & 0xFFFFF800) ^ ((year << 11) + (month << 6) + day);
    return (hash ^ (hash >>> 16)) & (places - 1);
};

/**
 * The list of one user's expenses, the newest date first. The totals cover each week of the caller's calendar that the page touches.
 * Without a user, an API key lists the caller's expenses and an add-on token lists everybody's (addon-user-tokens-expenses.json).
 */
function listed({ query, page }, ctx) {
    const { state, userId, addonToken } = ctx;
    const wanted = query["user-id"] ?? (addonToken ? undefined : userId);
    const rows = state.expenses.map((row, order) => ({ row, order, time: Date.parse(row.date) }))
        .filter(({ row }) => wanted === undefined || row.userId === wanted).sort((a, b) => b.time - a.time || b.order - a.order);
    const unknown = rows.find(({ row, time }) => !Number.isFinite(row.total) || !Number.isFinite(time));
    if (unknown) return outside("The list needs a date and a total in cents for each seed expense. Expense " + unknown.row.id + " has none.", table);
    const shown = page(rows);
    if (!shown) return;
    const start = Math.max(0, weekdays.indexOf(weekStartOf(userId, state)));
    const weekOf = time => dayOf(time) - (new Date(time).getUTCDay() - start + 7) % 7 * dayMs;
    const weeks = new Set(shown.map(({ time }) => weekOf(time)));
    const sums = key => {
        const totals = new Map();
        for (const { row, time } of rows) if (weeks.has(weekOf(time))) totals.set(key(time), (totals.get(key(time)) ?? 0) + row.total);
        return [...totals].sort(([a], [b]) => a - b);
    };
    const weekly = sums(weekOf);
    // Java doubles the places when more than three quarters are taken. No recording shows a page with so many weeks.
    let places = 16;
    while (weekly.length > places * 3 / 4) places *= 2;
    if (places > 16) ctx.headers["X-Clockify-Emulator-Evidence"] = "inferred";
    weekly.sort(([a], [b]) => placeOf(a, places) - placeOf(b, places));
    return {
        expenses: { expenses: shown.map(({ row }) => expenseRow(row, ctx)).map(seenBy(ctx)), count: rows.length },
        weeklyTotals: weekly.map(([time, total]) => ({ date: dayText(time), total })),
        dailyTotals: sums(dayOf).map(([time, total]) => ({ date: dayText(time), total, dateAsInstant: stamp(time) })),
    };
}

/**
 * Whether the lock date holds a date (live-settings-lock.json rows 180 to 211, for every role), or undefined for a workspace without one. The answer
 * to a create says false also for an administrator's expense before that date (rows 198 and 206).
 */
const lockedOn = (date, { lockTimeEntries }) => lockTimeEntries == null ? undefined : Date.parse(date) < Date.parse(lockTimeEntries);

/** Whether a stored time entry is locked: by its own field, or by the lock date once it has an end. */
export const entryLocked = ({ isLocked, timeInterval }, settings) => isLocked === true || (timeInterval?.end != null && lockedOn(timeInterval.start, settings) === true);

/** An expense as the list of expenses and a list of approval requests show it. */
export function expenseRow({ projectId, taskId, categoryId, ...row }, { state, workspace }) {
    const project = find(state.projects, projectId), task = find(state.tasks, taskId), category = find(state.expenseCategories, categoryId);
    return { id: row.id, workspaceId: row.workspaceId, userId: row.userId, date: row.date,
        project: project ? { id: project.id, name: project.name, color: project.color, clientId: project.clientId || "",
            clientName: find(state.clients, project.clientId)?.name ?? "" } : null,
        task: task ? { id: task.id, name: task.name } : null, category: category ? categoryView(category, row.workspaceId) : null,
        notes: row.notes ?? null,
        // Without a unit price the list shows the total as the quantity; a read of the expense shows 1.
        quantity: category?.hasUnitPrice ? row.quantity : row.total,
        billable: row.billable, fileId: row.fileId ?? null, fileName: state.receipts?.get(row.fileId)?.name ?? null, total: row.total,
        locked: lockedOn(row.date, workspace.workspaceSettings) ?? row.locked ?? false };
}

export function expense({ verb, params, query, body, page }, ctx) {
    const { state, workspaceId, nextId } = ctx;
    // Clockify stores no file for an empty one, and a change of FILE without a file removes the receipt (live-expense-receipts.json rows 50 and 58).
    const keep = file => {
        if (!file?.bytes.length) return null;
        const fileId = nextId();
        (state.receipts ??= new Map()).set(fileId, file);
        return fileId;
    };
    if (verb === "list") return listed({ query, page }, ctx);
    if (verb === "create") return () => {
        // A new expense keeps an empty projectId and taskId as they are (live-empty-texts.json rows 234 and 235).
        const item = { id: nextId(), workspaceId, userId: body.userId, ...taken.DATE(body), projectId: body.projectId ?? null, taskId: body.taskId ?? null, categoryId: body.categoryId,
            ...taken.NOTES(body), ...priced(body, state),
            billable: (flagFromProject(ctx) ? find(state.projects, body.projectId) : body)?.billable === true, fileId: keep(body.file), locked: false };
        state.expenses.push(item);
        return seenBy(ctx)(item);
    };
    const index = state.expenses.findIndex(item => item.id === params.expenseId), current = state.expenses[index];
    const shown = item => seenBy(ctx)({ ...item, locked: lockedOn(item.date, ctx.workspace.workspaceSettings) ?? item.locked });
    switch (verb) {
        case "get": return shown(current);
        case "downloadReceipt": {
            const receipt = state.receipts?.get(params.fileId);
            return receipt ? new Blob(written(receipt), { type: "application/octet-stream" }) :
                outside("The twin holds only the receipts that were uploaded to it, not the file of a seed expense.", "path.fileId");
        }
        case "update": return () => {
            const named = listOf(body.changeFields);
            const next = Object.assign({ ...current }, ...named.map(field => taken[field](body, state)));
            if (named.includes("FILE")) next.fileId = keep(body.file);
            return shown(state.expenses[index] = next);
        };
        case "delete": return () => {
            const invoice = heldByInvoice(state, current.id);
            state.expenses.splice(index, 1);
            // The invoice keeps the line, with the ID of the expense, and its amount. The flag changes with the last of its expenses
            // (live-imported-expenses.json rows 14 to 17).
            if (invoice && !invoice.items.some(line => line.expenseIds?.some(id => find(state.expenses, id)))) invoice.containsImportedExpenses = false;
            return null;
        };
    }
    return outside(noAnswer);
}
