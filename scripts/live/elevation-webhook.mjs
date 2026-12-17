import { setTimeout as delay } from "node:timers/promises";

import { iterAll } from "@apet97/clockify115-sdk/iter";
import { looksLikeClockifyId } from "@apet97/clockify115-sdk/resolve";
import { createSync } from "@apet97/clockify115-sdk/sync";
import { validateWebhookUrl } from "@apet97/clockify115-sdk/webhooks";

import { checkedHookInventory } from "./elevation-hook-inventory.mjs";

const NO_RESPONSE_RETRY_MS = 2_000;
const PERSISTED_SETTLE_MS = 1_800;

const noReceiver = "https://example.invalid/clockify115-live-evidence-probe";
const event = "NEW_TAG";
const deliveryStates = new Set(["SUCCEEDED", "FAILED", "RETRYING"]);

function checkListeners(hooks, ownId) {
    for (const hook of hooks) {
        if (hook.id === ownId || hook.enabled === false) continue;
        if ([event, "TAG_DELETED"].includes(hook.webhookEvent)) throw new Error("other_tag_listener");
    }
}

function checkBaseline(hooks, baseline) {
    if (hooks.length !== baseline.size || hooks.some((hook) => !baseline.has(hook.id))) {
        throw new Error("webhook_inventory_changed");
    }
}

function registration(hooks, baseline, form, expectedId) {
    const candidates = hooks.filter((hook) => hook.id === expectedId || hook.name === form.name || hook.url === form.url);
    if (!candidates.length) return undefined;
    const [hook] = candidates;
    if (candidates.length !== 1 || baseline.has(hook.id) || (expectedId && hook.id !== expectedId) ||
        hook.name !== form.name || hook.url !== form.url || hook.webhookEvent !== form.webhookEvent ||
        hook.triggerSourceType !== form.triggerSourceType || (hook.triggerSource != null &&
            (!Array.isArray(hook.triggerSource) || hook.triggerSource.some((id) => id !== hook.workspaceId)))) {
        throw new Error("unconfirmed_webhook");
    }
    return hook;
}

async function restoreHooks(ctx, ws, baseline, form, expectedId) {
    const inventory = async () => checkedHookInventory(await ws.webhooks.list(), ctx.workspaceId);
    let target;
    for (let i = 0; i < 5 && !target; i++) {
        ctx.mark("check-registration-before-removal");
        target = registration(await inventory(), baseline, form, expectedId);
    }
    if (!target) throw new Error("webhook_not_visible");
    ctx.mark("delete-new-tag-registration");
    let failure;
    try {
        await ws.webhooks.delete({ webhookId: target.id });
    } catch (error) {
        failure = error;
    }
    for (let i = 0; i < 5; i++) {
        ctx.mark("confirm-webhook-removal");
        const hooks = await inventory();
        if (registration(hooks, baseline, form, target.id)) continue;
        checkListeners(hooks);
        checkBaseline(hooks, baseline);
        ctx.last().observed = "temporary-hook-removed";
        return;
    }
    throw failure ?? new Error("hook_cleanup_failed");
}

function createdId(value, workspaceId, name) {
    if (typeof value?.id !== "string" || value.id.length !== 24 || !looksLikeClockifyId(value.id) || value.name !== name ||
        value.workspaceId !== workspaceId) throw new Error("unexpected_created_record");
    return value.id;
}

