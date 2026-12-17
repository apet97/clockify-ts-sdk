import { setTimeout as wait } from "node:timers/promises";

import { invoiceItemToWire } from "@apet97/clockify115-sdk/money";

import { matchesEntryFacts, matchesSavedEntry } from "../lib/capability-spot-evidence.mjs";
import { createClaims, eventually, isId, seconds, slug } from "./capability-probe.mjs";

const ARCHIVE_SETTLE_MS = 1_000;
const ENTRY_SETTLE_MS = 3_000;

const minute = 60_000, day = 86_400_000;
const week = { start: "2026-11-08T00:00:00Z", end: "2026-11-14T23:59:59.999Z" };
const page = { page: 1, pageSize: 5 };
const moment = { start: "2026-12-08T03:17:00Z", end: "2026-12-08T03:18:00Z", limit: "1" };
const draft = { start: "2099-06-15T00:00:00Z", end: "2099-06-17T00:00:00Z" };
const unused = { start: "2099-07-13T00:00:00Z", end: "2099-07-15T00:00:00Z" };
const one = { seriesUpdateOption: "THIS_ONE" };
const nobody = { contains: "CONTAINS", ids: [], status: "ACTIVE" };
const noApproval = { requiresApproval: false, specificMembers: false, teamManagers: false, userIds: [] };
const rateTarget = "TEST DEAC USER";
const missing = (error) => [400, 404].includes(error?.statusCode);

/** Facts that only hold under some workspace settings. */
export function fitsSettings({ action, role, entity }, settings, { prepared = false } = {}) {
    if (Object.hasOwn(entity, "locked") && entity.locked === true && !settings.lockTimeEntries) return false;
    if (!prepared && settings.timeTrackingMode !== "DEFAULT" && action.startsWith("timeEntries.") && action !== "timeEntries.startTimer") return false;
    return !(settings.onlyAdminsSeeAllTimeEntries && entity.subject === "other" && role.endsWith("_manager") &&
        entity.managerEntryVisibility === undefined);
}

