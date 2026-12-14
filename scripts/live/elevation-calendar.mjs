// Run each mode separately. Only workspace-scoped CRUD. No shared-report viewer or delivery.
import { pathToFileURL } from "node:url";

import { parseId } from "@apet97/clockify115-sdk/domain";
import { operations } from "@apet97/clockify115-sdk/operations";

import { withEmptyGroup } from "./elevation-empty-group.mjs";
import { identify } from "./elevation-entities.mjs";
import { failRun, roleNames, runElevation } from "./elevation.mjs";

const validId = (value) => typeof value === "string" && /^[a-f0-9]{24}$/.test(value);
const empty = (value) => Array.isArray(value) && value.length === 0;
const only = (ids, expected) => Array.isArray(ids) && ids.length === 1 && ids[0] === expected;
const modes = ["--holidays", "--group-holiday", "--reports"];
const datePeriod = { startDate: "2099-06-01", endDate: "2099-06-01" };

function holiday(name, groupId) {
    const nobody = () => ({ contains: "CONTAINS", ids: [], status: "ACTIVE" });
    return {
        name, datePeriod: { ...datePeriod }, occursAnnually: false, everyoneIncludingNew: false,
        users: nobody(), userGroups: { ...nobody(), ids: groupId ? [groupId] : [] },
        automaticTimeEntryCreation: { enabled: false, defaultEntities: {} },
    };
}

// Same far-future SUMMARY filter as the historical shared_report.create_own probe.
function report(name) {
    return {
        name, type: "SUMMARY", isPublic: false,
        filter: { exportType: "JSON_V1", dateRangeStart: "2099-06-01T00:00:00Z",
            dateRangeEnd: "2099-06-08T00:00:00Z", summaryFilter: { groups: ["USER"] } },
    };
}

function unassigned(item, groupId, ownerRead) {
    // HolidayDto defaults all three flags to false. A sparse write response is
    // provisional until an owner list explicitly confirms every disabled flag.
    const off = (value) => value === false || (groupId && !ownerRead && value === undefined);
    const groups = item.userGroupIds;
    const details = item.userGroups;
    const automatic = item.automaticTimeEntryCreation;
    return off(item.everyoneIncludingNew) && off(item.occursAnnually) &&
        empty(item.userIds) && (groupId ? only(groups, groupId) : empty(groups)) &&
        (item.users == null || empty(item.users)) && (details == null || empty(details) ||
            (groupId && Array.isArray(details) && details.length === 1 && details[0]?.id === groupId)) &&
        item.projectId == null && item.taskId == null && (off(automatic) ||
            (automatic?.enabled === false && automatic.defaultEntities?.projectId == null && automatic.defaultEntities?.taskId == null)) &&
        item.datePeriod?.startDate === datePeriod.startDate && item.datePeriod?.endDate === datePeriod.endDate;
}

function deliveryRisk(item) {
    return Object.entries(item).some(([key, value]) => {
        if (value == null || value === false || value === "" || empty(value)) return false;
        if (/email|address|link|url|notify|notification|recipient|publish|schedule|sharedWith|invite|webhook/i.test(key)) return true;
        return typeof value === "object" && deliveryRisk(value);
    });
}

function privateReport(item) {
    // SharedReport explicitly permits null visibility lists. Missing controls are not proof.
    return item.type === "SUMMARY" && item.isPublic === false &&
        [item.visibleToUsers, item.visibleToUserGroups].every((value) => value === null || empty(value)) &&
        !deliveryRisk(item);
}

function unknown(row, reason) {
    row.observed = "unknown-" + reason;
    throw new Error(reason);
}

export async function probeCalendar(ctx, mode) {
    const { clients, workspaceId, workspace, prefix } = ctx;
    if (!modes.includes(mode)) throw new Error("choose_holidays_or_reports");
    const settings = workspace.workspaceSettings;
    if (!validId(workspaceId) || !/^zz-sdk-test-\d{17}-$/.test(prefix) ||
        settings.lockTimeEntries !== null || settings.automaticLock !== null ||
        ["forceProjects", "forceTasks", "forceTags"].some((key) => settings[key] !== false)) {
        throw new Error("unlocked_baseline_required");
    }
    const actors = await identify(ctx, clients.owner.workspace(workspaceId));
    return probeCalendarForActors(ctx, mode, actors);
}

