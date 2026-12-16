import type { ClockifyEmulator, ClockifyEmulatorOptions } from "./emulator.mjs";

type LifecycleType = "INSTALLED" | "DELETED" | "STATUS_CHANGED" | "SETTINGS_UPDATED";

/** Only the manifest fields used for dispatch and authorization are required. */
export interface AddonManifest {
    readonly key: string;
    readonly baseUrl?: string;
    readonly scopes?: readonly string[];
    readonly lifecycle?: readonly { readonly type: LifecycleType; readonly path: string }[];
    readonly webhooks?: readonly { readonly event: string; readonly path: string }[];
    readonly components?: readonly { readonly path: string }[];
}

export type AddonRegion = "global" | "eu" | "us" | "uk" | "au" | "euc1" | "use2" | "euw2" | "apse2" | "developer";

export interface EmulateAddonOptions<M extends AddonManifest = AddonManifest> extends Omit<ClockifyEmulatorOptions, "region" | "tokenType"> {
    readonly manifest: M;
    /** Only an explicit HTTP loopback URL enables network dispatch. */
    readonly addonUrl?: string | URL;
    readonly handler?: (request: Request) => Response | Promise<Response>;
    /** Maximum time for each add-on dispatch, in milliseconds. Defaults to 30000. */
    readonly dispatchTimeoutMs?: number;
    readonly addonId?: string;
    readonly region?: AddonRegion;
    readonly developer?: boolean;
    readonly issuer?: string;
    /** Defaults to one hour. Zero creates expired tokens. */
    readonly tokenTtlSeconds?: number;
}

export interface AddonSetting {
    readonly id: string;
    readonly name: string;
    readonly value: unknown;
}

export interface ComponentOptions {
    readonly theme?: string;
    readonly language?: string;
    readonly timezone?: string;
}

export interface WebhookOptions {
    /** Select a path if more than one hook uses this event. */
    readonly path?: string;
    /** Reuse this value and payload to replay a delivery. */
    readonly idempotencyKey?: string;
}

export interface AddonEmulator extends Omit<ClockifyEmulator, "listen"> {
    readonly addonId: string;
    readonly publicKeyPem: string;
    /** Use with the emulator fetch, or with HTTP after listen(). */
    readonly jwksUrl: string;
    readonly authToken: string;
    readonly url: string;
    readonly backendUrl: string;
    readonly reportsUrl: string;
    readonly ptoUrl: string;
    /** Bind 127.0.0.1 and issue credentials with local service URLs. */
    listen(port?: number): Promise<string>;
    sendLifecycle(type: "INSTALLED" | "DELETED"): Promise<Response>;
    sendLifecycle(type: "STATUS_CHANGED", data: { readonly status: "ACTIVE" | "INACTIVE" }): Promise<Response>;
    sendLifecycle(type: "SETTINGS_UPDATED", data: { readonly settings: readonly AddonSetting[] }): Promise<Response>;
    sendComponent(path?: string, options?: ComponentOptions): Promise<Response>;
    sendWebhook(event: string, payload: unknown, options?: WebhookOptions): Promise<Response>;
}

/** Use a fresh RSA key, one workspace and the manifest's add-on paths and scopes. */
export function emulateAddon<const M extends AddonManifest>(options: EmulateAddonOptions<M>): AddonEmulator;
