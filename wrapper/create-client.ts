/**
 * Recommended factory for `ClockifyApiClient`.
 *
 * Clockify exposes two mutually-exclusive auth schemes (`X-Api-Key`
 * and `X-Addon-Token`). The generated `BaseClientOptions` models
 * that as exactly-one auth; sending both headers makes Clockify
 * respond `HTTP 401 "Multiple or none auth tokens present"`.
 *
 * This factory accepts exactly one of `apiKey` or `addonToken`
 * (enforced at both compile time and runtime), falls back to env vars
 * when both are omitted, and always wraps the underlying `fetch` with
 * {@link composedFetch} so every constructed client gets a `User-Agent` and `X-Request-Id`
 * header by default. Opt-out + advanced configuration flow through
 * the same options object — see {@link CreateClockifyClientOptions}.
 */
import {
    composedFetch,
    type ComposedFetchHooks,
    type ErrorContext,
    type RequestContext,
    type ResponseContext,
    type RetryContext,
    type RetryPolicy,
} from "./composed-fetch.js";
import { clockifyHealth, type HealthCheckResult } from "./health.js";
import {
    authenticatedBoundaryFetch,
    classifyClockifyBaseUrl,
    validateClockifyBaseUrl,
    type ClockifyBaseUrlClassification,
} from "./internal/authenticated-boundary-fetch.js";
import { hostEnvVar } from "./internal/host-env.js";
import { redactUrl } from "./internal/redact-url.js";
import {
    buildServiceBaseUrlOverrides,
    hasQueryOrFragment,
    validateRoutingOptions,
    type ClockifyRegion,
    type ClockifyRoutingOptions,
    type ClockifyService,
    type ClockifyServiceBaseUrls,
} from "./internal/routing.js";
import { Workspace } from "./scoped-client.js";
import type { BaseClientOptions } from "./src/BaseClient.js";
import { ClockifyApiClient } from "./src/index.js";

export { resolveServiceBaseUrl } from "./internal/routing.js";
export { classifyClockifyBaseUrl, validateClockifyBaseUrl };
export type {
    ClockifyBaseUrlClassification,
    ClockifyRegion,
    ClockifyRoutingOptions,
    ClockifyService,
    ClockifyServiceBaseUrls,
};

function mixDebugHooks(userHooks: ComposedFetchHooks | undefined): ComposedFetchHooks {
    return {
        ...userHooks,
        beforeRequest: async (ctx: RequestContext) => {
            console.debug(`[clockify] → ${ctx.method} ${redactUrl(ctx.url)} [${ctx.requestId ?? "no-id"}]`);
            await userHooks?.beforeRequest?.(ctx);
        },
        afterResponse: async (ctx: ResponseContext) => {
            console.debug(
                `[clockify] ← ${ctx.response.status} (${ctx.durationMs}ms) [${ctx.requestId ?? "no-id"}]`,
            );
            await userHooks?.afterResponse?.(ctx);
        },
        onError: async (ctx: ErrorContext) => {
            const errLabel =
                ctx.error instanceof Error ? ctx.error.constructor.name : String(ctx.error);
            console.debug(
                `[clockify] ✘ ${errLabel} (${ctx.durationMs}ms) [${ctx.requestId ?? "no-id"}]`,
            );
            await userHooks?.onError?.(ctx);
        },
        onRetry: async (ctx: RetryContext) => {
            console.debug(
                `[clockify] ↺ retry attempt ${ctx.nextAttempt} (delay ${ctx.delayMs}ms) [${ctx.requestId ?? "no-id"}]`,
            );
            await userHooks?.onRetry?.(ctx);
        },
    };
}

type WithoutAuthOrEnhancements = Omit<
    BaseClientOptions,
    | "apiKey"
    | "addonToken"
    | "fetch"
    | "maxRetries"
    | "environment"
    | "baseUrl"
    | "serviceBaseUrls"
    | "auth"
>;

type ClockifyHostOrRouting =
    | {
          environment?: BaseClientOptions["environment"];
          baseUrl?: BaseClientOptions["environment"];
          routing?: undefined;
      }
    | {
          environment?: never;
          baseUrl?: never;
          routing: ClockifyRoutingOptions;
      };

export interface ClockifyClientEnhancements {
    fetch?: typeof fetch;
    userAgent?: boolean | string;
    requestId?: boolean | (() => string);
    hooks?: ComposedFetchHooks;
    /** Override the retry policy. When set (truthy), the wrapper's
     *  retry loop replaces the generated client's retry layer — the
     *  factory automatically passes `maxRetries: 0` to that layer.
     *  Pass `false` to disable retries entirely. Omit to keep generated retry
     *  behavior (1s initial / 60s max / 20% jitter / 408+429+5xx). */
    retryPolicy?: RetryPolicy | false;
    /** Generated-client retry attempts (effective only when
     *  `retryPolicy` is omitted; ignored otherwise to avoid nested
     *  retry loops). Default `2`. */
    maxRetries?: number;
    debug?: boolean;
    allowNonClockifyHttpsHost?: boolean;
}

