import { REDELIVERY } from "./emulator-behavior.generated.mjs";
import { assertNever } from "./entry-shapes.mjs";

const retentionMs = 7 * 86_400_000;
const minNameLength = 2;
const maxNameLength = 30;
const maxRetries = 100;
const maxEvents = 10_000;
const maxActiveDeliveries = 100;
const maxLogPage = 2_147_483_647;
const maxPageSize = 200;
// Measured on developer.clockify.me (spec/evidence/recordings/webhook-redelivery.json):
// a refused delivery (500, 429, 404 or no answer within about 8 s) was sent again
// 18 to 61 s, then 660 s, then 1,860 s later. Clockify's sweep runs about once a
// minute, so the first gap varies; the twin uses its upper end.
export const MEASURED_RETRY_MS = Object.freeze([60_000, 660_000, 1_860_000]);
// Owner-stated (2026-12-19), not measured (claim delivery.redelivery-window): redelivery stops 24 hours after the
// first attempt, and how often it happens inside that window is unknown. After the measured gaps the twin repeats
// the last measured gap; that spacing is the twin's choice, not a Clockify fact.
export const REDELIVERY_WINDOW_MS = REDELIVERY.windowMs;
const keysOnly = (value, keys) => Object.keys(value).every((key) => keys.includes(key));
const integer = (value, low, high) => typeof value === "string" && /^\d+$/.test(value) &&
    Number(value) >= low && Number(value) <= high;

export function releaseDelivery(response) {
    if (response instanceof Response && !response.body?.locked) void response.body?.cancel().catch(() => {});
}

function exactUtcInstant(value) {
    if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value)) return false;
    const time = Date.parse(value);
    return Number.isFinite(time) && new Date(time).toISOString() === value.replace(/(\d\d:\d\d:\d\d)Z$/, "$1.000Z");
}

export function modeledWebhookInput(verb, { query = {}, body }) {
    const logs = verb === "searchLogs";
    if (logs || verb === "getWebhookEventStatusesWithLatestLog") {
        if (!keysOnly(query, logs ? ["page", "size"] : ["page", "size", "statuses"]) ||
            (query.page !== undefined && !integer(query.page, 0, maxLogPage)) ||
            (query.size !== undefined && !integer(query.size, 1, maxPageSize))) return false;
        if (!logs) return body === undefined && (query.statuses === undefined ||
            ["SUCCEEDED", "RETRYING", "FAILED"].includes(query.statuses));
        return body !== undefined && keysOnly(body, ["from", "to", "status", "sortByNewest"]) &&
            (body.status === undefined || ["ALL", "SUCCEEDED", "FAILED"].includes(body.status)) &&
            (body.sortByNewest == null || typeof body.sortByNewest === "boolean") &&
            (body.from === undefined || exactUtcInstant(body.from)) && (body.to === undefined || exactUtcInstant(body.to)) &&
            (body.from === undefined || body.to === undefined || Date.parse(body.from) < Date.parse(body.to));
    }
    if (Object.keys(query).length) return false;
    if (verb !== "create" && verb !== "update") return body === undefined;
    return body !== undefined && keysOnly(body, ["name", "url", "triggerSourceType", "triggerSource", "webhookEvent"]) &&
        typeof body.name === "string" && body.name.trim().length >= minNameLength && body.name.length <= maxNameLength &&
        body.webhookEvent === "NEW_TAG" && body.triggerSourceType === "WORKSPACE_ID" &&
        (body.triggerSource === undefined || (Array.isArray(body.triggerSource) && !body.triggerSource.length)) &&
        (body.url === undefined || (typeof body.url === "string" && URL.canParse(body.url) && new URL(body.url).protocol === "https:"));
}

/** A recorded rename preserves all three server-managed switches. */
export function enabledWebhook(hook) {
    return hook?.enabled === true && hook.deliveryEnabled === true && hook.planEnabled === true;
}

