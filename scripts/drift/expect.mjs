// Model-derived expectations. Every check the suite makes comes from a claim
// in the behaviour model; an operation without a claim of a kind gets no check
// of that kind. Results are pass, drift or inconclusive and carry only
// redacted descriptors (statuses, field paths, kinds), never response values.
// One exception: an unexpected refusal carries Clockify's own sentence, because
// its numeric code is too coarse to act on (code 400 goes with many sentences).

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
        case "identity":
            return v.rule === "echo" && text(v.from) && text(v.to) ? undefined : 'an identity is checked only as {"rule":"echo","from":…,"to":…}';
        case "clears":
            return text(v.field) && v.onOmit === "reset" && Object.hasOwn(v, "to") ? undefined : 'a clear is checked only as {"field":…,"onOmit":"reset","to":…}';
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

/** A claim's comparator kind: its subject, or its family when the family is the check (clears). */
export const subjectOf = (claim) => claim.subject ?? (claim.family === "clears" ? "clears" : undefined);

/** SDK policies the suite reads its probe parameters from, so a planted value changes what is expected. */
export const PLANTABLE_POLICIES = Object.freeze(["paging.start", "paging.cap"]);

/** A policy value from the (possibly planted) model. */
export function policyValue(model, id) {
    const policy = model.policies?.policies?.find((p) => p.id === id);
    if (!policy) throw new Error(`drift: the model has no policy ${id}`);
    return policy.value;
}

/**
 * Replace one claim's value: the planted-drift hook used by tests and `--plant`. Refuses a value the suite would not
 * check, so a plant can never pass by being skipped. A policy in PLANTABLE_POLICIES takes a positive integer.
 */