async function removeTag(ctx, ws, baseline, name, expectedId) {
    let tagId = expectedId;
    if (!tagId) {
        ctx.mark("find-unconfirmed-dispatch-tag");
        const tags = iterAll((page) => ws.tags.list({ ...page, archived: false }), {}, {
            pageSize: 200, maxPages: 100, onTruncated() { throw new Error("tag_inventory_incomplete"); },
        });
        for await (const tag of tags) {
            if (tag.name !== name) continue;
            if (tagId) throw new Error("ambiguous_dispatch_tag");
            tagId = createdId(tag, ctx.workspaceId, name);
        }
    }
    if (!tagId || baseline.has(tagId)) throw new Error("unconfirmed_dispatch_tag");
    ctx.mark("confirm-dispatch-tag");
    const current = await ws.tags.get({ tagId });
    if (createdId(current, ctx.workspaceId, name) !== tagId || current.archived !== false) {
        throw new Error("unconfirmed_dispatch_tag");
    }
    ctx.mark("check-tag-deletion-listeners");
    const hooks = checkedHookInventory(await ws.webhooks.list(), ctx.workspaceId);
    if (hooks.some((hook) => hook.webhookEvent === "TAG_DELETED" && hook.enabled !== false)) {
        throw new Error("other_tag_listener");
    }
    ctx.mark("delete-dispatch-tag");
    await ws.tags.delete({ tagId });
}

function matching(rows, webhookId, workspaceId, tag) {
    if (!Array.isArray(rows)) throw new Error("invalid_webhook_history");
    return rows.find((row) => {
        if (row?.webhookId !== webhookId) return false;
        if (typeof row?.requestBody !== "string") return false;
        try {
            const body = JSON.parse(row.requestBody);
            return body?.id === tag.id && body.name === tag.name &&
                (body.workspaceId === undefined || body.workspaceId === workspaceId);
        } catch {
            return false;
        }
    });
}

function summary(rows, row) {
    if (!row) return "rows-" + rows.length + "-no-correlated-body";
    const status = deliveryStates.has(row.status) ? row.status : "unknown";
    const code = Number.isInteger(row.statusCode) && row.statusCode >= 0 && row.statusCode <= 599 ? row.statusCode : "unknown";
    const retry = Number.isSafeInteger(row.retryCount) && row.retryCount >= 0 ? row.retryCount : "unknown";
    return "new-tag-body-matched-status-" + status + "-http-" + code + "-retry-count-" + retry;
}

async function history(ws, webhookId, tag, { workspaceId, mark, last }, required, pause) {
    const page = { webhookId, page: 0, size: 10 };
    async function readAttempt(request) {
        try { return await request(); }
        catch (error) {
            if (last()?.status !== null) throw error;
            last().observed = "no-http-response";
            await pause(NO_RESPONSE_RETRY_MS);
            return await request();
        }
    }
    let result;
    for (const wait of [0, 2000, 5000, 9000]) {
        if (wait) await pause(wait);
        mark("new-tag-event-status");
        const statuses = await readAttempt(() => ws.webhooks.getWebhookEventStatusesWithLatestLog(page));
        const current = matching(statuses, webhookId, workspaceId, tag);
        last().observed = summary(statuses, current);
        mark("new-tag-delivery-log");
        const logs = await readAttempt(() => ws.webhooks.searchLogs({ ...page, sortByNewest: true }));
        const attempt = matching(logs, webhookId, workspaceId, tag);
        last().observed = summary(logs, attempt);
        result = {
            matchedStatus: !!current, matchedLog: !!attempt,
            serverSucceeded: current?.status === "SUCCEEDED",
            serverAccepted: Number.isInteger(attempt?.statusCode) && attempt.statusCode >= 200 &&
                attempt.statusCode < 300 && current?.statusCode === attempt.statusCode,
        };
        if (current && attempt && (!required || (result.serverSucceeded && result.serverAccepted))) break;
    }
    return result;
}

/**
 * Runs within runElevation("sync", "webhook", ...). The caller owns the disposable database. The temporary receiver
 * opens only after initialization and closes on every exit.
 */
