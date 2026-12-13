import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";
import { createReplay } from "@apet97/clockify115-testkit/cassettes";

import { failRun, runElevation } from "./elevation.mjs";

await runElevation("testkit", "roundtrip", async ({ clients, workspaceId, prefix, mark, last, recording, calls }) => {
    const name = prefix + "replay";
    async function roundTrip(ws) {
        const tag = await ws.tags.create({ name });
        try {
            const observed = await ws.tags.get({ tagId: tag.id });
            if (!tag.id || observed.id !== tag.id || observed.name !== name) throw new Error("tag_mismatch");
        } finally {
            if (tag.id) await ws.tags.delete({ tagId: tag.id });
        }
    }
    mark("testkit-roundtrip");
    await roundTrip(clients.owner.workspace(workspaceId));
    const recorded = recording("owner");
    if (recorded.rows.length !== 3 || JSON.stringify(recorded).includes(workspaceId)) throw new Error("recording_mismatch");
    const before = calls();
    const replay = createReplay(recorded);
    const offline = createClockifyClient({ apiKey: "offline", fetch: replay.fetch, retryPolicy: false });
    await roundTrip(offline.workspace("000000000000000000000001"));
    replay.assertDone();
    if (calls() !== before) throw new Error("unexpected_network");
    last().observed = "three-requests-replayed-offline";
    console.info("Three recorded calls replayed offline with redacted IDs and zero further live requests.");
}).catch(failRun);
