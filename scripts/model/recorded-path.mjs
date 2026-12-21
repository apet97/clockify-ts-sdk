// Elevation captures replace identifiers with file-local ordinals. A
// projected path has stricter rules than the public API's route template.
export const workspace = "000000000000000000000001";
export const placeholder = /^0{20}\d{4}$/;

// The literal malformed IDs scripts/live/unknown-ids-malformed-probe.mjs sends, admitted only in rows marked malformedId.
export const malformedIds = ["not-an-id", "zzzzzzzzzzzzzzzzzzzzzzzz"];

// The reports host's shared report view is addressed by report ID alone, outside the workspace.
export function matchesSharedView(template, actual) {
    return template === "/shared-reports/{sharedReportId}" && typeof actual === "string" && /^\/shared-reports\/0{20}\d{4}$/.test(actual);
}

export function matchesPath(template, actual, operationId, malformed = false) {
    if (typeof actual !== "string" || !template.startsWith("/workspaces/{workspaceId}")) return false;
    const segments = template.split("/");
    const parts = actual.split("/");
    return segments.length === parts.length && segments.every((segment, index) => {
        if (segment === "{workspaceId}") return parts[index] === workspace;
        if (operationId === "createApprrovalRequest_1" && segment === "{approvalRequestId}") {
            return ["TIMESHEET", "EXPENSE"].includes(parts[index]);
        }
        if (operationId === "createApprovalForOtherWithType" && segment === "{type}") {
            return ["TIMESHEET", "EXPENSE", "TIMESHEET_AND_EXPENSE"].includes(parts[index]);
        }
        if (segment.endsWith("Id}")) return placeholder.test(parts[index]) || (malformed && malformedIds.includes(parts[index]));
        if (segment.startsWith("{")) return /^[a-zA-Z0-9_-]+$/.test(parts[index]);
        return segment === parts[index];
    });
}
