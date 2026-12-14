// Category CRUD is independent of an expense. Only the no-unit-price
// controls in elevation-finance.mjs support writes. A missing fixture and
// an untested restoration are both abstentions.
const name = value => typeof value === "string" && value.trim() !== "";
const only = (value, fields) => Object.keys(value).every(key => fields.includes(key));

export function categoryFacts(verb, categoryId, query, body, seed) {
    if (verb === "list") {
        if (!only(query, ["name", "archived", "page", "page-size"]) ||
            (query.name !== undefined && !name(query.name)) ||
            ![undefined, "1"].includes(query.page) || ![undefined, "50", "200"].includes(query["page-size"]) ||
            ![undefined, "true", "false"].includes(query.archived)) return;
        return {};
    }
    if (Object.keys(query).length) return;
    if (verb === "create" || verb === "update") {
        if (!only(body, ["name"]) || !name(body.name)) return;
    } else if (verb === "archive") {
        if (!only(body, ["archived"]) || body.archived !== true) return;
    } else if (verb !== "delete" || Object.keys(body).length) return;
    if (verb === "create") return {};
    const current = seed.expenseCategories?.find(item => item.id === categoryId);
    if (!current || !name(current.name) || current.hasUnitPrice === true ||
        current.archived !== (verb === "delete") || seed.expenses?.some(item =>
            item.categoryId === categoryId || item.category?.id === categoryId)) return;
    return { archived: current.archived };
}

export function expenseCategory({ verb, params, query, body, page }, { state, workspaceId, nextId }) {
    const rows = state.expenseCategories;
    if (verb === "list") {
        const filter = query.name ?? "";
        // The captured filters are prefixes and the count always fits on
        // the first page. Case folding, infix matches and overflow are untested.
        if (rows.some(row => typeof row.archived !== "boolean" || !name(row.name))) return;
        const visible = rows.filter(row => row.archived === (query.archived === "true"));
        if (visible.some(row => !row.name.startsWith(filter) &&
            row.name.toLowerCase().includes(filter.toLowerCase()))) return;
        const items = visible.filter(row => row.name.startsWith(filter));
        if (items.length > Number(query["page-size"] ?? 50)) return;
        return { count: items.length, categories: page(items) };
    }
    const index = rows.findIndex(item => item.id === params.categoryId);
    if (verb !== "create" && index < 0) return;
    if (verb === "delete") return () => rows.splice(index, 1)[0];
    if (verb !== "archive" && rows.some(row => row.name?.toLowerCase() === body.name.toLowerCase())) return;
    // Only the callback may allocate an ID or change state. The caller
    // can still reject this operation because it would exceed its quota.
    return () => {
        if (verb === "create") {
            const item = { workspaceId, id: nextId(), name: body.name, archived: false };
            rows.push(item);
            return item;
        }
        rows[index] = { ...rows[index], ...body };
        return rows[index];
    };
}
