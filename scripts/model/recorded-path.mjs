// Elevation captures replace identifiers with file-local ordinals. A
// projected path has stricter rules than the public API's route template.
export const workspace = "000000000000000000000001";
export const placeholder = /^0{20}\d{4}$/;

// The literal malformed IDs scripts/live/unknown-ids-malformed-probe.mjs sends.
export const malformedIds = ["not-an-id", "zzzzzzzzzzzzzzzzzzzzzzzz"];

// What a refused row may have where the template has an ID or a type. An ID of the workspace has 24 lowercase digits, and no file may hold one.
const refusable = /^(?![0-9a-f]{24}$)[0-9A-Za-z_-]{1,30}$/;
// Two operations have the type of an approval in their path, one of them under the name of an ID.
const typed = {
    createApprrovalRequest_1: { segment: "{approvalRequestId}", types: ["TIMESHEET", "EXPENSE"] },
    createApprovalForOtherWithType: { segment: "{type}", types: ["TIMESHEET", "EXPENSE", "TIMESHEET_AND_EXPENSE"] },
};

/** Whether a recorded path holds an ID that is not 24 hexadecimal digits. Recorders need not mark such a row. */
export function holdsMalformedId(template, actual, operationId) {
    const parts = actual.split("/");
    return template.split("/").some((segment, index) =>
        segment.endsWith("Id}") && segment !== typed[operationId]?.segment && !/^[0-9a-f]{24}$/i.test(parts[index]));
}

// The caller's profile and its list of workspaces have no ID in their path.
export const matchesOwn = (template, actual) => ["/user", "/workspaces"].includes(template) && actual === template;

// The reports host's shared report view is addressed by report ID alone, outside the workspace.
export function matchesSharedView(template, actual) {
    return template === "/shared-reports/{sharedReportId}" && typeof actual === "string" && /^\/shared-reports\/0{20}\d{4}$/.test(actual);
}

/** `refused` admits a path that Clockify refused for its form. */
export function matchesPath(template, actual, operationId, refused = false) {
    if (typeof actual !== "string" || !template.startsWith("/workspaces/{workspaceId}")) return false;
    const segments = template.split("/");
    const parts = actual.split("/");
    return segments.length === parts.length && segments.every((segment, index) => {
        if (segment === "{workspaceId}") return parts[index] === workspace;
        const odd = refused && refusable.test(parts[index]);
        if (segment === typed[operationId]?.segment) return odd || typed[operationId].types.includes(parts[index]);
        if (segment.endsWith("Id}")) return odd || placeholder.test(parts[index]);
        if (segment.startsWith("{")) return /^[a-zA-Z0-9_-]+$/.test(parts[index]);
        return segment === parts[index];
    });
}
