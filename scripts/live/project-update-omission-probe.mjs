#!/usr/bin/env node
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { cleanupLivePrefixes } from "./cleanup.mjs";
import {
    acquireLiveLock,
    createBoundedLiveClient,
    createLivePrefix,
    LIVE_CLEANUP_BUDGET_MS,
    LIVE_CLEANUP_RANGE_END,
    LIVE_CLEANUP_RANGE_START,
    releaseLiveLock,
    validateLiveEnvironment,
} from "./orchestrator.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

export class ProbeConfigurationError extends Error {
    constructor(code) {
        super(code);
        this.name = "ProbeConfigurationError";
        this.code = code;
    }
}

export const PROBED_FIELDS = Object.freeze(["color", "note", "isPublic", "billable"]);
export const GET_FIELD_KEYS = Object.freeze({
    color: "color",
    note: "note",
    isPublic: "public",
    billable: "billable",
});

export const HYDRATED_VALUES = Object.freeze({
    color: "#00FF00",
    note: "clockify115-live-probe-note",
    isPublic: true,
    billable: true,
});

export function validateProbeEnvironment(env, options = {}) {
    const { apiKey, workspaceId } = validateLiveEnvironment(env, options);
    const ack = typeof env?.CLOCKIFY_LIVE_SANDBOX_ACK === "string" ? env.CLOCKIFY_LIVE_SANDBOX_ACK.trim() : "";
    if (ack !== "1") {
        throw new ProbeConfigurationError("live_sandbox_ack_missing");
    }
    return { apiKey, workspaceId };
}

export function buildProbePlan({ prefix }) {
    if (typeof prefix !== "string" || !prefix.startsWith("clockify115-live-")) {
        throw new ProbeConfigurationError("live_prefix_invalid");
    }
    return {
        namePrefix: prefix,
        probedFields: [...PROBED_FIELDS],
        steps: [
            { action: "create", entity: "project", setsFields: ["name", ...PROBED_FIELDS] },
            { action: "hydrate-confirm", entity: "project", checksFields: [...PROBED_FIELDS] },
            {
                action: "minimal-update",
                entity: "project",
                setsFields: ["name"],
                omitsFields: [...PROBED_FIELDS],
            },
            { action: "re-fetch", entity: "project" },
            { action: "compare-omitted-fields", fields: [...PROBED_FIELDS] },
            { action: "cleanup", entity: "project", method: "archive-then-delete" },
        ],
    };
}

export function assertCleanupPlannable(client) {
    const ok =
        client != null &&
        typeof client.projects?.create === "function" &&
        typeof client.projects?.get === "function" &&
        typeof client.projects?.update === "function" &&
        typeof client.projects?.delete === "function";
    if (!ok) {
        throw new ProbeConfigurationError("live_cleanup_not_plannable");
    }
}

function fieldsEqual(a, b) {
    return JSON.stringify(a) === JSON.stringify(b);
}

export function buildReceipt({ hydrated, afterMinimalUpdate, cleanupOk }) {
    const preserved = {};
    for (const field of PROBED_FIELDS) {
        const getField = GET_FIELD_KEYS[field];
        preserved[field] = fieldsEqual(hydrated?.[getField], afterMinimalUpdate?.[getField]);
    }
    return {
        probe: "project-update-omission",
        preserved,
        cleanup: cleanupOk ? "passed" : "failed",
    };
}

export async function runProbe({ client, workspaceId, prefix }) {
    assertCleanupPlannable(client);
    const plan = buildProbePlan({ prefix });
    const projectName = `${plan.namePrefix}project-update-omission`;

    let projectId;
    let cleanupOk = false;
    try {
        const created = await client.projects.create({
            workspaceId,
            name: projectName,
            ...HYDRATED_VALUES,
        });
        projectId = created.id;

        const hydrated = await client.projects.get({ workspaceId, projectId });
        await client.projects.update({ workspaceId, projectId, name: projectName });
        const afterMinimalUpdate = await client.projects.get({ workspaceId, projectId });

        await client.projects.update({ workspaceId, projectId, name: projectName, archived: true });
        await client.projects.delete({ workspaceId, projectId });
        cleanupOk = true;

        return buildReceipt({ hydrated, afterMinimalUpdate, cleanupOk });
    } catch (cause) {
        if (projectId !== undefined && !cleanupOk) {
            try {
                await client.projects.update({ workspaceId, projectId, name: projectName, archived: true });
                await client.projects.delete({ workspaceId, projectId });
                cleanupOk = true;
            } catch {
            }
        }
        throw new ProbeConfigurationError(
            cleanupOk ? "live_probe_failed_cleanup_ok" : "live_probe_failed_cleanup_failed",
        );
    }
}

