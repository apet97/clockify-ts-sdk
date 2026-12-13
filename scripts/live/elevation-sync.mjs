import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";

import { createSync } from "@apet97/clockify115-sdk/sync";
import { createSQLiteAdapter } from "@apet97/clockify115-sdk/sync-sqlite";
import { createTestDelivery } from "@apet97/clockify115-sdk/webhooks";

import { failRun, runElevation } from "./elevation.mjs";

await runElevation("sync", "sqlite", async ({ clients, workspaceId, prefix, mark, last }) => {
    const ws = clients.owner.workspace(workspaceId);
    const db = new DatabaseSync(":memory:");
    const engine = createSync(ws, createSQLiteAdapter(db));
    const find = async (kind, id) => (await engine.snapshot()).records.find((row) => row.kind === kind && row.id === id)?.data;
    const token = randomUUID();
    const receiver = engine.webhooks({ expectedToken: token });
    async function notify(event, payload) {
        const { headers, body } = createTestDelivery({ event, payload, token });
        const receipt = await receiver.receive({ headers, payload: body });
        if (receipt.status !== 200) throw new Error("local_delivery_failed");
    }
    let tag;
    let entry;
    try {
        mark("initial-scan");
        const full = await engine.full();
        if (full.revision !== 1 || !(await find("workspace", workspaceId))) throw new Error("missing_workspace");
        console.info("Initial visible records", full.total);
        last().observed = "initial-records-" + full.total;
        mark("create-tag");
        tag = await ws.tags.create({ name: prefix + "original" });
        mark("incremental");
        await notify("NEW_TAG", tag);
        if ((await find("tags", tag.id))?.name !== tag.name) throw new Error("tag_missing");
        const { revision } = await engine.snapshot();
        mark("duplicate-delivery");
        await notify("NEW_TAG", tag);
        if ((await engine.snapshot()).revision !== revision) throw new Error("duplicate_changed_state");
        mark("live-update");
        const updated = await ws.tags.update({ tagId: tag.id, name: prefix + "changed", archived: false });
        mark("out-of-order");
        await notify("TAG_DELETED", tag);
        if ((await find("tags", tag.id))?.name !== updated.name || updated.name === tag.name) throw new Error("stale_delivery_won");
        last().observed = "late-delete-ignored-newer-value-preserved";
        mark("missed-entry");
        entry = await ws.timeEntries.create({
            description: prefix + "omitted", start: "2026-11-20T09:00:00Z", end: "2026-11-20T09:20:00Z",
        });
        if (!entry.id || await find("timeEntries", entry.id)) throw new Error("unexpected_cached_entry");
        mark("missed-delete");
        await ws.tags.delete({ tagId: tag.id });
        const removed = tag.id;
        tag = undefined;
        mark("reconcile");
        const fixed = await engine.reconcile();
        const local = await find("timeEntries", entry.id);
        const remote = await ws.timeEntries.get({ timeEntryId: entry.id });
        if (local?.description !== remote.description || local?.userId !== remote.userId ||
            local?.timeInterval?.duration !== remote.timeInterval?.duration || (await find("tags", removed)) ||
            !fixed.created.some((key) => key.id === entry.id) || !fixed.removed.some((key) => key.id === removed)) {
            throw new Error("drift_not_repaired");
        }
        last().observed = "missed-create-and-delete-repaired";
        console.info("Reconciled", fixed.created.length, "creates,", fixed.updated.length, "updates,", fixed.removed.length, "departures.");
        mark("delete-entry");
        await ws.timeEntries.delete({ timeEntryId: entry.id });
        const deleted = entry;
        entry = undefined;
        mark("incremental-delete");
        await notify("TIME_ENTRY_DELETED", deleted);
        if (await find("timeEntries", deleted.id)) throw new Error("deleted_entry_present");
        last().observed = "deleted-entry-absent";
        console.info("Final visible records", (await engine.snapshot()).records.length);
    } finally {
        mark("cleanup");
        db.close();
        if (entry?.id) await ws.timeEntries.delete({ timeEntryId: entry.id });
        if (tag?.id) await ws.tags.delete({ tagId: tag.id });
    }
}).catch(failRun);
