// Elevation captures replace identifiers with file-local ordinals. A
// projected path has stricter rules than the public API's route template.
export const workspace = "000000000000000000000001";
export const placeholder = /^0{20}\d{4}$/;

export function matchesPath(template, actual, operationId) {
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
        if (segment.endsWith("Id}")) return placeholder.test(parts[index]);
        if (segment.startsWith("{")) return /^[a-zA-Z0-9_-]+$/.test(parts[index]);
        return segment === parts[index];
    });
}
