import { setTimeout as wait } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { operations } from "@apet97/clockify115-sdk/operations";
import { looksLikeClockifyId } from "@apet97/clockify115-sdk/resolve";
import { webhookUpdate } from "@apet97/clockify115-sdk/updates";
import { validateWebhookUrl } from "@apet97/clockify115-sdk/webhooks";

import { failRun, roleNames, runElevation } from "./elevation.mjs";
import { checkedHookInventory } from "./elevation-hook-inventory.mjs";
import { openReceiver } from "./elevation-receiver.mjs";

const event = { webhookEvent: "NEW_TAG" };
const validId = (id) => typeof id === "string" && id.length === 24 && looksLikeClockifyId(id);

// An empty history page exceeded 80 seconds during the duration comparison.
// Profile D had no HTTP response at 180 seconds. Extend only this GET's
// deadline. A timeout never counts as a permission decision.
function historyOptions(method) {
    return method === "getWebhookEventStatusesWithLatestLog" ? { timeoutInSeconds: 285 } : undefined;
}

function hookFacts(ctx, subject) {
    const entity = { ...event, subject };
    if (!ctx.explicitManagers || subject !== "other") return entity;
    if (ctx.managerEntryVisibility !== "all") throw new Error("unconfirmed_manager_visibility");
    return { ...entity, managerEntryVisibility: "all" };
}

function measure(ctx, role, verify, counts) {
    const { clients, workspaceId, workspace, mark, last, calls } = ctx;
    const ws = clients[role].workspace(workspaceId);
    return async (method, entity, input, validate) => {
        const action = "webhooks." + method;
        const before = calls();
        const prediction = verify && ws.can(action, {
            role, settings: workspace.workspaceSettings, plan: workspace.featureSubscriptionType, entity,
        });
        mark("hook-attempt", { entity });
        let data;
        try {
            data = await ws.webhooks[method](input, historyOptions(method));
        } catch (error) {
            if (![400, 403, 404, 409, 422].includes(error?.statusCode)) throw error;
        }
        const row = last();
        if (calls() !== before + 1 || row.role !== role || row.operationId !== operations().get(action)?.operationId) {
            throw new Error("operation_mismatch");
        }
        const ok = row.status >= 200 && row.status < 300;
        if (ok) validate?.(data);
        row.case = "probe";
        const status = ok ? "supported" : row.status === 403 ? "restricted" : "unknown";
        counts[status]++;
        if (verify && prediction.status !== status) counts.mismatches++;
        return { ok, status: row.status, data };
    };
}

async function inventory(ctx, owner, afterDeletion = false) {
    ctx.mark("hook-inventory");
    const before = ctx.calls();
    try {
        return checkedHookInventory(await owner.webhooks.list(), ctx.workspaceId);
    } catch (error) {
        // A list immediately after DELETE returned 404/501 once. Absence
        // still requires a complete, successful listing on the same scope.
        const row = ctx.last();
        if (!afterDeletion || error?.statusCode !== 404 || ctx.calls() !== before + 1 ||
            row.role !== "owner" || row.operationId !== operations().get("webhooks.list").operationId ||
            row.status !== 404 || row.code !== 501) throw error;
        await wait(500);
        return checkedHookInventory(await owner.webhooks.list(), ctx.workspaceId);
    }
}

