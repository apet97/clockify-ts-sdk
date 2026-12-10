import type { Server } from "node:http";

export interface MockClockifyState {
    tags: Array<Record<string, unknown>>;
    clients: Array<Record<string, unknown>>;
    projects: Array<Record<string, unknown>>;
    entries: Array<Record<string, unknown>>;
    invoices: Array<Record<string, unknown>>;
    lastInvoicePut: Record<string, unknown> | null;
    /** Role mode: the users, approval requests, assignments, time-off requests and policies of the workspace. */
    users?: Array<Record<string, unknown>>;
    approvals?: Array<Record<string, unknown>>;
    assignments?: Array<Record<string, unknown>>;
    timeOffRequests?: Array<Record<string, unknown>>;
    policies?: Array<Record<string, unknown>>;
}

export interface MockClockifyServer {
    server: Server;
    state: MockClockifyState;
    workspaceId: string;
    userId: string;
    /** Every request served, in order; `case` is the matrix case that decided the answer in role mode. */
    requests: Array<{ method: string; path: string; status: number; case?: string | null }>;
    /** Role mode: the tasks of the workspace, and the workspace record that GET /workspaces/{id} returns. */
    tasks?: Array<Record<string, unknown>> | null;
    /** Role mode: the expenses recorded in the workspace. */
    expenses?: Array<Record<string, unknown>> | null;
    workspace?: (Record<string, unknown> & { workspaceSettings: Record<string, unknown> }) | null;
    listen(port?: number, host?: string): Promise<string>;
    close(): Promise<void>;
}

export function createMockClockifyServer(options?: {
    workspaceId?: string;
    userId?: string;
    state?: MockClockifyState;
    /** Answer as Clockify answered this role under this settings profile in spec/evidence/role-access-matrix.json. */
    roleProfile?: { matrix: string | object; role: "owner" | "member" | "project_manager" | "team_manager"; profile?: string; now?: string };
    /** Role mode: Last-Page is false while more items follow, instead of true on every page. */
    exactLastPage?: boolean;
    /** A status to answer this request with (and skip its route), for a failure in the middle of a flow. */
    failRequest?: (request: { method: string | undefined; path: string }) => number | undefined;
}): MockClockifyServer;

export const MOCK_ROLE_FIXTURES: {
    projects: Record<"joined" | "hidden" | "public", { id: string; name: string }>;
    tasks: Record<"joined" | "hidden" | "public", { id: string; name: string }>;
    tag: { id: string; name: string };
    otherUserId: string;
    [fixture: string]: unknown;
};