/** Workspace hooks use a local receiver. Manifest hooks share its attempt log and retry clock. */
export function webhookQueue({ clock, state, workspaceId, userId, nextId, addon, onWebhook, webhookRetryMs }) {
    // Without an explicit schedule, follow the measured gaps, then repeat the last one until the window closes.
    const measured = webhookRetryMs === undefined;
    if (measured) webhookRetryMs = MEASURED_RETRY_MS;
    if (onWebhook !== undefined && typeof onWebhook !== "function") throw new TypeError("Expected an onWebhook handler.");
    if (!Array.isArray(webhookRetryMs) || webhookRetryMs.length > maxRetries ||
        ![...webhookRetryMs].every((ms) => Number.isSafeInteger(ms) && ms > 0)) {
        throw new TypeError(`Specify at most ${maxRetries} positive integer delays in webhookRetryMs.`);
    }
    const retries = [...webhookRetryMs];
    const events = [];
    let pending = 0;
    let active = 0;
    const subscribed = hook => hook?.workspaceId === workspaceId && hook.webhookEvent === "NEW_TAG" &&
        hook.triggerSourceType === "WORKSPACE_ID" && Array.isArray(hook.triggerSource) && !hook.triggerSource.length &&
        enabledWebhook(hook) &&
        typeof hook.authToken === "string" && hook.authToken.trim() && hook.authToken !== "redacted";
    function record(webhookId, eventType, requestBody) {
        const event = { id: nextId(), webhookId, eventType, requestBody, attempts: [], status: "PENDING" };
        if (events.length >= maxEvents) events.shift();
        events.push(event);
        return event;
    }
    function schedule(event, target, delay) {
        if (pending >= maxEvents) {
            event.status = "FAILED";
            return;
        }
        pending++;
        event.dueAt = clock.now() + delay;
        clock.schedule(delay, () => {
            pending--;
            delete event.dueAt;
            return deliver(event, target);
        });
    }
    function newTag(tag) {
        for (const target of state.webhooks) {
            if (!subscribed(target)) continue;
            const event = record(target.id, target.webhookEvent, JSON.stringify(tag));
            schedule(event, { kind: "workspace" }, 0);
        }
    }
    async function committed(route, response, body) {
        for (const { hook, payload } of addon.notifications(addon.subscriptions, route, response, body)) {
            const event = record(hook.id, hook.event, payload);
            await deliver(event, hook);
        }
    }
    function receiver(event, target) {
        switch (target.kind) {
            case "workspace": {
                const hook = state.webhooks.find(row => row.id === event.webhookId);
                if (!subscribed(hook)) return;
                return id => onWebhook?.(new Request("https://clockify-emulator.invalid/delivery", {
                    method: "POST", body: event.requestBody, headers: {
                        "Content-Type": "application/json", "Clockify-Signature": hook.authToken,
                        "Clockify-Webhook-Event-Type": event.eventType, "Idempotency-Key": id,
                        "Action-Url": "https://app.clockify.me/tags",
                    },
                }));
            }
            case "addon":
                if (!addon.subscriptions.includes(target)) return;
                return id => addon.send(target, event.requestBody, id);
            default: return assertNever(target.kind);
        }
    }
    async function deliver(event, target) {
        const send = receiver(event, target);
        if (event.status === "CANCELLED" || !send) {
            event.status = "CANCELLED";
            return;
        }
        if (active >= maxActiveDeliveries) {
            event.status = "FAILED";
            return;
        }
        const id = nextId();
        let statusCode;
        active++;
        try {
            const response = await send(id);
            statusCode = response instanceof Response ? response.status : 0;
            releaseDelivery(response);
        } catch {
            statusCode = 0;
        } finally {
            active--;
        }
        event.attempts.push({ id, at: clock.now(), statusCode });
        if (event.status === "CANCELLED") return;
        if (statusCode >= 200 && statusCode < 300) event.status = "SUCCEEDED";
        else if (event.attempts.length <= retries.length) {
            event.status = "RETRYING";
            schedule(event, target, retries[event.attempts.length - 1]);
        } else if (measured && clock.now() + retries.at(-1) - event.attempts[0].at <= REDELIVERY_WINDOW_MS) {
            event.status = "RETRYING";
            schedule(event, target, retries.at(-1));
        } else event.status = "FAILED";
    }

    function history(id, logs, body, query, page) {
        const status = logs ? body.status : query.statuses;
        const from = body.from ? Date.parse(body.from) : -Infinity;
        const to = body.to ? Date.parse(body.to) : Infinity;
        const cutoff = clock.now() - retentionMs;
        const items = [];
        for (const event of events) {
            if (event.webhookId !== id || event.status === "CANCELLED") continue;
            const last = event.attempts.at(-1);
            if (!last || last.at <= cutoff || last.at <= from || last.at >= to) continue;
            if (logs && status === "FAILED" && event.status === "RETRYING") return;
            if (status && status !== "ALL" && event.status !== status) continue;
            items.push({ event, last });
        }
        if (logs) items.sort((a, b) => a.last.at - b.last.at);
        if (!logs || body.sortByNewest) items.reverse();
        return page(items.map(({ event, last }) => {
            const row = { webhookId: id, requestBody: event.requestBody, respondedAt: new Date(last.at).toISOString(),
                statusCode: last.statusCode };
            if (logs) return { ...row, id: last.id };
            return { ...row, id: event.id, status: event.status,
                retryCount: event.attempts.length - (event.status === "RETRYING" ? 0 : 1) };
        }), true);
    }

    function handle(verb, { webhookId }, body, query, page, callerId = userId) {
        const hooks = state.webhooks;
        if (verb === "list") return { workspaceWebhookCount: hooks.length, webhooks: hooks };
        const index = hooks.findIndex((hook) => hook.id === webhookId);
        if (verb !== "create" && index < 0) return;
        const original = hooks[index];
        if (verb === "get") return original;
        if (verb === "delete") return () => {
            hooks.splice(index, 1);
            for (const event of events) {
                if (event.webhookId === webhookId && (event.status === "PENDING" || event.status === "RETRYING")) {
                    event.status = "CANCELLED";
                }
            }
            return null;
        };
        if (verb === "create" || verb === "update") {
            // A recorded request may withhold the receiver URL; the reply never shows it either.
            if (original && !enabledWebhook(original)) return;
            return () => {
                const hook = {
                    ...original, id: original?.id ?? nextId(), userId: original?.userId ?? callerId, workspaceId, name: body.name,
                    authToken: original?.authToken ?? "testkit-" + nextId(), url: body.url ?? original?.url ?? null,
                    webhookEvent: "NEW_TAG", triggerSource: [], triggerSourceType: "WORKSPACE_ID",
                    ...(!original && { enabled: true, deliveryEnabled: true, planEnabled: true }),
                };
                if (original) hooks[index] = hook;
                else hooks.push(hook);
                return hook;
            };
        }
        if (verb === "updateToken") return () => {
            original.authToken = "testkit-" + nextId();
            return original;
        };
        if (verb === "searchLogs" || verb === "getWebhookEventStatusesWithLatestLog") {
            return history(webhookId, verb === "searchLogs", body, query, page);
        }
    }
    return { newTag, committed, events, handle };
}
