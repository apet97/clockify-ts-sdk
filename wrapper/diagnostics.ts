/**
 * No-network SDK diagnostics.
 *
 * `clockifyDiagnostics()` checks local SDK readiness without constructing
 * a client and without contacting Clockify. Pair it with `client.health()`
 * when you are ready for the first live credential probe.
 */
import { classifyClockifyBaseUrl } from "./create-client.js";
import { hostEnv, hostNodeVersion } from "./internal/host-env.js";
import { buildServiceBaseUrlOverrides, validateRoutingOptions, type ClockifyRoutingOptions } from "./internal/routing.js";

const ENV_API_KEY = "CLOCKIFY_API_KEY";
const ENV_ADDON_TOKEN = "CLOCKIFY_ADDON_TOKEN";
const ENV_WORKSPACE_ID = "CLOCKIFY_WORKSPACE_ID";
const DEFAULT_CLOCKIFY_BASE_URL = "https://api.clockify.me/api/v1";

export type ClockifyDiagnosticsReadiness =
    | "ready_for_health"
    | "configuration_incomplete"
    | "configuration_conflict"
    | "runtime_unsupported";

export type ClockifyDiagnosticsStatus =
    | "present"
    | "missing"
    | "conflict"
    | "supported"
    | "unsupported"
    | "default"
    | "override"
    | "unknown";

export type ClockifyDiagnosticsSource = "explicit" | "env" | "default" | "unavailable";

export interface ClockifyDiagnosticsInput {
    /** Explicit API key, if the caller intends to pass one to createClockifyClient. */
    apiKey?: unknown;
    /** Explicit addon token, if the caller intends to pass one to createClockifyClient. */
    addonToken?: unknown;
    /** Optional workspace ID used by most resource calls. */
    workspaceId?: string;
    /** Environment/base URL override passed through createClockifyClient. */
    environment?: string;
    /** Alias accepted for operator-oriented diagnostics. */
    baseUrl?: string;
    /** Routing profile passed to the SDK factory. */
    routing?: ClockifyRoutingOptions;
    /** Test/embedding override. Defaults to process.env when available. */
    env?: Record<string, string | undefined>;
    /** Test/embedding override. Defaults to process.versions.node when available. */
    nodeVersion?: string;
}

export interface ClockifyDiagnosticCheck {
    ok: boolean;
    status: ClockifyDiagnosticsStatus;
    source: ClockifyDiagnosticsSource;
    value?: string;
    recovery?: string;
    /**
     * For the base URL check only: whether a configured override would
     * pass the Clockify host allowlist that `createClockifyClient`
     * enforces. `allowed` for a Clockify host / loopback, `rejected`
     * for a non-Clockify or non-HTTPS host. Absent when no override is
     * configured. This is an advisory report — the diagnostics call
     * never throws; the factory is where a rejected host actually fails.
     */
    allowlist?: "allowed" | "rejected";
}

export interface ClockifyDiagnosticsResult {
    ok: boolean;
    readiness: ClockifyDiagnosticsReadiness;
    checks: {
        runtime: ClockifyDiagnosticCheck;
        auth: ClockifyDiagnosticCheck;
        workspaceId: ClockifyDiagnosticCheck;
        /** Discovered base URL setting, including an ambient CLOCKIFY_BASE_URL. */
        baseUrl: ClockifyDiagnosticCheck;
        /** Regular service selection before transport, for the supplied factory options. */
        effectiveRegularRoute: { source: "baseUrl" | "environment" | "routing" | "default"; value: string }
            /** `createClockifyClient` rejects these options. `recovery` names what to repair, never the rejected value. */
            | { source: "unavailable"; recovery?: string };
    };
    warnings: string[];
    next: string[];
}

export function clockifyDiagnostics(
    input: ClockifyDiagnosticsInput = {},
): ClockifyDiagnosticsResult {
    const env = input.env ?? hostEnv();
    const explicitApiKey = isSupplied(input.apiKey);
    const explicitAddonToken = isSupplied(input.addonToken);
    const envApiKey = isSupplied(env[ENV_API_KEY]);
    const envAddonToken = isSupplied(env[ENV_ADDON_TOKEN]);
    const explicitWorkspaceId = isSupplied(input.workspaceId);
    const envWorkspaceId = isSupplied(env[ENV_WORKSPACE_ID]);
    const explicitBaseUrl = isSupplied(input.environment) || isSupplied(input.baseUrl);
    const envBaseUrl = isSupplied(env.CLOCKIFY_BASE_URL);
    const workspaceId = explicitWorkspaceId ? input.workspaceId : env[ENV_WORKSPACE_ID];
    const workspaceSource: ClockifyDiagnosticsSource = explicitWorkspaceId
        ? "explicit"
        : envWorkspaceId
          ? "env"
          : "unavailable";
    const baseUrl = isSupplied(input.environment)
        ? input.environment
        : isSupplied(input.baseUrl)
          ? input.baseUrl
          : env.CLOCKIFY_BASE_URL;
    const baseUrlSource: ClockifyDiagnosticsSource = explicitBaseUrl
        ? "explicit"
        : envBaseUrl
          ? "env"
          : "default";
    const nodeVersion = input.nodeVersion ?? hostNodeVersion();
    const runtime = runtimeCheck(nodeVersion);
    const auth = authCheck({ explicitApiKey, explicitAddonToken, envApiKey, envAddonToken });
    const workspace = workspaceCheck(workspaceId, workspaceSource);
    const base = baseUrlCheck(baseUrl, baseUrlSource);
    const route = effectiveRegularRoute(input);
    const routeRecovery = route.source === "unavailable" ? route.recovery : undefined;

    return {
        ok: runtime.ok && auth.ok,
        readiness: readinessFor({ runtime, auth, routeRecovery }),
        checks: {
            runtime,
            auth,
            workspaceId: workspace,
            baseUrl: base,
            effectiveRegularRoute: route,
        },
        warnings: buildWarnings({ envApiKey, envAddonToken, workspace, base, routeRecovery }),
        next: nextSteps({ runtime, auth, workspace, base, routeRecovery }),
    };
}

