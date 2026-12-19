import { recoveryForCode, retryableForCode, type ClockifyErrorCode } from "@apet97/clockify115-sdk/error-codes";

import { httpRecoveryHint } from "./http-context.js";
import { errorCodeForError, type RecoveryHint } from "./result.js";

export const FAILURE_HINTS: Partial<Record<ClockifyErrorCode, string>> = {
    auth_or_permission:
        "Authentication failed (HTTP 401/403). Regenerate your API key in Clockify > Profile Settings > API, set it as CLOCKIFY_API_KEY, and restart the MCP server. If the key is valid, your Clockify role or plan may lack permission for this workspace.",
    not_found:
        "Workspace or resource not found (HTTP 404). Confirm CLOCKIFY_WORKSPACE_ID is the 24-character workspace id (Clockify > Workspace Settings, or the id in the workspace URL) — a wrong or foreign id reads as not-found.",
    connection_error:
        "Could not reach Clockify before any HTTP response. Check network, DNS, TLS, and any HTTPS proxy; if CLOCKIFY_BASE_URL is set, confirm it points at a real Clockify host. Retry with backoff.",
    rate_limited:
        "Clockify rate-limited the request (HTTP 429). Wait for the Retry-After / X-RateLimit-Reset window, then retry a read once. Never resend a write answered 429: read the record back first.",
    rate_limited_retry_after:
        "Clockify rate-limited the request (HTTP 429) and named a retry window. Read Retry-After (seconds) or X-RateLimit-Reset (epoch) from the response headers, wait that long, then retry a read once. Never resend a write answered 429: read the record back first.",
    clockify_upstream_error:
        "Clockify returned a server-side error (HTTP 5xx). This is usually transient — retry with backoff; preserve the request id for support if it persists.",
    aborted:
        "The request was cancelled before completing. Re-run the tool when ready; do not auto-retry a caller cancellation.",
    feature_unavailable:
        "The endpoint exists but this workspace's plan or feature configuration does not expose it (HTTP 402). Use a supported plan, or skip the gated workflow.",
};

export function failureCode(err: unknown): ClockifyErrorCode {
    return errorCodeForError(err);
}

export function failureHint(
    err: unknown,
    code: ClockifyErrorCode = failureCode(err),
): RecoveryHint {
    return {
        hint: httpRecoveryHint(code) ?? FAILURE_HINTS[code] ?? recoveryForCode(code),
        retryable: retryableForCode(code),
    };
}
