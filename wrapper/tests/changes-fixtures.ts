import { DatabaseSync } from "node:sqlite";

import { onTestFinished } from "vitest";

import { seedWorkspace, type SeedWorkspaceOptions } from "../../testkit/index.mjs";
import { createSQLiteChangeStore, type RecordChange } from "../changes.js";
import { createClockifyClient } from "../create-client.js";
import { CLOCKIFY_SIGNATURE_HEADER, CLOCKIFY_WEBHOOK_EVENT_HEADER } from "../webhooks.js";

export const token = "test-delivery";

export function message(event: string, data: unknown, secret = token) {
    return {
        headers: { [CLOCKIFY_SIGNATURE_HEADER]: secret, [CLOCKIFY_WEBHOOK_EVENT_HEADER]: event },
        payload: JSON.stringify(data),
    };
}

export async function setup(options: SeedWorkspaceOptions = {}, transport?: typeof fetch) {
    const mock = seedWorkspace(options);
    const db = new DatabaseSync(":memory:");
    onTestFinished(async () => {
        db.close();
        await mock.close();
    });
    const client = createClockifyClient({
        apiKey: "mock", baseUrl: await mock.listen(), retryPolicy: false, ...(transport && { fetch: transport }),
    });
    const ws = client.workspace(mock.workspaceId);
    return { db, mock, client, ws, storage: createSQLiteChangeStore(db, "fixture") };
}

export async function collect(changes: AsyncIterable<RecordChange>) {
    const events: RecordChange[] = [];
    for await (const event of changes) events.push(event);
    return events;
}

export function barrier() {
    let release!: () => void;
    const open = new Promise<void>((resolve) => { release = resolve; });
    return { open, release };
}
