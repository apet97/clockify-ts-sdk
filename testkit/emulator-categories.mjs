import { outside, unaccepted } from "./emulator-values.mjs";

const defaultPageSize = 50;
const name = value => typeof value === "string" && value.trim() !== "";
const only = (value, fields) => Object.keys(value).every(key => fields.includes(key));
const table = "seed.expenseCategories";
export function categoryFacts(verb, categoryId, query, body, seed) {
    if (verb === "list") {
        const keys = ["name", "archived", "page", "page-size"];
        if (!only(query, keys)) return unaccepted("query", query, keys);
        if (query.name !== undefined && !name(query.name)) return outside("The name filter is recorded only as non-empty text.", "query.name");
        if (![undefined, "1"].includes(query.page)) return outside("The list is recorded only with page 1.", "query.page");
        if (![undefined, "50", "200"].includes(query["page-size"])) {
            return outside("The list is recorded only with page-size 50 or 200.", "query.page-size");
        }
        if (![undefined, "true", "false"].includes(query.archived)) {
            return outside("The archived filter is recorded only as true or false.", "query.archived");
        }
        return {};
    }
    if (Object.keys(query).length) return unaccepted("query", query, []);
    if (verb === "create" || verb === "update") {
        if (!only(body, ["name"])) return unaccepted("body", body, ["name"]);
        if (!name(body.name)) return outside("A category is recorded only with a name that is non-empty text.", "body.name");
    } else if (verb === "archive") {
        if (!only(body, ["archived"])) return unaccepted("body", body, ["archived"]);
        if (body.archived !== true) return outside("Only the change to archived true is recorded.", "body.archived");
    } else if (verb !== "delete") return outside("The twin holds no recorded case for this operation.");
    else if (Object.keys(body).length) return unaccepted("body", body, []);
    if (verb === "create") return {};
    const current = seed.expenseCategories?.find(item => item.id === categoryId);
    if (!current) return outside("The seed has no expense category with the ID of the path.", "path.categoryId");
    if (!name(current.name) || current.hasUnitPrice === true) {
        return outside("The seed category is recorded only with a name and without a unit price.", table);
    }
    if (current.archived !== (verb === "delete")) {
        return outside("Recordings delete only a category with archived true, and change only one with archived false.", table);
    }
    if (seed.expenses?.some(item => item.categoryId === categoryId || item.category?.id === categoryId)) {
        return outside("No recording changes or deletes a category that a seed expense uses.", "seed.expenses");
    }
    return { archived: current.archived };
}

/**
 * Only the returned callback may allocate an ID or change state. The caller
 * can still reject this operation because it would exceed its quota.
 */
export function expenseCategory({ verb, params, query, body, page }, { state, workspaceId, nextId }) {
    const rows = state.expenseCategories;
    if (verb === "list") {
        const filter = query.name ?? "";
        if (rows.some(row => typeof row.archived !== "boolean" || !name(row.name))) {
            return outside("The list is answered only when each category of the twin has a name and an archived flag.", table);
        }
        const visible = rows.filter(row => row.archived === (query.archived === "true"));
        if (visible.some(row => !row.name.startsWith(filter) && row.name.toLowerCase().includes(filter.toLowerCase()))) {
            return outside("No recording shows if the name filter matches inside a name or in another letter case.", "query.name");
        }
        const items = visible.filter(row => row.name.startsWith(filter));
        if (items.length > Number(query["page-size"] ?? defaultPageSize)) {
            return outside("No recording shows a category list longer than one page.", "query.page-size");
        }
        return { count: items.length, categories: page(items) };
    }
    const index = rows.findIndex(item => item.id === params.categoryId);
    if (verb !== "create" && index < 0) return outside("The twin holds no expense category that this request names.", "path.categoryId");
    if (verb === "delete") return () => rows.splice(index, 1)[0];
    if (verb !== "archive" && rows.some(row => row.name?.toLowerCase() === body.name.toLowerCase())) {
        return outside("No recording gives a category a name that a category of the twin has.", "body.name");
    }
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
