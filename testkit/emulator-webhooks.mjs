import { isTime } from "./emulator-assignments.mjs";
import { REDELIVERY } from "./emulator-behavior.generated.mjs";
import { outside, unaccepted as unacceptedKey } from "./emulator-values.mjs";
import { assertNever } from "./entry-shapes.mjs";

const retentionMs = 7 * 86_400_000;
const minNameLength = 2;
const maxNameLength = 30;
const maxRetries = 100;
const maxEvents = 10_000;
const maxActiveDeliveries = 100;
const maxLogPage = 2_147_483_647;
const maxPageSize = 5_000;
// The twin's own limits for the reply of a receiver, which can go on without an end.
const maxReplyMs = 1_000;
const maxReplyLength = 1_000_000;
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
const bodiless = "This request is recorded only without a body.";
/** Gives the reason for no answer, like `outside`, in a check that answers false. */
const no = (reason, parameter, closest) => outside(reason, parameter, closest) ?? false;
/** The shared reason for a key outside `keys`, as the false that this module answers. */
const unaccepted = (where, value, keys) => unacceptedKey(where, value, keys) ?? false;
/** The types of webhooks whose list is recorded whole (live-webhooks.json rows 32 and 33). */
export const listedHookTypes = ["USER_CREATED", "SYSTEM"];
const isAccepted = statusCode => statusCode >= 200 && statusCode < 300;
const byAnswer = (a, b) => Date.parse(a.respondedAt) - Date.parse(b.respondedAt);

export function releaseDelivery(response) {
    if (response instanceof Response && !response.body?.locked) void response.body?.cancel().catch(() => {});
}

/** The text of a receiver's reply. Undefined for a reply without a text, for one that was read before and for one that does not end in time. */
async function replyText(response) {
    if (!response.body || response.bodyUsed || response.body.locked) return undefined;
    const reader = response.body.getReader(), decoder = new TextDecoder(), late = Promise.withResolvers(), timer = setTimeout(late.resolve, maxReplyMs);
    try {
        for (let text = ""; text.length <= maxReplyLength;) {
            const part = await Promise.race([reader.read(), late.promise]);
            if (!part) return undefined;
            if (part.done) return text + decoder.decode() || undefined;
            text += decoder.decode(part.value, { stream: true });
        }
    } catch {
        return undefined;
    } finally {
        clearTimeout(timer);
        void reader.cancel().catch(() => {});
    }
}

/** Whether the twin can list this type. The recorded list of add-on webhooks is cut: it counts 64 and shows none (live-webhooks.json row 34). */
const listedType = ({ type }) => type === undefined || listedHookTypes.includes(type) ||
    no("The list of webhooks is recorded whole only for the types " + listedHookTypes.join(" and ") + ", or without a type.", "query.type");

