export const resourceAliases = new Map([
    ["time_entries", "entries"],
    ["audit_log_report", "audit_log"],
    ["user_groups", "groups"],
    ["expense_categories", "expenses"],
    ["expense_report", "expenses"],
    ["invoice_items", "invoices"],
    ["invoice_payments", "invoices"],
]);

/**
 * SDK method names whose MCP tool may also carry a conventional name. `update_status` maps to itself: it has no second
 * name, but the parity tests still check that the name reaches a real operation.
 */
const methodAliasTable = new Map([
    ["filter", "list"],
    ["generate_detailed_report_v1", "list"],
    ["submit", "create"],
    ["update_status", "update_status"],
    ["list_in_progress", "list"],
]);

export const methodAliasKeys = [...methodAliasTable.keys()];

export function methodAliases(snake) {
    const alias = methodAliasTable.get(snake);
    return alias === undefined || alias === snake ? [snake] : [snake, alias];
}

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
