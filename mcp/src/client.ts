import { createClockifyClient } from "@apet97/clockify115-sdk";
import type { ComposedFetchHooks } from "@apet97/clockify115-sdk/composed-fetch";
import {
    CLOCKIFY_REGIONAL_PREFIXES,
    CLOCKIFY_REGIONS,
    resolveServiceBaseUrl,
    routingFromRegion,
    type ClockifyRegion,
    type ClockifyRoutingOptions,
    type ClockifyService,
} from "@apet97/clockify115-sdk/create-client";
import { readCompleteRecord } from "@apet97/clockify115-sdk/iter";

import { createCalendarMemo, type CalendarContext } from "./calendar.js";
import { REQUEST_ID } from "./http-context.js";
import {
    ConfirmationTokenStore,
    type ConfirmationStore,
} from "./orchestration/confirmation.js";
import { rateLimitBudgetFetch } from "./rate-limit-budget.js";
import { currentRequestSignal, requestSignalFetch } from "./request-cancellation.js";
import { MissingCredentialsError } from "./setup-error.js";
import type { ToolAuthorizer } from "./tool-authorization.js";
import { requireResolvedUserId } from "./tools/user-refs.js";
import { createWorkspaceAccessMemo, type WorkspaceAccessMemo } from "./workspace-diagnostics.js";
import { guidedWriteGuard } from "./write-guard.js";

export { MissingCredentialsError };
export {
    CLOCKIFY_REGIONAL_PREFIXES as REGIONAL_PREFIXES,
    CLOCKIFY_REGIONS as KNOWN_REGIONS,
} from "@apet97/clockify115-sdk/create-client";

export function buildRoutingOptions(
    region: string | undefined,
    subdomain: string | undefined,
): ClockifyRoutingOptions | undefined {
    return routingFromRegion(region, subdomain, {
        subdomainNeedsRegionalPrefix: (got) =>
            new Error(
                `CLOCKIFY_SUBDOMAIN requires CLOCKIFY_REGION to be one of ${CLOCKIFY_REGIONAL_PREFIXES.join(", ")} (got ${JSON.stringify(got)}).`,
            ),
        unknownRegion: (got) =>
            new Error(`Unrecognized CLOCKIFY_REGION ${JSON.stringify(got)}. Expected one of ${CLOCKIFY_REGIONS.join(", ")}.`),
    });
}

export type ClockifyClient = ReturnType<typeof createClockifyClient>;

export interface RoutingPosture {
    mode: "default" | "base-url" | "region" | "subdomain" | "custom";
    host?: string;
    region?: ClockifyRegion;
    subdomainConfigured: boolean;
}

function resolvedRoutingPosture(
    environment: string | undefined,
    routing: ClockifyRoutingOptions | undefined,
): RoutingPosture {
    if (environment !== undefined) {
        return {
            mode: "base-url",
            host: new URL(environment).hostname,
            subdomainConfigured: false,
        };
    }
    if (routing === undefined) return { mode: "default", subdomainConfigured: false };
    if (routing.profile === "subdomain") {
        return {
            mode: "subdomain",
            region: routing.region,
            subdomainConfigured: true,
        };
    }
    if (routing.profile === "custom") {
        return { mode: "custom", subdomainConfigured: false };
    }
    return { mode: "region", region: routing.profile, subdomainConfigured: false };
}

export interface Context {
    client: ClockifyClient;
    workspaceId: string;
    operationTransport?: (service: ClockifyService, origin: string) => { baseUrl: string; client: ClockifyClient };
    confirmationTokens?: ConfirmationStore;
    authorizeTool?: ToolAuthorizer;
    currentUserId?: () => Promise<string>;
    workspaceAccess?: WorkspaceAccessMemo;
    /** The account's time zone and week start, for "today", review weeks and approval periods. */
    calendar?: () => Promise<CalendarContext>;
    setupError?: MissingCredentialsError;
    startupNotices?: readonly string[];
    routingPosture?: RoutingPosture;
}

