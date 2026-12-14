// Delivery is entirely local. Hook URLs are data. No URL is ever fetched.
export function webhookQueue({ clock, state, workspaceId, userId, nextId, onWebhook, webhookRetryMs = [34000] }) {
    if (onWebhook !== undefined && typeof onWebhook !== "function") throw new TypeError("Expected an onWebhook handler.");
    if (!Array.isArray(webhookRetryMs) || !webhookRetryMs.every((ms) => Number.isSafeInteger(ms) && ms > 0)) {
        throw new TypeError("Specify webhookRetryMs as positive integer delays.");
    }
    const retries = [...webhookRetryMs];
    const events = [];
    function newTag(tag) {
        for (const target of state.webhooks) {
            if (target.webhookEvent !== "NEW_TAG" || !target.enabled || !target.deliveryEnabled || !target.planEnabled) continue;
            const event = { id: nextId(), webhookId: target.id, requestBody: JSON.stringify(tag), attempts: [], status: "PENDING" };
            events.push(event);
            clock.schedule(0, () => deliver(event));
        }
    }
    async function deliver(event) {
        const hook = state.webhooks.find((row) => row.id === event.webhookId);
        if (!hook?.enabled || !hook.deliveryEnabled || !hook.planEnabled) {
            event.status = "CANCELLED";
            return;
        }
        const id = nextId();
        const headers = {
            "Content-Type": "application/json", "Clockify-Signature": hook.authToken,
            "Clockify-Webhook-Event-Type": "NEW_TAG", "Idempotency-Key": id,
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
        if (statusCode >= 200 && statusCode < 300) event.status = "SUCCEEDED";
        else if (event.attempts.length <= retries.length) {
            event.status = "RETRYING";
            clock.schedule(retries[event.attempts.length - 1], () => deliver(event));
        } else event.status = "FAILED";
    }

    function history(id, logs, filter) {
        return events.filter((event) => event.webhookId === id && event.attempts.length &&
            event.status !== "CANCELLED" && (!filter || filter === "ALL" || event.status === filter)).map((event) => {
            const last = event.attempts.at(-1);
            const row = { webhookId: id, requestBody: event.requestBody, respondedAt: new Date(last.at).toISOString(),
                statusCode: last.statusCode };
            if (logs) return { ...row, id: last.id };
            return { ...row, id: event.id, status: event.status,
                retryCount: event.attempts.length - (event.status === "RETRYING" ? 0 : 1) };
        }).reverse();
    }

    function handle(verb, { webhookId }, body, query, page) {
        const hooks = state.webhooks;
        if (verb === "list") return { workspaceWebhookCount: hooks.length, webhooks: hooks };
        const index = hooks.findIndex((hook) => hook.id === webhookId);
        if (verb !== "create" && index < 0) return;
        const original = hooks[index];
        if (verb === "get") return original;
        if (verb === "delete") {
            hooks.splice(index, 1);
            return null;
        }
        if (verb === "create" || verb === "update") {
            if (body.webhookEvent !== "NEW_TAG" || body.triggerSourceType !== "WORKSPACE_ID" ||
                !Array.isArray(body.triggerSource) || body.triggerSource.length || typeof body.name !== "string" ||
                !body.name.trim() || typeof body.url !== "string" || !URL.canParse(body.url) ||
                new URL(body.url).protocol !== "https:") return;
            const hook = {
                ...original, id: original?.id ?? nextId(), userId, workspaceId, name: body.name,
                authToken: original?.authToken ?? "testkit-" + nextId(), url: body.url,
                webhookEvent: "NEW_TAG", triggerSource: [], triggerSourceType: "WORKSPACE_ID",
                enabled: true, deliveryEnabled: true, planEnabled: true,
            };
            if (original) hooks[index] = hook;
            else hooks.push(hook);
            return hook;
        }
        if (verb === "updateToken") {
            original.authToken = "testkit-" + nextId();
            return original;
        }
        if (verb === "searchLogs") return page(history(webhookId, true, body.status), true);
        if (verb === "getWebhookEventStatusesWithLatestLog") return page(history(webhookId, false, query.statuses), true);
    }
    return { newTag, events, handle };
}