// Never touch an existing registration, including on an ambiguous POST or PUT.
// The controlled random callback and synthetic name identify only this attempt.
async function exercise(ctx, owner, role, probe, url, baseline, used) {
    const base = ctx.prefix.slice(0, 27) + "-" + roleNames.indexOf(role);
    const name = base + "a";
    const revised = base + "b";
    const form = { name, url, ...event, triggerSourceType: "WORKSPACE_ID", triggerSource: [] };
    let webhookId;
    let removed = false;
    function check(hook, expectedName) {
        if (!validId(hook?.id) || used.has(hook.id) || (webhookId && hook.id !== webhookId) ||
            hook.workspaceId !== ctx.workspaceId || hook.url !== url || hook.name !== expectedName ||
            hook.webhookEvent !== event.webhookEvent || hook.triggerSourceType !== form.triggerSourceType ||
            (hook.triggerSource != null && (!Array.isArray(hook.triggerSource) ||
                hook.triggerSource.some((id) => id !== ctx.workspaceId)))) throw new Error("unconfirmed_webhook");
    }
    async function visible(expectedName, absent = false) {
        for (let i = 0; i < 5; i++) {
            const hooks = await inventory(ctx, owner, absent && i === 0);
            const additions = hooks.filter((h) => !baseline.has(h.id));
            if (hooks.length !== baseline.size + additions.length || additions.length > 1) {
                throw new Error("webhook_inventory_changed");
            }
            const hook = additions[0];
            if (!hook) {
                if (absent) return;
                continue;
            }
            check(hook, hook.name === revised ? revised : name);
            if (!absent && (!expectedName || hook.name === expectedName)) return hook;
        }
        throw new Error(absent ? "webhook_cleanup_unverified" : "webhook_not_visible");
    }
    function history(rows) {
        if (!Array.isArray(rows) || rows.length) throw new Error("unexpected_webhook_activity");
    }
    try {
        const created = await probe("create", event, form, (h) => check(h, name));
        let target = created.data;
        if (!created.ok) {
            if (created.status !== 403 || role === "owner") {
                removed = true; // No successful fixture. Still require the original inventory.
                return;
            }
            ctx.mark("hook-setup");
            target = await owner.webhooks.create(form);
            check(target, name);
        }
        webhookId = target.id;
        const current = await visible(name);
        const entity = hookFacts(ctx, created.ok ? "self" : "other");
        await probe("get", entity, { webhookId }, (h) => check(h, name));
        const update = webhookUpdate.body({ ...form, triggerSource: current.triggerSource ?? [] }, { name: revised });
        const edited = await probe("update", entity, { webhookId, ...update }, (h) => check(h, revised));
        await visible(edited.ok ? revised : name);
        const page = { webhookId, page: 0, size: 10 };
        await probe("searchLogs", entity, { ...page, sortByNewest: true }, history);
        await probe("getWebhookEventStatusesWithLatestLog", entity, page, history);
        removed = (await probe("delete", entity, { webhookId })).ok;
    } finally {
        if (!removed) {
            // Read back before owner cleanup. Recover a lost create response by a
            // single exact match, never by replaying the creation request.
            const hook = await visible();
            ctx.mark("hook-cleanup");
            await owner.webhooks.delete({ webhookId: hook.id });
        }
        await visible(undefined, true);
        if (webhookId) used.add(webhookId);
        ctx.last().observed = "hook-inventory-restored";
    }
}

function receiverUrl(ctx, listener, original) {
    const url = listener?.url;
    if (typeof url !== "string" || !/^https:\/\/[a-z0-9-]+\.trycloudflare\.com\/[a-f0-9]{64}$/.test(url) ||
        !validateWebhookUrl(url).ok || original.some((h) => h.url === url || h.name?.startsWith(ctx.prefix.slice(0, 27)))) {
        throw new Error("invalid_receiver_url");
    }
    return url;
}

// No event is triggered. A relay is required, even for a registration-only test.
export async function probeHookAccess(ctx, receive, verify = false) {
    const owner = ctx.clients.owner.workspace(ctx.workspaceId);
    const original = await inventory(ctx, owner);
    if (original.some((h) => h.enabled !== false && ["NEW_TAG", "TAG_DELETED"].includes(h.webhookEvent))) {
        throw new Error("other_tag_listener");
    }
    const baseline = new Set(original.map((h) => h.id));
    const used = new Set(baseline);
    const counts = { supported: 0, restricted: 0, unknown: 0, mismatches: 0 };
    const listener = await receive(ctx.workspaceId);
    try {
        const url = receiverUrl(ctx, listener, original);
        for (const role of roleNames) {
            if (ctx.explicitManagers && !role.endsWith("_manager")) continue;
            await exercise(ctx, owner, role, measure(ctx, role, verify, counts), url, baseline, used);
        }
    } finally {
        await listener?.close();
    }
    if (counts.mismatches) throw new Error("hook_predictions_changed");
    return counts;
}

const workspaceBase = "https://api.clockify.me/api/v1/workspaces/";
const rotation = "webhooks.updateToken";