export function modeledWebhookInput(verb, { query = {}, body }) {
    const logs = verb === "searchLogs";
    if (logs || verb === "getWebhookEventStatusesWithLatestLog") {
        const keys = logs ? ["page", "size"] : ["page", "size", "statuses"];
        if (!keysOnly(query, keys)) return unaccepted("query", query, keys);
        if (query.page !== undefined && !integer(query.page, 0, maxLogPage)) {
            return no("The page is recorded only as a whole number from 0.", "query.page");
        }
        if (query.size !== undefined && !integer(query.size, 1, maxPageSize)) {
            return no("The size is recorded only as a whole number from 1 to " + maxPageSize + ".", "query.size");
        }
        if (!logs) {
            if (body !== undefined) return no(bodiless, "body");
            return query.statuses === undefined || ["SUCCEEDED", "RETRYING", "FAILED"].includes(query.statuses) ||
                no("The statuses filter is recorded only as SUCCEEDED, RETRYING or FAILED.", "query.statuses");
        }
        if (body === undefined) return no("The log search is recorded only with a body.", "body");
        const fields = ["from", "to", "status", "sortByNewest"];
        if (!keysOnly(body, fields)) return unaccepted("body", body, fields);
        if (body.status != null && !["ALL", "SUCCEEDED", "FAILED"].includes(body.status)) {
            return no("The status is recorded only as ALL, SUCCEEDED or FAILED.", "body.status");
        }
        if (body.sortByNewest != null && typeof body.sortByNewest !== "boolean") {
            return no("The sortByNewest flag is recorded only as absent, true or false.", "body.sortByNewest");
        }
        for (const key of ["from", "to"]) {
            if (body[key] != null && !isTime(body[key])) {
                return no("The " + key + " time is recorded only with seconds and with Z or an offset.", "body." + key);
            }
        }
        return true;
    }
    const filters = verb === "list" ? ["type"] : [];
    if (!keysOnly(query, filters)) return unaccepted("query", query, filters);
    if (!listedType(query)) return false;
    if (verb !== "create" && verb !== "update") return body === undefined || no(bodiless, "body");
    if (body === undefined) return no("A webhook write is recorded only with a body.", "body");
    const fields = ["name", "url", "triggerSourceType", "triggerSource", "webhookEvent"];
    if (!keysOnly(body, fields)) return unaccepted("body", body, fields);
    // An update without a name, or with null, takes the name away (omissions-webhook-owner.json rows 6 and 7, live-empty-texts.json row 167).
    const unnamed = verb === "update" && body.name == null;
    if (!unnamed && (typeof body.name !== "string" || body.name.trim().length < minNameLength || body.name.length > maxNameLength)) {
        return no("The name is recorded only as text of " + minNameLength + " to " + maxNameLength + " characters.", "body.name");
    }
    if (body.triggerSource !== undefined && !(Array.isArray(body.triggerSource) && body.triggerSource.every(id => typeof id === "string"))) {
        return no("The triggerSource is recorded only as absent or as a list of IDs.", "body.triggerSource");
    }
    return body.url === undefined || (typeof body.url === "string" && URL.canParse(body.url) && /^https?:$/.test(new URL(body.url).protocol)) ||
        no("The url is recorded only as absent or as an http or https URL.", "body.url");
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
        hook.triggerSourceType === "WORKSPACE_ID" && Array.isArray(hook.triggerSource) &&
        (!hook.triggerSource.length || hook.triggerSource.includes(workspaceId)) && enabledWebhook(hook) &&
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
    async function committed(route, response, body, before) {
        for (const { hook, payload } of addon.notifications(addon.subscriptions, route, response, body, before)) {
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
        if (event.status === "CANCELLED") return;
        if (!send) {
            event.status = "CANCELLED";
            if (target.kind === "addon") addon.cancelled(target);
            return;
        }
        if (active >= maxActiveDeliveries) {
            event.status = "FAILED";
            return;
        }
        const id = nextId();
        // Without an answer the log has the status 0 and the text null (webhook-redelivery.json rows 2 and 3, live-webhooks.json rows 41 and 54).
        let statusCode = 0, responseBody = null;
        active++;
        try {
            const response = await send(id);
            if (response instanceof Response && response.status) {
                statusCode = response.status;
                responseBody = await replyText(response);
            }
        } catch {
            statusCode = 0;
            responseBody = null;
        } finally {
            active--;
        }
        event.attempts.push({ id, at: clock.now(), statusCode, responseBody });
        if (event.status === "CANCELLED") return;
        if (isAccepted(statusCode)) event.status = "SUCCEEDED";
        else if (event.attempts.length <= retries.length) {
            event.status = "RETRYING";
            schedule(event, target, retries[event.attempts.length - 1]);
        } else if (measured && clock.now() + retries.at(-1) - event.attempts[0].at <= REDELIVERY_WINDOW_MS) {
            event.status = "RETRYING";
            schedule(event, target, retries.at(-1));
        } else event.status = "FAILED";
    }

    /** The deliveries of one webhook that have an attempt. */
    const attempted = id => events.filter(event => event.webhookId === id && event.status !== "CANCELLED" && event.attempts.length);
    /** What a log row and a status row say about an attempt. */
    const answer = (event, { id, at, statusCode, responseBody }) => ({
        id, webhookId: event.webhookId, statusCode, requestBody: event.requestBody, respondedAt: new Date(at).toISOString(),
        // Each recorded receiver answered with the text {} or not at all. For an answer without a text the twin leaves the field out.
        ...(responseBody !== undefined && { responseBody }),
    });

    /** One row for each attempt (webhook-redelivery.json row 3), the newest first unless sortByNewest is false. */
    function logs(id, search) {
        // Each field is recorded as null for a webhook without a delivery only (live-null-fields.json rows 430 to 433).
        const unset = Object.keys(search).find(key => search[key] === null);
        if (unset && attempted(id).length) return outside("A search of the log with null is recorded only for a webhook without a delivery.", "body." + unset);
        const { from, to, status = "ALL", sortByNewest = true } = search;
        const after = Math.max(clock.now() - retentionMs, from ? Date.parse(from) : -Infinity);
        const before = to ? Date.parse(to) : Infinity;
        const rows = [];
        for (const event of attempted(id)) {
            const accepted = event.attempts.map(({ statusCode }) => isAccepted(statusCode));
            if (status !== "ALL" && new Set(accepted).size > 1) {
                return outside("No recording shows what a search for " + status + " logs lists of a delivery that was refused and later accepted.", "body.status");
            }
            if (status !== "ALL" && accepted[0] !== (status === "SUCCEEDED")) continue;
            for (const attempt of event.attempts) {
                if (attempt.at > after && attempt.at < before) rows.push({ ...answer(event, attempt), webhookEventStatusId: event.id });
            }
        }
        rows.sort(byAnswer);
        return sortByNewest ? rows.reverse() : rows;
    }

    /** One row for each delivery with its latest attempt (webhook-redelivery.json row 2), the oldest answer first. */
    const statuses = (id, status) => attempted(id)
        .filter(event => event.attempts.at(-1).at > clock.now() - retentionMs && (status === undefined || event.status === status))
        .map(event => {
            const { id: webhookLogId, ...latest } = answer(event, event.attempts.at(-1));
            return { ...latest, id: event.id, webhookLogId, status: event.status, retryCount: event.attempts.length - 1 };
        })
        .sort(byAnswer);

    function handle(verb, { webhookId }, body, query, page, callerId = userId) {
        const hooks = state.webhooks;
        if (verb === "list") {
            if (!listedType(query)) return undefined;
            // Without a type the list and its count hold only what users created (live-webhooks.json rows 4, 32 and 33).
            const listed = query.type === "SYSTEM" ? [] : hooks.filter(hook => hook.addonId === undefined).reverse();
            return { workspaceWebhookCount: listed.length, webhooks: listed };
        }
        const index = hooks.findIndex((hook) => hook.id === webhookId);
        if (verb !== "create" && index < 0) return outside("The twin holds no webhook that this request names.", "path.webhookId");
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
            if (original && !enabledWebhook(original)) {
                return outside("An update is recorded only for a webhook with enabled, deliveryEnabled and planEnabled true.", "seed.webhooks");
            }
            return () => {
                const hook = {
                    ...original, id: original?.id ?? nextId(), userId: original?.userId ?? callerId, workspaceId, name: body.name ?? null,
                    authToken: original?.authToken ?? "testkit-" + nextId(), url: body.url ?? original?.url ?? null,
                    webhookEvent: body.webhookEvent, triggerSourceType: body.triggerSourceType,
                    // Recorded: an empty source of the type WORKSPACE_ID is stored as this workspace.
                    triggerSource: body.triggerSource?.length || body.triggerSourceType !== "WORKSPACE_ID" ? body.triggerSource ?? [] : [workspaceId],
                    ...(!original && { enabled: true, disabledReasons: [], deliveryEnabled: true, planEnabled: true }),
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
            const rows = verb === "searchLogs" ? logs(webhookId, body) : statuses(webhookId, query.statuses);
            return Array.isArray(rows) ? page(rows) : rows;
        }
        return outside("The twin holds no response for this operation.");
    }
    return { newTag, committed, events, handle };
}
