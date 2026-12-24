import type { SeedRole, SeedWorkspaceOptions, SeededWorkspace, WorkspaceSeed } from "./scenarios.mjs";
import type { MockRequest } from "./mock-clockify-server.mjs";

type EmulatorRow = Record<string, unknown>;
/** The local server roles, plus the admin and combined manager accounts recorded with an API key. */
export type EmulatorRole = SeedRole | "admin" | "team_manager+project_manager";
type WorkspaceId = NonNullable<SeedWorkspaceOptions["workspaceId"]>;
type UserId = NonNullable<SeedWorkspaceOptions["userId"]>;

export interface EmulatorContext {
    readonly role?: EmulatorRole;
    readonly plan?: string;
    /** Opt in only for a 30-field SDK 0.11 recording. Leave unset for workspace responses. */
    readonly recordedSettings?: "0.11";
    readonly settings?: Readonly<EmulatorRow>;
    readonly userId?: UserId;
    readonly region?: string;
    readonly tokenType?: "apiKey" | "addonToken";
    readonly entity?: object;
    readonly historical?: { readonly profile: string; readonly case: string };
}

type DerivedRule = "disabled-module" | "refused-role" | "required-field" | "entry-policy";
type RoleEvidence = {
    readonly status: "supported" | "restricted";
    readonly evidence: "observed" | "derived" | "documented" | "inferred";
    readonly source: string;
    readonly corroboratingCase?: string;
    readonly derivedRule?: DerivedRule;
    readonly derivedFrom?: readonly string[];
};

export interface EmulatorPrediction {
    readonly action?: string;
    readonly entity?: Readonly<EmulatorRow & { targetRole?: "admin" | "owner" | "other" }>;
    readonly status: "supported" | "restricted" | "unknown";
    /** Null when an observed HTTP result is unavailable. */
    readonly http: number | null;
    readonly code: number | null;
    readonly evidence: RoleEvidence["evidence"] | "none";
    readonly rule?: DerivedRule;
    readonly derivedFrom?: readonly string[];
    readonly source?: string;
    /** Recording of the HTTP reply when the permission is inferred for an admin or a combined role. */
    readonly httpSource?: string;
    /** Earlier read or update that confirmed the training target for an owner DELETE. */
    readonly entryReceiptSource?: string;
    readonly reason?: string;
    /** With status `unknown`: what decided it, when one thing did. See `EmulatorRefusal.parameter`. */
    readonly parameter?: string;
    /** With status `unknown`: what the emulator answers instead. See `EmulatorRefusal.closest`. */
    readonly closest?: readonly string[];
    readonly recovery?: string;
    readonly requiredPlan?: string;
    readonly requiredFeatures?: readonly string[];
    /** Available when the bundled SDK matcher explains the settings comparison. */
    readonly match?: {
        readonly plan: {
            readonly supplied: string | null;
            readonly normalized: string | null;
            readonly recorded?: string;
            readonly source?: string;
            readonly recordedSource?: string;
            readonly inheritanceSource?: string;
        };
        readonly recordedCase?: string;
        readonly combinedRoles?: Readonly<Record<string, string>>;
        readonly combinedEvidence?: Readonly<Record<string, RoleEvidence>>;
        readonly derivedRule?: DerivedRule;
        readonly derivedFrom?: readonly string[];
        readonly mediatedSettings?: Readonly<Record<string, string>>;
        readonly corroboratingCase?: string;
        readonly callerSettingsSource?: string;
        readonly ownerCreationPolicy?: string;
        readonly creationControls?: { readonly disabled: string; readonly enabled: string };
        readonly matchedSettings: readonly string[];
        readonly ignoredSettings: Readonly<Record<string, string>>;
        readonly relevantSettings: Readonly<Record<string, string>>;
        readonly blockedSettings: readonly string[];
        readonly unrecordedSettings?: readonly string[];
        readonly omittedMetadata?: readonly string[];
    };
}

/** No state change, quota charge, request dispatch or simulated body. */
export function predictClockifyResponse(action: string, context: EmulatorContext): EmulatorPrediction;

export type EmulatorScope = {
    kiosk?: boolean;
    managerBillableEdit?: boolean;
    managerEntryVisibility?: "all" | "public" | "own";
    teamManagerCreation?: boolean;
} & (
    | { managedUser?: never; userId?: never }
    /** The managed user is the target, separate from the caller's own userId. */
    | { managedUser: boolean; userId: UserId }
);

