import { looksLikeClockifyId } from "@apet97/clockify115-sdk/resolve";

/** A partial, malformed or cross-workspace listing cannot prove a hook was added or removed. */
export function checkedHookInventory(collection, workspaceId) {
    const hooks = collection?.webhooks;
    if (!Array.isArray(hooks) || hooks.length !== collection.workspaceWebhookCount ||
        hooks.some((hook) => typeof hook?.id !== "string" || hook.id.length !== 24 || !looksLikeClockifyId(hook.id) ||
            hook.workspaceId !== workspaceId || typeof hook.webhookEvent !== "string" || !hook.webhookEvent.trim()) ||
        new Set(hooks.map((hook) => hook.id)).size !== hooks.length) throw new Error("webhook_inventory_incomplete");
    return hooks;
}
