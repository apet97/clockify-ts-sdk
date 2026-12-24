import { projectEvidence } from "../../testkit/cassettes.mjs";
import { listLength, listStarts, amountTotals, orderKeys } from "../live/recording-summaries.mjs";
import { probeKinds } from "./probe-writes.mjs";
import { keyCount, projectedReply, shapeDifference } from "./score.mjs";

const templateFields = new Set(["entries", "projectsAndTasks"]);

// The recorder's key vocabulary (testkit/cassettes.mjs) grew in the working copy while the first live
// sessions ran on 2026-12-13, between commits 3c2a1030 and e79aa4e0. A recording made before a key joined
// the vocabulary cannot show that key, whatever Clockify returned, so the twin's reply drops it as well.
// Each time is the first recording that retains the key. Keys no recording retains before their commit
// take the commit time. This describes the recorder, never a reply: it is keyed by field name only.
const vocabulary = { all: {
    "2026-12-13T05:08:04Z": "template",
    "2026-12-13T05:35:52Z": "workspaceWebhookCount webhooks enabled webhookEvent triggerSourceType deliveryEnabled planEnabled",
    "2026-12-13T05:39:29Z": "memberships membershipStatus teamManagers userGroupIds everyoneIncludingNew automaticTimeEntryCreation " +
        "allowNegativeBalance allowHalfDay timeUnit approve requiresApproval specificMembers",
    "2026-12-13T05:40:42Z": "projectsAndTasks",
    "2026-12-13T05:47:06Z": "userGroups",
    "2026-12-13T05:48:58Z": "fileId",
    "2026-12-13T05:50:09Z": "period hoursPerDay published recurring",
    "2026-12-13T05:57:52Z": "onlyAdminCanEdit",
    "2026-12-13T06:01:09Z": "paid containsImportedTimes containsImportedExpenses",
    "2026-12-13T06:08:11Z": "changeDay firstDay dayOfMonth olderThanPeriod olderThanValue",
    "2026-12-13T06:58:31Z": "customFields customFieldValues",
    "2026-12-13T09:27:51Z": "from to importExpenses projectFilter roundTimeEntryDuration timeEntryGroupType timeEntryPrimaryGroupBy " +
        "timeEntrySecondaryGroupBy invoiceStatus hasExpiration remove toilSyncMethod repeat weeks notifyUsers seriesUpdateOption " +
        "webhookId statusCode retryCount isTemplate templateProjectId invoiced timeEntryIds defaultValue",
}, plain: {
    "2026-12-13T05:47:06Z": "users",
    "2026-12-13T09:27:51Z": "ids contains",
}, reports: {
    "2026-12-13T03:51:27Z": "hourlyRate costRate isDefault",
    "2026-12-13T03:54:58Z": "numOfCurrencies _id totalAmount totalAmountByCurrency children totalsByDay amountByCurrency days rate",
    "2026-12-13T03:59:09Z": "date",
    "2026-12-13T04:05:27Z": "containedInTimeentry get_id withoutDescription since exportType",
    "2026-12-13T04:40:14Z": "billableAmount",
    "2026-12-13T06:26:24Z": "costAmount profitAmount",
    "2026-12-13T09:27:51Z": "attendanceFilter actions authors authorIds",
}, testWorkspace: {
    // The wider walk (scripts/sealed/walk.mjs): expenses, invoices, custom fields, holidays, schedules and shared reports.
    "2026-12-22T01:00:00Z": "categoryId notes changeFields hasUnitPrice priceInCents unit number issuedDate dueDate subject discountPercent taxPercent tax2Percent " +
        "taxType applyTaxes itemType quantity unitPrice invoiceNumber strictSearch paymentDate allowedValues datePeriod startDate endDate " +
        "occursAnnually includeNonWorkingDays recurringAssignment search userFilter filter",
} };

