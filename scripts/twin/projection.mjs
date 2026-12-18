import { projectEvidence } from "../../testkit/cassettes.mjs";
import { amountTotals, orderKeys } from "../live/elevation-measures.mjs";
import { keyCount, projectedReply } from "./score.mjs";

// Additional fields explicitly retained by probes after runElevation's narrow projection.
// They extend the vocabulary by operation, independent of which fields a reply contains.
const extra = new Map();
function retain(operations, names) {
    const fields = new Set(names.split(" "));
    for (const operation of operations.split(" ")) extra.set(operation, fields);
}
retain("getMemberProfile updateMemberProfile updateUserCustomFieldValue", "userCustomFieldValues value");
retain("getWorkspaceHolidays createHoliday updateHoliday", "datePeriod startDate endDate occursAnnually");
retain("getWorkspacesWorkspaceIdSharedReports postWorkspacesWorkspaceIdSharedReports " +
    "putWorkspacesWorkspaceIdSharedReportsSharedReportId", "reports count visibleToUsers visibleToUserGroups");
retain("getInvoiceById importInvoiceItems", "items order quantity unitPrice");
retain("filterInvoices", "invoices total");
retain("getWorkspaceExpenses", "expenses");
retain("getExpenseCategories", "categories count");
retain("createMany getTemplate update delete_1", "entries");
retain("getApprovalRequests", "entries approvalRequest owner state");
retain("getDeletedEntityInfo", "documentCode");

export function projection(record, row, settings = {}) {
    const { operationId, request } = row;
    const feature = record.feature.replace(/-incomplete$/, "");
    const label = record.cassette.split("/").at(-1).slice(feature.length + 1).replace(/-\d+\.json$/, "");
    const reports = label.startsWith("sweep-") || ["reports", "domain"].includes(feature) ||
        ["access", "access-public-entry"].includes(label);
    const fullWorkspace = operationId === "getWorkspaceInfo" &&
        Object.hasOwn(settings[row.settings] ?? {}, "auditLogSettings");
    const list = feature === "lists" && operationId !== "getWorkspaceInfo";
    const starts = list && /(?:Z|[+-]\d\d:\d\d)$/.test(request.query.start);
    const order = label === "measures-summary-order-readonly" && operationId === "generateSummaryReport";
    const amounts = label === "measures-amounts-readonly" && /^generate\w+Report$/.test(operationId);
    return { operationId, reports, fullWorkspace, list, starts, order, amounts };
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
    if (status < 200 || status >= 300 || !data) return projected;
    const { operationId, reports, list, starts, order, amounts } = mode;
    let { body } = projected;
    if (list) {
        if (Array.isArray(data)) body = starts
            ? { starts: data.map(item => item?.timeInterval?.start ?? null).sort() }
            : { length: data.length };
        else if (starts && Array.isArray(data.starts)) body = { starts: data.starts };
        else if (!starts && Object.hasOwn(data, "length")) body = { length: data.length };
    } else if (order && Array.isArray(data.groupOne)) {
        body = { groupOne: orderKeys(data.groupOne) };
    } else if (amounts && Array.isArray(body.totals)) {
        body = JSON.parse(JSON.stringify(amountTotals(body)));
    } else if (extra.has(operationId)) {
        const { clean } = projectEvidence("000000000000000000000001", { reports });
        extend(data, body, extra.get(operationId), clean);
    } else return projected;
    // A list summary retains no original object keys.
    const retained = list && Array.isArray(data) ? 0 : keyCount(body);
    return { body, dropped: Math.max(0, keyCount(data) - retained) };
}