export async function probe(ctx, { storage, openReceiver, pause = delay }) {
    const { clients, workspaceId, prefix, mark, last } = ctx;
    const ws = clients.owner.workspace(workspaceId);
    const engine = createSync(ws, storage);
    mark("pre-delivery-scan");
    const before = await engine.full();
    last().observed = "initial-records-" + before.total;
    const tagName = prefix + "dispatch";
    const name = prefix.slice(0, 29);
    const tags = (await engine.snapshot()).records.filter((item) => item.kind === "tags");
    if (!/^zz-sdk-test-\d{17}-$/.test(prefix) || tags.some((item) => item.data.name === tagName)) {
        throw new Error("unexpected_dispatch_tag");
    }
    const priorTags = new Set(tags.map((item) => item.id));
    mark("check-tag-listeners");
    const original = checkedHookInventory(await ws.webhooks.list(), workspaceId);
    checkListeners(original);
    const baseline = new Set(original.map((row) => row.id));
    last().observed = "no-other-active-tag-listener";
    const listener = await openReceiver();
    let form;
    let webhookId;
    let tagId;
    let tagAttempted = false;
    try {
        const url = listener === null ? noReceiver : listener.url;
        const safe = validateWebhookUrl(url);
        if (!safe.ok || safe.url.search || safe.url.hash) throw new Error("invalid_receiver_url");
        if (original.some((hook) => hook.name === name || hook.url === url)) throw new Error("existing_registration");
        mark(listener ? "register-new-tag" : "register-new-tag-no-receiver");
        form = { name, url, webhookEvent: event, triggerSourceType: "WORKSPACE_ID", triggerSource: [] };
        const hook = await ws.webhooks.create(form).catch((error) => {
            if (error?.statusCode >= 400 && error.statusCode < 500) form = undefined;
            throw error;
        });
        webhookId = createdId(hook, workspaceId, name);
        let ready = false;
        for (let i = 0; i < 5; i++) {
            mark("confirm-tag-listeners");
            const hooks = checkedHookInventory(await ws.webhooks.list(), workspaceId);
            checkListeners(hooks, webhookId);
            const visible = registration(hooks, baseline, form, webhookId);
            if (!visible) {
                last().observed = "webhook-not-visible";
                continue;
            }
            checkBaseline(hooks.filter((item) => item.id !== webhookId), baseline);
            if (visible.enabled === false || visible.deliveryEnabled === false || visible.planEnabled === false) {
                last().observed = "webhook-not-enabled";
                continue;
            }
            ready = true;
            break;
        }
        if (!ready) throw new Error("inactive_webhook");
        if (listener && (typeof hook.authToken !== "string" || !hook.authToken.trim())) throw new Error("missing_verifier");
        last().observed = "new-tag-registration-confirmed";
        mark("trigger-new-tag");
        tagAttempted = true;
        const tag = await ws.tags.create({ name: tagName }).catch((error) => {
            if (error?.statusCode >= 400 && error.statusCode < 500) tagAttempted = false;
            throw error;
        });
        tagId = createdId(tag, workspaceId, tagName);
        if (priorTags.has(tagId)) throw new Error("unexpected_dispatch_tag");

        let receipt;
        if (listener) {
            mark("authenticated-event-refresh");
            try { receipt = await listener.accept({ hook, tag, engine }); } catch { receipt = undefined; }
        }
        const snapshot = await engine.snapshot();
        const persisted = snapshot.revision > before.revision && snapshot.records.some(
            (item) => item.kind === "tags" && item.id === tagId && item.data.name === tagName,
        );
        const verified = receipt?.verified === true;
        const matched = receipt?.matched === true;
        const applied = receipt?.applied === true;
        last().observed = listener
            ? "new-tag-verified-" + verified + "-matched-" + matched + "-applied-" + applied + "-persisted-" + persisted
            : "new-tag-created-no-receiver";
        if (persisted) await pause(PERSISTED_SETTLE_MS);
        const server = await history(ws, webhookId, tag, ctx, !!listener, pause);
        if (listener && !(verified && matched && applied && persisted)) throw new Error("unverified_callback");
        if (!listener && !server.matchedStatus && !server.matchedLog) throw new Error("no_correlated_dispatch");
        return { verified, matched, applied, persisted, ...server };
    } finally {
        try {
            if (form) await restoreHooks(ctx, ws, baseline, form, webhookId);
        } finally {
            try {
                await listener?.close();
            } finally {
                if (tagAttempted) await removeTag(ctx, ws, priorTags, tagName, tagId);
            }
        }
    }
}
