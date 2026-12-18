import type { MockClockifyServer, MockClockifyState, MOCK_ROLE_FIXTURES } from "./mock-clockify-server.mjs";

export type SeedRole = "owner" | "team_manager" | "project_manager" | "member";
export type SeedProfile = "a" | "b" | "c" | "d" | "e" | "f" | "g" | "h" | "i";
export type ScenarioName = SeedRole | "dst" | "approved" | "locked" | "multiple-currencies" | "archived" | "required-custom-fields";
export const SCENARIO_NAMES: readonly ScenarioName[];

type Row = Record<string, unknown>;
// Share the SDK's structural marker without requiring the SDK. Plain fixture IDs stay valid.
type SeedId<K extends string> = string & (
    { readonly "@apet97/clockify115/id"?: never } | { readonly "@apet97/clockify115/id": K }
);
type SeedRate = Row & { amount?: number & { readonly "@apet97/clockify115/unit"?: "minor" } };
type SeedRow<K extends string> = Row & {
    hourlyRate?: SeedRate | null;
    costRate?: SeedRate | null;
    id?: SeedId<K>;
    workspaceId?: SeedId<"workspace">;
    userId?: SeedId<"user"> | null;
    clientId?: SeedId<"client"> | null;
    currencyId?: SeedId<"currency"> | null;
    projectId?: SeedId<"project"> | null;
    taskId?: SeedId<"task"> | null;
    tagId?: SeedId<"tag"> | null;
    tagIds?: readonly SeedId<"tag">[] | null;
    timeEntryId?: SeedId<"timeEntry"> | null;
    customFieldId?: SeedId<"customField"> | null;
    customFieldValues?: readonly (Row & { customFieldId?: SeedId<"customField"> })[] | null;
};
export interface WorkspaceSeed {
    projects?: readonly SeedRow<"project">[];
    clients?: readonly SeedRow<"client">[];
    tags?: readonly SeedRow<"tag">[];
    tasks?: readonly (SeedRow<"task"> & {
        assigneeId?: SeedId<"user"> | null;
        assigneeIds?: readonly SeedId<"user">[] | null;
    })[];
    customFields?: readonly SeedRow<"customField">[];
    entries?: readonly (SeedRow<"timeEntry"> & {
        timeInterval: { start: string; end?: string | null; duration?: string | null };
    })[];
}

export interface SeedWorkspaceOptions {
    /** Defaults to owner. Role names may also be selected through scenarios. */
    role?: SeedRole;
    /** Historical role-access matrix settings profile, default a. */
    profile?: SeedProfile;
    /** Fixture composition is synthetic. See the guide for measured write outcomes. */
    scenarios?: readonly ScenarioName[];
    /** Select the visible TIMEENTRY fixture for the standalone required-custom-fields scenario. Defaults to TXT. */
    customFieldType?: "TXT" | "NUMBER" | "LINK" | "DROPDOWN_SINGLE" | "DROPDOWN_MULTIPLE" | "CHECKBOX";
    /** With the locked scenario, replay a recorded cutoff. It does not move with now. */
    lockSchedule?: "fixed" | "weekly" | "monthly" | "older-than-months" | "older-than-weeks" | "older-than-days";
    /** Opt into measured rounding for summary and detailed reports. Only rounding: true changes durations. */
    reportRounding?: "nearest-10" | "nearest-15" | "up-15" | "down-15";
    /** ISO date or timestamp with an offset. Defaults to 2026-12-16T12:00:00Z. */
    now?: string;
    workspaceId?: SeedId<"workspace">;
    userId?: SeedId<"user">;
    /** Additional wire-shaped records to clone and append. Omitted IDs are generated deterministically. */
    seed?: WorkspaceSeed;
    /** IANA time zone of the primary user's profile. Defaults to UTC, or America/Los_Angeles with the dst scenario. */
    timeZone?: string;
}

export interface SeededWorkspace extends MockClockifyServer {
    role: { role: SeedRole; profile: SeedProfile };
    fixtures: typeof MOCK_ROLE_FIXTURES & { workspaceId: string; userId: string };
    workspace: NonNullable<MockClockifyServer["workspace"]>;
    tasks: Row[];
    state: MockClockifyState & { users: Row[]; approvals: Row[]; customFields: Row[]; scenarios: readonly ScenarioName[] };
}

type SeededWith<W extends string, U extends string> = SeededWorkspace & {
    workspaceId: W;
    userId: U;
    fixtures: SeededWorkspace["fixtures"] & { workspaceId: W; userId: U };
    workspace: SeededWorkspace["workspace"] & { id: W };
};

/** Supplied IDs retain their types. The seeder does not validate or brand arbitrary strings. */
export function seedWorkspace<W extends SeedId<"workspace">, U extends SeedId<"user">>(
    options: SeedWorkspaceOptions & { workspaceId: W; userId: U },
): SeededWith<W, U>;
export function seedWorkspace<W extends SeedId<"workspace">>(
    options: SeedWorkspaceOptions & { workspaceId: W },
): SeededWith<W, string>;
export function seedWorkspace<U extends SeedId<"user">>(
    options: SeedWorkspaceOptions & { userId: U },
): SeededWith<string, U>;
/** Create an isolated, unstarted mock. Call listen() for its loopback URL, then close() after use. */
export function seedWorkspace(options?: SeedWorkspaceOptions): SeededWorkspace;
