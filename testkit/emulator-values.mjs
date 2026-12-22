// Value checks and a row lookup shared by the emulator modules.
export const text = value => typeof value === "string" && value.trim() !== "";
export const instant = value => typeof value === "string" && Number.isFinite(Date.parse(value));
export const plain = value => value !== null && typeof value === "object" && !Array.isArray(value);
export const find = (rows, id) => rows?.find(row => row.id === id);
/** Whether another record has the name. Clockify compares the whole name in the same letter case (input-limits.json). */
export const nameTaken = (rows, name, current) =>
    typeof name === "string" && Boolean(rows?.some(row => row.id !== current?.id && row.name === name));
/** The project of each tuple of a list of new templates, or undefined when a template has no tuple or one names no project. */
export const templateProjects = (templates, projects) => {
    if (!Array.isArray(templates) || !templates.every(item => Array.isArray(item?.projectsAndTasks) && item.projectsAndTasks.length)) return undefined;
    const named = templates.flatMap(item => item.projectsAndTasks.map(tuple => find(projects, tuple?.projectId)));
    return named.every(Boolean) ? named : undefined;
};

let noted;
/**
 * Says why the twin has no answer for the request in hand, and returns undefined, so that a decision that gives up
 * writes `return outside("No recording shows a page past the first.", "query.page")`. `parameter` names what decided:
 * `query.<name>`, `body.<field>`, `path.<name>`, `header.<name>`, `settings.<key>`, `scope.<key>`, `seed.<table>`, `role` or `plan`. `closest`
 * lists what the twin answers instead, only when a table of the twin says so. The first reason of a request stands.
 */
export function outside(reason, parameter, closest) {
    noted ??= { reason, ...(parameter !== undefined && { parameter }), ...(closest !== undefined && { closest }) };
}

/** The same for a rule that returns its answer: the reason of the 501, and the parameter that decides. */
export const unseen = (reason, parameter) => ({ why: { reason, parameter } });

const sentMalformed = "z".repeat(24);
/**
 * What Clockify answers to an ID that is not 24 hexadecimal digits, or undefined for one that is. The recordings hold one
 * such ID, 24 times z (write-errors-*.json), and Clockify's text quotes it. So that ID gets `{ message }`, and every other
 * one `{ why }`. A request that was never recorded with a malformed ID passes null as the `message`.
 */
export const malformedId = (id, parameter, message = "invalid hexadecimal character: [z]") => /^[0-9a-f]{24}$/.test(id) ? undefined :
    message !== null && id === sentMalformed ? { message } :
        unseen("No recording of this request has an ID that is not 24 hexadecimal digits" + (message === null ? "." : ", except 24 times z."), parameter);

/**
 * The reason for a query or body that is no object, or that holds a key outside `keys`. It names that key, and gives the
 * keys that the twin answers as `closest`. `where` is `query` or `body`.
 */
export function unaccepted(where, value, keys, reason) {
    const key = plain(value) ? Object.keys(value).find(name => !keys.includes(name)) : undefined;
    return outside(key === undefined ? "This request is recorded only with a " + where + " object." :
        reason ?? "No recording of this request has the " + where + " key " + key + ".",
    key === undefined ? where : where + "." + key, keys.length ? keys.map(name => where + "." + name) : undefined);
}

/** Runs one decision. Returns its result and the reason it gave through `outside`, if it gave one. */
export function explained(decide) {
    const before = noted;
    noted = undefined;
    try {
        return [decide(), noted];
    } finally {
        noted = before;
    }
}

/** For a decision that answers with its reason as text: records the reason like `outside`, and returns the sentence. */
export function refused(reason, parameter, closest) {
    outside(reason, parameter, closest);
    return reason;
}
