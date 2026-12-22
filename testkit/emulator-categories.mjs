import { administers } from "./emulator-controls.mjs";
import { denied, refusal } from "./emulator-money.mjs";
import { find, nameTaken, outside, unaccepted } from "./emulator-values.mjs";

const maxNameLength = 250;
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

// Readable recordings of the answers below: live-category-forms.json, live-expense-writes.json, live-empty-texts.json and write-errors-expenses-roles.json in
// spec/evidence/recordings.
const missing = refusal("Category doesn't belong to Workspace");
const fields = { name: "text", hasUnitPrice: "flag", priceInCents: "number", unit: "text" };
/** The fields of the bodies that the recordings have, and their JSON types. */
export const categoryShapes = { "expenseCategories.create": [fields, true], "expenseCategories.update": [fields, true] };
const unreadableFlag = value => refusal("JSON parse error: Cannot deserialize value of type `java.lang.Boolean` from String \"" + value +
    "\": only \"true\" or \"false\" recognized", 400, 3002);

/** A category as Clockify shows it. A seed record may leave out the unit price. */
export const categoryView = (row, workspaceId) => ({ id: row.id, name: row.name, hasUnitPrice: row.hasUnitPrice ?? false,
    priceInCents: row.priceInCents ?? 0, unit: row.unit ?? "", workspaceId: row.workspaceId ?? workspaceId, archived: row.archived ?? false });

/** The refusal of a category request. Undefined admits it, unless the check gave a reason through `outside`. The name is checked before the role. */
export function categoryRefusal(verb, { categoryId }, { query = {}, body = {} }, { state, role, settings }) {
    const disabled = settings.expensesEnabled === false;
    if (verb === "list") {
        // An empty value filters nothing (repeats-finance.json#/rows/1 and 22).
        return [undefined, "", "true", "false"].includes(query.archived) ? disabled ? denied : undefined :
            refusal("Method parameter 'archived': Failed to convert value of type 'java.lang.String' to required type 'java.lang.Boolean'; Invalid boolean value [" +
                query.archived + "]", 400, 3000);
    }
    const write = verb === "create" || verb === "update";
    if (write && !name(body.name)) return refusal("Category name is required");
    if (write && body.name.trim().length > maxNameLength) return refusal("Category name cannot be longer than 250.");
    if (verb === "archive" && !only(body, ["archived"])) return unaccepted("body", body, ["archived"]);
    if (verb === "archive" && ![undefined, true, false].includes(body.archived)) {
        return /^(?!true$|false$)[a-z]+$/i.test(body.archived) && typeof body.archived === "string" ? unreadableFlag(body.archived) :
            outside("No recording shows body.archived as anything but true, false or another word.", "body.archived");
    }
    if (disabled || !administers(role)) return denied;
    const current = find(state.expenseCategories, categoryId);
    if (verb !== "create" && !current) return missing;
    if (verb === "delete" && current.archived !== true) return refusal("Category must be archived to be deleted.");
    if (!write) return;
    if (current?.archived === true) return refusal("Archived category can not be updated.");
    const wanted = body.name.trim();
    if (nameTaken(state.expenseCategories, wanted, current)) return refusal("Category with name '" + wanted + "' already exists");
    // A price is stored without a unit when hasUnitPrice is false (live-category-forms.json rows 10 and 11), also when a new category leaves the flag out
    // (live-small-gaps.json row 27). No recording leaves it out in an update with a price.
    const flat = body.hasUnitPrice === false || (verb === "create" && body.hasUnitPrice === undefined);
    if (body.unit || flat || !(body.hasUnitPrice || body.priceInCents)) return;
    if (body.hasUnitPrice && body.priceInCents) {
        return refusal(verb === "create" ? "Cannot create category with price without unit" : "Cannot edit category with price without unit.");
    }
    return outside("A category without a unit is recorded only without a unit price, with hasUnitPrice false, with hasUnitPrice true and a price, or as a new one with " +
        "a price alone.", "body.unit");
}

const byName = new Intl.Collator("en", { sensitivity: "base" }).compare;

export function expenseCategory({ verb, params, query, body, page }, { state, workspaceId, nextId }) {
    const rows = state.expenseCategories;
    if (verb === "list") {
        if (rows.some(row => typeof row.archived !== "boolean" || !name(row.name))) {
            return outside("The list is answered only when each category of the twin has a name and an archived flag.", table);
        }
        const column = query["sort-column"], order = query["sort-order"];
        // An order without a column sorts by name (live-category-forms.json rows 14 to 17).
        const named = column === undefined || column === "NAME";
        if (!named || (order === undefined ? column !== undefined : !["ASCENDING", "DESCENDING"].includes(order))) {
            return outside("The list is recorded only without a sort, and in the order of the names with sort-order ASCENDING or DESCENDING.",
                named ? "query.sort-order" : "query.sort-column");
        }
        // The filter matches inside a name, in any letter case. Without `archived` the list holds both kinds.
        const filter = (query.name ?? "").toLowerCase();
        const items = rows.filter(row => row.name.toLowerCase().includes(filter) && (!query.archived || String(row.archived) === query.archived))
            .sort((a, b) => byName(a.name, b.name) * (order === "DESCENDING" ? -1 : 1));
        const shown = page(items);
        return shown && { count: items.length, categories: shown.map(row => categoryView(row, workspaceId)) };
    }
    const index = rows.findIndex(item => item.id === params.categoryId);
    if (verb === "delete") return () => {
        rows.splice(index, 1);
        return null;
    };
    if (verb === "archive") return () => rows[index] = categoryView({ ...rows[index], archived: body.archived === true }, workspaceId);
    // An update sets every field: one that the body leaves out goes back to its default.
    return () => {
        const item = categoryView({ id: rows[index]?.id ?? nextId(), name: body.name.trim(), hasUnitPrice: body.hasUnitPrice === true,
            priceInCents: Math.trunc(body.priceInCents ?? 0), unit: body.unit, archived: false }, workspaceId);
        rows[verb === "create" ? rows.length : index] = item;
        return item;
    };
}
