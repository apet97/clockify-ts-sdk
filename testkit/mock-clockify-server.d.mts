import type { Server } from "node:http";

export interface MockClockifyState {
    tags: Array<Record<string, unknown>>;
    clients: Array<Record<string, unknown>>;
    projects: Array<Record<string, unknown>>;
    entries: Array<Record<string, unknown>>;
    invoices: Array<Record<string, unknown>>;
    lastInvoicePut: Record<string, unknown> | null;
    /** Role mode: the users, assignments, time-off requests and policies of the workspace. */
    users?: Array<Record<string, unknown>>;
    /** Role mode: the approval requests; an APPROVED one refuses the edit and the delete of its owner's entries. */
    approvals?: Array<Record<string, unknown>>;
    assignments?: Array<Record<string, unknown>>;
    timeOffRequests?: Array<Record<string, unknown>>;
    policies?: Array<Record<string, unknown>>;
    /** Role mode: the balance grants (time-off balance assignments). */
    balanceAssignments?: Array<Record<string, unknown>>;
}

export interface MockRequest {
    method: string;
    path: string;
    status: number;
    case?: string | null;
    derived?: string;
    body?: Record<string, unknown>;
}

export interface MockClockifyServer {
    role?: { role: string; profile: string } | null;
    fixtures?: (typeof MOCK_ROLE_FIXTURES & { workspaceId: string; userId: string }) | null;
    server: Server;
    state: MockClockifyState;
    workspaceId: string;
    userId: string;
    /**
     * Every request served, in order; `case` is the matrix case that decided the answer in role mode, and `body` the
     * JSON body of a role-mode report request.
     */
    requests: MockRequest[];
    /** Role mode: the tasks of the workspace, and the workspace record that GET /workspaces/{id} returns. */
    tasks?: Array<Record<string, unknown>> | null;
    /** Role mode: the expenses recorded in the workspace. */
    expenses?: Array<Record<string, unknown>> | null;
    workspace?: (Record<string, unknown> & { workspaceSettings: Record<string, unknown> }) | null;
    listen(port?: number, host?: string): Promise<string>;
    close(): Promise<void>;
}

/**
 * The older mock server. It accepts requests that Clockify refuses, such as a second tag with the same name or an entry
 * that ends before it starts, so a green test against it says little about Clockify. Use `createClockifyEmulator`.
 */
export function createMockClockifyServer(options?: {
    workspaceId?: string;
    userId?: string;
    state?: MockClockifyState;
    onRequest?: (request: MockRequest) => void;
    /** Answer as Clockify answered this role under this settings profile in spec/evidence/role-access-matrix.json. */
    roleProfile?: { matrix: string | object; role: "owner" | "member" | "project_manager" | "team_manager"; profile?: string; now?: string };
    /** Role mode: Last-Page is false while more items follow, instead of true on every page. */
    exactLastPage?: boolean;
    /**
     * Role mode: the time zone in the current user's settings. Default UTC. A time-entry list reads `start` and `end` in
     * this zone, for the current user's entries and for another user's, as measured on 2026-12-21: each bound becomes a
     * UTC instant, and the digits of that instant are wall-clock time in this zone. `start` is inclusive and `end` is
     * exclusive.
     */
    userTimeZone?: string;
    /** A status to answer this request with (and skip its route), for a failure in the middle of a flow. */
    failRequest?: (request: { method: string | undefined; path: string }) => number | undefined;
}): MockClockifyServer;

export const MOCK_ROLE_FIXTURES: {
    projects: Record<"joined" | "hidden" | "public", { id: string; name: string }>;
    tasks: Record<"joined" | "hidden" | "public", { id: string; name: string }>;
    tag: { id: string; name: string };
    entries: Record<"own" | "other", { id: string; description: string }>;
    otherUserId: string;
    [fixture: string]: unknown;
};

export const MOCK_ROLES: readonly ["owner", "member", "project_manager", "team_manager"];
export const MOCK_PROFILES: readonly ["a", "b", "c", "d", "e", "f", "g", "h", "i"];
export function mockWorkspaceSettings(profile: string): Record<string, unknown>;