/** The keys the recorder did not yet retain when this session was recorded. */
export function unretained(recordedAt, reports) {
    const id = [recordedAt, Boolean(reports)].join();
    if (!unknownKeys.has(id)) unknownKeys.set(id, keysAfter(recordedAt, reports));
    return unknownKeys.get(id);
}

// The model asks this for each field of each row, and a session has one time.
const unknownKeys = new Map();
function keysAfter(recordedAt, reports) {
    const time = Date.parse(recordedAt), keys = new Set();
    for (const [group, table] of Object.entries(vocabulary)) {
        if (group === (reports ? "plain" : "reports")) continue;
        for (const [since, words] of Object.entries(table)) {
            if (time < Date.parse(since)) for (const key of words.split(" ")) keys.add(key);
        }
    }
    return keys;
}

function strip(value, keys) {
    if (Array.isArray(value)) return value.map(item => strip(item, keys));
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(Object.entries(value).filter(([key]) => !keys.has(key)).map(([key, item]) => [key, strip(item, keys)]));
}

export function projection(record, row, settings = {}) {
    const { operationId } = row;
    const feature = record.feature.replace(/-(?:incomplete|mismatch)$/, "");
    const label = record.cassette.split("/").at(-1).slice(feature.length + 1).replace(/-\d+\.json$/, "");
    // Developer-workspace sessions record with the widest vocabulary (scripts/live/developer-recording.mjs).
    const testWorkspace = feature.startsWith("developer-");
    const reports = label.startsWith("sweep-") || ["reports", "domain"].includes(feature) || testWorkspace ||
        ["access", "access-public-entry"].includes(label);
    const fullWorkspace = operationId === "getWorkspaceInfo" &&
        Object.hasOwn(settings[row.settings] ?? {}, "auditLogSettings");
    const kinds = probeKinds(feature + "/" + label, row);
    return { operationId, reports, testWorkspace, fullWorkspace, withhold:kinds.has("withhold"), rewritten:kinds.has("request"),
        uncited:kinds.has("uncited"), list:kinds.has("length") || kinds.has("starts"), starts:kinds.has("starts"), order:kinds.has("order"),
        amounts:kinds.has("amounts"), extend:kinds.has("extend"),
        extensions:[...kinds].filter(k=>k.startsWith("extend:")).map(k=>k.slice(7)) };
}

// This is diagnostic only. Never use the keys found in recorded data to
// choose how the local response is projected.
export function showsExtension(value) {
    return value !== null && typeof value === "object" &&
        Object.entries(value).some(([key,child])=>templateFields.has(key) || showsExtension(child));
}

function extend(raw, body, fields, clean) {
    if (Array.isArray(raw) && Array.isArray(body)) {
        raw.forEach((value, i) => extend(value, body[i], fields, clean));
    } else if (raw && body && typeof raw === "object" && typeof body === "object") {
        for (const [key, value] of Object.entries(raw)) {
            if (fields.has(key) && !Object.hasOwn(body, key)) body[key] = clean(value, key);
            if (Object.hasOwn(body, key)) extend(value, body[key], fields, clean);
        }
    }
}

export function project(data, status, mode) {
    const result = projectBody(data, status, mode);
    if (!mode.unretained?.size || result.body == null || result.invalidList) return result;
    const body = strip(result.body, mode.unretained);
    return { ...result, body, dropped: result.dropped + keyCount(result.body) - keyCount(body) };
}

