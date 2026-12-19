// Model-derived expectations. Every check the suite makes comes from a claim
// in the behaviour model; an operation without a claim of a kind gets no check
// of that kind. Results are pass, drift or inconclusive and carry only
// redacted descriptors (statuses, field paths, kinds), never response values.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { inContext } from "../../wrapper/dist/esm/behavior.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const MODEL_PATH = "spec/model/behavior-model.json";

export function loadModel(file = path.join(root, MODEL_PATH)) {
    return JSON.parse(fs.readFileSync(file, "utf8"));
}

/** Index the bundle by operation: the SDK action and every claim with its seen contexts. */
export function indexModel(model) {
    const operations = new Map();
    for (const entry of model.operations) {
        const op = entry.operation;
        const claims = [...Object.values(op.claims).flat(), ...(entry.derived?.claims ?? [])].map((claim) => {
            const seen = (model.seen?.[claim.id] ?? []).map((i) => model.contexts[i]);
            return seen.length ? { ...claim, seen } : claim;
        });
        operations.set(op.operationId, { operationId: op.operationId, action: op.action, method: op.official.method, claims });
    }
    return operations;
}

const text = (v) => typeof v === "string" && v.length > 0;

/**
 * Why the suite cannot check a claim of this subject with this value, or undefined when compareReply checks it.
 * It must agree with compareReply: a value it skips would make a planted expectation silently unchecked.
 */
export function uncheckable(subject, value) {
    const v = value && typeof value === "object" && !Array.isArray(value) ? value : undefined;
    if (!v) return "the value must be a JSON object";
    switch (subject) {
        case "outcome":
            return Number.isInteger(v.status) ? undefined : 'an outcome is checked only with an integer "status"';
        case "presence":
            return v.presence === "always" ? undefined : 'presence is checked only as {"field":…,"presence":"always"}';
        case "nullable":
            return v.nullable === "no" ? undefined : 'nullability is checked only as {"field":…,"nullable":"no"}';
        case "echo":
            return text(v.from) && text(v.to) ? undefined : 'an echo needs "from" and "to" paths';
        case "generated":
            return text(v.to) ? undefined : 'a generated value needs a "to" path';
        case "filter":
            return text(v.option) && text(v.field) && (v.match === "equal" || v.match === "contains")
                ? undefined
                : 'a filter needs "option", "field" and "match" "equal" or "contains"';
        default:
            return `the suite has no check for ${subject} claims`;
    }
}

/**
 * Replace one claim's value: the planted-drift hook used by tests and `--plant`. Refuses a value the suite would not
 * check, so a plant can never pass by being skipped.
 */
export function plantExpectation(model, claimId, value) {
    for (const entry of model.operations) {
        for (const list of [...Object.values(entry.operation.claims), entry.derived?.claims ?? []]) {
            const claim = list.find((c) => c.id === claimId);
            if (claim) {
                const why = claim.conflict ? "the claim has conflicting evidence, so the suite skips it" : uncheckable(claim.subject, value);
                if (why) throw new TypeError(`drift: cannot plant ${claimId}=${JSON.stringify(value)}: ${why}`);
                claim.value = value;
                if (claim.label === "unknown") claim.label = "inferred";
                return claim;
            }
        }
    }
    throw new TypeError(`drift: no claim ${claimId} to plant`);
}

const SCOPE = ["role", "tokenType", "environment", "region", "plan"];

/** The claim in the probe context, or undefined. Scope must not contradict; the SDK decides conditions and label. */
export function applicable(claim, context) {
    if (claim.label === "unknown" || claim.conflict || claim.value === undefined) return undefined;
    const own = claim.context ?? {};
    for (const key of SCOPE) {
        if (own[key] !== undefined && context[key] !== undefined && own[key] !== context[key]) return undefined;
    }
    const { request, ...rest } = own;
    const placed = inContext({ ...claim, context: rest }, { ...context, request: undefined });
    if (!placed) return undefined;
    if (request && !requestMatches(request, context.request ?? {})) return undefined;
    return placed;
}

function requestMatches(pattern, request) {
    return Object.entries(pattern).every(([side, p]) => matchValue(p, request[side]));
}

