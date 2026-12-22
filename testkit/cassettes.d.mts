import type { SeedWorkspaceOptions } from "./scenarios.mjs";

type WorkspaceInput = NonNullable<SeedWorkspaceOptions["workspaceId"]>;

export interface CassetteRequest {
    path: string;
    query: Record<string, string | string[]>;
    body?: unknown;
}

export interface CassetteRow {
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
    request: CassetteRequest;
    /** Null represents a transport failure before a response was received. */
    status: number | null;
    response: unknown;
    lastPage?: boolean;
    role?: "owner" | "team_manager" | "project_manager" | "member";
    plan?: string;
}

export interface Cassette {
    schemaVersion: 1;
    workspaceIdSha256: string;
    feature: string;
    rows: CassetteRow[];
}

export interface EvidenceProjection {
    clean(value: unknown, key?: string): unknown;
    path(route: string): string;
    query(params: URLSearchParams): CassetteRequest["query"];
}

/** Use a single projector across one run to keep synthetic IDs stable. */
export function projectEvidence(workspaceId: WorkspaceInput, options?: { reports?: boolean; testWorkspace?: boolean }): EvidenceProjection;

export interface RecorderOptions {
    workspaceId: WorkspaceInput;
    /** No default transport or ambient credentials. */
    fetch: (request: Request) => Response | Promise<Response>;
    role?: CassetteRow["role"];
    plan?: "TRIAL" | "FREE" | "BASIC" | "STANDARD" | "PRO" | "ENTERPRISE" | "unknown";
    feature?: "capabilities" | "intent" | "plan" | "testkit" | "sync" | "reports" | "domain";
}

export interface Recorder {
    fetch: typeof globalThis.fetch;
    /** Returns a detached, redacted snapshot of all completed calls. */
    cassette(): Cassette;
}

export function createRecorder(options: RecorderOptions): Recorder;

export interface ReplayOptions {
    /** Optional local workspace alias. Other entities use the synthetic IDs visible in the cassette. */
    workspaceId?: WorkspaceInput;
}

export interface Replay {
    fetch: typeof globalThis.fetch;
    readonly remaining: number;
    assertDone(): void;
}

/** Accepts a JSON-loaded version 1 capture or one of the three legacy single-operation fixtures. */
export function createReplay(cassette: unknown, options?: ReplayOptions): Replay;