// The settings batch verifies its actors once with an entry satisfying the
// active requirements. Calendar controls never write entries themselves.
export async function probeCalendarForActors(ctx, mode, actors) {
    if (!modes.includes(mode)) throw new Error("choose_holidays_or_reports");
    const pending = [];
    const run = (group) => observe(ctx, mode, actors, group, pending);
    const counts = mode === "--group-holiday" ? await withEmptyGroup(ctx, run) : await run();
    // Group-only cases require confirmed removal of the synthetic group as well.
    for (const row of pending) row.case = "probe";
    console.info(mode, counts);
    return counts;
}

async function observe({ clients, workspaceId, prefix, mark, last, calls, project }, mode, actors, group, pending) {
    const reports = mode === "--reports";
    const resource = reports ? "sharedReports" : "holidays";
    const build = reports ? report : holiday;
    const scope = reports ? { visibility: "private" } : { empty: true, ...(group && { groupOnly: true }) };
    const projectedGroup = group && project(group.groupId);
    if (group && (!/^0{20}\d{4}$/.test(projectedGroup) || projectedGroup === group.groupId)) {
        throw new Error("missing_anonymous_group");
    }
    const api = (role) => clients[role].workspace(workspaceId)[resource];
    const issued = new Set();
    let ownerVerified = false;
    const counts = { supported: 0, restricted: 0, unknown: 0, removed: 0 };

    async function send(role, method, ref, name, entity) {
        await group?.verify();
        const before = calls();
        mark(entity ? "calendar-attempt" : "calendar-setup", entity ? { entity } : {});
        const body = name && build(name, group?.groupId);
        let data, error;
        try {
            data = await api(role)[method]({ ...ref, ...(body && { body }) });
        } catch (caught) {
            if (![400, 403, 404, 409, 422].includes(caught?.statusCode)) throw caught;
            error = caught;
        }
        const row = last();
        if (calls() !== before + 1 || row.role !== role || row.operationId !== operations().get(resource + "." + method).operationId ||
            (error ? row.status !== error.statusCode : !(row.status >= 200 && row.status < 300))) {
            throw new Error("operation_mismatch");
        }
        // Only these fixed, synthetic request fields. Never copy an arbitrary response or URL.
        if (body) {
            const sent = row.request.body;
            if (sent?.name !== name || (reports && sent.isPublic !== false) ||
                (group && (!only(sent.userGroups?.ids, projectedGroup) || !empty(sent.users?.ids) ||
                    sent.everyoneIncludingNew !== false || sent.automaticTimeEntryCreation?.enabled !== false))) {
                unknown(row, "calendar_request_mismatch");
            }
            row.request.body = build(name, projectedGroup);
        }
        if (!error && data) row.response = project({ id: data.id, name: data.name, ...(reports && { isPublic: data.isPublic }) });
        return { ok: !error, row, data };
    }

    async function list(creator) {
        mark("calendar-check");
        const response = reports
            ? await api(creator).list({ page: 1, pageSize: 50 })
            : await api("owner").list({ page: 1, "page-size": 200 });
        const items = reports ? response?.reports : response;
        const row = last();
        if (!Array.isArray(items) || items.some((item) => !validId(item?.id)) || row.lastPage === false || (reports
            ? response.count !== items.length : items.length >= 200)) unknown(row, "incomplete_calendar_list");
        const ids = items.map(({ id }) => project({ id }));
        row.response = reports ? { count: response.count, reports: ids } : ids;
        return items;
    }

    // Keep the privacy and assignment checks in the cassette alongside synthetic IDs.
    function checked(item, creator, id, name, row, ownerRead = false) {
        // The list omits both nullable identity fields and supplies a link even for a
        // private report. Only accept this shape for the exact ID and name returned
        // by a verified create, through its creator's scoped list. Never follow the link.
        const sparse = reports && ownerRead && item?.workspaceId == null && item?.userId == null &&
            typeof item?.link === "string" && item.link.length > 0;
        if (item?.id !== id || (!sparse && item.workspaceId !== workspaceId) || item.name !== name ||
            (reports ? sparse ? !privateReport({ ...item, link: undefined }) :
                item.userId !== actors.get(creator) || !privateReport(item) : !unassigned(item, group?.groupId, ownerRead))) {
            unknown(row, reports ? "private_report_unconfirmed" : "unassigned_holiday_unconfirmed");
        }
        const projection = project({ id, name, ...(!sparse && { workspaceId, ...(reports && { userId: item.userId }) }) });
        if (reports) return { ...projection, type: "SUMMARY", isPublic: false,
            visibleToUsers: item.visibleToUsers, visibleToUserGroups: item.visibleToUserGroups };
        const automatic = item.automaticTimeEntryCreation;
        return { ...projection, datePeriod: { ...datePeriod }, userIds: [], userGroupIds: projectedGroup ? [projectedGroup] : [],
            ...(item.everyoneIncludingNew === false && { everyoneIncludingNew: false }),
            ...(item.occursAnnually === false && { occursAnnually: false }),
            ...(automatic !== undefined && { automaticTimeEntryCreation: automatic === false ? false : { enabled: false } }) };
    }

    async function confirm(creator, id, name, created = false) {
        let items = await list(creator);
        const same = (item) => item.id === id || item.name === name;
        // A fresh group holiday can be absent on the first complete
        // owner list. A conflicting ID, name or assignment still fails.
        if (created && !reports && !items.some(same)) {
            await new Promise(resolve => setTimeout(resolve, 1500));
            items = await list(creator);
        }
        const row = last();
        const matches = items.filter(same);
        if (matches.length !== 1) unknown(row, "calendar_fixture_unconfirmed");
        const value = checked(matches[0], creator, id, name, row, true);
        const projected = reports ? row.response.reports : row.response;
        projected[items.indexOf(matches[0])] = value;
        row.observed = reports ? "private-no-recipients" : group
            ? "only-empty-group-no-automatic-entries" : "unassigned-no-automatic-entries";
    }

    async function absent(creator, id, name) {
        const items = await list(creator);
        if (items.some((item) => (id && item.id === id) || item.name === name || item.name === name + "-edit")) {
            unknown(last(), "calendar_fixture_present");
        }
        return new Set(items.map((item) => item.id));
    }

    function publish({ row }) {
        if (group) pending.push(row);
        else row.case = "probe";
        if (row.status === 403) counts.restricted++;
        else if (row.status >= 200 && row.status < 300) counts.supported++;
        else counts.unknown++;
    }

    for (const role of roleNames) {
        // A private report is verifiable only through its creator's own list.
        if (reports && !actors.has(role)) continue;
        const name = prefix + role.replace("_", "-");
        let creator = role;
        let previous = await absent(creator, undefined, name);
        const made = await send(role, "create", {}, name, scope);
        let fixture = made;
        if (!made.ok) {
            await absent(creator, undefined, name);
            publish(made);
            // Never substitute an existing object. A denied creation can still be followed
            // by independent update/delete checks on a new, verified owner fixture.
            if (role === "owner" || made.row.status !== 403 || !ownerVerified) {
                counts.unknown += 2;
                continue;
            }
            creator = "owner";
            previous = await absent(creator, undefined, name);
            fixture = await send(creator, "create", {}, name);
            if (!fixture.ok) unknown(fixture.row, "calendar_setup_failed");
        }
        const id = fixture.data?.id;
        if (!validId(id) || issued.has(id) || previous.has(id)) unknown(fixture.row, "invalid_calendar_fixture");
        issued.add(id);
        fixture.row.response = checked(fixture.data, creator, id, name, fixture.row);
        const ref = reports ? { sharedReportId: parseId("sharedReport", id) } : { holidayId: parseId("holiday", id) };
        const entity = reports ? { ...scope, subject: role === creator ? "self" : "other" } : scope;
        await confirm(creator, id, name, true);
        const edit = await send(role, "update", ref, name + "-edit", entity);
        const current = edit.ok ? name + "-edit" : name;
        if (edit.ok) edit.row.response = checked(edit.data, creator, id, current, edit.row);
        await confirm(creator, id, current);
        const removed = await send(role, "delete", ref, undefined, entity);
        if (!removed.ok) {
            if (creator === role) unknown(removed.row, "calendar_delete_failed");
            await confirm(creator, id, current);
            await group?.verify();
            mark("calendar-cleanup");
            await api(creator).delete(ref);
        }
        await absent(creator, id, name);
        counts.removed++;
        if (role === "owner") ownerVerified = true;
        if (made.ok) publish(made);
        publish(edit);
        publish(removed);
    }
    return counts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const mode = process.argv[2];
    if (process.argv.length !== 3 || !modes.includes(mode)) throw new Error("choose_holidays_or_reports");
    await runElevation("capabilities", "calendar-" + mode.slice(2), (ctx) => probeCalendar(ctx, mode)).catch(failRun);
}