function effectiveRegularRoute(input: ClockifyDiagnosticsInput): ClockifyDiagnosticsResult["checks"]["effectiveRegularRoute"] {
    if (input.routing !== undefined) {
        if (input.baseUrl !== undefined || input.environment !== undefined) {
            return { source: "unavailable", recovery: "Pass either routing or environment/baseUrl, not both." };
        }
        try {
            validateRoutingOptions(input.routing);
            const regular = buildServiceBaseUrlOverrides(input.routing).regular;
            if (regular !== undefined) return { source: "routing", value: diagnosticBaseUrlValue(regular) };
        } catch {
            // Untyped callers can pass null here; diagnostics never throws.
            const rejected = input.routing as { profile?: unknown } | null;
            return {
                source: "unavailable",
                recovery: rejected?.profile === "subdomain"
                    ? "Repair the routing subdomain label, region or acknowledgement."
                    : "Repair the routing profile or its required options.",
            };
        }
    }
    if (input.baseUrl !== undefined) return { source: "baseUrl", value: diagnosticBaseUrlValue(input.baseUrl) };
    if (input.environment !== undefined) return { source: "environment", value: diagnosticBaseUrlValue(input.environment) };
    return { source: "default", value: DEFAULT_CLOCKIFY_BASE_URL };
}

function authCheck(input: {
    explicitApiKey: boolean;
    explicitAddonToken: boolean;
    envApiKey: boolean;
    envAddonToken: boolean;
}): ClockifyDiagnosticCheck {
    if (input.explicitApiKey && input.explicitAddonToken) {
        return {
            ok: false,
            status: "conflict",
            source: "explicit",
            recovery: "Pass exactly one of apiKey or addonToken to createClockifyClient.",
        };
    }
    if (input.explicitApiKey || input.explicitAddonToken) {
        return {
            ok: true,
            status: "present",
            source: "explicit",
            value: input.explicitApiKey
                ? "apiKey configured (redacted)"
                : "addonToken configured (redacted)",
        };
    }
    if (input.envApiKey || input.envAddonToken) {
        return {
            ok: true,
            status: "present",
            source: "env",
            value: input.envApiKey
                ? `${ENV_API_KEY} configured (redacted)`
                : `${ENV_ADDON_TOKEN} configured (redacted)`,
        };
    }
    return {
        ok: false,
        status: "missing",
        source: "unavailable",
        recovery: `Provide apiKey/addonToken explicitly or set ${ENV_API_KEY} / ${ENV_ADDON_TOKEN}.`,
    };
}

function runtimeCheck(nodeVersion: string | undefined): ClockifyDiagnosticCheck {
    if (!nodeVersion) {
        return {
            ok: true,
            status: "unknown",
            source: "unavailable",
            recovery: "Runtime version is unavailable; this SDK requires Node.js 22.13+.",
        };
    }
    const [major = 0, minor = 0] = nodeVersion.split(".").map((part) => Number.parseInt(part, 10));
    const ok = major > 22 || (major === 22 && minor >= 13);
    const recovery = ok
        ? undefined
        : "Install Node.js 22.13 or newer before using clockify-sdk-ts-115.";
    return {
        ok,
        status: ok ? "supported" : "unsupported",
        source: "env",
        value: nodeVersion,
        ...(recovery !== undefined ? { recovery } : {}),
    };
}

function workspaceCheck(
    workspaceId: string | undefined,
    source: ClockifyDiagnosticsSource,
): ClockifyDiagnosticCheck {
    if (!isSupplied(workspaceId)) {
        return {
            ok: true,
            status: "missing",
            source: "unavailable",
            recovery: `Set ${ENV_WORKSPACE_ID} or pass workspaceId before resource calls that require a workspace.`,
        };
    }
    return {
        ok: true,
        status: "present",
        source,
        value: maskId(workspaceId),
    };
}