export interface EmulatorSeed extends WorkspaceSeed {
    readonly users?: readonly (EmulatorRow & { id: UserId })[];
    /**
     * What the workspace keeps about a member, keyed by roster user ID, separate from users.list: the person's own working week and the
     * saved text field value. Attendance reports and week groups read that week too. Without a row, or a value, the workspace's applies.
     */
    readonly memberProfiles?: readonly ({ id: UserId; weekStart?: string | null; workCapacity?: string | null; workingDays?: readonly string[] | null } &
        ({ customFieldId: string; value: string } | { customFieldId?: never; value?: never }))[];
    /** Time-off requests with the fields that Clockify returns, and the balances that a policy gives to a user. */
    readonly timeOffRequests?: readonly (EmulatorRow & { id: string; policyId: string; userId: UserId })[];
    readonly balanceAssignments?: readonly { id: string; policyId: string; userId: UserId; balance: number }[];
    readonly approvals?: readonly (EmulatorRow & { id: string })[];
    readonly assignments?: readonly (EmulatorRow & { id: string; userId: UserId; projectId: string })[];
    readonly expenses?: readonly (EmulatorRow & { id: string })[];
    readonly expenseCategories?: readonly (EmulatorRow & { id: string; name: string; archived: boolean })[];
    readonly invoices?: readonly (EmulatorRow & { id: string })[];
    readonly webhooks?: readonly (EmulatorRow & { id: string })[];
    /** The time-entry templates of all local callers. An empty list says that no caller has one. */
    readonly templates?: readonly (EmulatorRow & { id: string; name: string; userId: UserId })[];
    readonly holidays?: readonly (EmulatorRow & { id: string; name: string })[];
    readonly policies?: readonly (EmulatorRow & { id: string; name: string; archived: boolean })[];
    readonly groups?: readonly (EmulatorRow & { id: string; name: string; userIds: readonly UserId[] })[];
    readonly sharedReports?: readonly (EmulatorRow & {
        id: string; name: string | null; userId: UserId; type: "SUMMARY" | "DETAILED" | "WEEKLY" | "EXPENSE_DETAILED"; isPublic: boolean;
        visibleToUsers: null | readonly UserId[]; visibleToUserGroups: null | readonly string[];
    })[];
}

export interface EmulatorRequestContext extends Omit<EmulatorContext, "entity" | "historical"> {
    readonly role: EmulatorRole;
    readonly settings: Readonly<EmulatorRow>;
    readonly workspaceId: WorkspaceId;
    /** Local dispatch instant with UTC offset. Needed to reproduce a measured Force timer start. */
    readonly now?: string;
    /** This caller's successful read or update of the same entry. Local fetch records these automatically. */
    readonly entryReceipt?: {
        readonly method: "GET" | "PUT" | "PATCH";
        readonly status: 200;
        readonly entry: NonNullable<WorkspaceSeed["entries"]>[number];
    };
    readonly scope?: EmulatorScope;
    readonly seed?: EmulatorSeed;
}

export interface EmulatorWireRequest {
    readonly method: string;
    readonly path: string;
    readonly query?: Readonly<Record<string, string | readonly string[]>>;
    readonly body?: unknown;
}

