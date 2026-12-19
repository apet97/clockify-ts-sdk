// The drift probe suite. A pinned, repeatable sequence of SDK calls, each
// compared with the behaviour model (expect.mjs) and with the corrected
// response schema through the existing live-differential validator.
//
// Safe on a schedule: reads, plus create-and-delete of the run's own marked
// tag. The only other write is deleting marked tags left by an earlier run
// that crashed more than an hour ago. No probe touches existing data.

import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import YAML from "yaml";

import { createClockifyClient } from "../../wrapper/dist/esm/create-client.js";
import { diffOperation, responseSchemaFor } from "../lib/live-differential.mjs";
import { compareReply, indexModel } from "./expect.mjs";
import { DriftRefusal, guardRequestUrl } from "./targets.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const CONTRACT = JSON.parse(fs.readFileSync(path.join(root, "spec/evidence/live-differential-contract.json"), "utf8"));

export const MARKER_PREFIX = "clockify-drift-probe-";
const MARKER = /^clockify-drift-probe-(\d{13})-[0-9a-f]{8}$/;
const STALE_AFTER_MS = 60 * 60 * 1000;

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

/**
 * Run the suite.
 * @param {object} options
 * @param {typeof fetch} options.fetch  live fetch or the twin's fetch
 * @param {string} options.apiKey
 * @param {string} options.workspaceId  already checked against the pin list
 * @param {object} options.target       the pinned target (environment, routing, host)
 * @param {object} options.model        the behaviour model bundle (possibly with a planted expectation)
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
    maxRequests = 60,
    deadlineMs = 180_000,
    visibilityAttempts = 4,
    excluded = {},
    now = () => Date.now(),
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
    const ops = indexModel(model);
    const started = now();
    const steps = [];
    let requests = 0;
    let last = 0;
    let stop;
    let cleaning = false;

    const guarded = async (input, init) => {
        const url = input instanceof Request ? input.url : String(input);
        guardRequestUrl(url, { workspaceId, host: target.host });
        requests += 1;
        if (!cleaning && requests > maxRequests) throw new DriftRefusal("request_budget", `request budget of ${maxRequests} spent`);
        if (!cleaning && now() - started > deadlineMs) throw new DriftRefusal("deadline", `run deadline of ${deadlineMs} ms passed`);
        const wait = last + minIntervalMs - now();
        if (wait > 0) await sleep(wait);
        last = now();
        return transport(input, init);
    };
    const client = createClockifyClient({
        apiKey,
        fetch: guarded,
        routing: target.routing,
        retryPolicy: { maxRetries: 2, initialDelayMs: retryDelayMs, maxDelayMs: Math.max(retryDelayMs, 10_000) },
        userAgent: "clockify-drift-probe",
    });
    const baseContext = { role, tokenType: "apiKey", environment: target.environment, region: target.region };

    async function call(operationId, args, { state, query, body } = {}) {
        const op = ops.get(operationId);
        if (!op) throw new Error(`drift: ${operationId} is not in the model`);
        const [resource, method] = op.action.split(".");
        let reply;
        if (stop) reply = { failure: stop };
        else {
            try {
                const { data, rawResponse } = await client[resource][method](args, { timeoutInSeconds: 30 }).withRawResponse();
                reply = { status: rawResponse.status, body: data };
            } catch (error) {
                const refusal = refusalIn(error);
                if (refusal) {
                    if (refusal.code === "workspace_not_pinned" || refusal.code === "host_not_pinned") throw refusal;
                    stop = refusal.message;
                    reply = { failure: stop };
                } else if (error?.name !== "ClockifyApiTimeoutError" && typeof error?.statusCode === "number") {
                    reply = { status: error.statusCode, body: error.body };
                } else {
                    reply = { failure: error?.name === "ClockifyApiTimeoutError" ? "timeout" : (error?.name ?? "error") };
                }
            }
        }
        const context = { ...baseContext, ...(state ? { state } : {}), request: { ...(query ? { query } : {}), ...(body ? { body } : {}) } };
        const checks = compareReply(op, context, reply).map((c) =>
            c.claim && Object.hasOwn(excluded, c.claim) && c.result !== "pass" ? { ...c, result: "excluded", reason: excluded[c.claim] } : c);
        if (reply.status >= 200 && reply.status < 300 && !checks.some((c) => c.result === "drift" || c.result === "inconclusive")) {
            const shape = shapeCheck(operationId, reply.body);
            if (shape) checks.push(shape);
        }
        steps.push({ operationId, action: op.action, status: reply.status ?? null, failure: reply.failure ?? null, checks });
        return reply;
    }

    const marker = `${MARKER_PREFIX}${now()}-${randomBytes(4).toString("hex")}`;
    let createdId;
    let deleted = false;
    let swept = 0;
    try {
        await call("getCurrentUser", {});
        await call("getWorkspaceInfo", { workspaceId });

        const created = await call("postWorkspacesWorkspaceIdTags", { workspaceId, name: marker }, { body: { name: marker } });
        if (created.status >= 200 && created.status < 300 && typeof created.body?.id === "string") createdId = created.body.id;

        if (createdId) {
            // Bounded read-after-write. The model gives no lag bound for tag creation,
            // so failing to see the tag within the bound is inconclusive, never drift.
            const strict = { name: marker, "strict-name-search": "true" };
            let visible = false;
            for (let attempt = 0; attempt < visibilityAttempts && !visible && !stop; attempt += 1) {
                if (attempt) await sleep(Math.min(retryDelayMs * 2 ** attempt, 8000));
                const list = await call("getWorkspacesWorkspaceIdTags", { workspaceId, name: marker, "strict-name-search": true }, { query: strict });
                visible = Array.isArray(list.body) && list.body.some((t) => t?.id === createdId);
                if (!visible && attempt + 1 < visibilityAttempts) steps.pop();
            }
            steps.at(-1).checks.push({
                operationId: "postWorkspacesWorkspaceIdTags",
                check: "visibility",
                result: visible ? "pass" : "inconclusive",
                expected: "created tag listed",
                observed: visible ? "listed" : `not listed after ${visibilityAttempts} bounded reads`,
                ...(visible ? {} : { reason: "the model gives no lag bound for tag creation" }),
            });
            // Contains-filter read over marked names, now including this run's tag.
            // Marked tags of crashed runs older than an hour are removed; nothing else is touched.
            const prefixQuery = { name: MARKER_PREFIX, "strict-name-search": "false" };
            const marked = await call("getWorkspacesWorkspaceIdTags", { workspaceId, name: MARKER_PREFIX, "strict-name-search": false }, { query: prefixQuery });
            if (Array.isArray(marked.body)) {
                for (const tag of marked.body.slice(0, 10)) {
                    const m = typeof tag?.name === "string" && MARKER.exec(tag.name);
                    if (m && tag.id !== createdId && now() - Number(m[1]) > STALE_AFTER_MS && typeof tag.id === "string") {
                        await client.tags.delete({ workspaceId, tagId: tag.id }).catch(() => undefined);
                        swept += 1;
                    }
                }
            }
            await call("getWorkspacesWorkspaceIdTagsTagId", { workspaceId, tagId: createdId }, { state: { archived: false } });
            await call("putWorkspacesWorkspaceIdTagsTagId", { workspaceId, tagId: createdId, name: marker, archived: true },
                { state: { archived: false }, body: { name: marker, archived: true } });
            const removed = await call("deleteWorkspacesWorkspaceIdTagsTagId", { workspaceId, tagId: createdId }, { state: { archived: true } });
            deleted = removed.status >= 200 && removed.status < 300;
        }

        await call("getWorkspacesWorkspaceIdClients", { workspaceId, "page-size": 5 });
        await call("getWorkspaceProjects", { workspaceId, "page-size": 5 });
    } finally {
        if (createdId && !deleted) {
            cleaning = true;
            await client.tags.delete({ workspaceId, tagId: createdId }).then(() => { deleted = true; }, () => undefined);
        }
    }
    return {
        steps,
        requests,
        marker: { prefix: MARKER_PREFIX, cleanedUp: !createdId || deleted, sweptLeftovers: swept },
        stopped: stop ?? null,
    };
}