/**
 * Options for {@link createClockifyClient}. Three valid shapes:
 *
 * - **Explicit `apiKey`** (personal-token auth via `X-Api-Key`).
 * - **Explicit `addonToken`** (marketplace-addon auth via
 *   `X-Addon-Token`).
 * - **Neither** — both keys omitted; the factory then reads
 *   `process.env.CLOCKIFY_API_KEY` (preferred) or
 *   `process.env.CLOCKIFY_ADDON_TOKEN` at construction time. Throws
 *   if both env vars are also absent.
 *
 * Providing both `apiKey` AND `addonToken` is rejected at the TS
 * type level AND at runtime (`HTTP 401 "Multiple or none auth
 * tokens present"` otherwise — Clockify enforces exclusivity).
 * Other safe `BaseClientOptions` fields (`environment`, `baseUrl`,
 * `headers`, `timeoutInSeconds`, `logging`) flow through unchanged.
 *
 * **`timeoutInSeconds` has no default: omit it and a request waits
 * until the socket itself gives up.** That is deliberate — Clockify's
 * detailed-report and export routes can legitimately run for minutes,
 * so the SDK will not pick a ceiling on your behalf. Any caller whose
 * recovery logic depends on a timeout firing must set one: pass
 * `timeoutInSeconds` here for every request, or `withRequestTimeout(n)`
 * for one call.
 * Advanced custom/no-auth providers remain available on the generated
 * `ClockifyApiClient` constructor; accepting `auth` here would create a
 * second credential source alongside this factory's exact-one model.
 */
export type CreateClockifyClientOptions =
    | (WithoutAuthOrEnhancements &
          ClockifyClientEnhancements &
          ClockifyHostOrRouting & {
              apiKey: BaseClientOptions["apiKey"];
              addonToken?: never;
          })
    | (WithoutAuthOrEnhancements &
          ClockifyClientEnhancements &
          ClockifyHostOrRouting & {
              addonToken: BaseClientOptions["addonToken"];
              apiKey?: never;
          })
    | (WithoutAuthOrEnhancements &
          ClockifyClientEnhancements &
          ClockifyHostOrRouting & {
              /** Both auth keys omitted — factory reads from env at
               *  construction time (CLOCKIFY_API_KEY preferred over
               *  CLOCKIFY_ADDON_TOKEN). */
              apiKey?: never;
              addonToken?: never;
          });

const ENV_APIKEY = "CLOCKIFY_API_KEY";
const ENV_ADDON_TOKEN = "CLOCKIFY_ADDON_TOKEN";

function readEnv(name: string): string | undefined {
    const value = hostEnvVar(name);
    return value != null && value !== "" ? value : undefined;
}

function isBlankCredential(value: unknown): boolean {
    return typeof value === "string" && value.trim() === "";
}

export type ClockifyClient = ClockifyApiClient & {
    workspace(id: string): Workspace;
    health(): Promise<HealthCheckResult>;
};

function attachWorkspace(
    client: ClockifyApiClient,
): ClockifyApiClient & { workspace(id: string): Workspace } {
    (client as ClockifyApiClient & { workspace?: (id: string) => Workspace }).workspace = function (
        id: string,
    ): Workspace {
        return new Workspace(client, id);
    };
    return client as ClockifyApiClient & { workspace(id: string): Workspace };
}

function attachHealth<T extends ClockifyApiClient>(
    client: T,
): T & { health(): Promise<HealthCheckResult> } {
    (client as T & { health?: () => Promise<HealthCheckResult> }).health =
        function (): Promise<HealthCheckResult> {
            return clockifyHealth(client);
        };
    return client as T & { health(): Promise<HealthCheckResult> };
}