function baseUrlCheck(
    baseUrl: string | undefined,
    source: ClockifyDiagnosticsSource,
): ClockifyDiagnosticCheck {
    if (!isSupplied(baseUrl)) {
        return {
            ok: true,
            status: "default",
            source: "default",
            value: DEFAULT_CLOCKIFY_BASE_URL,
        };
    }
    // Report (do not enforce) whether this override would pass the
    // host allowlist createClockifyClient applies. Diagnostics is a
    // no-network advisory: it never throws, so `ok` stays true.
    const classification = classifyClockifyBaseUrl(baseUrl);
    const allowlist: "allowed" | "rejected" = classification.allowed ? "allowed" : "rejected";
    const recovery = classification.allowed
        ? "Use the default Clockify API base URL for live work; keep overrides for mocks or replay."
        : classification.category === "non-clockify"
          ? `${classification.reason} createClockifyClient will reject this host unless allowNonClockifyHttpsHost is set.`
          : `${classification.reason} createClockifyClient will reject this base URL.`;
    return {
        ok: true,
        status: "override",
        source,
        value: diagnosticBaseUrlValue(baseUrl),
        allowlist,
        recovery,
    };
}

function diagnosticBaseUrlValue(baseUrl: string): string {
    try {
        const parsed = new URL(baseUrl);
        if (parsed.username || parsed.password) {
            return "configured (embedded credentials redacted)";
        }
        // A query string or fragment can carry a token (`?api_key=…`), and this
        // output is meant to be shareable.
        if (parsed.search || parsed.hash || baseUrl.includes("?") || baseUrl.includes("#")) {
            return `${parsed.origin}${parsed.pathname} (query and fragment redacted)`;
        }
    } catch {
        return "configured (invalid base URL hidden)";
    }
    return baseUrl;
}

function readinessFor(input: {
    runtime: ClockifyDiagnosticCheck;
    auth: ClockifyDiagnosticCheck;
    routeRecovery: string | undefined;
}): ClockifyDiagnosticsReadiness {
    if (!input.runtime.ok) return "runtime_unsupported";
    if (input.auth.status === "conflict") return "configuration_conflict";
    if (!input.auth.ok || input.routeRecovery !== undefined) return "configuration_incomplete";
    return "ready_for_health";
}

function buildWarnings(input: {
    envApiKey: boolean;
    envAddonToken: boolean;
    workspace: ClockifyDiagnosticCheck;
    base: ClockifyDiagnosticCheck;
    routeRecovery: string | undefined;
}): string[] {
    const warnings: string[] = [];
    if (input.envApiKey && input.envAddonToken) {
        warnings.push(
            `${ENV_API_KEY} and ${ENV_ADDON_TOKEN} are both set; createClockifyClient prefers ${ENV_API_KEY}.`,
        );
    }
    if (input.workspace.status === "missing") {
        warnings.push(
            `${ENV_WORKSPACE_ID} is not set; client.health() can run, but most resource calls need a workspaceId.`,
        );
    }
    if (input.base.status === "override") {
        warnings.push(
            "A Clockify base URL override is configured; confirm this is intentional before live work.",
        );
    }
    if (input.base.source === "env") {
        warnings.push("Pass CLOCKIFY_BASE_URL explicitly as environment to use it for SDK requests.");
    }
    if (input.base.allowlist === "rejected") {
        warnings.push(
            "The configured base URL is rejected by SDK validation; review the base URL recovery guidance before creating the client.",
        );
    }
    if (input.routeRecovery !== undefined) {
        warnings.push(`createClockifyClient will reject these routing options. ${input.routeRecovery}`);
    }
    return warnings;
}

function nextSteps(input: {
    runtime: ClockifyDiagnosticCheck;
    auth: ClockifyDiagnosticCheck;
    workspace: ClockifyDiagnosticCheck;
    base: ClockifyDiagnosticCheck;
    routeRecovery: string | undefined;
}): string[] {
    const steps: string[] = [];
    if (!input.runtime.ok) steps.push("Install Node.js 22.13 or newer.");
    if (input.auth.status === "conflict")
        steps.push("Keep exactly one auth scheme: apiKey or addonToken.");
    if (!input.auth.ok && input.auth.status !== "conflict") {
        steps.push(`Set ${ENV_API_KEY} or ${ENV_ADDON_TOKEN}, or pass auth explicitly.`);
    }
    if (input.workspace.status === "missing")
        steps.push(`Set ${ENV_WORKSPACE_ID} before workspace resource calls.`);
    if (input.base.status === "override")
        steps.push(
            "Confirm the base URL override points at a mock/replay server or an intended Clockify-compatible endpoint.",
        );
    if (input.routeRecovery !== undefined) steps.push(input.routeRecovery);
    if (steps.length === 0) {
        steps.push("Create the client with createClockifyClient().");
        steps.push("Run client.health() as the first live Clockify probe.");
    }
    return steps;
}

function isSupplied(value: unknown): value is string {
    if (typeof value === "string") return value.trim().length > 0;
    return value !== null && value !== undefined;
}

function maskId(value: string): string {
    if (value.length <= 10) return "configured";
    return `${value.slice(0, 4)}...${value.slice(-4)}`;
}
