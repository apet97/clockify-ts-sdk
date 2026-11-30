import { AsyncLocalStorage } from "node:async_hooks";

import type { AuthInfo } from "@modelcontextprotocol/server";

import type { Context } from "./client.js";
import type { ClockifyErrorCode } from "./error-codes.js";

export type HttpCredentialSource = "api-key" | "oauth";
export const httpCredentialSource = new AsyncLocalStorage<HttpCredentialSource>();

export function httpRecoveryHint(code: ClockifyErrorCode): string | undefined {
    const source = httpCredentialSource.getStore();
    if (!source) return undefined;
    if (code === "auth_or_permission" || code === "setup_required") {
        return source === "api-key"
            ? "Check the Clockify key in the X-API-Key or Authorization header and its role and permissions in the selected workspace."
            : "Check the authorization grant and ask the service administrator to verify your linked Clockify credential, workspace and role.";
    }
    if (code === "not_found") return source === "api-key"
        ? "Check the resource ID and the workspace selected for this request."
        : "Check the resource ID and the workspace linked to your account.";
    if (code === "connection_error") return "The service could not reach Clockify. Retry with backoff or contact the service administrator.";
    return undefined;
}

const INGRESS_REQUEST_META = "io.github.apet97.clockify115/request";
const REQUEST_ID = /^[A-Za-z0-9._-]{1,64}$/u;

export type AuthenticatedContextResolver = (authInfo: AuthInfo) => Promise<Context>;

/** Signal that authentication succeeded but this principal has no active Clockify link. */
export class PrincipalNotProvisionedError extends Error {
    constructor() {
        super("authenticated principal is not provisioned for this service");
        this.name = "PrincipalNotProvisionedError";
    }
}

/** Attach transport correlation without retaining the verified bearer secret. */
export function withIngressRequestId(authInfo: AuthInfo, requestId: string): AuthInfo {
    const validated = requireRequestId(requestId);
    return {
        ...authInfo,
        token: "",
        extra: {
            ...(isRecord(authInfo.extra) ? authInfo.extra : {}),
            [INGRESS_REQUEST_META]: { requestId: validated },
        },
    };
}

/** Read the namespaced per-request correlation metadata at the resolver boundary. */
export function ingressRequestIdFromAuth(authInfo: AuthInfo): string {
    const metadata = isRecord(authInfo.extra)
        ? authInfo.extra[INGRESS_REQUEST_META]
        : undefined;
    if (!isRecord(metadata) || typeof metadata.requestId !== "string") {
        throw new Error("authenticated request correlation metadata is absent");
    }
    return requireRequestId(metadata.requestId);
}

function requireRequestId(value: string): string {
    if (!REQUEST_ID.test(value)) {
        throw new Error("authenticated request correlation metadata is invalid");
    }
    return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}
