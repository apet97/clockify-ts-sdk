import { verifiedActors } from "./capability-domains.mjs";
import { checkedHookInventory } from "./elevation-hook-inventory.mjs";
import { roleNames } from "./elevation.mjs";

// This filter measures access with a synthetic ID only. No installed add-on,
// webhook registration or callback is needed to exercise the route.
const addonId = "0".repeat(24);
const action = "webhooks.listForAddon";

export async function probeAddonFilter(ctx) {
    verifiedActors(ctx);
    const { workspaceId, clients, last, calls } = ctx;
    const root = "https://api.clockify.me/api/v1/workspaces/" + workspaceId;
    const counts = { probes: 0, unconfirmed: 0 };
    let ownerConfirmed = false;
    async function read(role, inventory = false) {
        const name = inventory ? "webhooks.list" : action;
        const target = root + (inventory ? "/webhooks" : "/addons/" + addonId + "/webhooks");
        const start = calls();
        let sent = false;
        ctx.setGuard((wire) => {
            if (sent || wire.role !== role || wire.op.name !== name || wire.op.method !== "GET" ||
                wire.url.href !== target || wire.dataSent !== undefined) throw new Error("unexpected_addon_request");
            sent = true;
        });
        try {
            const { webhooks } = clients[role].workspace(workspaceId);
            if (inventory) ctx.mark("sweep-hook-inventory");
            const collection = inventory ? await webhooks.list() :
                await ctx.probe(role, action, { addonFilter: "zero-id" }, () => webhooks.listForAddon({ addonId }));
            if (!sent || calls() !== start + 1) throw new Error("unconfirmed_addon_request");
            const row = last();
            if (row.status >= 200 && row.status < 300) {
                if (checkedHookInventory(collection, workspaceId).length) throw new Error("nonempty_hook_inventory");
                if (!inventory && role === "owner") ownerConfirmed = true;
            } else if (inventory) {
                throw new Error("unconfirmed_hook_inventory");
            } else if (row.status !== 403 || !ownerConfirmed) {
                row.case = "core-unconfirmed";
                row.observed = "addon-filter-unconfirmed";
                counts.unconfirmed++;
            }
            if (!inventory) counts.probes++;
        } finally {
            // A webhook response can include signing material, even on reads.
            if (calls() > start) last().response = null;
            ctx.setGuard(undefined);
        }
    }
    await read("owner", true);
    for (const role of roleNames) await read(role);
    return counts;
}
