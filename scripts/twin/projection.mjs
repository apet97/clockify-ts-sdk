import { projectEvidence } from "../../testkit/cassettes.mjs";
import { listLength, listStarts, amountTotals, orderKeys } from "../live/recording-summaries.mjs";
import { probeKinds } from "./probe-writes.mjs";
import { keyCount, projectedReply, shapeDifference } from "./score.mjs";

const templateFields = new Set(["entries", "projectsAndTasks"]);

export function projection(record, row, settings = {}) {
    const { operationId } = row;
    const feature = record.feature.replace(/-(?:incomplete|mismatch)$/, "");
    const label = record.cassette.split("/").at(-1).slice(feature.length + 1).replace(/-\d+\.json$/, "");
    // Developer-workspace sessions record with the report vocabulary (scripts/live/developer-recording.mjs).
    const reports = label.startsWith("sweep-") || ["reports", "domain"].includes(feature) || feature.startsWith("developer-") ||
        ["access", "access-public-entry"].includes(label);
    const fullWorkspace = operationId === "getWorkspaceInfo" &&
        Object.hasOwn(settings[row.settings] ?? {}, "auditLogSettings");
    const kinds = probeKinds(feature + "/" + label, row);
    return { operationId, reports, fullWorkspace, withhold:kinds.has("withhold"), rewritten:kinds.has("request"),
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
    const projected = projectedReply(data, status, mode);
    if (status < 200 || status >= 300) return projected;
    if (mode.withhold) return { ...projected, withheld:true };
    if (!data) return projected;
    const { reports, list, starts, order, amounts } = mode;
    let { body } = projected;
    if (list) {
        if (Array.isArray(data) && data.every(item => item && typeof item === "object" && !Array.isArray(item))) body = starts ? listStarts(data) : listLength(data);
        else return { ...projected, invalidList: true };
    } else if (order && Array.isArray(data.groupOne)) {
        body = { groupOne: orderKeys(data.groupOne) };
    } else if (amounts && Array.isArray(body.totals)) {
        body = JSON.parse(JSON.stringify(amountTotals(body)));
    } else if (mode.extend) {
        const { clean } = projectEvidence("000000000000000000000001", { reports });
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
