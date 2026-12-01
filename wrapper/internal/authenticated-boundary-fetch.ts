import { RedirectNotAllowedError } from "./redirect-not-allowed-error.js";
import { isValidSubdomainLabel } from "./subdomain-label.js";

export const CLOCKIFY_PROD_HOSTS: ReadonlySet<string> = new Set([
    "api.clockify.me",
    "reports.api.clockify.me",
    "auditlog-api.api.clockify.me",
    "developer.clockify.me",
    "euc1.clockify.me",
    "use2.clockify.me",
    "euw2.clockify.me",
    "apse2.clockify.me",
]);

export const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

function isApprovedWorkspaceSubdomainHost(hostname: string): boolean {
    const suffix = ".clockify.me";
    if (!hostname.endsWith(suffix)) return false;
    const label = hostname.slice(0, -suffix.length);
    return isValidSubdomainLabel(label);
}

export interface ClockifyBaseUrlClassification {
    allowed: boolean;
    category: "prod" | "loopback" | "non-https" | "non-clockify" | "unparseable";
    host?: string;
    reason?: string;
}

export function classifyClockifyBaseUrl(baseUrl: string): ClockifyBaseUrlClassification {
    let parsed: URL;
    try {
        parsed = new URL(baseUrl);
    } catch {
        return {
            allowed: false,
            category: "unparseable",
            reason: "base URL is not a valid absolute URL.",
        };
    }

    const host = parsed.hostname;
    const isLoopback = LOOPBACK_HOSTS.has(host) || LOOPBACK_HOSTS.has(host.toLowerCase());

    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return {
            allowed: false,
            category: "unparseable",
            host,
            reason: `base URL must use the http:// or https:// protocol; got ${parsed.protocol}`,
        };
    }

    if (parsed.username || parsed.password) {
        return {
            allowed: false,
            category: "unparseable",
            host,
            reason: "base URL must not contain embedded credentials.",
        };
    }

    if (isLoopback) {
        return { allowed: true, category: "loopback", host };
    }

    if (parsed.protocol !== "https:") {
        return {
            allowed: false,
            category: "non-https",
            host,
            reason: `base URL must use https:// for non-loopback hosts; got ${parsed.protocol}//${host}.`,
        };
    }

    if (CLOCKIFY_PROD_HOSTS.has(host.toLowerCase()) || isApprovedWorkspaceSubdomainHost(host.toLowerCase())) {
        return { allowed: true, category: "prod", host };
    }

    return {
        allowed: false,
        category: "non-clockify",
        host,
        reason: `base URL host ${JSON.stringify(host)} is not an allowlisted Clockify host (expected an *.clockify.me API host or a loopback host).`,
    };
}

export function validateClockifyBaseUrl<T>(value: T, allowAlternateHost = false): T {
    if (typeof value !== "string") return value;

    const result = classifyClockifyBaseUrl(value);
    if (result.allowed) return value;

    if (result.category === "non-https" || result.category === "unparseable") {
        throw new TypeError(`createClockifyClient: ${result.reason}`);
    }

    if (allowAlternateHost) {
        console.warn(
            `[clockify] WARNING: ${result.reason} Proceeding because a non-Clockify HTTPS host was explicitly allowed (allowNonClockifyHttpsHost, or routing.allowCustomHttpsHosts on a custom profile) — ` +
                `confirm this endpoint is trusted; auth headers (X-Api-Key / X-Addon-Token) will be sent to it.`,
        );
        return value;
    }

    throw new TypeError(
        `createClockifyClient: ${result.reason} ` +
            `Set allowNonClockifyHttpsHost: true to opt in to a non-Clockify HTTPS endpoint, ` +
            `or use an *.clockify.me API host / a loopback host for testing.`,
    );
}

export function authenticatedBoundaryFetch(
    underlying: typeof fetch | undefined,
    allowNonClockifyHttpsHost: boolean,
): typeof fetch {
    const dispatch = underlying ?? globalThis.fetch;
    return async (input, init) => {
        const destination =
            typeof input === "string"
                ? input
                : input instanceof URL
                  ? input.toString()
                  : requestLikeUrl(input);
        validateClockifyBaseUrl(destination, allowNonClockifyHttpsHost);
        const redirect = init?.redirect ?? (input instanceof Request ? input.redirect : undefined);
        if (redirect === "follow") {
            throw RedirectNotAllowedError.followNotAllowed();
        }
        // An omitted mode means the platform default `follow`, which would
        // re-send credentials to wherever the server points; pin `manual`.
        if (redirect === undefined) return await dispatch(input, { ...init, redirect: "manual" });
        return await dispatch(input, init);
    };
}

function requestLikeUrl(input: unknown): string {
    const url = (input as { url?: unknown }).url;
    return typeof url === "string" ? url : String(input);
}