type CurrentUserIdMemoState =
    | {
          readonly kind: "unresolved";
          unscopedInFlight: Promise<string> | undefined;
          readonly requestInFlight: WeakMap<AbortSignal, Promise<string>>;
      }
    | {
          readonly kind: "resolved";
          readonly userId: string;
      };

export function createCurrentUserIdMemo(client: ClockifyClient): () => Promise<string> {
    let state: CurrentUserIdMemoState = {
        kind: "unresolved",
        unscopedInFlight: undefined,
        requestInFlight: new WeakMap<AbortSignal, Promise<string>>(),
    };
    return async () => {
        if (state.kind === "resolved") return state.userId;
        const signal = currentRequestSignal();
        const existing =
            signal === undefined ? state.unscopedInFlight : state.requestInFlight.get(signal);
        if (existing) return existing;

        const unresolvedState = state;
        const lookup = (async () => {
            const user = (await readCompleteRecord(client.users.getCurrentUser())) as
                | { id?: string; _id?: string }
                | undefined;
            return requireResolvedUserId(user?.id?.trim() || user?._id);
        })();
        if (signal === undefined) unresolvedState.unscopedInFlight = lookup;
        else unresolvedState.requestInFlight.set(signal, lookup);
        try {
            const userId = await lookup;
            state = { kind: "resolved", userId };
            return userId;
        } finally {
            if (signal === undefined) {
                if (unresolvedState.unscopedInFlight === lookup) {
                    unresolvedState.unscopedInFlight = undefined;
                }
            } else if (unresolvedState.requestInFlight.get(signal) === lookup) {
                unresolvedState.requestInFlight.delete(signal);
            }
        }
    };
}

export interface LoadContextOptions {
    hooks?: ComposedFetchHooks;
    fetch?: typeof fetch;
    timeoutInSeconds?: number;
    allowNonClockifyHttpsHost?: boolean;
    confirmationStore?: ConfirmationStore;
    authorizeTool?: ToolAuthorizer;
}

interface ClockifyContextBaseConfig extends LoadContextOptions {
    apiKey: string;
    workspaceId: string;
    requestId?: string;
}

export type ClockifyContextConfig = ClockifyContextBaseConfig &
    (
        | { environment?: string; routing?: never }
        | { environment?: never; routing: ClockifyRoutingOptions }
    );

export function createContext(config: ClockifyContextConfig): Context {
    const apiKey = requiredConfigValue(config.apiKey, "apiKey");
    const workspaceId = requiredConfigValue(config.workspaceId, "workspaceId");
    const environment = config.environment?.trim() || undefined;
    const routing = config.routing;
    const requestId =
        config.requestId === undefined ? undefined : requiredRequestId(config.requestId);
    const clientOptions = {
        // Every client of this context refuses a write that the facts read through `client` say Clockify would refuse.
        writePolicy: guidedWriteGuard((): ClockifyClient => client),
        ...(config.hooks === undefined ? {} : { hooks: config.hooks }),
        fetch: rateLimitBudgetFetch(requestSignalFetch(config.fetch ?? globalThis.fetch)),
        ...(requestId === undefined ? {} : { requestId: () => requestId }),
        ...(config.timeoutInSeconds === undefined
            ? {}
            : { timeoutInSeconds: config.timeoutInSeconds }),
        ...(config.allowNonClockifyHttpsHost === undefined
            ? {}
            : { allowNonClockifyHttpsHost: config.allowNonClockifyHttpsHost }),
    };
    const client =
        routing !== undefined
            ? createClockifyClient({ apiKey, routing, ...clientOptions })
            : createClockifyClient({
                  apiKey,
                  ...(environment === undefined ? {} : { environment }),
                  ...clientOptions,
              });

    const serviceClients = new Map<string, ClockifyClient>();
    const workspaceAccess = createWorkspaceAccessMemo(() => readCompleteRecord(client.workspaces.get({ workspaceId })));
    return {
        client,
        workspaceId,
        operationTransport(service, origin) {
            const baseUrl = environment ?? resolveServiceBaseUrl(service, routing, origin);
            if (service === "regular" || environment) return { baseUrl, client };
            let scoped = serviceClients.get(baseUrl);
            if (!scoped) {
                scoped = createClockifyClient({
                    ...clientOptions,
                    apiKey,
                    environment: baseUrl,
                    allowNonClockifyHttpsHost: routing?.profile === "custom" || config.allowNonClockifyHttpsHost === true,
                });
                serviceClients.set(baseUrl, scoped);
            }
            return { baseUrl, client: scoped };
        },
        confirmationTokens: config.confirmationStore ?? new ConfirmationTokenStore(),
        currentUserId: createCurrentUserIdMemo(client),
        workspaceAccess,
        calendar: createCalendarMemo(() => client.users.getCurrentUser(), workspaceAccess),
        routingPosture: resolvedRoutingPosture(environment, routing),
        ...(config.authorizeTool === undefined ? {} : { authorizeTool: config.authorizeTool }),
    };
}

