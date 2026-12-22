// The probe queue: each question that the twin refuses to answer, one JSON line per question, in the file that
// CLOCKIFY_TWIN_PROBE_QUEUE names. scripts/live/probe-queue.mjs reads it. A line holds the form of the request and no
// value, name or ID of it.
import { appendFileSync, existsSync, readFileSync } from "node:fs";

const identifier = /[0-9a-f]{24}/i;
const fieldName = key => identifier.test(key) || !/^[A-Za-z_][\w.-]*$/.test(key) ? "<key>" : key;

/** The form of a body: its field names with the JSON type of each value. A list keeps each different item form once. */
export function shape(value) {
    if (Array.isArray(value)) return [...new Set(value.map(item => JSON.stringify(shape(item))))].map(item => JSON.parse(item));
    if (value === null) return "null";
    if (typeof value !== "object") return typeof value;
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [fieldName(key), shape(item)]).sort(([a], [b]) => a < b ? -1 : 1));
}

const leaves = value => value !== null && typeof value === "object" ? Object.values(value).flatMap(leaves) : value == null ? [] : [String(value)];
const literal = text => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A refusal's reason without the values of the request: a reason such as "with page-size=7" quotes one. */
function withoutValues(reason, values) {
    const quoted = [...new Set(values)].filter(Boolean).sort((a, b) => b.length - a.length).map(literal).join("|");
    // "true or false" in a reason describes a form. Only "=true" quotes the request.
    const cut = quoted ? reason.replace(new RegExp("(=?)(?<![\\w-])(?:" + quoted + ")(?![\\w-])", "g"),
        (found, equals) => /^(?:true|false)$/.test(found) ? found : equals + "<value>") : reason;
    return cut.replace(new RegExp(identifier, "gi"), "<id>");
}

/** The queue line of one refusal. `route` is the matched route, or undefined when no operation has the path. */
export function probeLine({ method, path, route, query = {}, body, role, refusal }) {
    return JSON.stringify({ operation: refusal.operation, method, path: route?.path ?? null, query: Object.keys(query).map(fieldName).sort(),
        ...(body !== undefined && { body: shape(body) }), role, parameter: refusal.parameter,
        reason: withoutValues(refusal.reason, [path, ...leaves(route?.params), ...leaves(query), ...leaves(body)]) });
}

const written = new Map();
/** Adds a refusal to the queue file, unless the file holds the same question. Without the variable this does nothing. */
export function queueProbe(question) {
    const file = process.env.CLOCKIFY_TWIN_PROBE_QUEUE;
    if (!file) return;
    if (!written.has(file)) written.set(file, new Set(existsSync(file) ? readFileSync(file, "utf8").split("\n") : []));
    const lines = written.get(file), line = probeLine(question);
    if (lines.has(line)) return;
    lines.add(line);
    appendFileSync(file, line + "\n");
}