export function createFixtures(ctx, writer, { ids, users, receive }) {
    const { clients, workspaceId, prefix, mark, last } = ctx;
    const owner = clients.owner.workspace(workspaceId);
    const claim = createClaims(ctx, users);
    const cleanups = [], made = new Map();
    const send = (name, input, wire, role = "owner") => {
        mark("spot-setup");
        return writer.send(ctx, role, name, input, wire);
    };
    const once = (key, make) => {
        if (!made.has(key)) made.set(key, make());
        return made.get(key);
    };
    const undo = (name, input) => cleanups.push(async () => {
        mark("spot-cleanup");
        await writer.send(ctx, "owner", name, input);
    });
    const visible = (read) => eventually(async () => {
        mark("spot-readback");
        try {
            return await read();
        } catch (error) {
            if (!missing(error)) throw error;
            return undefined;
        }
    }, (value) => value !== undefined, "fixture_not_visible");
    const other = (role) => role === "owner" ? "member" : "owner";
    const targetOf = ({ role, entity }) => entity.subject === "other" ? other(role) : role;
    const userOf = check => ids[targetOf(check)];

    const project = ({ visibility = "public", archived = false }) => once("project/" + visibility + "/" + archived, async () => {
        const name = prefix + "spot-" + visibility + (archived ? "-closed" : "-open"), isPublic = visibility === "public";
        const projectId = claim(await send("projects.create", { name, isPublic, billable: false }), { name, public: isPublic, archived: false });
        let closed = false;
        const close = async () => {
            const result = await send("projects.update", { projectId, name, isPublic, archived: true });
            if (result?.id !== projectId || result.archived !== true) throw new Error("project_not_archived");
            closed = true;
        };
        cleanups.push(async () => {
            if (!closed) await close();
            await send("projects.delete", { projectId });
        });
        const current = await visible(() => owner.projects.get({ projectId }));
        if (current.memberships?.some((item) => item.userId !== ids.owner)) throw new Error("unexpected_project_member");
        const tasks = {};
        for (const status of ["ACTIVE", "DONE"]) {
            const task = await send("tasks.create", { projectId, name: name + "-" + status.toLowerCase() });
            if (!isId(task?.id) || task.projectId !== projectId || task.status !== "ACTIVE") throw new Error("unconfirmed_fixture");
            tasks[status] = { taskId: task.id, name: task.name };
            if (status === "DONE") await send("tasks.update", { projectId, taskId: task.id, name: task.name, status });
        }
        if (archived) await close();
        for (const [status, { taskId }] of Object.entries(tasks)) {
            const task = await visible(() => owner.tasks.get({ projectId, taskId }));
            if (task.status !== status) throw new Error("unexpected_task_status");
        }
        return { projectId, name, isPublic, tasks };
    });
    const client = ({ archived = false } = {}) => once("client/" + archived, async () => {
        const name = prefix + "spot-client" + (archived ? "-closed" : "");
        const clientId = claim(await send("clients.create", { name }), { name, archived: false });
        let closed = false;
        const close = async () => {
            closed = (await send("clients.update", { clientId, name, archived: true }))?.archived === true;
            if (!closed) throw new Error("client_not_archived");
        };
        cleanups.push(async () => {
            if (!closed) await close();
            await send("clients.delete", { clientId });
        });
        if (archived) await close();
        return { clientId, name };
    });
    const tag = () => once("tag", async () => {
        const name = prefix + "spot-tag";
        const tagId = claim(await send("tags.create", { name }), { name, archived: false });
        undo("tags.delete", { tagId });
        return { tagId, name };
    });
    const group = (key) => once("group/" + key, async () => {
        const name = prefix + "spot-" + key;
        const groupId = claim(await send("userGroups.create", { name }), { name });
        undo("userGroups.delete", { groupId });
        return { groupId };
    });
    const policy = () => once("policy", async () => {
        const name = prefix + "spot-policy";
        const { groupId } = await group("policy");
        const body = { name, allowHalfDay: false, allowNegativeBalance: false, approve: noApproval, archived: false,
            everyoneIncludingNew: false, hasExpiration: false, users: nobody, userGroups: { ...nobody, ids: [groupId] } };
        const policyId = claim(await send("timeOffPolicies.create", { ...body, timeUnit: "DAYS" }), { name, archived: false });
        cleanups.push(() => dropPolicy(policyId));
        return { policyId, body };
    });
    async function dropPolicy(policyId) {
        const closed = await send("timeOffPolicies.updateStatus", { policyId, status: "ARCHIVED" });
        if (closed?.id !== policyId || closed.archived !== true) throw new Error("policy_not_archived");
        await send("timeOffPolicies.delete", { policyId });
    }
    const leave = () => once("leave", async () => {
        const name = prefix + "spot-leave";
        const { groupId } = await group("leave");
        const created = await send("timeOffPolicies.create", {
            name, timeUnit: "DAYS", allowHalfDay: false, hasExpiration: false, allowNegativeBalance: true, archived: false,
            everyoneIncludingNew: false, approve: { ...noApproval, requiresApproval: true, teamManagers: true },
            users: { ...nobody, ids: [ids.owner] }, userGroups: { ...nobody, ids: [groupId] },
        });
        const policyId = claim(created, { name, archived: false });
        cleanups.push(() => dropPolicy(policyId));
        if (created.userIds?.length !== 1 || created.userIds[0] !== ids.owner) throw new Error("unexpected_time_off_policy");
        const date = new Date(Date.now() + 200 * day);
        while ([0, 6].includes(date.getUTCDay())) date.setUTCDate(date.getUTCDate() + 1);
        const request = await send("timeOff.submit", { policyId, note: name,
            timeOffPeriod: { period: { start: date.toISOString().slice(0, 10), days: 1 } } });
        if (!isId(request?.id) || request.policyId !== policyId) throw new Error("unconfirmed_fixture");
        undo("timeOff.withdraw", { policyId, requestId: request.id });
        if ((request.status?.statusType ?? request.status) !== "PENDING") throw new Error("unexpected_request_state");
        return { policyId, requestId: request.id };
    });
    const invoice = () => once("invoice", async () => {
        const { clientId } = await client();
        const number = prefix + "spot", description = prefix + "spot-item";
        const created = await send("invoices.create", { clientId, currency: ctx.workspace.hourlyRate?.currency, number, issuedDate: seconds(Date.now()),
            dueDate: seconds(Date.now() + 7 * day) });
        if (!isId(created?.id)) throw new Error("unconfirmed_fixture");
        const invoiceId = created.id;
        undo("invoices.delete", { invoiceId });
        await visible(() => owner.invoices.get({ invoiceId }));
        await send("invoiceItems.create", { invoiceId,
            ...invoiceItemToWire({ description, applyTaxes: "NONE", itemType: "Service", quantity: 1, unitPrice: 0 }) });
        const current = await eventually(() => owner.invoices.get({ invoiceId }), (value) => value.items?.length === 1, "invoice_item_not_visible");
        if (current.status !== "UNSENT" || current.number !== number || current.items[0].description !== description) {
            throw new Error("unexpected_invoice_state");
        }
        return { invoiceId, order: current.items[0].order };
    });
    const category = ({ archived = false } = {}) => once("category/" + archived, async () => {
        const name = prefix + "spot-category" + (archived ? "-closed" : "");
        const categoryId = claim(await send("expenseCategories.create", { name }), { name, archived: false });
        let closed = false;
        const close = async () => {
            closed = (await send("expenseCategories.archive", { categoryId, archived: true }))?.archived === true;
            if (!closed) throw new Error("category_not_archived");
            await wait(ARCHIVE_SETTLE_MS);
        };
        cleanups.push(async () => {
            if (!closed) await close();
            await send("expenseCategories.delete", { categoryId });
        });
        if (archived) await close();
        return { categoryId };
    });
    async function expenseForm(check) {
        const { categoryId } = await category();
        return { amount: 1, billable: false, categoryId, userId: userOf(check), date: seconds(Date.now() - 10 * minute),
            notes: prefix + slug(check.role) + "-" + check.entity.subject };
    }
    const expense = (check) => once("expense/" + userOf(check), async () => {
        const form = await expenseForm(check);
        const created = await send("expenses.create", form);
        if (!isId(created?.id)) throw new Error("unconfirmed_fixture");
        undo("expenses.delete", { expenseId: created.id });
        const current = await visible(() => owner.expenses.get({ expenseId: created.id }));
        if (current.userId !== form.userId || current.locked === true || current.projectId) throw new Error("unexpected_expense");
        return { expenseId: created.id, form };
    });
    const customField = (key, body) => once("field/" + key, async () => {
        const name = prefix + "spot-" + key;
        const request = { name, type: "TXT", entityType: "TIMEENTRY", required: false, status: "VISIBLE", ...body };
        const created = await send("customFields.createForWorkspace", request);
        const customFieldId = claim(created, { name, type: "TXT", required: false, status: request.status });
        undo("customFields.deleteForWorkspace", { customFieldId });
        return { customFieldId, name };
    });
    const projectField = ({ entity: { fieldStatus = "VISIBLE", fieldOverride = false } }, linked) => {
        const key = "entry-" + fieldStatus.toLowerCase() + (fieldOverride ? "-override" : "") + (linked ? "-linked" : "");
        return once("link/" + key, async () => {
            const { projectId } = await project({});
            const { customFieldId, name } = await customField(key, { status: fieldStatus });
            const patch = { projectId, customFieldId, status: "VISIBLE", ...(fieldOverride && { defaultValue: name + "-default" }) };
            if (linked) {
                const result = await send("customFields.updateForProject", patch);
                if (result?.id !== customFieldId) throw new Error("unconfirmed_project_field");
            }
            return patch;
        });
    };
    async function entry(key, body, userId = ids.owner) {
        const description = prefix + "spot-" + key;
        const start = Date.now() - 60 * minute;
        const input = { start: seconds(start), end: seconds(start + minute), billable: false, description, ...body };
        const created = userId === ids.owner ? await send("timeEntries.create", input) :
            await send("timeEntries.createForUser", { ...input, userId });
        return { timeEntryId: keep(created, userId, description), ...input };
    }
    function keep(record, userId, description) {
        const timeEntryId = claim(record, { userId, description });
        undo("timeEntries.delete", { timeEntryId });
        return timeEntryId;
    }
    const asRecorded = (full, entity) => {
        const body = { ...full };
        if (!entity.project) delete body.projectId;
        if (!entity.task) delete body.taskId;
        if (!entity.tag) delete body.tagIds;
        if (entity.description === false) delete body.description;
        return body;
    };
    const fieldValues = { TXT: "spot", NUMBER: 173, CHECKBOX: true, LINK: "https://example.com/spot",
        DROPDOWN_SINGLE: "one", DROPDOWN_MULTIPLE: ["one"] };
    async function requiredField({ fieldType = "TXT" }) {
        const name = prefix + "spot-required-" + made.size;
        made.set(name, true);
        const body = { name, type: fieldType, required: true, status: "VISIBLE",
            ...(fieldType.startsWith("DROPDOWN") && { allowedValues: ["one", "two"] }) };
        const created = await send("customFields.createForWorkspace", { ...body, entityType: "TIMEENTRY" });
        const customFieldId = claim(created, { name, type: fieldType, status: "VISIBLE" });
        let removed = false;
        const remove = async () => {
            if (removed) return;
            await send("customFields.deleteForWorkspace", { customFieldId });
            removed = true;
        };
        cleanups.push(remove);
        const field = created.required ? created : await send("customFields.updateForWorkspace", { customFieldId, ...body, onlyAdminCanEdit: false });
        if (field?.id !== customFieldId || field.required !== true) throw new Error("field_not_required");
        return { customFieldId, value: fieldValues[fieldType], remove };
    }
    const links = async (entity = { project: true, task: true, tag: true }) => {
        const target = (entity.project || entity.task) && await project(entity);
        const tagged = entity.tag ?? (entity.requiredCustomField && ctx.workspace?.workspaceSettings?.forceTags);
        return { ...(entity.project && { projectId: target.projectId }),
            ...(entity.task && { taskId: target.tasks[entity.taskStatus ?? "ACTIVE"].taskId }),
            ...(tagged && { tagIds: [(await tag()).tagId] }) };
    };
    async function seedEntry(check, body) {
        if (!matchesEntryFacts(check.entity, body)) throw new Error("spot_entry_mismatch");
        const created = await send("timeEntries.create", body, undefined, targetOf(check));
        const timeEntryId = keep(created, userOf(check), body.description);
        if (!matchesSavedEntry(check.entity, body, created, ids[check.role])) throw new Error("spot_entry_mismatch");
        return timeEntryId;
    }
    async function idle(role) {
        mark("spot-timer-read");
        const running = await clients[role].workspace(workspaceId).timeEntries.listForUser({ userId: ids[role], "in-progress": true, "page-size": 2 });
        if (!Array.isArray(running) || running.length) throw new Error("active_timer");
    }
    const assignment = (check) => once("assignment/" + userOf(check), async () => {
        const { projectId } = await project({});
        const note = prefix + "spot-assignment";
        const created = await send("scheduling.createRecurring", { ...draft, userId: userOf(check), projectId, hoursPerDay: 1, note,
            recurringAssignment: { repeat: false, weeks: 1 } });
        const [item] = created ?? [];
        if (created?.length !== 1 || !isId(item.id) || item.projectId !== projectId || item.published !== false) throw new Error("unconfirmed_fixture");
        undo("scheduling.deleteRecurring", { assignmentId: item.id, ...one });
        return { assignmentId: item.id };
    });
    const reportFilter = { exportType: "JSON_V1", dateRangeStart: "2099-06-01T00:00:00Z", dateRangeEnd: "2099-06-08T00:00:00Z",
        summaryFilter: { groups: ["USER"] } };
    const reportBody = (name) => ({ name, type: "SUMMARY", isPublic: false, filter: reportFilter });
    const sharedReport = () => once("report", async () => {
        const name = prefix + "spot-report";
        const created = await send("sharedReports.create", reportBody(name));
        if (!isId(created?.id) || created.name !== name) throw new Error("unconfirmed_fixture");
        undo("sharedReports.delete", { sharedReportId: created.id });
        return { sharedReportId: created.id };
    });
    const address = () => once("listener", async () => {
        const listener = await receive(workspaceId);
        cleanups.push(() => listener.close());
        return listener.url;
    });
    const hookForm = async (suffix) => ({ name: prefix.slice(0, 27) + "-" + suffix, url: await address(), webhookEvent: "NEW_TAG",
        triggerSourceType: "WORKSPACE_ID", triggerSource: [] });
    const hook = () => once("hook", async () => {
        const form = await hookForm("0a");
        const webhookId = claim(await send("webhooks.create", form), { name: form.name, webhookEvent: form.webhookEvent });
        undo("webhooks.delete", { webhookId });
        return { webhookId };
    });

    const changes = ({ entity }) => ({ input: { type: [entity.changes].flat(), ...moment } });
    const onTask = (body) => async ({ entity }) => {
        const { projectId, tasks } = await project(entity);
        const { taskId, name } = tasks[entity.taskStatus];
        return { input: { projectId, taskId, ...body?.(name, entity) } };
    };
    const onProject = (body) => async (check) => {
        const target = await project(check.entity);
        return { input: { projectId: target.projectId, ...body?.(target, check) } };
    };
    const report = (extra) => async (check) => {
        const { entity } = check;
        const scoped = entity.project || entity.visibility;
        return { input: { amountShown: entity.measure, dateRangeStart: "2026-11-29T00:00:00.000Z", dateRangeEnd: "2026-12-05T23:59:59.999Z",
            exportType: "JSON", rounding: false, timeZone: "UTC", ...extra,
            users: { ids: [userOf(check)], contains: "CONTAINS", status: "ALL" },
            ...(scoped && { projects: { ids: [(await project(entity)).projectId], contains: "CONTAINS" } }) } };
    };
    const profileField = ({ entity }) => customField("profile", { entityType: "USER", onlyAdminCanEdit: entity.onlyAdminCanEdit });
    const pair = async (userId) => [await entry("pair-1-" + made.size, {}, userId), await entry("pair-2-" + made.size, {}, userId)];
    const removeCreated = (name, key) => (data) => {
        if (!isId(data?.id)) throw new Error("unconfirmed_fixture");
        undo(name, { [key]: data.id });
    };

    const testUser = () => once("user", async () => {
        mark("spot-user-read");
        const found = (await owner.users.list({ name: rateTarget, status: "ALL", memberships: "WORKSPACE", "include-roles": true, "page-size": 200 }))
            .filter((user) => user.name === rateTarget);
        last().response = null;
        if (found.length !== 1 || found[0].roles?.length || Object.values(ids).includes(found[0].id)) throw new Error("unconfirmed_synthetic_target");
        return found[0].id;
    });
    const grantPolicy = () => once("grant-policy", async () => {
        const name = prefix + "spot-grant-policy", userId = await testUser();
        const { groupId } = await group("grant-policy");
        const created = await send("timeOffPolicies.create", { name, timeUnit: "DAYS", allowHalfDay: false, hasExpiration: false,
            allowNegativeBalance: true, archived: false, everyoneIncludingNew: false,
            approve: { ...noApproval, requiresApproval: true, teamManagers: true },
            users: { ...nobody, ids: [userId] }, userGroups: { ...nobody, ids: [groupId] } });
        const policyId = claim(created, { name, archived: false });
        cleanups.push(() => dropPolicy(policyId));
        if (created.userIds?.length !== 1 || created.userIds[0] !== userId) throw new Error("unexpected_time_off_policy");
        return { policyId, userId, note: name };
    });
    const grant = () => once("grant", async () => {
        const { policyId, userId, note } = await grantPolicy();
        await send("balanceAssignment.createBalanceAssignment", { policyId, userIds: [userId], balance: 1, note });
        const [item] = await eventually(async () => {
            mark("spot-readback");
            const found = await owner.balanceAssignment.getBalanceAssignmentsForUserAndPolicy({ userId, policyId });
            last().response = null;
            return found;
        }, (found) => found?.length === 1 && isId(found[0].id), "balance_grant_not_visible");
        return { policyId, userId, balanceAssignmentId: item.id, note };
    });

    const requests = {
        "balanceAssignment.createBalanceAssignment": async () => {
            const { policyId, userId, note } = await grantPolicy();
            return { input: { policyId, userIds: [userId], balance: 1, note } };
        },
        "balanceAssignment.updateBalanceAssignment": async () => ({ input: { ...await grant(), balanceChange: 2 } }),
        "balanceAssignment.deleteBalanceAssignment": async () => ({ input: await grant() }),
        "invoicePayments.create": async () => ({ input: { invoiceId: (await invoice()).invoiceId, amount: 100,
            paymentDate: seconds(Date.now()), note: prefix + "spot-payment" } }),
        "userGroups.addMembers": async () => ({ input: { ...await group("members"), userId: await testUser() } }),
        "users.removeRole": async () => {
            const { projectId } = await project({});
            const input = { userId: await testUser(), role: "PROJECT_MANAGER", entityId: projectId };
            let held = true;
            cleanups.push(async () => {
                if (held) await send("users.removeRole", input);
            });
            await send("users.giveRole", input);
            return { input, accepted: () => { held = false; } };
        },
        "approvals.list": ({ entity }) => ({ input: { status: entity.approvalState, "page-size": 5 } }),
        "balanceAssignment.getBalanceAssignmentsForUserAndPolicy": async (check) =>
            ({ input: { userId: userOf(check), policyId: (await policy()).policyId } }),
        "balances.getForUser": (check) => ({ input: { userId: userOf(check), "page-size": 5 } }),
        "clients.update": async ({ entity }) => {
            const { clientId, name } = await client(entity);
            return { input: { clientId, name: name + "-edit", archived: entity.archived } };
        },
        "customFields.removeFromProject": async (check) => {
            const { projectId, customFieldId } = await projectField(check, true);
            return { input: { projectId, customFieldId } };
        },
        "customFields.updateForProject": async (check) => ({ input: await projectField(check, false) }),
        "customFields.updateForWorkspace": async () => {
            const { customFieldId, name } = await customField("entry");
            return { input: { customFieldId, name: name + "-edit", type: "TXT", status: "VISIBLE", required: false } };
        },
        "entityChangesExperimental.listCreated": changes,
        "entityChangesExperimental.listDeleted": changes,
        "entityChangesExperimental.listUpdated": changes,
        "expenseCategories.delete": async ({ entity }) => ({ input: await category(entity) }),
        "expenses.create": async (check) => ({ input: await expenseForm(check), accepted: removeCreated("expenses.delete", "expenseId") }),
        "expenses.update": async (check) => {
            const { expenseId, form } = await expense(check);
            const input = { ...form, expenseId, notes: form.notes + "-edit", changeFields: ["NOTES"] };
            const { expenseId: _path, ...body } = input;
            return { input, wire: { ...body, changeFields: "NOTES" } };
        },
        "holidays.create": ({ role }) => ({ input: { name: prefix + "spot-" + slug(role), occursAnnually: false, everyoneIncludingNew: false,
            datePeriod: { startDate: "2099-06-01", endDate: "2099-06-01" }, users: nobody, userGroups: nobody,
            automaticTimeEntryCreation: { enabled: false, defaultEntities: {} } }, accepted: removeCreated("holidays.delete", "holidayId") }),
        "invoiceItems.delete": async () => ({ input: await invoice() }),
        "invoicePayments.list": async () => ({ input: { invoiceId: (await invoice()).invoiceId, "page-size": 5 } }),
        "invoiceSettings.get": () => ({ input: {} }),
        "invoices.delete": async () => ({ input: { invoiceId: (await invoice()).invoiceId } }),
        "invoices.get": async () => ({ input: { invoiceId: (await invoice()).invoiceId } }),
        "memberProfiles.update": async (check) => {
            const { customFieldId } = await profileField(check);
            return { input: { userId: userOf(check), userCustomFields: [{ customFieldId, value: prefix + "spot-patch" }] } };
        },
        "projects.delete": onProject(),
        "projects.get": onProject(),
        "projects.update": onProject(({ name, isPublic }) => ({ name: name + "-edit", isPublic })),
        "projects.updateUserCostRate": onProject((_, check) => ({ userId: userOf(check), amount: 125 })),
        "projects.updateUserHourlyRate": onProject((_, check) => ({ userId: userOf(check), amount: 125 })),
        "reports.detailed": report({ detailedFilter: page }),
        "reports.summary": report({ summaryFilter: { groups: ["PROJECT"] } }),
        "reports.weekly": report({ weeklyFilter: { group: "USER", subgroup: "TIME" } }),
        "scheduling.copy": async (check) => ({ input: { ...await assignment(check), userId: userOf(check), ...one },
            accepted(data) {
                for (const { id } of [data].flat()) {
                    if (!isId(id)) throw new Error("unconfirmed_fixture");
                    undo("scheduling.deleteRecurring", { assignmentId: id, ...one });
                }
            } }),
        "scheduling.deleteRecurring": async (check) => ({ input: { ...await assignment(check), ...one } }),
        "scheduling.list": () => ({ input: week }),
        "scheduling.listOnProject": onProject(() => ({ start: week.start, end: "2026-11-14T23:59:59Z" })),
        "scheduling.listPerProject": () => ({ input: { ...week, ...page } }),
        "scheduling.publish": async () => {
            mark("spot-publish-window");
            const items = await owner.scheduling.list({ start: "2099-07-10T00:00:00Z", end: "2099-07-19T00:00:00Z", page: 1, "page-size": 50 });
            if (!Array.isArray(items) || items.length || last().lastPage !== true) throw new Error("assignment_window_unconfirmed");
            return { input: { ...unused, notifyUsers: false } };
        },
        "scheduling.updateRecurring": async (check) => ({ input: { ...await assignment(check), ...draft, hoursPerDay: 2, ...one } }),
        "schedulingDeprecated.getProjectTotals": () => ({ input: week }),
        "sharedReports.create": ({ role }) => ({ input: reportBody(prefix + "spot-" + slug(role)),
            accepted: removeCreated("sharedReports.delete", "sharedReportId") }),
        "sharedReports.update": async () => ({ input: { ...await sharedReport(), ...reportBody(prefix + "spot-report-edit") } }),
        "tags.update": async () => {
            const { tagId, name } = await tag();
            return { input: { tagId, name: name + "-edit", archived: false } };
        },
        "tasks.create": onProject(({ name }) => ({ name: name + "-task" })),
        "tasks.delete": onTask(),
        "tasks.get": onTask(),
        "tasks.list": onProject(() => ({ "page-size": 50 })),
        "tasks.update": onTask((name, { taskStatus }) => ({ name: name + "-edit", status: taskStatus })),
        "tasks.updateBillableRate": onTask(() => ({ amount: 225 })),
        "tasks.updateCostRate": onTask(() => ({ amount: 125 })),
        "timeEntries.delete": async ({ entity }) => {
            if (entity.managedUser !== true) throw new Error("unsupported_spot_check");
            mark("spot-relationship");
            const managers = await owner.users.findUserTeamManagers({ userId: ids.member, page: 1, "page-size": 200 });
            last().response = null;
            if (!managers.some((user) => user.id === ids.team_manager)) throw new Error("member_not_managed");
            return { input: { timeEntryId: (await entry("managed", {}, ids.member)).timeEntryId } };
        },
        "timeEntries.deleteMany": async (check) => ({ input: { userId: userOf(check),
            "time-entry-ids": (await pair(userOf(check))).map((item) => item.timeEntryId) } }),
        "timeEntries.duplicate": async (check) => {
            const start = Date.now() - 60 * minute, userId = userOf(check);
            const timeEntryId = await seedEntry(check, { start: seconds(start), end: seconds(start + minute),
                description: prefix + "spot-copy", billable: false, ...await links(check.entity) });
            return { input: { userId, timeEntryId }, accepted(data) {
                for (const item of [data].flat()) keep(item, userId, item.description);
            } };
        },
        "timeEntries.markInvoiced": async (check) => {
            const linked = await links(), userId = userOf(check);
            const targets = [await entry("invoiced-1", linked, userId), await entry("invoiced-2", linked, userId)];
            return { input: { timeEntryIds: targets.map((item) => item.timeEntryId), invoiced: false } };
        },
        "timeEntries.startTimer": async ({ role, entity, rule }) => {
            await idle(role);
            const userId = ids[role], description = prefix + "spot-timer-" + slug(role);
            const start = Date.now();
            const supplied = rule === "required-field" || entity.project ? await links() : {};
            const created = await send("timeEntries.create", { start: seconds(start), description, ...supplied }, undefined, role);
            const id = keep(created, userId, description);
            await wait(ENTRY_SETTLE_MS);
            const end = seconds(Date.now());
            await send("timeEntries.updateForUser", { userId, end }, undefined, role);
            const full = { id, start: seconds(start), end, description: description + "-edit", billable: false, ...supplied };
            if (rule !== "required-field") return { input: { userId, body: [asRecorded(full, entity)] } };
            return { input: { userId, body: [asRecorded(full, entity)] }, control: { input: { userId, body: [full] } } };
        },
        "timeEntries.update": async (check) => {
            const { timeEntryId, ...body } = await entry("edit-" + slug(check.role), await links(), userOf(check));
            const full = { timeEntryId, ...body, description: body.description + "-edit" };
            if (check.rule !== "required-field") return { input: full };
            return { input: asRecorded(full, check.entity), control: { input: full } };
        },
        "timeEntries.updateForUser": async (check) => {
            const { role, entity, rule } = check;
            await idle(targetOf(check));
            const start = entity.locked ? Date.parse("2026-12-12T10:00:00Z") : Date.now() - 5 * minute;
            const description = prefix + "spot-running-" + slug(role);
            const supplied = await links(entity);
            const required = rule === "required-field" && entity.requiredCustomField ? await requiredField(entity) : undefined;
            const body = { start: seconds(start), description, ...supplied };
            const timeEntryId = await seedEntry(check, body);
            const input = { userId: userOf(check), end: seconds(start + minute) };
            if (rule !== "required-field") return { input };
            const before = async () => {
                const complete = required ? supplied : await links({ ...entity, project: true, task: ctx.workspace?.workspaceSettings?.forceTasks });
                await send("timeEntries.update", { timeEntryId, start: body.start, billable: false, description, ...complete,
                    ...(required && { customFields: [{ customFieldId: required.customFieldId, sourceType: "WORKSPACE",
                        value: required.value }] }) });
            };
            return { input, control: { input, before }, after: required?.remove };
        },
        "timeOff.changeTimeOffRequestStatus": async () => ({ input: { ...await leave(), status: "APPROVED" } }),
        "timeOff.list": () => ({ input: { ...page, statuses: ["ALL"] } }),
        "timeOffPolicies.get": async () => ({ input: { policyId: (await policy()).policyId } }),
        "timeOffPolicies.update": async () => {
            const { policyId, body } = await policy();
            return { input: { policyId, ...body, name: body.name + "-edit", toilSyncMethod: "IGNORE_NEW_USERS" } };
        },
        "userGroups.delete": async () => ({ input: await group("empty") }),
        "users.updateUserCustomFieldValue": async (check) =>
            ({ input: { userId: userOf(check), customFieldId: (await profileField(check)).customFieldId, value: prefix + "spot-put" } }),
        "webhooks.create": async () => ({ input: await hookForm("1a"), accepted: removeCreated("webhooks.delete", "webhookId") }),
        "webhooks.get": async () => ({ input: await hook() }),
        "webhooks.getWebhookEventStatusesWithLatestLog": async () => ({ input: { ...await hook(), page: 0, size: 10 } }),
        "webhooks.list": () => ({ input: {} }),
        "workspaces.updateUserHourlyRate": async () => {
            mark("spot-rate-target");
            const found = (await owner.users.list({ name: rateTarget, status: "ALL", memberships: "WORKSPACE", "include-roles": true, "page-size": 200 }))
                .filter((user) => user.name === rateTarget);
            last().response = null;
            const rate = found[0]?.memberships?.find((item) => item.targetId === workspaceId && item.membershipType === "WORKSPACE")?.hourlyRate;
            if (found.length !== 1 || found[0].roles?.length || Object.values(ids).includes(found[0].id) ||
                !Number.isSafeInteger(rate?.amount)) throw new Error("unconfirmed_rate_target");
            return { input: { userId: found[0].id, amount: rate.amount + 1 },
                accepted: () => undo("workspaces.updateUserHourlyRate", { userId: found[0].id, amount: rate.amount }) };
        },
    };

    return {
        supports: (action) => Object.hasOwn(requests, action),
        prepare: async (check) => requests[check.action](check),
        /** Newest first. Carry on after a failure, and then report it. */
        async remove() {
            let failed = 0;
            while (cleanups.length) {
                const step = cleanups.pop();
                try {
                    await step();
                } catch (error) {
                    console.info("Cleanup step failed", error?.statusCode ?? error?.message);
                    failed++;
                }
            }
            if (failed) throw new Error("spot_cleanup_failed");
        },
    };
}
