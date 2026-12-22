// Pinned drift targets. The live suite runs only against these two sacrificial
// workspaces and refuses any other workspace ID before it builds a client.

export const DRIFT_TARGETS = Object.freeze({
    "6b1dfdbdb943e372855a918b": Object.freeze({
        name: "production sacrificial workspace",
        environment: "production",
        region: "global",
        routing: Object.freeze({ profile: "global" }),
        hosts: Object.freeze(["api.clockify.me", "reports.api.clockify.me", "auditlog-api.api.clockify.me"]),
    }),
    "69bda6b317a0c5babe34b4ff": Object.freeze({
        name: "developer workspace",
        environment: "developer",
        region: "developer",
        routing: Object.freeze({ profile: "developer", acknowledgeUnconfirmedRegion: true }),
        hosts: Object.freeze(["developer.clockify.me"]),
    }),
});

/** Explicit, prefixed variables only. Stale shell defaults such as CLOCKIFY_API_KEY are ignored. */
export const DRIFT_ENV = Object.freeze({
    apiKey: "CLOCKIFY_DRIFT_API_KEY",
    workspaceId: "CLOCKIFY_DRIFT_WORKSPACE_ID",
});

export class DriftRefusal extends Error {
    constructor(code, message) {
        super(message);
        this.name = "DriftRefusal";
        this.code = code;
    }
}

/**
 * Resolve the live target from the environment.
 * Missing credentials are an inconclusive run, never a pass.
 * A workspace outside the pin list is refused before anything is sent.
 */
export function resolveLiveTarget(env) {
    const apiKey = (env[DRIFT_ENV.apiKey] ?? "").trim();
    const workspaceId = (env[DRIFT_ENV.workspaceId] ?? "").trim();
    if (!apiKey || !workspaceId) {
        const missing = [!apiKey && DRIFT_ENV.apiKey, !workspaceId && DRIFT_ENV.workspaceId].filter(Boolean);
        return { inconclusive: `missing credentials: ${missing.join(", ")} not set` };
    }
    const target = pinnedTarget(workspaceId);
    return { apiKey, workspaceId, target };
}

export function pinnedTarget(workspaceId) {
    if (!Object.hasOwn(DRIFT_TARGETS, workspaceId)) {
        throw new DriftRefusal(
            "workspace_not_pinned",
            "drift: the workspace is not one of the two pinned sacrificial workspaces; nothing was sent.",
        );
    }
    return DRIFT_TARGETS[workspaceId];
}

/** Defence in depth: every request must go to a host of the target and name only the pinned workspace. */
export function guardRequestUrl(url, { workspaceId, hosts }) {
    const parsed = new URL(url);
    if (!hosts.includes(parsed.host)) {
        throw new DriftRefusal("host_not_pinned", `drift: refused a request to an unpinned host ${parsed.host}.`);
    }
    const match = parsed.pathname.match(/\/workspaces\/([^/]+)/);
    if (match && match[1] !== workspaceId) {
        throw new DriftRefusal("workspace_not_pinned", "drift: refused a request naming another workspace.");
    }
}
