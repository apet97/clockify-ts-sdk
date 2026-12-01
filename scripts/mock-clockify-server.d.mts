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
    listen(port?: number, host?: string): Promise<string>;
    close(): Promise<void>;
}

export function createMockClockifyServer(options?: {
    workspaceId?: string;
    userId?: string;
    state?: MockClockifyState;
}): MockClockifyServer;
