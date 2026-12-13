import type { MockClockifyServer, MockClockifyState, MOCK_ROLE_FIXTURES } from "./mock-clockify-server.mjs";

export type SeedRole = "owner" | "team_manager" | "project_manager" | "member";
export type SeedProfile = "a" | "b" | "c" | "d" | "e" | "f" | "g" | "h" | "i";
export type ScenarioName = SeedRole | "dst" | "approved" | "locked" | "multiple-currencies" | "archived" | "required-custom-fields";
export const SCENARIO_NAMES: readonly ScenarioName[];

type Row = Record<string, unknown>;
type SeedRow = Row & { id?: string; workspaceId?: string };
export interface WorkspaceSeed {
    projects?: readonly SeedRow[];
    clients?: readonly SeedRow[];
    tags?: readonly SeedRow[];
    tasks?: readonly SeedRow[];
    customFields?: readonly SeedRow[];
    entries?: readonly (SeedRow & { timeInterval: { start: string; end?: string | null; duration?: string | null } })[];
}

export interface SeedWorkspaceOptions {
    /** Defaults to owner. Role names may also be selected through scenarios. */
    role?: SeedRole;
    /** Historical role-access matrix settings profile, default a. */
    profile?: SeedProfile;
    /** Fixture composition is synthetic. See the guide for measured write outcomes. */
    scenarios?: readonly ScenarioName[];
    /** ISO date or timestamp with an offset. Defaults to 2026-12-16T12:00:00Z. */
    now?: string;
    workspaceId?: string;
    userId?: string;
    /** Additional wire-shaped records to clone and append. Omitted IDs are generated deterministically. */
    seed?: WorkspaceSeed;
}

export interface SeededWorkspace extends MockClockifyServer {
    role: { role: SeedRole; profile: SeedProfile };
    fixtures: typeof MOCK_ROLE_FIXTURES & { workspaceId: string; userId: string };
    workspace: NonNullable<MockClockifyServer["workspace"]>;
    tasks: Row[];
    state: MockClockifyState & { users: Row[]; approvals: Row[]; customFields: Row[]; scenarios: readonly ScenarioName[] };
}

/** Create an isolated, unstarted mock. Call listen() for its loopback URL, then close() after use. */
export function seedWorkspace(options?: SeedWorkspaceOptions): SeededWorkspace;
