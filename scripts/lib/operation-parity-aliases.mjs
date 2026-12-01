export const resourceAliases = new Map([
    ["time_entries", "entries"],
    ["audit_log_report", "audit_log"],
    ["user_groups", "groups"],
    ["expense_categories", "expenses"],
    ["expense_report", "expenses"],
    ["invoice_items", "invoices"],
    ["invoice_payments", "invoices"],
]);

export function methodAliases(snake) {
    const aliases = new Set([snake]);
    if (snake === "filter") aliases.add("list");
    if (snake === "generate_detailed_report_v1") aliases.add("list");
    if (snake === "submit") aliases.add("create");
    if (snake === "update_status") aliases.add("update_status");
    if (snake === "list_in_progress") aliases.add("list");
    return [...aliases];
}

export const methodAliasKeys = [
    "filter",
    "generate_detailed_report_v1",
    "submit",
    "update_status",
    "list_in_progress",
];

export function toSnake(value) {
    return String(value ?? "")
        .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
        .replace(/[^a-zA-Z0-9]+/g, "_")
        .replace(/^_+|_+$/g, "")
        .toLowerCase();
}

export function rawGroupFor(op) {
    return toSnake(op.sdkGroup || op.tags?.[0] || "");
}

export function methodSourceFor(op) {
    return op.sdkMethod || op.operationId || op.method.toLowerCase();
}

export function candidateTools(op) {
    const rawGroup = rawGroupFor(op);
    const group = resourceAliases.get(rawGroup) ?? rawGroup;
    const methodSnake = toSnake(methodSourceFor(op));
    return methodAliases(methodSnake).map((method) => `clockify_${group}_${method}`);
}