function matchValue(pattern, value) {
    if (pattern && typeof pattern === "object" && !Array.isArray(pattern)) {
        if (Object.hasOwn(pattern, "$type")) {
            const kind = Array.isArray(value) ? "array" : value === null ? "null" : typeof value;
            return pattern.$type === kind;
        }
        if (Object.hasOwn(pattern, "$len")) return value != null && value.length === pattern.$len;
        if (!value || typeof value !== "object") return false;
        return Object.entries(pattern).every(([k, p]) => matchValue(p, value[k]));
    }
    return String(pattern) === String(value);
}

// The outcome claims that match the most probe-context values (scope keys plus state keys).
function mostSpecific(claims, context) {
    const score = (claim) => {
        const own = claim.context ?? {};
        let n = SCOPE.filter((k) => own[k] !== undefined && own[k] === context[k]).length;
        for (const [k, v] of Object.entries(own.state ?? {})) if (context.state && JSON.stringify(context.state[k]) === JSON.stringify(v)) n += 1;
        return n;
    };
    const best = Math.max(...claims.map(score));
    return claims.filter((c) => score(c) === best);
}

const TRANSIENT = new Set([401, 408, 425, 429]);
export const isTransient = (status) => TRANSIENT.has(status) || status >= 500;

/** Check the reply against the model. `reply` is { status, body } or { failure }. */
export function compareReply(op, context, reply) {
    const checks = [];
    const add = (check) => checks.push({ operationId: op.operationId, ...check });
    if (reply.failure) {
        add({ check: "status", result: "inconclusive", reason: `no reply: ${reply.failure}` });
        return checks;
    }
    const outcomes = mostSpecific(
        op.claims
            .filter((c) => c.subject === "outcome" && c.value?.status !== undefined)
            .map((c) => applicable(c, context))
            .filter(Boolean),
        context,
    );
    const expected = [...new Set(outcomes.map((c) => c.value.status))].sort();
    if (expected.length > 1) {
        add({ check: "status", claim: outcomes[0].id, label: "unknown", result: "inconclusive", expected, observed: reply.status,
            reason: "the most specific model outcomes disagree for this context" });
        if (!expected.includes(reply.status) || isTransient(reply.status)) return checks;
    } else if (expected.length) {
        const claim = outcomes.find((c) => c.value.status === reply.status) ?? outcomes[0];
        if (expected.includes(reply.status)) {
            add({ check: "status", claim: claim.id, label: claim.label, result: "pass", expected, observed: reply.status });
        } else if (isTransient(reply.status)) {
            add({ check: "status", claim: claim.id, label: claim.label, result: "inconclusive", expected, observed: reply.status,
                reason: "transient or credential status; the model cannot be judged on it" });
            return checks;
        } else {
            add({ check: "status", claim: claim.id, label: claim.label, result: "drift", expected, observed: reply.status });
            return checks;
        }
    } else if (isTransient(reply.status) || reply.status >= 300) {
        add({ check: "status", result: "inconclusive", observed: reply.status, reason: "non-success reply and no model outcome for this context" });
        return checks;
    }
    if (reply.status < 200 || reply.status >= 300) return checks;
    if (reply.body === null || reply.body === undefined || reply.body === "") {
        add({ check: "body", result: "inconclusive", observed: reply.status, reason: "empty reply where a JSON body was expected" });
        return checks;
    }
    for (const claim of op.claims) {
        const placed = applicable(claim, context);
        if (!placed) continue;
        if (placed.subject === "presence" && placed.value.presence === "always") add(fieldCheck(placed, reply.body, "presence"));
        else if (placed.subject === "nullable" && placed.value.nullable === "no") add(fieldCheck(placed, reply.body, "nullable"));
        else if (placed.subject === "echo") add(echoCheck(placed, reply.body, context.request ?? {}));
        else if (placed.subject === "generated") add(generatedCheck(placed, reply.body));
        else if (placed.subject === "filter") {
            const check = filterCheck(placed, reply.body, context.request ?? {});
            if (check) add(check);
        }
    }
    return checks;
}