export function plantExpectation(model, claimId, value) {
    if (PLANTABLE_POLICIES.includes(claimId)) {
        if (!Number.isSafeInteger(value) || value < 1) throw new TypeError(`drift: cannot plant ${claimId}=${JSON.stringify(value)}: a paging policy needs a positive integer`);
        const policy = model.policies.policies.find((p) => p.id === claimId);
        policy.value = value;
        return policy;
    }
    for (const entry of [...model.operations, { operation: { claims: { shared: model.shared?.claims ?? [] } } }]) {
        for (const list of [...Object.values(entry.operation.claims), entry.derived?.claims ?? []]) {
            const claim = list.find((c) => c.id === claimId);
            if (claim) {
                const why = claim.conflict ? "the claim has conflicting evidence, so the suite skips it" : uncheckable(subjectOf(claim), value);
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

/** Scope keys a transferred claim may differ in: the SDK applies it in every environment. */
const TRANSFERABLE = new Set(["environment", "region"]);

/**
 * The claim in the probe context, or undefined. Scope must not contradict; the SDK decides conditions and label.
 * A claim in `transfer` (one the SDK acts on everywhere) is judged across environments and regions; its check says so.
 */
export function applicable(claim, context, transfer) {
    if (claim.label === "unknown" || claim.conflict || claim.value === undefined) return undefined;
    const moved = transfer?.has(claim.id) ?? false;
    const own = { ...(claim.context ?? {}) };
    let transferredFrom;
    for (const key of SCOPE) {
        if (own[key] === undefined || context[key] === undefined || own[key] === context[key]) continue;
        if (!moved || !TRANSFERABLE.has(key)) return undefined;
        transferredFrom ??= own[key];
        delete own[key];
    }
    const { request, ...rest } = own;
    const placed = inContext({ ...claim, context: rest }, { ...context, request: undefined });
    if (!placed) return undefined;
    if (request && !requestMatches(request, context.request ?? {})) return undefined;
    return transferredFrom === undefined ? placed : { ...placed, transferredFrom };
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
        if (Object.hasOwn(pattern, "$exists")) return (value !== undefined) === pattern.$exists;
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

// An outcome claim states one answer, or every answer repeated sends of one request got ({ oneOf, samples }).
const statusesOf = (c) => [...new Set(c.value.oneOf ? c.value.oneOf.map((v) => v.status) : [c.value.status])].sort();

// A listed variant fits a live reply on status, body code and message. In a live run {name}, {id} and {time}
// stand for whatever name, ID or instant the request carried; the rest of the template must match exactly.
const SLOT = { name: "[^\\n]*?", id: "[^\\s']*", time: "[^\\s]*" };
function listedAnswer(variant, reply) {
    const code = Number.isInteger(reply.body?.code) ? reply.body.code : null;
    if (variant.status !== reply.status || (variant.code ?? null) !== code) return false;
    if (typeof variant.message !== "string") return true;
    const message = reply.body?.message;
    if (typeof message !== "string") return false;
    const pattern = variant.message.split(/(\{(?:name|id|time)\})/)
        .map((part) => /^\{(name|id|time)\}$/.test(part) ? SLOT[part.slice(1, -1)] : part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
        .join("");
    return new RegExp(`^${pattern}$`).test(message);
}

/** Replace the run's markers, IDs and addresses. */
export const maskText = (value) => value.replace(/clockify-drift-probe-\d{13}-[0-9a-f]{8}/g, "{name}")
    .replace(/[0-9a-f]{24}/gi, "{id}").replace(/[^\s"']+@[^\s"']+/g, "{address}");

/**
 * Why Clockify refused: its numeric code and its sentence. The sentence can repeat what the request sent, so IDs,
 * addresses and the run's markers are replaced here, and the runner replaces the key and the workspace ID.
 */
export function refusalSentence(reply) {
    const { code, message } = reply.body ?? {};
    return {
        ...(Number.isInteger(code) && { code }),
        ...(reply.status >= 400 && typeof message === "string" && {
            message: maskText(message).slice(0, 200),
        }),
    };
}

const TRANSIENT = new Set([401, 408, 425, 429]);
export const isTransient = (status) => TRANSIENT.has(status) || status >= 500;

/** Check the reply against the model. `reply` is { status, body } or { failure }. `transfer`: see applicable. */
export function compareReply(op, context, reply, transfer) {
    const checks = [];
    const add = (check) => checks.push({ operationId: op.operationId, ...check });
    if (reply.failure) {
        add({ check: "status", result: "inconclusive", reason: `no reply: ${reply.failure}` });
        return checks;
    }
    const outcomes = mostSpecific(
        op.claims
            .filter((c) => c.subject === "outcome" && (c.value?.status !== undefined || Array.isArray(c.value?.oneOf)))
            .map((c) => applicable(c, context))
            .filter(Boolean),
        context,
    );
    const expected = [...new Set(outcomes.flatMap(statusesOf))].sort();
    const { code, message } = refusalSentence(reply);
    const observedCode = { ...(code !== undefined && { observedCode: code }), ...(message !== undefined && { observedMessage: message }) };
    if (new Set(outcomes.map((c) => statusesOf(c).join())).size > 1) {
        add({ check: "status", claim: outcomes[0].id, label: "unknown", result: "inconclusive", expected, observed: reply.status,
            reason: "the most specific model outcomes disagree for this context" });
        if (!expected.includes(reply.status) || isTransient(reply.status)) return checks;
    } else if (expected.length) {
        const claim = outcomes.find((c) => statusesOf(c).includes(reply.status)) ?? outcomes[0];
        if (expected.includes(reply.status) && claim.value.oneOf && !claim.value.oneOf.some((v) => listedAnswer(v, reply))) {
            add({ check: "status", claim: claim.id, label: claim.label, result: "drift", expected, observed: reply.status, ...observedCode,
                reason: "an answer none of the claim's listed variants gave" });
            return checks;
        } else if (expected.includes(reply.status)) {
            add({ check: "status", claim: claim.id, label: claim.label, result: "pass", expected, observed: reply.status });
        } else if (isTransient(reply.status)) {
            add({ check: "status", claim: claim.id, label: claim.label, result: "inconclusive", expected, observed: reply.status, ...observedCode,
                reason: "transient or credential status; the model cannot be judged on it" });
            return checks;
        } else {
            add({ check: "status", claim: claim.id, label: claim.label, result: "drift", expected, observed: reply.status, ...observedCode });
            return checks;
        }
    } else if (isTransient(reply.status) || reply.status >= 300) {
        add({ check: "status", result: "inconclusive", observed: reply.status, reason: "non-success reply and no model outcome for this context" });
        return checks;
    }
    if (reply.status < 200 || reply.status >= 300 || reply.status === 204) return checks;
    if (reply.body === null || reply.body === undefined || reply.body === "") {
        add({ check: "body", result: "inconclusive", observed: reply.status, reason: "empty reply where a JSON body was expected" });
        return checks;
    }
    // A page past the end is expected empty, so it has no item to judge.
    const itemless = context.pastEnd && Array.isArray(reply.body) && !reply.body.length;
    for (const claim of op.claims) {
        const placed = applicable(claim, context, transfer);
        if (!placed || (itemless && String(placed.value.field ?? placed.field).startsWith("response[]"))) continue;
        const note = placed.transferredFrom === undefined ? (c) => c : (c) => ({ ...c, transferredFrom: placed.transferredFrom });
        const kind = subjectOf(placed);
        if (kind === "presence" && placed.value.presence === "always") add(fieldCheck(placed, reply.body, "presence"));
        else if (kind === "nullable" && placed.value.nullable === "no") add(fieldCheck(placed, reply.body, "nullable"));
        else if (kind === "echo" || (kind === "identity" && placed.value.rule === "echo")) add(note(echoCheck(placed, reply.body, context.request ?? {})));
        else if (kind === "clears" && !uncheckable("clears", placed.value)) add(note(clearsCheck(placed, reply.body)));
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

/** Every value at a dotted path; `list[]` walks each item. */
function pickAll(value, dotted) {
    let nodes = [value];
    for (const token of dotted.split(".")) {
        const list = token.endsWith("[]");
        const key = list ? token.slice(0, -2) : token;
        nodes = nodes.flatMap((node) => {
            const next = node == null || typeof node !== "object" ? undefined : node[key];
            return list ? (Array.isArray(next) ? next : []) : [next];
        });
    }
    return nodes.filter((v) => v !== undefined);
}

function echoCheck(claim, body, request) {
    const sent = pick(request, claim.value.from);
    const many = claim.value.to.includes("[]");
    const got = many ? pickAll(body, claim.value.to) : [pick(body, claim.value.to)].filter((v) => v !== undefined);
    const base = { check: "echo", claim: claim.id, label: claim.label, field: claim.value.to };
    if (sent === undefined) return { ...base, result: "inconclusive", reason: `the probe did not send ${claim.value.from}` };
    return got.some((v) => JSON.stringify(sent) === JSON.stringify(v))
        ? { ...base, result: "pass", expected: "echoed", observed: "echoed" }
        : { ...base, result: "drift", expected: "echoed", observed: got.length === 0 ? "absent" : "different value" };
}

/** A clears claim: after an update that omits the field, the reply holds the claimed value. */
function clearsCheck(claim, body) {
    const { field, to } = claim.value;
    const got = pick(body, field);
    const base = { check: "clears", claim: claim.id, label: claim.label, field, expected: `omitted ${field} becomes ${JSON.stringify(to)}` };
    return JSON.stringify(got) === JSON.stringify(to)
        ? { ...base, result: "pass", observed: JSON.stringify(got) }
        : { ...base, result: "drift", observed: got === undefined ? "absent" : `kept another ${typeof got} value` };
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