function printDryPlan(prefix) {
    console.log(JSON.stringify(buildProbePlan({ prefix }), null, 2));
}

async function main() {
    const args = process.argv.slice(2);
    const prefix = createLivePrefix();

    if (args.includes("--dry-plan")) {
        printDryPlan(prefix);
        return;
    }

    let credentials;
    try {
        credentials = validateProbeEnvironment(process.env);
    } catch (err) {
        console.error(
            `project-update-omission-probe: refusing to run -- ${err.code ?? err.message ?? err}`,
        );
        console.error(
            "Set CLOCKIFY_API_KEY, CLOCKIFY_WORKSPACE_ID, CLOCKIFY_LIVE_WORKSPACE_CONFIRM " +
                "(= CLOCKIFY_WORKSPACE_ID), and CLOCKIFY_LIVE_SANDBOX_ACK=1, against the pinned " +
                "sacrificial sandbox in spec/evidence/live-sandbox-fingerprint.json.",
        );
        process.exitCode = 1;
        return;
    }

    let lock;
    try {
        lock = acquireLiveLock();
    } catch (error) {
        console.error(
            JSON.stringify({
                probe: "project-update-omission",
                ok: false,
                error: typeof error?.code === "string" ? error.code : "live_lock_failed",
            }),
        );
        process.exitCode = 1;
        return;
    }
    let client;
    let userId;
    let receipt;
    let failureCode;
    let cleanupReceipt = { ok: false, actions: [], leftovers: null };
    let lockReleased = false;
    try {
        const { createClockifyClient } = await import(
            pathToFileURL(path.join(root, "wrapper", "dist", "esm", "create-client.js")).href
        );
        client = createBoundedLiveClient(createClockifyClient, credentials.apiKey);
        const user = await client.users.getCurrentUser();
        if (typeof user?.id !== "string" || user.id.length === 0) {
            throw new ProbeConfigurationError("live_user_invalid");
        }
        userId = user.id;
        receipt = await runProbe({ client, workspaceId: credentials.workspaceId, prefix });
    } catch (error) {
        failureCode =
            error instanceof ProbeConfigurationError ? error.code : "live_probe_failed";
    } finally {
        if (client !== undefined && userId !== undefined) {
            try {
                cleanupReceipt = await cleanupLivePrefixes({
                    client,
                    workspaceId: credentials.workspaceId,
                    userId,
                    prefixes: [prefix],
                    rangeStart: LIVE_CLEANUP_RANGE_START,
                    rangeEnd: LIVE_CLEANUP_RANGE_END,
                    deadlineMs: Date.now() + LIVE_CLEANUP_BUDGET_MS,
                });
            } catch {
                cleanupReceipt = { ok: false, actions: [], leftovers: null };
            }
        }
        lockReleased = releaseLiveLock(lock);
    }

    const ok =
        receipt !== undefined &&
        cleanupReceipt.ok === true &&
        cleanupReceipt.leftovers === 0 &&
        lockReleased;
    console.log(
        JSON.stringify(
            {
                probe: "project-update-omission",
                ok,
                ...(receipt === undefined ? {} : { preserved: receipt.preserved }),
                ...(failureCode === undefined ? {} : { error: failureCode }),
                cleanup: {
                    status: cleanupReceipt.ok === true ? "passed" : "failed",
                    leftovers: cleanupReceipt.leftovers,
                },
                lock: { released: lockReleased },
            },
            null,
            2,
        ),
    );
    if (!ok) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    await main();
}