/** Derive a decision only from the request, workspace and known records. */
export function predictClockifyRequest(request: EmulatorWireRequest, context: EmulatorRequestContext): EmulatorPrediction;
/** Return a fresh unlocked snapshot. The recording format is separate from the settings object. */
export function emulatorSettings(options?: Pick<EmulatorContext, "recordedSettings">): EmulatorRow;
export interface ReadAfterWriteSample {
    readonly resource: EmulatorResource;
    /** Actor-mode series distinguish each writer. The reader was the owner. */
    readonly writer?: SeedRole;
    readonly createRow: number;
    readonly readRow: number;
    /** The last unconfirmed GET's dispatch minus POST receipt, or zero. */
    readonly lowerBoundMs: number;
    /** GET receipt minus POST receipt, including pacing and network time. */
    readonly upperBoundMs: number;
    readonly misses: readonly { readonly row: number; readonly status: 400 | 404; readonly lowerBoundMs: number }[];
}
export function parseReadAfterWrite(recording: unknown): readonly ReadAfterWriteSample[];
/** Timing of owner-visible totals after a completed one-minute POST or DELETE. */
export interface TotalVisibilitySample {
    readonly resource: "projects" | "tasks";
    readonly operation: "create" | "delete";
    /** Whether the minute was linked to the task as well as its project. */
    readonly linked: boolean;
    readonly writeRow: number;
    readonly readRow: number;
    /** Unsettled detail GET row indexes, including successful HTTP responses. */
    readonly misses: readonly number[];
    readonly lowerBoundMs: number;
    readonly upperBoundMs: number;
}
/** A saved minute stayed invisible throughout a full observation window. No delay is imputed. */
export interface UnfinishedTotal {
    readonly resource: "projects" | "tasks";
    readonly operation: "create";
    readonly linked: true;
    readonly writeRow: number;
    readonly misses: readonly number[];
    readonly lowerBoundMs: number;
}
/** Completed observations only. See emulatorEvidence().totals for unfinished measurements. */
export function parseTotalVisibility(recording: unknown): readonly TotalVisibilitySample[];
export function emulatorEvidence(): {
    readonly sources: readonly { readonly file: string; readonly sha256: string }[];
    readonly timing: readonly { readonly file: string; readonly sha256: string; readonly samples: readonly ReadAfterWriteSample[] }[];
    readonly totals: readonly {
        readonly file: string;
        readonly sha256: string;
        readonly samples: readonly TotalVisibilitySample[];
        readonly unfinished: readonly UnfinishedTotal[];
    }[];
    /** SDK observation count, before request-specific entry and custom field controls. */
    readonly cases: number;
    readonly historicalScenarios: number;
};

export type EmulatorResource = "projects" | "clients" | "tags" | "tasks" | "timeEntries";
export interface EmulatorRateLimit {
    readonly limit: number;
    readonly windowMs: number;
}

type RequestFault = { readonly operation?: string } & (
    | { readonly kind: "clockify-429"; readonly retryAfter?: number }
    | { readonly kind: "proxy-429" }
    | { readonly kind: "before-write" | "after-write"; readonly status?: number }
    /** Any admitted request, read or write, fails with a 5xx (default 500) before it commits. */
    | { readonly kind: "server-error"; readonly status?: number }
    | { readonly kind: "disconnect-after-write" }
    /** The write commits, then fetch rejects with a TimeoutError. A loopback reply never arrives. */
    | { readonly kind: "timeout-after-write" }
    /** 401 before admission, quota or any other fault. */
    | { readonly kind: "expired-token" }
    | { readonly kind: "repeat-page" | "skip-page"; readonly page?: number }
    /** A short page with Last-Page false. Rows keeps that many (default half the page size, always fewer than a full page). */
    | { readonly kind: "partial-page"; readonly page?: number; readonly rows?: number }
);

export type EmulatorPlan = "FREE" | "TRIAL" | "BASIC" | "STANDARD" | "PRO" | "ENTERPRISE";
/** The name of a plan as a workspace shows it in featureSubscriptionType, such as ENTERPRISE_YEAR_2021. */
export type EmulatorPlanName = EmulatorPlan | `${Exclude<EmulatorPlan, "TRIAL">}_${string}`;

/** A live switch. configure() validates the whole patch before it changes anything. */
export interface EmulatorEnvironmentPatch {
    /** Changes plan gates and, unless the test fixed rateLimit, the modeled quota. The workspace shows this name. */
    readonly plan?: EmulatorPlanName;
    /** Merged into the primary caller's workspace settings. */
    readonly settings?: Readonly<EmulatorRow>;
    /** Replaces workspace currencies. Exactly one is the default; an existing code keeps its ID. */
    readonly currencies?: readonly { readonly code: string; readonly isDefault?: boolean }[];
    /** The primary caller's IANA zone, stamped on the entries it writes. */
    readonly timeZone?: string;
    /** Synthetic read lag per resource in milliseconds. Zero turns it off. */
    readonly lag?: Partial<Record<EmulatorResource, number>>;
    readonly token?: "valid" | "expired";
    /** refuse (default) answers a plan gate with the recorded or the inferred refusal of Clockify, or a local 501 where neither exists; abstain always answers a local 501. */
    readonly planGates?: "abstain" | "refuse";
    /**
     * recorded (default) answers only contexts a recording covers. model also answers others from the
     * behaviour model's observed outcomes when every matching outcome agrees; those replies are synthetic.
     */
    readonly decisions?: "recorded" | "model";
}

