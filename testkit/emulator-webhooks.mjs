const retention = 7 * 86400000;
const keysOnly = (value, keys) => Object.keys(value).every((key) => keys.includes(key));
const integer = (value, low, high) => typeof value === "string" && /^\d+$/.test(value) &&
    Number(value) >= low && Number(value) <= high;

// Accept the documented UTC wire format, including the millisecond
// precision used by Date#toISOString. Reject dates normalized by Date.parse.
function instant(value) {
    if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value)) return false;
    const time = Date.parse(value);
    return Number.isFinite(time) && new Date(time).toISOString() === value.replace(/(\d\d:\d\d:\d\d)Z$/, "$1.000Z");
}

// WebhookLogSearchRequestV1 and the latest-status route have different
// filters. In particular, RETRYING is an event status, not a log filter.
export function modeledWebhookInput(verb, { query = {}, body }) {
    const logs = verb === "searchLogs";
    if (logs || verb === "getWebhookEventStatusesWithLatestLog") {
        if (!keysOnly(query, logs ? ["page", "size"] : ["page", "size", "statuses"]) ||
            (query.page !== undefined && !integer(query.page, 0, 2147483647)) ||
            (query.size !== undefined && !integer(query.size, 1, 200))) return false;
        if (!logs) return body === undefined && (query.statuses === undefined ||
            ["SUCCEEDED", "RETRYING", "FAILED"].includes(query.statuses));
        return body !== undefined && keysOnly(body, ["from", "to", "status", "sortByNewest"]) &&
            (body.status === undefined || ["ALL", "SUCCEEDED", "FAILED"].includes(body.status)) &&
            (body.sortByNewest == null || typeof body.sortByNewest === "boolean") &&
            (body.from === undefined || instant(body.from)) && (body.to === undefined || instant(body.to)) &&
            (body.from === undefined || body.to === undefined || Date.parse(body.from) < Date.parse(body.to));
    }
    if (Object.keys(query).length) return false;
    if (verb !== "create" && verb !== "update") return body === undefined;
    // The recorder strips the URL and empty trigger list. These projections
    // can establish a permission, but committing a write requires both.
    return body !== undefined && keysOnly(body, ["name", "url", "triggerSourceType", "triggerSource", "webhookEvent"]) &&
        typeof body.name === "string" && body.name.trim().length >= 2 && body.name.length <= 30 &&
        body.webhookEvent === "NEW_TAG" && body.triggerSourceType === "WORKSPACE_ID" &&
        (body.triggerSource === undefined || (Array.isArray(body.triggerSource) && !body.triggerSource.length)) &&
        (body.url === undefined || (typeof body.url === "string" && URL.canParse(body.url) && new URL(body.url).protocol === "https:"));
}

// Subscription and delivery switches are server-managed. The measured
// rename changed no switch and only covered a fully enabled webhook.
export function enabledWebhook(hook) {
    return hook?.enabled === true && hook.deliveryEnabled === true && hook.planEnabled === true;
}

// Delivery is entirely local. Hook URLs are data. No URL is ever fetched.
export function webhookQueue({ clock, state, workspaceId, userId, nextId, onWebhook, webhookRetryMs = [34000] }) {
    if (onWebhook !== undefined && typeof onWebhook !== "function") throw new TypeError("Expected an onWebhook handler.");
    if (!Array.isArray(webhookRetryMs) || ![...webhookRetryMs].every((ms) => Number.isSafeInteger(ms) && ms > 0)) {
        throw new TypeError("Specify webhookRetryMs as positive integer delays.");
    }
    const retries = [...webhookRetryMs];
    const events = [];
    // Seeded records may be redacted projections. They can establish a
    // permission without supplying a usable signature for local delivery.
    const subscribed = hook => hook?.workspaceId === workspaceId && hook.webhookEvent === "NEW_TAG" &&
        hook.triggerSourceType === "WORKSPACE_ID" && Array.isArray(hook.triggerSource) && !hook.triggerSource.length &&
        enabledWebhook(hook) &&
        typeof hook.authToken === "string" && hook.authToken.trim() && hook.authToken !== "redacted";
    function newTag(tag) {
        for (const target of state.webhooks) {
            if (!subscribed(target)) continue;
            const event = { id: nextId(), webhookId: target.id, requestBody: JSON.stringify(tag), attempts: [], status: "PENDING" };
            events.push(event);
            clock.schedule(0, () => deliver(event));
        }
    }
    async function deliver(event) {
        const hook = state.webhooks.find((row) => row.id === event.webhookId);
        if (event.status === "CANCELLED" || !subscribed(hook)) {
            event.status = "CANCELLED";
            return;
        }
        const id = nextId();
        const headers = {
            "Content-Type": "application/json", "Clockify-Signature": hook.authToken,
            "Clockify-Webhook-Event-Type": "NEW_TAG", "Idempotency-Key": id,
            "Action-Url": "https://app.clockify.me/tags",
        };
        let statusCode = 0;
        try {
            if (onWebhook) {
                const request = new Request("https://clockify-emulator.invalid/delivery", {
                    method: "POST", body: event.requestBody, headers,
                });
                const response = await onWebhook(request);
                if (response instanceof Response) statusCode = response.status;
            }
        } catch { /* Disconnected local receiver. Do not retain callback errors. */ }
        event.attempts.push({ id, at: clock.now(), statusCode });
        if (event.status === "CANCELLED") return; // Deleted inside the local receiver.
        if (statusCode >= 200 && statusCode < 300) event.status = "SUCCEEDED";
        else if (event.attempts.length <= retries.length) {
            event.status = "RETRYING";
            clock.schedule(retries[event.attempts.length - 1], () => deliver(event));
        } else event.status = "FAILED";
    }

    function history(id, logs, body, query, page) {
        const status = logs ? body.status : query.statuses;
        const from = body.from ? Date.parse(body.from) : -Infinity;
        const to = body.to ? Date.parse(body.to) : Infinity;
        const cutoff = clock.now() - retention;
        const items = [];
        for (const event of events) {
            if (event.webhookId !== id || event.status === "CANCELLED") continue;
            const last = event.attempts.at(-1);
            if (!last || last.at <= cutoff || last.at <= from || last.at >= to) continue;
            // The delivery captures do not establish whether a retrying
            // event's last attempt belongs in a FAILED-only log search.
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
            if (!body.triggerSource || !body.url || (original && !enabledWebhook(original))) return;
            return () => {
                const hook = {
                    ...original, id: original?.id ?? nextId(), userId: original?.userId ?? callerId, workspaceId, name: body.name,
                    authToken: original?.authToken ?? "testkit-" + nextId(), url: body.url,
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
    return { newTag, events, handle };
}
