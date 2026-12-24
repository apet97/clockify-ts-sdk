// The drift probe suite. A pinned, repeatable sequence of SDK calls, each
// compared with the behaviour model (expect.mjs) and with the corrected
// response schema through the existing live-differential validator.
//
// Safe on a schedule: reads, plus create, change and delete of the run's own
// marked records (two tags, a project, a task, a time entry and the run user's
// rate on that project). The only other writes delete marked records that an
// earlier run left behind. No probe touches existing data. Besides the model claims each reply is compared with, the run checks
// the behaviours the SDK acts on (assumptions.mjs).
//
// A workspace can lack a paid feature. A refusal for a feature that the workspace
// does not list is "unavailable": the report names it and it is no drift. On such
// a workspace the run also records what each gated operation answers (plan-answers.mjs).

import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import YAML from "yaml";

import { createClockifyClient } from "../../wrapper/dist/esm/create-client.js";
import { entryListBounds } from "../../wrapper/dist/esm/dates.js";
import { callOperation } from "../../wrapper/dist/esm/operations.js";
import { workspacePlanFacts } from "../../wrapper/dist/esm/plan-guard.js";
import { diffOperation, responseSchemaFor } from "../lib/live-differential.mjs";
import { assumptionCheck, SDK_ASSUMPTIONS, TRANSFERRED_CLAIMS, wallClockMs } from "./assumptions.mjs";
import { compareReply, indexModel, isTransient, maskText, policyValue, refusalSentence } from "./expect.mjs";
import { contradictedFlags, FIND, lackingFeatures, madeId, PARTS, planGate, planAnswers, UNDO } from "./plan-answers.mjs";
import { DriftRefusal, guardRequestUrl } from "./targets.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const CONTRACT = JSON.parse(fs.readFileSync(path.join(root, "spec/evidence/live-differential-contract.json"), "utf8"));

export const MARKER_PREFIX = "clockify-drift-probe-";
const MARKER = /^clockify-drift-probe-(\d{13})-[0-9a-f]{8}$/;
// Longer than one run (deadlineMs and its cleanup), so a run never takes the records of another that still runs.
const STALE_AFTER_MS = 10 * 60 * 1000;
/** The most requests to the API host in one run on a plan with an hourly limit (FREE allows 30). */
export const HOURLY_BUDGET = 28;

let specCache;
function correctedSpec() {
    if (!specCache) {
        const spec = YAML.parse(fs.readFileSync(path.join(root, CONTRACT.sources.correctedOpenApi), "utf8"));
        const byId = new Map();
        for (const item of Object.values(spec.paths ?? {}))
            for (const operation of Object.values(item ?? {})) if (operation?.operationId) byId.set(operation.operationId, operation);
        specCache = { spec, byId };
    }
    return specCache;
}

/** Existing validator: wire fields the corrected schema lacks are drift (minus the contract's known drift). */
function shapeCheck(operationId, body) {
    const { spec, byId } = correctedSpec();
    const schema = responseSchemaFor(byId.get(operationId));
    if (!schema || body == null || (Array.isArray(body) && body.length === 0)) return undefined;
    const known = new Set(CONTRACT.knownDrift?.find((k) => k.operationId === operationId)?.missingFromSchema ?? []);
    const fresh = diffOperation({ spec, schema, body }).missingFromSchema.filter((f) => !known.has(f));
    return fresh.length
        ? { operationId, check: "shape", result: "drift", expected: "only declared fields", observed: `undeclared: ${fresh.join(", ")}` }
        : { operationId, check: "shape", result: "pass", expected: "only declared fields", observed: "only declared fields" };
}

// The SDK wraps a fetch failure; find our own refusal in the cause chain.
function refusalIn(error) {
    for (let e = error, depth = 0; e && depth < 5; e = e.cause, depth += 1) if (e instanceof DriftRefusal) return e;
    return undefined;
}

const ok = (reply) => reply.status >= 200 && reply.status < 300;
const idOf = (reply) => (ok(reply) && typeof reply.body?.id === "string" ? reply.body.id : undefined);
const listed = (reply, id) => Array.isArray(reply.body) && reply.body.some((row) => row?.id === id);
const MINUTE = 60_000;

/**
 * Run the suite.
 * @param {object} options
 * @param {typeof fetch} options.fetch  live fetch or the twin's fetch
 * @param {string} options.apiKey
 * @param {string} options.workspaceId  already checked against the pin list
 * @param {object} options.target       the pinned target (environment, routing, host)
 * @param {object} options.model        the behaviour model bundle (possibly with a planted expectation)
 * @param {number} [options.part]       the part of the suite (index of PARTS) that a run does on a plan with an hourly limit;
 *                                      undefined runs everything
 * @param {object} [options.projectBody] extra create fields for the marked project (billable true makes the clear meaningful)
 */