export interface EmulatorEnvironment {
    readonly role: EmulatorRole;
    /** The plan that decides, without the billing period: ENTERPRISE for ENTERPRISE_YEAR_2021. */
    readonly plan: string;
    readonly tokenType: "apiKey" | "addonToken";
    readonly region: string;
    readonly timeZone: string | null;
    readonly currencies: readonly { readonly id: string; readonly code: string; readonly isDefault: boolean }[];
    readonly rateLimit: EmulatorRateLimit | false;
    readonly token: "valid" | "expired";
    readonly planGates: "abstain" | "refuse";
    readonly decisions: "recorded" | "model";
    readonly settings: EmulatorRow;
}

/**
 * Whose requests a fault may hit. `addon`: requests that send `X-Addon-Token` (the add-on's installation or user
 * tokens). `user`: requests without one, such as a person's API key or `asUser(...).fetch`. `any` (the default): both.
 */
export type EmulatorFaultCaller = "any" | "addon" | "user";

/** Each fault applies to a bounded number of matching requests. */
export type EmulatorFault = { readonly remaining: number; readonly caller?: EmulatorFaultCaller } & (
    | RequestFault
    | { readonly kind: "not-visible"; readonly resource: EmulatorResource; readonly status?: 400 | 404 }
    | { readonly kind: "stale-rates" }
);

export interface ClockifyEmulatorOptions extends Partial<EmulatorRequestContext>,
    Pick<SeedWorkspaceOptions, "lockSchedule" | "customFieldType"> {
    readonly scenarios?: readonly ("locked" | "approved" | "archived" | "required-custom-fields")[];
    /** IANA time zone of the primary caller's profile. An add-on component token carries no time zone claim; read the zone from the user's settings. Defaults to UTC. */
    readonly timeZone?: string;
    /** Three-letter code of the workspace default currency. Seeded amounts in the previous default are relabelled, not converted. Defaults to USD. */
    readonly currency?: string;
    readonly faults?: readonly EmulatorFault[];
    /** Synthetic read lag. Writes change authoritative state immediately. */
    readonly visibilityDelayMs?: Partial<Record<EmulatorResource, number>>;
    /** Cycle recorded upper bounds for creates. An explicit resource delay takes precedence. */
    readonly readAfterWrite?: "upper-bound" | "actor-upper-bound";
    /** Independent measured delays for project and task totals on owner-created minutes. */
    readonly totalVisibility?: "upper-bound";
    /**
     * Defaults to the documented quota for one caller. The clock moves only with `advance`, so the 20 requests per second of the default plan are 20 for
     * the whole test. `false` turns the limit off.
     */
    readonly rateLimit?: boolean | EmulatorRateLimit;
    readonly planGates?: "abstain" | "refuse";
    readonly decisions?: "recorded" | "model";
    /** Local receiver only. Hook URLs are never contacted. */
    readonly onWebhook?: (request: Request) => Response | Promise<Response>;
    /** A delay for each retry after a failed attempt. An empty list disables retries. Without the option: 1, 11 and 31 minutes, then 72 hours. */
    readonly webhookRetryMs?: readonly number[];
}

export interface EmulatorEvent {
    readonly id: string;
    readonly webhookId: string;
    readonly eventType: string;
    readonly requestBody: string;
    readonly status: "PENDING" | "SUCCEEDED" | "RETRYING" | "FAILED" | "CANCELLED";
    readonly attempts: readonly { readonly id: string; readonly at: number; readonly statusCode: number }[];
    /** Virtual epoch milliseconds of the next scheduled attempt, while one is scheduled. */
    readonly dueAt?: number;
}

/**
 * Why the emulator has no measured answer for a request. Each HTTP 501 body holds these fields next to
 * `code: "emulator_unknown"` and `message`, and the request log holds them as `refusal`.
 */
export interface EmulatorRefusal {
    /** The operation, such as `timeEntries.listForUser`, also in the `X-Clockify-Emulator-Operation` header. Null when the request matches none. */
    readonly operation: string | null;
    /**
     * What decided the refusal, when one thing did: `query.<name>`, `body.<field>`, `path.<name>`, `header.<name>`,
     * `settings.<key>`, `scope.<key>`, `seed.<table>` (a seed record that lacks something), `role` or `plan`.
     */
    readonly parameter: string | null;
    /** One or more sentences that say what the emulator has a recording for and what in this request is outside it. */
    readonly reason: string;
    /** What the emulator answers instead, in the vocabulary of `parameter`. Present only when a table of the emulator gives it. */
    readonly closest?: readonly string[];
}

