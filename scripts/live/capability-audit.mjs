// Audit is the only Enterprise-only operation in this catalog. A 401 ends
// the transport, so check it last, in a separate terminal run for each actor.
// Reuse the identities verified during this same held-out sweep.
import { isDeepStrictEqual } from "node:util";

import { canPerform } from "@apet97/clockify115-sdk/capabilities";

import { auditProfile } from "./capability-holdout.mjs";
import { differences, identifyAll } from "./capability-sweep.mjs";
import { validateSweep } from "./capability-validation.mjs";
import { validateElevationCassette } from "./elevation-evidence.mjs";
import { checkedHookInventory } from "./elevation-hook-inventory.mjs";
import { confirmSettings, roleNames, runElevation } from "./elevation.mjs";

const api = "https://api.clockify.me/api/v1/workspaces/";
const service = "https://auditlog-api.api.clockify.me/v1/workspaces/";

function filter(userId) {
    return {
        actions: ["CREATE_TAG"], authors: { contains: "CONTAINS", authorIds: [userId] },
        start: "2026-11-08T00:00:00Z", end: "2026-11-14T23:59:59.999Z", "page-size": 5,
    };
}

function requireDenial(answer) {
    if (answer?.status !== "restricted" || answer.requiredPlan !== "ENTERPRISE" ||
        answer.evidence !== "documented" || answer.reason !== "plan_feature_unavailable") {
        throw new Error("incorrect_audit_prediction");
    }
}

// The live helpers import the built SDK. Fail before opening the first
// transport if it still treats the audit service as a role observation.
export function preflightAudit(lookup = canPerform) {
    for (const role of roleNames) {
        requireDenial(lookup("auditLogReport.search", {
            role, region: "global", tokenType: "apiKey", plan: "TRIAL", entity: { subject: "self" },
        }));
    }
}

function checkActor(ctx, role, current, actors) {
    const expected = actors?.get(role) ?? ctx.project(ctx.workspace.workspaceSettings);
    if (ctx.last().status !== 200 || current?.id !== ctx.workspaceId || current.featureSubscriptionType !== "TRIAL" ||
        !current.workspaceSettings || differences(ctx.project(current.workspaceSettings), expected).length) {
        throw new Error("unconfirmed_audit_credential");
    }
}

export async function validateAudit(label, { workspace, ids, actors }, run = runElevation, roles = roleNames) {
    if (!Array.isArray(roles) || roles.some((role) => !roleNames.includes(role)) ||
        new Set(roles).size !== roles.length) throw new Error("invalid_audit_roles");
    for (const role of roles) {
        const userId = ids[role];
        if (!/^[a-f0-9]{24}$/.test(userId) || userId === workspace.id) throw new Error("invalid_audit_subject");
        let confirmed = false, sent;
        // Validate the serialized request before capture. The audit host
        // could reject even a malformed filter before interpreting it.
        const queue = [
            ["owner", "workspaces.get", "GET", api + workspace.id],
            [role, "workspaces.get", "GET", api + workspace.id],
            [role, "auditLogReport.search", "POST", service + workspace.id + "/audit-log", filter(userId)],
        ];
        const beforeRequest = ({ role: actor, op, url, dataSent }) => {
            const next = queue.shift();
            if (!next || actor !== next[0] || op.name !== next[1] || op.method !== next[2] || url.href !== next[3] ||
                !isDeepStrictEqual(dataSent, next[4])) throw new Error("unexpected_audit_wire");
            if (op.name === "auditLogReport.search") sent = dataSent;
        };
        try {
            await run("capabilities-validation", "audit-" + label + "-" + role.replace("_", "-"), async (ctx) => {
                const { clients, mark, last, workspaceId, project } = ctx;
                confirmSettings({ workspace, project }, ctx.workspace);
                const ws = clients[role].workspace(workspaceId);
                // A 401 from a key that has not just worked on this exact
                // workspace would not validate a plan prediction.
                mark("audit-credential-control");
                const current = await ws.workspaces.get();
                checkActor(ctx, role, current, actors);
                const entity = { subject: "self" };
                requireDenial(ws.can("auditLogReport.search", {
                    role, plan: current.featureSubscriptionType, settings: ctx.workspace.workspaceSettings, entity,
                }));
                const before = ctx.calls();
                mark("audit-attempt", { entity });
                try {
                    await ws.auditLogReport.search(filter(userId));
                } catch (error) {
                    // The recorded wire response is authoritative, including
                    // unexpected 2xx responses the SDK could not decode.
                    const status = sent && ctx.calls() === before + 1 && last().status;
                    if (!status || status === 429 || status === 402 || status >= 500) throw error;
                    if (status === 401 && error?.statusCode !== 401) throw error;
                } finally {
                    if (sent && ctx.calls() > before) {
                        last().request.body = { ...sent, authors: {
                            ...sent.authors, authorIds: sent.authors.authorIds.map((id) => project(id)),
                        } };
                        last().response = null;
                    }
                }
                const row = last();
                if (ctx.calls() !== before + 1 || row.operationId !== "searchAuditLogs" || row.role !== role ||
                    row.status !== 401 || queue.length || !sent) throw new Error("audit_prediction_mismatch");
                row.observed = "plan-feature-unavailable";
                row.case = "probe";
                confirmed = true;
            }, { beforeRequest, expanded: true });
        } catch (error) {
            if (!confirmed || error.message !== "live_run_stopped") throw error;
        }
        if (!confirmed) throw new Error("missing_audit_check");
    }
}

