// Build the SDK and testkit first. Everything below runs in the current process.
import assert from "node:assert/strict";
import { createClockifyClient } from "@apet97/clockify115-sdk/create-client";
import { createWebhookReceiver } from "@apet97/clockify115-sdk/webhooks";
import { createClockifyEmulator, emulatorEvidence, emulatorSettings } from "@apet97/clockify115-testkit/emulator";

const observed = [];
let receiver;
const local = createClockifyEmulator({
    role: "owner",
    visibilityDelayMs: { tags: 250 },
    onWebhook: (request) => receiver.fetch(request),
});
const client = createClockifyClient({ apiKey: "offline", fetch: local.fetch, retryPolicy: false });
const workspace = client.workspace(local.workspaceId);
const hook = await workspace.webhooks.create({
    name: "Test receiver", webhookEvent: "NEW_TAG", triggerSourceType: "WORKSPACE_ID",
    triggerSource: [], url: "https://never-contact.invalid/delivery",
});
receiver = createWebhookReceiver({
    expectedToken: hook.authToken,
    handlers: { NEW_TAG(tag) { observed.push(tag.id); } },
});
const tag = await workspace.tags.create({ name: "Local investigation" });
await local.advance(0);
assert.deepEqual(observed, [tag.id]);
await assert.rejects(workspace.tags.get({ tagId: tag.id }), (error) => error.statusCode === 400);
await local.advance(250);
const visible = await workspace.tags.get({ tagId: tag.id });
assert.equal(visible.name, tag.name);

const member = createClockifyEmulator({ role: "member", settings: { ...emulatorSettings(), forceDescription: true } });
const memberApi = createClockifyClient({ apiKey: "offline", fetch: member.fetch, retryPolicy: false }).workspace(member.workspaceId);
const entry = { start: "2026-12-01T09:00:00Z", end: "2026-12-01T09:01:00Z" };
await assert.rejects(memberApi.timeEntries.create(entry), (error) => error.statusCode === 400);
await memberApi.timeEntries.create({ ...entry, description: "Permission check" });

const { timing } = emulatorEvidence();
console.log({
    webhookDeliveries: observed.length,
    tagStatuses: local.requests.filter((r) => r.action === "tags.get").map((r) => r.status),
    entryStatuses: member.requests.map((r) => r.status),
    measuredCreates: timing.flatMap((capture) => capture.samples).length,
});