/** The body of the emulator's HTTP 501. `message` names the operation and the parameter, then gives the reason. */
export interface EmulatorRefusalBody extends EmulatorRefusal {
    readonly code: "emulator_unknown";
    readonly message: string;
}

export interface ClockifyEmulator extends Omit<SeededWorkspace, "state" | "role" | "requests"> {
    readonly role: EmulatorRole;
    readonly settings: EmulatorRow;
    /** Forward with settings when replaying a built-in lock fixture in a predictor. */
    readonly recordedSettings?: "0.11";
    readonly scope: EmulatorScope;
    readonly state: SeededWorkspace["state"] & {
        assignments: EmulatorRow[];
        templates?: EmulatorRow[];
        holidays: EmulatorRow[];
        policies: EmulatorRow[];
        memberProfiles: Array<NonNullable<EmulatorSeed["memberProfiles"]>[number]>;
        balanceAssignments: Array<NonNullable<EmulatorSeed["balanceAssignments"]>[number]>;
        tasks: EmulatorRow[]; webhooks: EmulatorRow[]; expenses: EmulatorRow[]; expenseCategories: EmulatorRow[]; groups: EmulatorRow[]; sharedReports: EmulatorRow[];
    };
    readonly requests: Array<MockRequest & {
        action: string; at: number; role: EmulatorRole; userId: UserId; kind: "observed" | "unknown" | "synthetic"; source?: string;
        httpSource?: string; entryReceiptSource?: string;
        /** The seconds that the answer names in `Retry-After`, on an answer with that header. */
        retryAfter?: number;
        /** Present on each refusal (`kind: "unknown"`). */
        refusal?: EmulatorRefusal;
    }>;
    readonly events: readonly EmulatorEvent[];
    readonly rateLimit: EmulatorRateLimit | false;
    /** Queue a fault on the shared workspace without changing any record. */
    inject(fault: EmulatorFault): void;
    /** Drop the queued faults that match, or every queued fault, and return how many were dropped. */
    clearFaults(match?: (fault: EmulatorFault) => boolean): number;
    /** Switch plan, settings, currencies, time zone, lag, token state or plan gates on the live emulator. */
    configure(patch: EmulatorEnvironmentPatch): EmulatorEnvironment;
    /** A snapshot of the current environment. */
    environment(): EmulatorEnvironment;
    /** The plans with a modeled quota. */
    readonly plans: readonly EmulatorPlan[];
    /** Bind a roster member holding this role, adding one when needed, with the primary caller's settings by default. The emulator's own role takes no other settings or scope. */
    asRole(role: EmulatorRole, options?: Partial<Pick<EmulatorRequestContext, "settings" | "scope" | "recordedSettings">>): {
        readonly role: EmulatorRole;
        readonly userId: string;
        readonly fetch: typeof globalThis.fetch;
    };
    /** Epoch milliseconds on the local deterministic clock. */
    now(): number;
    /** Advance the virtual clock and run all due local deliveries in order. */
    advance(ms: number): Promise<void>;
    /** Bind a local roster member using the settings visible to that caller. */
    asUser<U extends UserId>(userId: U, options: Pick<EmulatorRequestContext, "settings" | "scope" | "recordedSettings">): {
        readonly role: EmulatorRole;
        readonly userId: U;
        readonly fetch: typeof globalThis.fetch;
    };
    readonly fetch: typeof globalThis.fetch;
}

type EmulatorWithIds<W extends string, U extends string> = ClockifyEmulator & {
    workspaceId: W;
    userId: U;
    fixtures: ClockifyEmulator["fixtures"] & { workspaceId: W; userId: U };
    workspace: ClockifyEmulator["workspace"] & { id: W };
};

/** Preserve supplied ID brands. Locally generated IDs are plain strings. */
export function createClockifyEmulator<W extends WorkspaceId, U extends UserId>(
    options: ClockifyEmulatorOptions & { workspaceId: W; userId: U },
): EmulatorWithIds<W, U>;
export function createClockifyEmulator<W extends WorkspaceId>(
    options: ClockifyEmulatorOptions & { workspaceId: W },
): EmulatorWithIds<W, string>;
export function createClockifyEmulator<U extends UserId>(
    options: ClockifyEmulatorOptions & { userId: U },
): EmulatorWithIds<string, U>;
export function createClockifyEmulator(options?: ClockifyEmulatorOptions): ClockifyEmulator;