function checkReceipt(role, run, lookup) {
    validateElevationCassette(run);
    const [owner, control, audit] = run.rows;
    const author = audit?.request.body?.authors?.authorIds?.[0];
    if (run.rows.length !== 3 || control.case !== "audit-credential-control" || control.role !== role ||
        control.response?.id !== owner.response?.id || audit.role !== role || audit.response !== null ||
        audit.operationId !== "searchAuditLogs" || !isDeepStrictEqual(audit.entity, { subject: "self" }) ||
        !/^0{20}\d{4}$/.test(author) || author === owner.response.id ||
        !isDeepStrictEqual(audit.request.body, filter(author)) ||
        run.rows.some((row) => !isDeepStrictEqual(row.request.query, {}))) throw new Error("invalid_audit_receipt");
    const result = validateSweep(run, true, lookup);
    if (result.restricted !== 1 || result.mismatches.length) throw new Error("invalid_audit_receipt");
}

// Never infer live subject IDs from anonymized receipts. Recheck the primary
// and the workspace, then establish identities on new, fully specified entries.
export async function resumeAudit(label, keys, training, { files, record, lookup = canPerform } = { record: runElevation }) {
    preflightAudit(lookup);
    const { settings, actors, receipts } = auditProfile(label, keys, training, files);
    for (const [role, run] of receipts) checkReceipt(role, run, lookup);
    const pending = roleNames.filter((role) => !receipts.has(role));
    if (!pending.length) return;
    let verified;
    function beforeRequest({ dataSent }) {
        if (dataSent?.notifyUsers === true || dataSent?.sendEmail === true) throw new Error("notification_forbidden");
    }
    await record("capabilities-validation", "sweep-" + label + "-audit-identities", async (ctx) => {
        const { workspace, workspaceId, clients, project, mark, last } = ctx;
        if (workspace.id !== workspaceId || workspace.featureSubscriptionType !== "TRIAL" ||
            differences(project(workspace.workspaceSettings), settings).length) throw new Error("unexpected_holdout_settings");
        const owner = clients.owner.workspace(workspaceId);
        last().observed = "ui-kiosk-off";
        for (const role of roleNames) {
            if (role === "owner") continue;
            mark("manager-settings-read");
            checkActor(ctx, role, await clients[role].workspace(workspaceId).workspaces.get(), actors);
        }
        mark("holdout-hook-inventory");
        if (checkedHookInventory(await owner.webhooks.list(), workspaceId).length) throw new Error("nonempty_hook_inventory");
        last().response = null;
        const { ids } = await identifyAll(ctx, owner);
        mark("holdout-settings-check");
        confirmSettings(ctx, await owner.workspaces.get());
        last().observed = "settings-unchanged";
        verified = { workspace, ids, actors };
    }, { beforeRequest });
    await validateAudit(label, verified, record, pending);
}
