import type { ClockifyEmulator, ClockifyEmulatorOptions, EmulatorRefusal, EmulatorRole } from "./emulator.mjs";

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
    /** Sign service URLs on this bare loopback HTTP origin without opening a port, and route their requests to fetch.
     * Use it to serve the add-on, its pages and the emulator from one local origin. Not with region, developer or listen(). */
    readonly serviceOrigin?: string;
    readonly issuer?: string;
    /** Sign with a key pair of this emulator's own, for a test of tokens that another key signed. By default all emulators
     * of a process share one pair, made for the first of them. */
    readonly ownKeyPair?: boolean;
    /** Lifetime of every token issued. Defaults to the measured lifetimes: 100 years for the installation token, 30 minutes for a component token.
     * The tokens of webhooks and lifecycle requests last as long as the installation token: Clockify documents that a webhook token does not expire. Zero creates expired tokens. */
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
    /** Signed only when given: Clockify's component token carried no timezone claim (measured 2026-12-20). */
    readonly timezone?: string;
    /**
     * Picks a viewer who holds this role, adding one when the roster has none. Defaults to the emulator's user. The
     * token's `workspaceRole` claim is OWNER, ADMIN or REGULAR_USER: Clockify tells no other role apart.
     */
    readonly role?: EmulatorRole;
    /** The viewer's user ID, an active member of the workspace roster. With `role`, this person must hold that role. */
    readonly user?: string;
}

export interface ComponentRequestOptions extends ComponentOptions {
    /** Defaults to GET. */
    readonly method?: "GET" | "POST";
    /** POST only. The emulator sends it as JSON, or sends {} if it is omitted. */
    readonly body?: unknown;
}

export interface WebhookOptions {
    /** Select a path if more than one hook uses this event. */
    readonly path?: string;
    /** Reuse this value and payload to replay a delivery. */
    readonly idempotencyKey?: string;
}

/** Something that the twin could not base on a recording. */
export type UnrecordedByTwin =
    /** A request that the twin refused with HTTP 501. */
    | ({ readonly kind: "request" } & EmulatorRefusal)
    /**
     * A webhook delivery that no recording shows: with a body or a rate that the twin made up, or an event that it sent by
     * the rule of another route. `event` is null when the reason is about the change itself: it sent no event, because no
     * recording shows its events, or no recording shows what an approval request holds after it.
     * Also each event of a change while the add-on is not both installed and active: the reason says whether the twin sent
     * it. A delivery that was due in such a state is cancelled, and its `change` is STATUS_CHANGED or DELETED.
     */
    | { readonly kind: "delivery"; readonly event: string | null; readonly change: string; readonly reason: string };

export interface AddonEmulator extends Omit<ClockifyEmulator, "listen"> {
    /**
     * What this twin could not base on a recording, each thing once: the requests that it refused, the deliveries that
     * no recording shows and, for an add-on with a webhook, the changes whose events no recording shows. A test that
     * reads such a delivery, or that finds none after such a change, proves nothing about Clockify.
     */
    unrecorded(): UnrecordedByTwin[];
    /** Changes when INSTALLED follows DELETED, as a reinstall does on Clockify; the add-on user stays. */
    readonly addonId: string;
    /** The add-on's own user: the installation token's `user` claim and the INSTALLED payload's `addonUserId`. A request
     * with that token still acts as the workspace owner, as Clockify does. */
    readonly addonUserId: string;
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
    /** Send a view GET or action POST as the component's script does: same-origin metadata, a fresh x-addon-token, and Origin on POST only. */
    sendFromComponent(path: string, options?: ComponentRequestOptions): Promise<Response>;
    sendWebhook(event: string, payload: unknown, options?: WebhookOptions): Promise<Response>;
    /**
     * Make a change as the workspace user does in Clockify's app, change twin state and deliver the signed
     * webhooks it causes to subscribed manifest paths. Plan and role are not checked: ask canPerform first.
     * `approvals.submit` takes the `userId` of the person who submits the own week and a `start` in that week. Both are optional.
     */
    act(change: AddonEmulatorChange, input?: Readonly<Record<string, unknown>>): Promise<{ change: AddonEmulatorChange; record: unknown }>;
}

/** Each change, by operation or act() name, that raises a webhook event, with every event it can raise. */
export const ADDON_EMULATOR_EVENTS: Readonly<Record<string, readonly string[]>>;

/** The changes act() makes. unrecorded() names each delivery whose body no recording shows. */
export const ADDON_EMULATOR_CHANGES: readonly AddonEmulatorChange[];
export type AddonEmulatorChange =
    | "approvals.submit" | "approvals.updateStatus" | "timeOff.changeTimeOffRequestStatus" | "timeOff.update" | "timeOff.start"
    | "workspaces.addUser" | "workspaces.addLimitedUsers" | "workspaces.joinUser" | "workspaces.updateUserStatus"
    | "workspaces.removeMember" | "workspaces.changeUserEmail" | "timeEntries.restore" | "timeEntries.split" | "expenses.restore";

/** Use a fresh RSA key, one workspace and the manifest's add-on paths and scopes. */
export function emulateAddon<const M extends AddonManifest>(options: EmulateAddonOptions<M>): AddonEmulator;
