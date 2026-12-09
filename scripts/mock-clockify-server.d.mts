import type { Server } from "node:http";

export interface MockClockifyState {
    tags: Array<Record<string, unknown>>;
    clients: Array<Record<string, unknown>>;
    projects: Array<Record<string, unknown>>;
    entries: Array<Record<string, unknown>>;
    invoices: Array<Record<string, unknown>>;
    lastInvoicePut: Record<string, unknown> | null;
}

export interface MockClockifyServer {
    server: Server;
    state: MockClockifyState;
    workspaceId: string;
    userId: string;
    /** Every request served, in order; `case` is the matrix case that decided the answer in role mode. */
    requests: Array<{ method: string; path: string; status: number; case?: string | null }>;
    listen(port?: number, host?: string): Promise<string>;
    close(): Promise<void>;
}

export function createMockClockifyServer(options?: {
    workspaceId?: string;
    userId?: string;
    state?: MockClockifyState;
    /** Answer as Clockify answered this role under this settings profile in spec/evidence/role-access-matrix.json. */
    roleProfile?: { matrix: string | object; role: "owner" | "member" | "project_manager" | "team_manager"; profile?: string; now?: string };
}): MockClockifyServer;

export const MOCK_ROLE_FIXTURES: {
    projects: Record<"joined" | "hidden" | "public", { id: string; name: string }>;
    tasks: Record<"joined" | "hidden" | "public", { id: string; name: string }>;
    tag: { id: string; name: string };
    [fixture: string]: unknown;
};
