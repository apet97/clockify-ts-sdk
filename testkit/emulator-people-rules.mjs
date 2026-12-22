// What the time-off, holiday and approval answers share: refusals, successes with their recording, roles and lists.
import { inputLimitRefusal } from "@apet97/clockify115-sdk/input-limits";
import { administers } from "./emulator-controls.mjs";
import { find, outside, plain } from "./emulator-values.mjs";

const recordings = "spec/evidence/recordings/";

/** Clockify's refusal: the HTTP status, and the body code and message (or no body). */
export const refusal = (status, code, message) => ({ status, body: code === undefined ? null : { code, message } });
export const denied = refusal(403, 501, "Access Denied");
/** A success, the recording row that shows it, and its body or the state change that returns the body. */
export const success = (status, row, body) => ({ status, source: row.startsWith("spec/") ? row : recordings + row, body });

export const objectId = value => /^[0-9a-f]{24}$/.test(value ?? "");
export const day = value => typeof value === "string" && /^\d{4}-\d\d-\d\d$/.test(value) && Number.isFinite(Date.parse(value));

/** The query parameters that the answer reads. Another one has no recording here. */
export function onlyQuery(query, ...keys) {
    const other = Object.keys(query ?? {}).find(key => !keys.includes(key));
    if (other === undefined) return true;
    outside("No recording of this request has the query parameter " + other + ".", "query." + other);
    return false;
}

/** The page of the rows, or a refusal of the page query (reads-role-owner-paging.json). */
export function paged(rows, query = {}) {
    const [page, size] = [query.page ?? "1", query["page-size"] ?? "50"].map(Number);
    if (!Number.isSafeInteger(page) || !Number.isSafeInteger(size)) {
        return outside("The page and the page size are recorded only as whole numbers.", "query.page");
    }
    if (size > 200) return refusal(400, 501, "Page size cannot be larger than 200");
    if (size < 1) return refusal(400, 501, "must be greater than or equal to 1");
    if (page < 0) return outside("No recording asks for a page below 0.", "query.page");
    // Page 0 gives the same rows as page 1.
    return { rows: rows.slice(Math.max(page - 1, 0) * size, Math.max(page, 1) * size) };
}

/**
 * Whether the calling team manager manages the user. Undefined when the roster does not say whom the caller manages and no recorded
 * decision (`shown`, its HTTP status) covers this request.
 */
export function manages({ state, userId, shown }, target) {
    const binding = find(state.users, userId)?.roles?.find(item => item?.role === "TEAM_MANAGER");
    if (!Array.isArray(binding?.entities)) {
        if (shown === 200) return true;
        return outside("The seeded role of this team manager does not list the users that the manager manages (roles[].entities).", "seed.users");
    }
    return binding.entities.some(item => item?.id === target);
}

/**
 * Whether the caller can act for the user: an administrator can, a team manager for a managed user, nobody else.
 * Undefined when the twin cannot tell.
 */
export function actsFor(ctx, target) {
    if (administers(ctx.role)) return true;
    if (ctx.role === "team_manager") return manages(ctx, target);
    return false;
}

// Clockify refuses a value past these limits before it looks at the caller's role (input-limits-<role>.json).
const beforeRole = /^(?:length must be|Holiday name must|Policy name must|Value cannot be larger|must not be empty)/;

/** The refusal of a value past a limit, a role refusal, or undefined when the write goes on. `unknown` when unmeasured. */
export function limitOrRole(action, body, allowed) {
    const limit = inputLimitRefusal(action, body);
    if (limit && (allowed || beforeRole.test(limit.message))) return refusal(limit.status, limit.code, limit.message);
    if (limit) {
        outside("No recording shows whether Clockify checks the role or this value first.", "body");
        return "unknown";
    }
    return allowed ? undefined : denied;
}

/**
 * The IDs that a user or user-group filter of a write assigns. Undefined, with a reason, for a filter without a
 * recording. A filter with status ACTIVE drops inactive users when `active` is set.
 */
export function assigned(filter, rows, where, active) {
    if (filter === undefined || filter === null) return [];
    if (!plain(filter) || !Array.isArray(filter.ids)) return outside("A " + where + " filter is recorded only as an object with a list of ids.", "body." + where);
    if (filter.ids.length && filter.contains !== "CONTAINS") {
        return outside("A " + where + " filter is recorded only with contains CONTAINS.", "body." + where + ".contains");
    }
    const found = filter.ids.map(id => find(rows, id));
    if (found.includes(undefined)) return outside("No recording assigns an ID that the workspace does not have.", "body." + where + ".ids");
    if (filter.ids.length && !["ACTIVE", "ALL"].includes(filter.status)) {
        return outside("A " + where + " filter is recorded only with status ACTIVE or ALL.", "body." + where + ".status");
    }
    return found.filter(row => !active || filter.status !== "ACTIVE" || row.status !== "INACTIVE").map(row => row.id);
}

/** Whether another record holds the name. */
export const nameTaken = (rows, name, current) => rows.some(row => row !== current && row.name === name);