function projectBody(data, status, mode) {
    const projected = projectedReply(data, status, mode);
    if (status < 200 || status >= 300) return projected;
    if (mode.withhold) return { ...projected, withheld:true };
    if (!data) return projected;
    const { reports, testWorkspace, list, starts, order, amounts } = mode;
    let { body } = projected;
    if (list) {
        if (Array.isArray(data) && data.every(item => item && typeof item === "object" && !Array.isArray(item))) body = starts ? listStarts(data) : listLength(data);
        else return { ...projected, invalidList: true };
    } else if (order && Array.isArray(data.groupOne)) {
        body = { groupOne: orderKeys(data.groupOne) };
    } else if (amounts && Array.isArray(body.totals)) {
        body = JSON.parse(JSON.stringify(amountTotals(body)));
    } else if (mode.extend) {
        const { clean } = projectEvidence("000000000000000000000001", { reports, testWorkspace });
        extend(data, body, templateFields, clean);
    } else return projected;
    // A list summary retains no original object keys.
    const retained = list && Array.isArray(data) ? 0 : keyCount(body);
    return { body, dropped: Math.max(0, keyCount(data) - retained) };
}

// Validate the reduced data shape too. Running a filter twice can preserve
// malformed values as well as valid ones.
function groups(items) {
    return Array.isArray(items) && items.every(g => g && Number.isInteger(g.rank) &&
        Number.isInteger(g.nameRank) && Number.isInteger(g.idRank) &&
        (g.amount === null || Number.isFinite(g.amount)) && (g.duration === null || Number.isFinite(g.duration)) &&
        (!Object.hasOwn(g,"children") || groups(g.children)));
}

function amount(m) {
    if (!m || typeof m.type !== "string" || !Number.isFinite(m.value)) return false;
    if (m.amountByCurrency === undefined) return true;
    return Array.isArray(m.amountByCurrency) &&
        m.amountByCurrency.every(b => b && typeof b.currency === "string" && Number.isFinite(b.amount));
}

function totals(items) {
    return Array.isArray(items) && items.every(t => {
        if (t === null) return true;
        if (!t || typeof t !== "object" || Array.isArray(t)) return false;
        if (t.amounts !== undefined && !(Array.isArray(t.amounts) && t.amounts.every(amount))) return false;
        return [t.totalTime,t.totalBillableTime,t.entriesCount,t.totalAmount].every(x => x === undefined || Number.isFinite(x));
    });
}

// This reads the recording only to reject an invalid measurement, never to
// select how a reply is projected. Summary inputs already have the reduced form.
export function checkRetained(file,row,mode) {
    const raw = row.response;
    if (raw == null || (mode.withhold && row.status >= 200 && row.status < 300)) return;
    if (mode.list && row.status >= 200 && row.status < 300) {
        if (Object.keys(raw).length === 1 && (mode.starts
            ? Array.isArray(raw.starts) && raw.starts.every(item => typeof item === "string" || item === null)
            : Number.isSafeInteger(raw.length) && raw.length >= 0)) return;
    } else if (!shapeDifference(raw,project(raw,row.status,mode).body) &&
        (row.status < 200 || row.status >= 300 || ((!mode.order || groups(raw.groupOne)) && (!mode.amounts || totals(raw.totals))))) return;
    throw new Error("Unrecognised retained shape in " + file + " for " + row.operationId);
}

const objectId = /^[a-f0-9]{24}$/i;

/** The projector numbers IDs in the order it meets them. This puts each original ID back at its place in the reduced value. */
function originalIds(raw, reduced) {
    if (typeof raw === "string") return typeof reduced === "string" && objectId.test(raw) ? raw : reduced;
    if (raw === null || reduced === null || typeof raw !== "object" || typeof reduced !== "object") return reduced;
    if (Array.isArray(reduced)) return reduced.map((item, index) => originalIds(raw[index], item));
    return Object.fromEntries(Object.entries(reduced).map(([key, item]) => [key, originalIds(raw[key], item)]));
}

/**
 * What the recorder of this row would have kept of a successful reply with the given data, with the IDs of the data. A
 * reply that a probe reduced by its own selection is outside the recorder's vocabulary, so its data stays as it is.
 */
export function asRecorded(record, row, run) {
    const mode = projection(record, row, run.settings);
    if (mode.withhold) return data => data;
    mode.unretained = unretained(run.recordedAt, mode.reports);
    return data => originalIds(data, project(data, 200, mode).body);
}