// Each change to the disposable registration consumes exactly one dispatch.
// In particular, PATCH has no body (including {}), query or retry.
export function createHookRotationProbe(receive, verify = false) {
    let pending, base;
    function beforeRequest({ role, op, url, dataSent }) {
        const expected = pending;
        pending = undefined;
        if (!expected && role === "owner" && op.method === "GET" && dataSent === undefined) {
            if (!base && op.name === "workspaces.get" && url.href.startsWith(workspaceBase) &&
                validId(url.href.slice(workspaceBase.length))) return;
            if (base && op.name === "webhooks.list" && url.href === base + "/webhooks") return;
            if (base && op.name === "users.list" && url.href === base + "/users?page-size=200&include-roles=true") return;
        }
        if (!expected || role !== expected.role || op.name !== expected.action || op.method !== expected.method ||
            url.href !== expected.url || !isDeepStrictEqual(dataSent, expected.body)) throw new Error("unverified_hook_request");
    }
    async function dispatch(ctx, method, webhookId, form, role = "owner") {
        if (!base || pending || !roleNames.includes(role) || (role !== "owner" && method !== "updateToken") ||
            (method !== "create" && !validId(webhookId))) throw new Error("invalid_hook_target");
        const id = "/" + webhookId;
        const page = { webhookId, page: 0, size: 10 };
        const [verb, path, body, input] = {
            create: ["POST", "", form, form],
            get: ["GET", id],
            updateToken: ["PATCH", id + "/token"],
            delete: ["DELETE", id],
            searchLogs: ["POST", id + "/logs?page=0&size=10", { sortByNewest: true }, { ...page, sortByNewest: true }],
            getWebhookEventStatusesWithLatestLog: ["GET", id + "/statuses?page=0&size=10", undefined, page],
        }[method];
        pending = { role, action: "webhooks." + method, method: verb, url: base + "/webhooks" + path, body: structuredClone(body) };
        try {
            const options = historyOptions(method);
            const result = await ctx.clients[role].workspace(ctx.workspaceId).webhooks[method](input ?? { webhookId }, options);
            if (pending) throw new Error("missing_hook_wire_check");
            return result;
        } finally {
            pending = undefined;
        }
    }
    async function execute(ctx) {
        if (base || !validId(ctx.workspaceId) || ctx.workspace.id !== ctx.workspaceId ||
            !/^zz-sdk-test-\d{17}-$/.test(ctx.prefix)) throw new Error("invalid_rotation_scope");
        base = workspaceBase + ctx.workspaceId;
        try {
            return await rotateDisposable(ctx, receive, dispatch, verify);
        } catch {
            // Never propagate external error text, response data, callback addresses or nested causes.
            throw new Error("disposable_hook_unconfirmed");
        }
    }
    return { beforeRequest, execute };
}