export function loadContext(
    env: NodeJS.ProcessEnv = process.env,
    options: LoadContextOptions = {},
): Context {
    const apiKey = env.CLOCKIFY_API_KEY?.trim() || undefined;
    const workspaceId = env.CLOCKIFY_WORKSPACE_ID?.trim() || undefined;
    const environment = env.CLOCKIFY_BASE_URL?.trim() || undefined;
    const region = env.CLOCKIFY_REGION?.trim() || undefined;
    const subdomain = env.CLOCKIFY_SUBDOMAIN?.trim() || undefined;

    if (!apiKey || !workspaceId) {
        const missing: string[] = [];
        if (!apiKey) missing.push("CLOCKIFY_API_KEY");
        if (!workspaceId) missing.push("CLOCKIFY_WORKSPACE_ID");
        return makeSetupRequiredContext(new MissingCredentialsError(missing));
    }

    const routing = buildRoutingOptions(region, subdomain);
    if (routing !== undefined && environment !== undefined) {
        throw new Error(
            "clockify-mcp: pass either CLOCKIFY_REGION/CLOCKIFY_SUBDOMAIN or CLOCKIFY_BASE_URL, not both -- they configure the same thing two different ways.",
        );
    }

    const notice = unconfirmedRegionNotice(routing);
    const context =
        routing !== undefined
            ? createContext({ apiKey, workspaceId, routing, ...options })
            : createContext({
                  apiKey,
                  workspaceId,
                  ...(environment === undefined ? {} : { environment }),
                  ...options,
              });
    return {
        ...context,
        ...(notice !== undefined ? { startupNotices: [notice] } : {}),
    };
}

function requiredConfigValue(value: string, name: string): string {
    const normalized = value.trim();
    if (normalized.length === 0) {
        throw new TypeError(`clockify-mcp: ${name} must be a non-empty string`);
    }
    return normalized;
}

function requiredRequestId(value: string): string {
    if (!REQUEST_ID.test(value)) {
        throw new TypeError(
            "clockify-mcp: requestId must contain 1-64 letters, digits, dots, underscores, or hyphens",
        );
    }
    return value;
}

export function unconfirmedRegionNotice(
    routing: ClockifyRoutingOptions | undefined,
): string | undefined {
    if (routing === undefined || routing.profile === "global" || routing.profile === "developer") return undefined;
    const host =
        routing.profile === "subdomain" ? `${routing.subdomain} (${routing.region})` : routing.profile;
    return `routing: using the documented "${host}" Clockify profile from CLOCKIFY_REGION/CLOCKIFY_SUBDOMAIN (https://docs.clockify.me/#section/API-URLs). Only the global and developer profiles have been checked live; unset them to route to api.clockify.me.`;
}

function makeSetupRequiredContext(error: MissingCredentialsError): Context {
    const fail = (): never => {
        throw error;
    };
    return {
        get client(): ClockifyClient {
            return fail();
        },
        get workspaceId(): string {
            return fail();
        },
        confirmationTokens: new ConfirmationTokenStore(),
        setupError: error,
    };
}

export function warnStartupDiagnostics(ctx: Context): void {
    if (ctx.setupError) {
        process.stderr.write(`setup: ${ctx.setupError.message}\n`);
    }
    for (const notice of ctx.startupNotices ?? []) {
        process.stderr.write(`${notice}\n`);
    }
}
