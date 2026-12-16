import { emulateAddon, type AddonEmulator, type EmulateAddonOptions } from "../addon.mjs";
import { createClockifyEmulator, type EmulatorFault } from "../emulator.mjs";

const faults: readonly EmulatorFault[] = [
    { kind: "not-visible", resource: "clients", status: 400, remaining: 2 },
    { kind: "stale-rates", remaining: 3 },
    { kind: "clockify-429", operation: "projects.list", retryAfter: 1, remaining: 1 },
    { kind: "proxy-429", remaining: 1 },
    { kind: "before-write", remaining: 1 },
    { kind: "after-write", status: 502, remaining: 1 },
    { kind: "disconnect-after-write", remaining: 1 },
    { kind: "repeat-page", page: 3, remaining: 1 },
    { kind: "skip-page", remaining: 1 },
];
const options: EmulateAddonOptions = {
    manifest: { key: "example" }, faults, dispatchTimeoutMs: 500, region: "eu", workspaceId: "test", seed: { tags: [{ name: "North" }] },
    handler: async request => new Response(request.method),
};
const local: AddonEmulator = emulateAddon({ ...options, manifest: {
    key: "example", name: "Example", schemaVersion: "1.6", scopes: ["TAG_WRITE"],
    components: [{ type: "sidebar", path: "/sidebar" }], lifecycle: [{ type: "INSTALLED", path: "/install" }],
    webhooks: [{ event: "NEW_TAG", path: "/tags" }],
} });
const transport: typeof globalThis.fetch = local.fetch;
const pem: string = local.publicKeyPem;
const jwks: string = local.jwksUrl;
const calls: Promise<Response>[] = [
    local.sendLifecycle("INSTALLED"), local.sendLifecycle("STATUS_CHANGED", { status: "INACTIVE" }),
    local.sendLifecycle("SETTINGS_UPDATED", { settings: [{ id: "feature", name: "Flag", value: false }] }),
    local.sendComponent("/sidebar", { timezone: "Europe/Belgrade" }),
    local.sendWebhook("NEW_TAG", { name: "Billing" }, { idempotencyKey: "same" }), local.sendLifecycle("DELETED"),
];
createClockifyEmulator({ faults }).inject({ kind: "before-write", remaining: 1 });
void [transport, pem, jwks, calls];