// "response[].a.b" → parents of the last key and whether the walk started on an empty root list.
function parentsOf(body, field) {
    const tokens = field.replace(/^response/, "").split(".").filter(Boolean);
    let nodes = [body];
    if (field.startsWith("response[]")) {
        if (!Array.isArray(body)) return { parents: [], shape: "root is not a list" };
        if (body.length === 0) return { parents: [], empty: true };
        nodes = body;
        tokens[0] = tokens[0]?.replace(/^\[\]/, "");
        if (!tokens[0]) tokens.shift();
    }
    const last = tokens.pop();
    for (const token of tokens) {
        const list = token.endsWith("[]");
        const key = list ? token.slice(0, -2) : token;
        const next = [];
        for (const node of nodes) {
            if (!node || typeof node !== "object" || !Object.hasOwn(node, key)) continue;
            const value = node[key];
            if (list) {
                if (Array.isArray(value)) next.push(...value);
            } else if (value !== null) next.push(value);
        }
        nodes = next;
    }
    const listLast = last?.endsWith("[]");
    return { parents: nodes.filter((n) => n && typeof n === "object" && !Array.isArray(n)), key: listLast ? last.slice(0, -2) : last };
}

function fieldCheck(claim, body, kind) {
    const field = claim.value.field ?? claim.field;
    const base = { check: kind, claim: claim.id, label: claim.label, field };
    const { parents, key, empty, shape } = parentsOf(body, field);
    if (shape) return { ...base, result: "drift", expected: "list", observed: shape };
    if (empty) return { ...base, result: "inconclusive", reason: "empty list: no item to check" };
    if (!parents.length) return { ...base, result: "pass", reason: "no parent object in this reply (vacuous)" };
    if (kind === "presence") {
        const missing = parents.filter((p) => !Object.hasOwn(p, key)).length;
        return missing
            ? { ...base, result: "drift", expected: "present", observed: `absent on ${missing}/${parents.length}` }
            : { ...base, result: "pass", expected: "present", observed: "present" };
    }
    const nulls = parents.filter((p) => Object.hasOwn(p, key) && p[key] === null).length;
    return nulls
        ? { ...base, result: "drift", expected: "non-null", observed: `null on ${nulls}/${parents.length}` }
        : { ...base, result: "pass", expected: "non-null", observed: "non-null" };
}

const pick = (value, dotted) => dotted.split(".").reduce((v, k) => (v == null ? undefined : v[k]), value);

function echoCheck(claim, body, request) {
    const sent = pick(request, claim.value.from);
    const got = pick(body, claim.value.to);
    const base = { check: "echo", claim: claim.id, label: claim.label, field: claim.value.to };
    if (sent === undefined) return { ...base, result: "inconclusive", reason: `the probe did not send ${claim.value.from}` };
    return JSON.stringify(sent) === JSON.stringify(got)
        ? { ...base, result: "pass", expected: "echoed", observed: "echoed" }
        : { ...base, result: "drift", expected: "echoed", observed: got === undefined ? "absent" : "different value" };
}

function generatedCheck(claim, body) {
    const got = pick(body, claim.value.to);
    const base = { check: "generated", claim: claim.id, label: claim.label, field: claim.value.to };
    return typeof got === "string" && got.length > 0
        ? { ...base, result: "pass", expected: "server-generated value", observed: "present" }
        : { ...base, result: "drift", expected: "server-generated value", observed: got === undefined ? "absent" : typeof got };
}

function filterCheck(claim, body, request) {
    const { option, field, match } = claim.value;
    const asked = request.query?.[option];
    if (asked === undefined || (match !== "equal" && match !== "contains")) return undefined;
    const base = { check: "filter", claim: claim.id, label: claim.label, field };
    if (!Array.isArray(body)) return { ...base, result: "drift", expected: "list", observed: typeof body };
    if (!body.length) return { ...base, result: "inconclusive", reason: "empty list: the filter cannot be judged" };
    const wanted = String(asked);
    const bad = body.filter((item) => {
        const value = String(item?.[field] ?? "");
        return match === "equal" ? value !== wanted : !value.toLowerCase().includes(wanted.toLowerCase());
    }).length;
    return bad
        ? { ...base, result: "drift", expected: `every ${field} ${match === "equal" ? "equals" : "contains"} the filter`, observed: `${bad}/${body.length} items do not` }
        : { ...base, result: "pass", expected: `${field} ${match}`, observed: `${body.length} matching items` };
}