export async function runSuite({
    fetch: transport,
    apiKey,
    workspaceId,
    target,
    model,
    role = "owner",
    minIntervalMs = 250,
    retryDelayMs = 1000,
    maxRequests = 120,
    maxPlanRequests,
    part,
    deadlineMs = 300_000,
    visibilityAttempts = 4,
    excluded = {},
    projectBody = { isPublic: true, billable: true },
    now = () => Date.now(),
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
    const ops = indexModel(model);
    const started = now();
    const steps = [];
    const unchecked = new Map();
    const headersSeen = new Set();
    let requests = 0;
    let apiRequests = 0;
    let last = 0;
    let stop;
    let cleaning = false;
    let rateLimit;
    let hourly;
    let planRead = false;

    const guarded = async (input, init) => {
        const url = input instanceof Request ? input.url : String(input);
        guardRequestUrl(url, { workspaceId, hosts: target.hosts });
        const { host } = new URL(url);
        if (host === target.hosts[0]) {
            const method = init?.method ?? (input instanceof Request ? input.method : "GET");
            // Under an hourly limit the calls that delete the run's records come first, and a create needs room for its own.
            const kept = cleaning ? 0 : owed() + (method === "POST" ? 2 : 0);
            const refused = rateLimit?.host === host;
            // Before the workspace read the limit can be the hourly one, so a 429 is no reason to try again.
            if (refused && !planRead) throw new DriftRefusal("hourly_limit", "the workspace answered 429 before its plan was known");
            if (hourly && (refused || apiRequests + 1 + kept > HOURLY_BUDGET)) {
                throw new DriftRefusal("hourly_limit", refused ? "the hourly request limit of the workspace is reached (429)" :
                    `the ${HOURLY_BUDGET} requests that one run sends in an hour are spent`);
            }
            apiRequests += 1;
        }
        requests += 1;
        if (!cleaning && requests > maxRequests) throw new DriftRefusal("request_budget", `request budget of ${maxRequests} spent`);
        if (!cleaning && now() - started > deadlineMs) throw new DriftRefusal("deadline", `run deadline of ${deadlineMs} ms passed`);
        const wait = last + minIntervalMs - now();
        if (wait > 0) await sleep(wait);
        last = now();
        const response = await transport(input, init);
        // The report host has a limit of its own: its 429 must not hide the one of the API host.
        if (response.status === 429 && (!rateLimit || (host === target.hosts[0] && rateLimit.host !== host))) {
            // The first 429, with everything it says: no recording has the refusal of the API-key limit.
            const text = await response.clone().text();
            rateLimit = { status: 429, host, afterRequests: apiRequests - 1, body: maskText(text.slice(0, 500)),
                headers: Object.fromEntries([...response.headers].filter(([name]) => /rate|limit|retry|reset|quota/i.test(name))) };
        }
        return response;
    };
    /** The calls that delete the records which the run holds now. */
    function owed() {
        const held = (id, calls) => id && !removed.has(id) ? calls : 0;
        return created.tags.reduce((sum, id) => sum + held(id, 1), 0) + held(created.project?.id, 2) + held(created.task?.id, 2) +
            held(created.entry, 1) + planRecords.reduce((sum, calls) => sum + calls.length, 0);
    }
    const client = createClockifyClient({
        apiKey,
        fetch: guarded,
        routing: target.routing,
        retryPolicy: { maxRetries: 2, initialDelayMs: retryDelayMs, maxDelayMs: Math.max(retryDelayMs, 10_000) },
        userAgent: "clockify-drift-probe",
    });
    const baseContext = { role, tokenType: "apiKey", environment: target.environment, region: target.region };
    const skip = (id, reason) => { if (!unchecked.has(id)) unchecked.set(id, reason); };

    /** Send one SDK call. A twin abstention (501 emulator_unknown) is recorded without checks. */
    async function send(operationId, args) {
        const op = ops.get(operationId);
        if (!op) throw new Error(`drift: ${operationId} is not in the model`);
        const [resource, method] = op.action.split(".");
        const reply = await replyOf((options) => client[resource][method](args, options));
        countLost(op.action, reply);
        return { op, reply };
    }

    /**
     * A refusal because the workspace plan has no such feature, as a check, or undefined. The plan table must gate the
     * request. The sentence names one of the features that the workspace lacks, or the reply is the recorded refusal of
     * that gate. Any other refusal can hide a change of the API, so it stays what the model says.
     */
    function planRefusal(op, reply, body) {
        if (!facts.features || !(reply.status >= 400 && reply.status < 500) || isTransient(reply.status)) return undefined;
        const gate = planGate(facts, op.action, { body });
        if (!gate) return undefined;
        const { code, message } = refusalSentence(reply);
        const named = /\bfeature \(([A-Z][A-Z0-9_]*)\)/.exec(message ?? "")?.[1];
        const known = gate.answer && refusalSentence(gate.answer);
        const recorded = known && reply.status === gate.answer.status && code === known.code && message === known.message;
        if (named ? !gate.features.includes(named) : !recorded) return undefined;
        const lacks = named ? [named] : gate.features;
        return { operationId: op.operationId, check: "plan", result: "unavailable", features: lacks, observed: reply.status,
            ...(code !== undefined && { observedCode: code }), ...(message !== undefined && { observedMessage: message }),
            reason: `the workspace has no ${lacks.join(" or ")} feature` };
    }

    const readHeaders = (headers) => {
        for (const name of ["x-ratelimit-limit", "x-ratelimit-remaining", "x-ratelimit-reset", "retry-after", "last-page"]) {
            if (headers?.get?.(name) != null) headersSeen.add(name);
        }
    };

    /** One SDK call as { status, body, headers }, or { failure } when no reply came. */
    async function replyOf(invoke, options = {}) {
        if (stop) return { failure: stop, unsent: true };
        const before = requests;
        try {
            const { data, rawResponse } = await invoke({ timeoutInSeconds: 30, ...options }).withRawResponse();
            readHeaders(rawResponse.headers);
            return { status: rawResponse.status, body: data, headers: rawResponse.headers };
        } catch (error) {
            const refusal = refusalIn(error);
            if (refusal) {
                if (refusal.code === "workspace_not_pinned" || refusal.code === "host_not_pinned") throw refusal;
                stop = refusal.message;
                // The refused request was the SDK's retry after the 429.
                if (!planRead && rateLimit && requests > before) return { status: 429 };
                return { failure: stop, unsent: true };
            }
            if (error?.name !== "ClockifyApiTimeoutError" && typeof error?.statusCode === "number") {
                readHeaders(error.rawResponse?.headers);
                return { status: error.statusCode, body: error.body };
            }
            return { failure: error?.name === "ClockifyApiTimeoutError" ? "timeout" : (error?.name ?? "error") };
        }
    }

    /** One operation by its name, without retries and without checks. */
    async function operate(action, input) {
        const reply = await replyOf((options) => callOperation(client, action, { workspaceId, ...input }, options), { maxRetries: 0 });
        countLost(action, reply);
        return reply;
    }

    /** A create whose reply does not say what became of the record is a possible leftover: this run has no ID to delete. */
    function countLost(action, reply) {
        if (!UNDO[action] || reply.unsent || madeId(reply) || reply.body?.code === "emulator_unknown") return;
        if (reply.failure || ok(reply) || reply.status === 408 || reply.status >= 500) leftovers += 1;
    }

    /**
     * Send one SDK call and compare the reply with every model claim that applies.
     * `assumption` names the SDK assumption this probe serves, so a twin abstention marks it unchecked.
     * `pastEnd` marks a list page after the last row, which is expected empty.
     */
    async function call(operationId, args, { state, query, body, compare = true, assumption, pastEnd } = {}) {
        const { op, reply } = await send(operationId, args);
        const abstained = reply.status === 501 && reply.body?.code === "emulator_unknown";
        let checks = [];
        if (abstained) {
            if (assumption) skip(assumption, `the twin has no recorded control for ${op.action}`);
        } else if (compare) {
            const context = { ...baseContext, pastEnd, ...(state ? { state } : {}), request: { ...(query ? { query } : {}), ...(body ? { body } : {}) } };
            checks = compareReply(op, context, reply, TRANSFERRED_CLAIMS).map((c) =>
                c.claim && Object.hasOwn(excluded, c.claim) && c.result !== "pass" ? { ...c, result: "excluded", reason: excluded[c.claim] } : c);
            if (ok(reply) && !checks.some((c) => c.result === "drift" || c.result === "inconclusive")) {
                const shape = shapeCheck(operationId, reply.body);
                if (shape) checks.push(shape);
            }
            const refused = checks.some((c) => c.check === "status" && c.result !== "pass") && planRefusal(op, reply, body);
            if (refused) checks = [refused];
        }
        steps.push({ operationId, action: op.action, status: reply.status ?? null, failure: reply.failure ?? null,
            ...(abstained && { abstained: true }), checks });
        return { ...reply, abstained, unavailable: checks.find((c) => c.result === "unavailable") };
    }
    const note = (check) => steps.at(-1).checks.push(check);

    /** Read a list until `seen` holds or the bounded attempts run out; only the last read is kept as a step. */
    async function readUntil(read, seen) {
        let reply;
        // After a stop the first read sends nothing and says why.
        for (let attempt = 0; attempt < visibilityAttempts && !(attempt && stop); attempt += 1) {
            if (attempt) {
                steps.pop();
                await sleep(Math.min(retryDelayMs * 2 ** attempt, 8000));
            }
            reply = await read();
            if (reply.abstained || seen(reply)) break;
        }
        return reply;
    }

    const stamp = now();
    const runPrefix = `${MARKER_PREFIX}${stamp}-`;
    const mark = () => `${runPrefix}${randomBytes(4).toString("hex")}`;
    const marker = mark();
    const secondMarker = mark();
    const created = { tags: [], project: undefined, task: undefined, entry: undefined };
    // The calls that remove each record of the plan cases.
    const planRecords = [];
    let leftovers = 0;
    let plan;
    let facts = workspacePlanFacts({});
    let listedFeatures = null;
    const removed = new Set();
    let swept = 0;
    let createdId;
    try {
        const me = await call("getCurrentUser", {});
        const userId = typeof me.body?.id === "string" ? me.body.id : undefined;
        const timeZone = typeof me.body?.settings?.timeZone === "string" ? me.body.settings.timeZone : undefined;
        const info = await call("getWorkspaceInfo", { workspaceId });
        const settings = info.body?.workspaceSettings ?? {};
        facts = workspacePlanFacts(info.body ?? {});
        listedFeatures = facts.features && [...facts.features].sort();
        const contradicted = contradictedFlags(facts);
        if (contradicted.length) {
            // Either the list or the plan table is wrong. The run takes the plan's word: it excuses no refusal and sends no plan case.
            note({ operationId: "getWorkspaceInfo", check: "features", result: "inconclusive", expected: `the features of the ${facts.plan} plan`,
                observed: `the list lacks ${contradicted.join(", ")}`, reason: "the features list contradicts the plan" });
            facts = { ...facts, features: new Set([...facts.features, ...contradicted]) };
        }
        const limit = model.shared.claims.find((c) => c.id === `rate.apiKey.${facts.plan}`)?.value;
        // An hourly limit is too small for the whole suite, so the run does one part.
        hourly = part !== undefined && limit?.seconds >= 3600 ? PARTS[part] : undefined;
        planRead = ok(info);
        await sweep(userId);
        if (!hourly || hourly.model === "tags") await tagChecks();
        if (!hourly || hourly.model === "project") await projectLifecycle({ userId, timeZone, settings });
        if (hourly) {
            const reason = `not in this part of the suite: the ${facts.plan} plan allows ${limit.limit} requests in an hour`;
            for (const { id } of SDK_ASSUMPTIONS) skip(id, reason);
        }
        const names = [info.body?.name, me.body?.name].filter((name) => typeof name === "string" && name);
        plan = await planAnswers({
            facts, userId, mark, now: now(),
            ...(hourly && { part }),
            // The report and audit log hosts have a limit of their own, so only the other cases count for this one.
            ...(hourly && hourly.host === "api" && { limit: HOURLY_BUDGET - apiRequests }),
            ...(maxPlanRequests !== undefined && { limit: maxPlanRequests }),
            send: operate,
            track: (calls) => planRecords.push(calls),
            scrub: (message) => names.reduce((text, name) => text.split(name).join("{name}"), message),
        });
    } finally {
        cleaning = true;
        // Cleanup outlasts a rate limit: a few spaced attempts, and a 404 on a delete means the record is gone.
        const persist = async (send, { gone = false } = {}) => {
            for (let attempt = 0; attempt < 5; attempt += 1) {
                if (attempt) await sleep(Math.min(Math.max(retryDelayMs, 250) * 2 ** attempt, 8000));
                try {
                    await send();
                    return true;
                } catch (error) {
                    if (refusalIn(error)) return false;
                    if (gone && error?.statusCode === 404) return true;
                }
            }
            return false;
        };
        for (const calls of planRecords.reverse()) {
            const deleted = await persist(async () => {
                for (const [action, input] of calls) await callOperation(client, action, { workspaceId, ...input });
            }, { gone: true });
            if (!deleted) leftovers += 1;
        }
        if (created.entry && !removed.has(created.entry)) {
            if (await persist(() => client.timeEntries.delete({ workspaceId, timeEntryId: created.entry }), { gone: true })) removed.add(created.entry);
        }
        if (created.task && !removed.has(created.task.id)) {
            const { id: taskId, projectId, name } = created.task;
            await persist(() => client.tasks.update({ workspaceId, projectId, taskId, name, status: "DONE" }));
            if (await persist(() => client.tasks.delete({ workspaceId, projectId, taskId }), { gone: true })) removed.add(taskId);
        }
        if (created.project && !removed.has(created.project.id)) {
            const { id: projectId, name } = created.project;
            await persist(() => client.projects.update({ workspaceId, projectId, name, archived: true, isPublic: true }));
            if (await persist(() => client.projects.delete({ workspaceId, projectId }), { gone: true })) removed.add(projectId);
        }
        for (const tagId of created.tags) {
            if (!removed.has(tagId) && await persist(() => client.tags.delete({ workspaceId, tagId }), { gone: true })) removed.add(tagId);
        }
    }
    for (const assumption of SDK_ASSUMPTIONS) if (assumption.unchecked) skip(assumption.id, assumption.unchecked);
    const mine = [...created.tags, created.project?.id, created.task?.id, created.entry].filter(Boolean);
    return {
        steps,
        requests,
        marker: { prefix: MARKER_PREFIX, cleanedUp: leftovers === 0 && mine.every((id) => removed.has(id)), sweptLeftovers: swept },
        stopped: stop ?? (hourly && rateLimit ? "the hourly request limit of the workspace is reached (429)" : null),
        workspace: { plan: facts.supplied, features: listedFeatures },
        part: hourly && { number: part + 1, of: PARTS.length, holds: hourly.holds,
            others: PARTS.flatMap((p, index) => p === hourly ? [] : [`part ${index + 1}: ${p.holds}`]) },
        rateLimit: rateLimit ?? null,
        planAnswers: plan,
        unchecked: [...unchecked].map(([id, reason]) => ({ id, reason })),
        headers: [...headersSeen].sort(),
    };

    /** Delete the marked records that an earlier run left behind: a run that stopped at a limit cannot delete its own. */
    async function sweep(userId) {
        const stale = (text) => {
            const made = typeof text === "string" && MARKER.exec(text);
            return made && now() - Number(made[1]) > STALE_AFTER_MS;
        };
        // An hourly limit has no room for every list: a part looks for the usual records and for what its own cases create.
        const always = ["timeEntries.create", "projects.create", "tags.create"];
        const own = hourly?.cases.map(([action]) => action);
        for (const create of Object.keys(FIND).filter((action) => !own || always.includes(action) || own.includes(action))) {
            const [action, input, field, rowsOf = (body) => body] = FIND[create](MARKER_PREFIX, userId);
            if (!userId && FIND[create].length > 1) continue;
            const rows = rowsOf((await operate(action, input)).body);
            for (const row of Array.isArray(rows) ? rows.filter((r) => stale(r?.[field]) && typeof r.id === "string") : []) {
                let reply;
                for (const [name, request] of UNDO[create](row.id, row.name)) reply = await operate(name, request);
                if (ok(reply)) swept += 1;
            }
        }
    }

    /** Tags, one refusal, clients and the project list against the model. */
    async function tagChecks() {
        // Tags: create, read-after-write, filters, two-page walk, change and delete.
        const tag = await call("postWorkspacesWorkspaceIdTags", { workspaceId, name: marker }, { body: { name: marker } });
        createdId = idOf(tag);
        if (createdId) created.tags.push(createdId);

        if (createdId) {
            // Bounded read-after-write. The model gives no lag bound for tag creation,
            // so failing to see the tag within the bound is inconclusive, never drift.
            const strict = { name: marker, "strict-name-search": "true" };
            const list = await readUntil(
                () => call("getWorkspacesWorkspaceIdTags", { workspaceId, name: marker, "strict-name-search": true }, { query: strict }),
                (reply) => listed(reply, createdId));
            const visible = listed(list, createdId);
            note({
                operationId: "postWorkspacesWorkspaceIdTags",
                check: "visibility",
                result: visible ? "pass" : "inconclusive",
                expected: "created tag listed",
                observed: visible ? "listed" : `not listed after ${visibilityAttempts} bounded reads`,
                ...(visible ? {} : { reason: "the model gives no lag bound for tag creation" }),
            });
            // Contains-filter read over marked names, now including this run's tag.
            const prefixQuery = { name: MARKER_PREFIX, "strict-name-search": "false" };
            await call("getWorkspacesWorkspaceIdTags", { workspaceId, name: MARKER_PREFIX, "strict-name-search": false }, { query: prefixQuery });
            await pageWalk();
            await call("getWorkspacesWorkspaceIdTagsTagId", { workspaceId, tagId: createdId }, { state: { archived: false } });
            await call("putWorkspacesWorkspaceIdTagsTagId", { workspaceId, tagId: createdId, name: marker, archived: true },
                { state: { archived: false }, body: { name: marker, archived: true } });
            const gone = await call("deleteWorkspacesWorkspaceIdTagsTagId", { workspaceId, tagId: createdId }, { state: { archived: true } });
            if (ok(gone)) removed.add(createdId);
        }

        await errorShape();
        await call("getWorkspacesWorkspaceIdClients", { workspaceId, "page-size": 5 });
        const cap = policyValue(model, "paging.cap");
        const projects = await call("getWorkspaceProjects", { workspaceId, "page-size": cap }, { assumption: "paging.cap" });
        if (!projects.abstained) {
            const fits = ok(projects) && Array.isArray(projects.body) && projects.body.length <= cap;
            note(assumptionCheck("paging.cap", "getWorkspaceProjects", {
                result: fits ? "pass" : isTransient(projects.status) || projects.failure ? "inconclusive" : "drift",
                expected: `page-size ${cap} accepted, at most ${cap} rows`,
                observed: projects.failure ?? (ok(projects) ? `${Array.isArray(projects.body) ? projects.body.length : "no"} rows` : `status ${projects.status}`),
            }));
        }
    }

    /** Two marked tags walked one row per page from the model's first page number. */
    async function pageWalk() {
        const second = await call("postWorkspacesWorkspaceIdTags", { workspaceId, name: secondMarker }, { body: { name: secondMarker } });
        const secondId = idOf(second);
        if (!secondId) return skip("paging.origin", "the second marked tag was not created");
        created.tags.push(secondId);
        const first = policyValue(model, "paging.start");
        const query = { name: runPrefix, "strict-name-search": "false" };
        // The page past the end is expected empty, so the name filter is not judged on it.
        const page = (n, pastEnd = false) => call("getWorkspacesWorkspaceIdTags",
            { workspaceId, name: runPrefix, "strict-name-search": false, page: n, "page-size": 1 },
            { query: { ...(!pastEnd && query), page: String(n), "page-size": "1" }, assumption: "paging.origin", pastEnd });
        const pages = [];
        pages.push(await readUntil(() => page(first), (reply) => Array.isArray(reply.body) && reply.body.length > 0));
        pages.push(await page(first + 1));
        pages.push(await page(first + 2, true));
        if (pages.some((p) => p.abstained)) return undefined;
        if (pages.some((p) => !ok(p) || !Array.isArray(p.body))) {
            note(assumptionCheck("paging.origin", "getWorkspacesWorkspaceIdTags", { result: "inconclusive", reason: "a page read did not return a list" }));
            return undefined;
        }
        const ids = pages.map((p) => p.body.map((row) => row?.id));
        const mineOnly = ids.flat().every((id) => created.tags.includes(id));
        const walked = ids[0].length === 1 && ids[1].length === 1 && ids[2].length === 0 && ids[0][0] !== ids[1][0];
        note(assumptionCheck("paging.origin", "getWorkspacesWorkspaceIdTags", {
            result: !mineOnly ? "inconclusive" : walked ? "pass" : "drift",
            expected: `pages ${first}, ${first + 1}, ${first + 2} of size 1 hold 1, 1, 0 distinct rows`,
            observed: `${ids.map((row) => row.length).join(", ")} rows${ids[0][0] !== undefined && ids[0][0] === ids[1][0] ? ", repeated" : ""}`,
            ...(!mineOnly && { reason: "another record matched the run's own marker" }),
        }));
        const flags = pages.map((p) => p.headers?.get?.("last-page") ?? null);
        if (flags.every((flag) => flag === null)) {
            skip("paging.last-page", "no Last-Page header was sent, so iterPages relies on page length");
        } else {
            // Any page before the last page holding rows must not claim to be the last.
            const lastWithRows = ids.findLastIndex((row) => row.length > 0);
            const early = flags.slice(0, Math.max(lastWithRows, 0)).some((flag) => String(flag).toLowerCase() === "true");
            note(assumptionCheck("paging.last-page", "getWorkspacesWorkspaceIdTags", {
                result: early ? "drift" : "pass",
                expected: "Last-Page true only after the last row",
                observed: flags.map((flag) => flag ?? "absent").join(", "),
            }));
        }
        return undefined;
    }

    /** A read of a record that does not exist: the refusal shape the SDK's error mapping reads. */
    async function errorShape() {
        const reply = await call("getWorkspacesWorkspaceIdTagsTagId", { workspaceId, tagId: "0".repeat(24) },
            { compare: false, assumption: "errors.numeric-code" });
        if (reply.abstained) return;
        const shaped = reply.body && typeof reply.body === "object" && Number.isInteger(reply.body.code) && typeof reply.body.message === "string";
        const refused = reply.status >= 400 && reply.status < 500 && !isTransient(reply.status);
        note(assumptionCheck("errors.numeric-code", "getWorkspacesWorkspaceIdTagsTagId", {
            result: reply.failure || isTransient(reply.status) ? "inconclusive" : refused && shaped ? "pass" : "drift",
            expected: "4xx with a numeric code and a message",
            observed: reply.failure ?? `status ${reply.status}, ${shaped ? "numeric code and message" : "another body shape"}`,
        }));
    }

    async function projectLifecycle({ userId, timeZone, settings }) {
        const name = mark();
        const create = (body) => call("createProject", { workspaceId, ...body }, { body, assumption: "clears.project-billable" });
        const lacks = lackingFeatures(facts, "projects.create", { body: projectBody });
        const project = await create({ name, ...projectBody, ...(lacks && { billable: undefined }) });
        // Without the billable feature the project is created without the field, and the other steps still run.
        const noBillable = lacks && `billable was left out: the workspace has no ${lacks.join(" or ")} feature`;
        if (noBillable) note({ operationId: "createProject", check: "plan", field: "billable", result: "unavailable", features: lacks, reason: noBillable });
        const projectId = idOf(project);
        if (!projectId) {
            for (const id of ["clears.project-billable", "money.minor-units", "entries.window", "entries.wall-clock", "reports.seconds"]) skip(id, "the marked project was not created");
            return;
        }
        created.project = { id: projectId, name };
        const open = { visibility: "public", archived: false, managed: true };
        await call("getProjectById", { workspaceId, projectId }, { state: open });

        const taskName = mark();
        const task = await call("addTaskOnProject", { workspaceId, projectId, name: taskName }, { state: open, body: { name: taskName } });
        const taskId = idOf(task);
        if (taskId) {
            created.task = { id: taskId, projectId, name: taskName };
            const query = { name: taskName, "strict-name-search": "true" };
            await call("findTasksOnProject", { workspaceId, projectId, name: taskName, "strict-name-search": true }, { state: open, query });
            await call("getTaskById", { workspaceId, projectId, taskId }, { state: { ...open, taskStatus: "ACTIVE" } });
        }

        const amount = 12345;
        const rateBody = { amount };
        if (userId) {
            const rate = await call("updateProjectUserHourlyRate", { workspaceId, projectId, userId, ...rateBody },
                { state: { ...open, subject: "self" }, body: rateBody, assumption: "money.minor-units" });
            if (!rate.abstained && !ok(rate)) skip("money.minor-units", rate.unavailable?.reason ?? `the rate update was refused (status ${rate.status ?? rate.failure})`);
        } else skip("money.minor-units", "the current user has no ID");

        await entryLifecycle({ userId, timeZone, settings, projectId, taskId });

        if (taskId) {
            const done = { name: taskName, status: "DONE" };
            await call("updateTaskOnProject", { workspaceId, projectId, taskId, ...done }, { state: { ...open, taskStatus: "ACTIVE" }, body: done });
            const gone = await call("deleteTaskFromProject", { workspaceId, projectId, taskId }, { state: { ...open, taskStatus: "DONE" } });
            if (ok(gone)) removed.add(taskId);
        }

        // updateProject.omit.billable: the request shape the claim recorded, billable left out.
        const before = project.body?.billable;
        const archive = { name, archived: true, isPublic: true };
        const updated = await call("updateProject", { workspaceId, projectId, ...archive }, { state: open, body: archive, assumption: "clears.project-billable" });
        const clears = steps.at(-1).checks.find((c) => c.check === "clears");
        if (noBillable) {
            skip("clears.project-billable", noBillable);
            if (clears) Object.assign(clears, { result: "unavailable", reason: noBillable });
        } else if (clears && before === false) clears.reason = "vacuous: the project was created with billable false";
        const after = await call("getProjectById", { workspaceId, projectId }, { state: { ...open, archived: true } });
        if (!noBillable && ok(updated) && ok(after) && typeof after.body?.billable === "boolean") {
            const claim = ops.get("updateProject").claims.find((c) => c.id === "updateProject.omit.billable");
            const to = claim?.value?.to;
            note(assumptionCheck("clears.project-billable", "getProjectById", {
                result: after.body.billable === to ? "pass" : "drift",
                expected: `billable ${JSON.stringify(to)} in a later read`,
                observed: `billable ${after.body.billable === to ? JSON.stringify(to) : "kept"}`,
            }));
        }
        const deleted = await call("deleteProject", { workspaceId, projectId }, { state: { ...open, archived: true } });
        if (ok(deleted)) removed.add(projectId);
    }

    async function entryLifecycle({ userId, timeZone, settings, projectId, taskId }) {
        if (!userId) {
            for (const id of ["entries.window", "entries.wall-clock", "reports.seconds"]) skip(id, "the current user has no ID");
            return;
        }
        // A one-minute entry yesterday, on a whole minute, for the run user only.
        const day = 86_400_000;
        const start = Math.floor((now() - day) / MINUTE) * MINUTE;
        const description = mark();
        const body = {
            start: new Date(start).toISOString(), end: new Date(start + MINUTE).toISOString(), description,
            ...(settings.forceProjects || settings.forceTasks ? { projectId } : {}),
            ...(settings.forceTasks && taskId ? { taskId } : {}),
            ...(settings.forceTags && created.tags[1] ? { tagIds: [created.tags[1]] } : {}),
        };
        const self = { subject: "self", approved: false, locked: false, project: body.projectId !== undefined };
        const linked = self.project ? { visibility: "public", archived: false } : {};
        const creating = { ...self, ...linked, requiredCustomField: false, kiosk: false, task: body.taskId !== undefined, mode: "manual" };
        const entry = await call("postWorkspacesWorkspaceIdTimeEntries", { workspaceId, ...body },
            { state: creating, body, assumption: "entries.window" });
        const entryId = idOf(entry);
        if (!entryId) {
            if (!entry.abstained) skip("entries.window", "the marked time entry was not created");
            for (const id of ["entries.wall-clock", "reports.seconds"]) skip(id, "the marked time entry was not created");
            return;
        }
        created.entry = entryId;
        await call("getWorkspacesWorkspaceIdTimeEntriesTimeEntryId", { workspaceId, timeEntryId: entryId }, { state: self });

        // A read meant to miss the entry can be empty, so its rows are not judged against the model.
        const list = (bounds, compare = true) => call("getWorkspacesWorkspaceIdUserUserIdTimeEntries",
            { workspaceId, userId, ...bounds, "page-size": 200 },
            { state: { subject: "self" }, query: { ...bounds, "page-size": "200" }, assumption: "entries.window", compare });
        const window = entryListBounds({ start: body.start, end: body.end });
        const found = await readUntil(() => list(window), (reply) => listed(reply, entryId));
        if (!found.abstained) {
            const seen = listed(found, entryId);
            note(assumptionCheck("entries.window", "getWorkspacesWorkspaceIdUserUserIdTimeEntries", {
                result: seen ? "pass" : ok(found) ? "drift" : "inconclusive",
                expected: "the entry is listed inside entryListBounds",
                observed: found.failure ?? (seen ? "listed" : ok(found) ? "not listed" : `status ${found.status}`),
            }));
            if (seen) await wallClock({ timeZone, start, entryId, list });
        } else skip("entries.wall-clock", "the twin has no recorded control for the entry list");
        await reportSeconds({ userId, entryId, start: body.start, end: body.end, description });

        const changed = { ...body, end: new Date(start + 2 * MINUTE).toISOString() };
        await call("putWorkspacesWorkspaceIdTimeEntriesTimeEntryId", { workspaceId, timeEntryId: entryId, ...changed }, { state: self, body: changed });
        const gone = await call("deleteWorkspacesWorkspaceIdTimeEntriesTimeEntryId", { workspaceId, timeEntryId: entryId }, { state: self });
        if (ok(gone)) removed.add(entryId);
    }

    /** The marked one-minute entry in a detailed and a summary report. The reports read the range as wall time in `timeZone`. */
    async function reportSeconds({ userId, entryId, start, end, description }) {
        const body = { dateRangeStart: start, dateRangeEnd: end, timeZone: "UTC", exportType: "JSON", description,
            users: { ids: [userId], contains: "CONTAINS", status: "ALL" } };
        const report = (operationId, filter) => {
            const sent = { ...body, ...filter };
            return call(operationId, { workspaceId, ...sent }, { body: sent, assumption: "reports.seconds" });
        };
        const rowOf = (reply) => ok(reply) && Array.isArray(reply.body?.timeentries) ? reply.body.timeentries.find((row) => row?._id === entryId) : undefined;
        const totalOf = (reply) => ok(reply) ? reply.body?.totals?.[0] : undefined;
        const detailed = await readUntil(() => report("generateDetailedReport", { detailedFilter: { page: 1, pageSize: 50 } }),
            (reply) => !ok(reply) || rowOf(reply));
        const summary = await readUntil(() => report("generateSummaryReport", { summaryFilter: { groups: ["PROJECT"] } }),
            (reply) => !ok(reply) || totalOf(reply));
        if (detailed.abstained || summary.abstained) return;
        const row = rowOf(detailed);
        const refused = [detailed, summary].find((reply) => !ok(reply));
        const shown = !refused && row && totalOf(summary);
        const seconds = [row?.timeInterval?.duration, totalOf(detailed)?.totalTime, totalOf(summary)?.totalTime];
        note(assumptionCheck("reports.seconds", "generateSummaryReport", {
            result: !shown ? "inconclusive" : seconds.every((value) => value === 60) ? "pass" : "drift",
            expected: "60 in the row and in the totals of both reports",
            observed: refused ? refused.failure ?? `status ${refused.status}` : shown ? seconds.map((value) => value ?? "absent").join(", ")
                : `the entry is not in the ${row ? "summary" : "detailed"} report after ${visibilityAttempts} bounded reads`,
        }));
    }

    /** Distinguish wall-clock bounds from instant bounds; only possible when the user's zone is offset at that instant. */
    async function wallClock({ timeZone, start, entryId, list }) {
        let wall;
        try {
            wall = timeZone ? wallClockMs(start, timeZone) : undefined;
        } catch {
            wall = undefined;
        }
        if (wall === undefined) return skip("entries.wall-clock", "the user's time zone is unknown");
        if (Math.abs(wall - start) < 5 * MINUTE) return skip("entries.wall-clock", "the user's zone has no offset at the probe instant, so wall-clock and instant bounds agree");
        const around = (ms) => ({ start: new Date(ms - MINUTE / 2).toISOString(), end: new Date(ms + MINUTE + MINUTE / 2).toISOString() });
        const asWall = await list(around(wall));
        const asInstant = await list(around(start), false);
        if (asWall.abstained || asInstant.abstained) return skip("entries.wall-clock", "the twin has no recorded control for offset bounds");
        if (!ok(asWall) || !ok(asInstant)) {
            note(assumptionCheck("entries.wall-clock", "getWorkspacesWorkspaceIdUserUserIdTimeEntries", { result: "inconclusive", reason: "a bounded list read failed" }));
            return undefined;
        }
        const byWall = listed(asWall, entryId);
        const byInstant = listed(asInstant, entryId);
        const reading = byWall && !byInstant ? "wall-clock" : byInstant && !byWall ? "instant" : byWall ? "both" : "neither";
        note(assumptionCheck("entries.wall-clock", "getWorkspacesWorkspaceIdUserUserIdTimeEntries", {
            result: reading === "wall-clock" ? "pass" : reading === "both" ? "inconclusive" : "drift",
            expected: "bounds read as wall-clock time in the caller's zone (Z ignored)",
            observed: `bounds read as ${reading}`,
        }));
        return undefined;
    }
}