async function rotateDisposable(ctx, receive, dispatch, verify) {
    const { clients, workspaceId, workspace, prefix, calls, mark, last } = ctx;
    const owner = clients.owner.workspace(workspaceId);
    const original = await inventory(ctx, owner);
    if (original.length) throw new Error("empty_hook_inventory_required");
    mark("hook-owner");
    const users = await owner.users.list({ "include-roles": true, "page-size": 200 });
    const owners = users.filter((user) => user.roles?.some((r) => r.role === "WORKSPACE_OWN"));
    if (last().lastPage === false || owners.length !== 1 || !validId(owners[0].id)) throw new Error("unknown_workspace_owner");
    const used = new Set([workspaceId, ...users.map((u) => u.id)]);
    const probes = [];
    const counts = { supported: 0, restricted: 0, unknown: 0, mismatches: 0 };
    const listener = await receive(workspaceId);
    try {
        const url = receiverUrl(ctx, listener, original);
        for (const role of roleNames) {
            if (ctx.explicitManagers && !role.endsWith("_manager")) continue;
            const name = prefix.slice(0, 27) + "-" + roleNames.indexOf(role) + "r";
            const form = { name, url, ...event, triggerSourceType: "WORKSPACE_ID", triggerSource: [] };
            let webhookId;
            function check(hook) {
                if (!validId(hook?.id) || used.has(hook.id) || (webhookId && webhookId !== hook.id) ||
                    hook.workspaceId !== workspaceId || hook.userId !== owners[0].id || hook.name !== name || hook.url !== url ||
                    hook.webhookEvent !== event.webhookEvent || hook.triggerSourceType !== form.triggerSourceType ||
                    (hook.triggerSource != null && !isDeepStrictEqual(hook.triggerSource, []) &&
                        !isDeepStrictEqual(hook.triggerSource, [workspaceId])) ||
                    hook.enabled !== true || hook.deliveryEnabled !== true || hook.planEnabled !== true) {
                    throw new Error("unconfirmed_disposable_hook");
                }
            }
            async function visible(absent = false) {
                for (let i = 0; i < 5; i++) {
                    const hooks = await inventory(ctx, owner, absent && i === 0);
                    if (hooks.length > 1) throw new Error("webhook_inventory_changed");
                    if (hooks.length) check(hooks[0]);
                    if (hooks.length === (absent ? 0 : 1)) return hooks[0];
                }
                throw new Error("unconfirmed_hook_inventory");
            }
            async function inactive() {
                mark("hook-activity");
                for (const method of ["searchLogs", "getWebhookEventStatusesWithLatestLog"]) {
                    const before = calls();
                    let page;
                    try {
                        page = await dispatch(ctx, method, webhookId);
                    } catch (error) {
                        // At most one repeat of this read-only GET after a lost response.
                        // Never repeat a PATCH or retry an HTTP error.
                        if (method !== "getWebhookEventStatusesWithLatestLog" || calls() !== before + 1 ||
                            last().status !== null || last().operationId !== operations().get("webhooks." + method).operationId) {
                            throw error;
                        }
                        last().observed = "no-http-response";
                        page = await dispatch(ctx, method, webhookId);
                    }
                    if (!Array.isArray(page) || page.length || last().lastPage === false) throw new Error("unexpected_webhook_activity");
                }
            }
            async function read(requireValue = true) {
                mark("hook-confirm");
                const hook = await dispatch(ctx, "get", webhookId);
                check(hook);
                if (requireValue && (typeof hook.authToken !== "string" || !hook.authToken.trim())) {
                    throw new Error("unconfirmed_signing_value");
                }
                return hook;
            }
            await visible(true);
            try {
                mark("hook-setup");
                const created = await dispatch(ctx, "create", undefined, form);
                check(created);
                webhookId = created.id;
                await visible();
                await inactive();
                const initial = await read();
                if (initial.authToken !== created.authToken) throw new Error("hook_changed_before_request");
                // The roster can change while reading statuses and logs. Require this hook alone.
                await visible();
                const entity = hookFacts(ctx, role === "owner" ? "self" : "other");
                const predicted = verify && clients[role].workspace(workspaceId).can(rotation, {
                    role, settings: workspace.workspaceSettings, plan: workspace.featureSubscriptionType, entity,
                });
                mark("hook-attempt", { entity });
                const before = calls();
                let result, refusal;
                try {
                    result = await dispatch(ctx, "updateToken", webhookId, undefined, role);
                } catch (error) {
                    if (![400, 403, 404, 409, 422].includes(error?.statusCode)) throw error;
                    refusal = error.statusCode;
                }
                const row = last();
                if (calls() !== before + 1 || row.operationId !== operations().get(rotation).operationId ||
                    row.role !== role || row.status !== (refusal ?? 200)) throw new Error("operation_mismatch");
                if (!refusal) check(result);
                const after = await read();
                if (refusal ? after.authToken !== initial.authToken :
                    after.authToken === initial.authToken || after.authToken !== result.authToken) {
                    throw new Error("rotation_unconfirmed");
                }
                await inactive();
                row.observed = refusal ? "unchanged" : "changed-and-confirmed";
                const status = !refusal ? "supported" : refusal === 403 ? "restricted" : "unknown";
                counts[status]++;
                if (verify && predicted.status !== status) counts.mismatches++;
                probes.push(row);
            } finally {
                // A lost POST can only be recovered by one matching list row and an independent GET.
                const candidate = await visible();
                webhookId = candidate.id;
                await read(false);
                mark("hook-cleanup");
                await dispatch(ctx, "delete", webhookId);
                await visible(true);
                last().observed = "hook-inventory-restored";
                used.add(webhookId);
            }
        }
    } finally {
        await listener?.close();
    }
    if (counts.mismatches) throw new Error("hook_predictions_changed");
    for (const row of probes) row.case = "probe";
    return counts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const flags = process.argv.slice(2);
    if (!flags.includes("--quick-relay") || flags.some((flag) => !["--quick-relay", "--verify", "--rotate"].includes(flag))) {
        failRun(new Error("explicit_quick_relay_required"));
    } else if (flags.includes("--rotate")) {
        const verify = flags.includes("--verify");
        const { execute, beforeRequest } = createHookRotationProbe(openReceiver, verify);
        await runElevation(verify ? "capabilities-validation" : "capabilities", "hook-rotate", async (ctx) => {
            console.info("Disposable webhook observations", await execute(ctx));
        }, { beforeRequest }).catch(() => failRun(new Error("disposable_hook_unconfirmed")));
    } else {
        const verify = flags.includes("--verify");
        await runElevation(verify ? "capabilities-validation" : "capabilities", "hook-access", async (ctx) => {
            console.info("Webhook observations", await probeHookAccess(ctx, openReceiver, verify));
        }).catch(failRun);
    }
}
