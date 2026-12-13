// Requires an explicit relay choice, a cached disposable PostgreSQL image and the pinned sandbox.
import { pathToFileURL } from "node:url";

import { createSync } from "@apet97/clockify115-sdk/sync";
import { createPostgresAdapter } from "@apet97/clockify115-sdk/sync-postgres";
import { withIsolatedPostgres } from "../lib/isolate-sync-postgres.mjs";
import { failRun, runElevation } from "./elevation.mjs";
import { openReceiver } from "./elevation-receiver.mjs";
import { probe } from "./elevation-webhook.mjs";

export function requireDelivery(result) {
    if (!result.verified || !result.matched || !result.applied || !result.persisted) throw new Error("unverified_callback");
    if (!result.serverSucceeded || !result.serverAccepted || !result.matchedLog || !result.matchedStatus) {
        throw new Error("missing_server_confirmation");
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    if (process.argv.length !== 3 || process.argv[2] !== "--quick-relay") throw new Error("explicit_relay_required");
    await withIsolatedPostgres(async (pool) => {
        const storage = createPostgresAdapter(pool);
        await runElevation("sync", "postgres-delivery", async (ctx) => {
            const { workspaceId, clients, prefix, mark, last } = ctx;
            const result = await probe(ctx, { storage, openReceiver: () => openReceiver(workspaceId) });
            console.info("Delivery", result);
            const ws = clients.owner.workspace(workspaceId);
            // The probe confirms restoration of the complete hook inventory before returning.
            // A new engine must reload the committed row, then repair the missed deletion.
            const reopened = createSync(ws, createPostgresAdapter(pool));
            const inserted = (await reopened.snapshot()).records.find((r) =>
                r.kind === "tags" && r.data.name === prefix + "dispatch");
            if (!inserted) throw new Error("missing_postgres_row");
            mark("postgres-reconcile-deletion");
            const repaired = await reopened.reconcile();
            const snapshot = await reopened.snapshot();
            if (!repaired.removed.some((item) => item.kind === "tags" && item.id === inserted.id) ||
                snapshot.records.some((item) => item.kind === "tags" && item.id === inserted.id)) {
                throw new Error("postgres_repair_failed");
            }
            console.info("PostgreSQL records after missed deletion", snapshot.records.length);
            last().observed = "postgres-reopened-repaired-missed-deletion-records-" + snapshot.records.length;
            requireDelivery(result);
        });
    }).catch(failRun);
}