export function createClockifyClient(options: CreateClockifyClientOptions = {}): ClockifyClient {
    const hasExplicitApiKey = "apiKey" in options && options.apiKey != null;
    const hasExplicitAddonToken = "addonToken" in options && options.addonToken != null;

    if (hasExplicitApiKey && hasExplicitAddonToken) {
        throw new TypeError(
            "createClockifyClient: pass only one of `apiKey` or `addonToken`, not both.",
        );
    }

    const {
        fetch: rawFetch,
        userAgent,
        requestId,
        hooks,
        retryPolicy,
        maxRetries,
        debug,
        allowNonClockifyHttpsHost,
        routing,
        serviceBaseUrls: rawServiceBaseUrls,
        auth: rawAuth,
        apiKey: _explicitApiKey,
        addonToken: _explicitAddonToken,
        ...passthrough
    } = options as ClockifyClientEnhancements &
        WithoutAuthOrEnhancements & {
            apiKey?: BaseClientOptions["apiKey"];
            addonToken?: BaseClientOptions["addonToken"];
            environment?: BaseClientOptions["environment"];
            baseUrl?: BaseClientOptions["environment"];
            routing?: ClockifyRoutingOptions;
            serviceBaseUrls?: BaseClientOptions["serviceBaseUrls"];
            auth?: BaseClientOptions["auth"];
        };

    const { environment: rawEnvironment, baseUrl: rawBaseUrl, ...basePassthrough } = passthrough;

    if (rawServiceBaseUrls !== undefined) {
        throw new TypeError(
            "createClockifyClient: `serviceBaseUrls` is internal; use the validated `routing` option instead.",
        );
    }

    // This factory owns one credential source: its top-level `apiKey` /
    // `addonToken` pair (or the matching env fallback). Passing the generated
    // client's `auth` option as well would let a second provider replace those
    // credentials and reintroduce generated-only settings after validation.
    // Advanced auth belongs on ClockifyApiClient itself.
    if (rawAuth !== undefined) {
        throw new TypeError(
            "createClockifyClient: `auth` is not accepted; construct `ClockifyApiClient` directly for custom or disabled authentication.",
        );
    }

    if (routing !== undefined && (rawEnvironment !== undefined || rawBaseUrl !== undefined)) {
        throw new TypeError(
            "createClockifyClient: pass either `routing` or `environment`/`baseUrl`, not both.",
        );
    }
    validateRoutingOptions(routing);
    const serviceBaseUrls = buildServiceBaseUrlOverrides(routing);

    const allowAlternateHost = routing?.profile === "custom" || allowNonClockifyHttpsHost === true;
    const validatedEnvironment = rejectBaseUrlQuery(
        validateClockifyBaseUrl(rawEnvironment, allowAlternateHost),
        "environment",
    );
    const validatedBaseUrl = rejectBaseUrlQuery(validateClockifyBaseUrl(rawBaseUrl, allowAlternateHost), "baseUrl");
    const sanitizedPassthrough = {
        ...basePassthrough,
        ...(validatedEnvironment !== undefined ? { environment: validatedEnvironment } : {}),
        ...(validatedBaseUrl !== undefined ? { baseUrl: validatedBaseUrl } : {}),
    };

    let effectiveApiKey: BaseClientOptions["apiKey"] | undefined;
    let effectiveAddonToken: BaseClientOptions["addonToken"] | undefined;
    if (hasExplicitApiKey) {
        effectiveApiKey = _explicitApiKey;
    } else if (hasExplicitAddonToken) {
        effectiveAddonToken = _explicitAddonToken;
    } else {
        const envApiKey = readEnv(ENV_APIKEY);
        const envAddonToken = readEnv(ENV_ADDON_TOKEN);
        if (envApiKey != null) {
            effectiveApiKey = envApiKey;
        } else if (envAddonToken != null) {
            effectiveAddonToken = envAddonToken;
        }
    }

    if (
        (effectiveApiKey == null || isBlankCredential(effectiveApiKey)) &&
        (effectiveAddonToken == null || isBlankCredential(effectiveAddonToken))
    ) {
        throw new TypeError(
            `createClockifyClient: must provide exactly one of \`apiKey\` or \`addonToken\` (or set ${ENV_APIKEY} / ${ENV_ADDON_TOKEN} in the environment).`,
        );
    }

    const effectiveHooks = debug ? mixDebugHooks(hooks) : hooks;

    const wrappedFetch = composedFetch({
        fetch: authenticatedBoundaryFetch(rawFetch, allowAlternateHost),
        ...(userAgent !== undefined ? { userAgent } : {}),
        ...(requestId !== undefined ? { requestId } : {}),
        ...(effectiveHooks !== undefined ? { hooks: effectiveHooks } : {}),
        ...(retryPolicy !== undefined ? { retryPolicy } : {}),
    });

    const effectiveMaxRetries = retryPolicy !== undefined ? 0 : maxRetries;

    const base = {
        ...sanitizedPassthrough,
        allowNonClockifyHttpsHost: allowAlternateHost,
        fetch: wrappedFetch,
        ...(effectiveMaxRetries !== undefined ? { maxRetries: effectiveMaxRetries } : {}),
        ...(Object.keys(serviceBaseUrls).length > 0 ? { serviceBaseUrls } : {}),
    };

    if (effectiveApiKey != null) {
        return attachHealth(
            attachWorkspace(
                new ClockifyApiClient({
                    ...base,
                    apiKey: effectiveApiKey,
                }),
            ),
        );
    }

    return attachHealth(
        attachWorkspace(
            new ClockifyApiClient({
                ...base,
                addonToken: effectiveAddonToken!,
            }),
        ),
    );
}

function rejectBaseUrlQuery<T>(value: T, option: string): T {
    if (typeof value === "string" && hasQueryOrFragment(value, new URL(value))) {
        throw new TypeError(
            `createClockifyClient: ${option} must not contain a query string or fragment; operation paths are appended to it.`,
        );
    }
    return value;
}
