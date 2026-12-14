import type { RecordChange } from "../changes.js";
import { looksLikeClockifyId } from "../resolve.js";
import type { ClockifyApi } from "../src/index.js";
import type { SyncKind } from "../sync.js";

import { isRecord } from "./is-record.js";

type Check = (value: unknown) => boolean;
type Checks<T> = { [K in keyof T as undefined extends T[K] ? never : K]: Check } & Partial<Record<keyof T, Check>>;
const text = (value: unknown) => typeof value === "string";
const flag = (value: unknown) => typeof value === "boolean";
const optional = (check: Check): Check => value => value === undefined || check(value);
const nullable = (check: Check): Check => value => value == null || check(value);
const nullableText = nullable(text);
const nullableObject = nullable(isRecord);
const id = (value: unknown) => text(value) && value.length === 24 && looksLikeClockifyId(value);
const interval = (value: unknown) => isRecord(value) &&
    (value.start === undefined || text(value.start)) &&
    (value.end == null || text(value.end)) && (value.duration == null || text(value.duration));
const rate = nullable(value => isRecord(value) && (value.amount === undefined || typeof value.amount === "number") &&
    (value.currency === undefined || text(value.currency)));
const memberships = optional(value => Array.isArray(value) && value.every((row: unknown) =>
    isRecord(row) && rate(row.costRate) && rate(row.hourlyRate)));

function oneOf<T extends string>(values: Record<T, true>): Check {
    return value => text(value) && Object.hasOwn(values, value);
}

// The generated clients return JSON without runtime validation. Keep the
// required fields tied to the public projection as the wire types evolve.
const named = { id, name: text, archived: flag, workspaceId: id };
const resetOption = nullable(oneOf<NonNullable<ClockifyApi.TimeEstimateDto["resetOption"]>>({
    WEEKLY: true, MONTHLY: true, YEARLY: true,
}));
const checks = {
    workspace: {
        id, memberships, costRate: rate, cakeOrganizationId: nullableText,
        subdomain: optional(value => isRecord(value) && nullableText(value.name)),
        workspaceSettings: optional(value => isRecord(value) && nullableObject(value.automaticLock) &&
            nullableText(value.lockTimeEntries) && nullableText(value.lockTimeZone)),
    },
    users: {
        id, name: text, email: optional(text), status: oneOf<ClockifyApi.AccountStatus>({
            ACTIVE: true, PENDING_EMAIL_VERIFICATION: true, DELETED: true,
            NOT_REGISTERED: true, LIMITED: true, LIMITED_DELETED: true,
        }),
    },
    projects: {
        ...named, billable: flag, public: flag, color: optional(text), template: optional(flag),
        duration: nullableText, costRate: rate, hourlyRate: rate, memberships,
        budgetEstimate: nullableObject,
        timeEstimate: optional(value => isRecord(value) && resetOption(value.resetOption)),
    },
    clients: named,
    tags: named,
    tasks: {
        id, name: text, projectId: id, billable: flag, duration: nullableText, costRate: rate, hourlyRate: rate,
        assigneeId: nullableText,
        status: oneOf<ClockifyApi.TaskStatus>({ ACTIVE: true, DONE: true, ALL: true }),
    },
    timeEntries: {
        id, workspaceId: id, userId: id, billable: flag, isLocked: flag, timeInterval: interval,
        // A submitted entry can have no description. A missing required
        // property is still malformed and must not advance the mirror.
        description: value => value === null || text(value),
        type: oneOf<ClockifyApi.TimeEntry["type"]>({ REGULAR: true, BREAK: true, TIMEOFF: true, HOLIDAY: true, OVERTIME: true }),
    },
    customFields: { id, description: nullableText },
} satisfies { [K in SyncKind]: Checks<NonNullable<RecordChange<K>["after"]>> };

// The scanner removes account preferences on ingress. A storage adapter
// must not reintroduce those references on either side of a transition.
export function validateChangeData(kind: SyncKind, data: Readonly<Record<string, unknown>>): void {
    if (Object.entries<Check>(checks[kind]).some(([field, valid]) => !valid(data[field])) ||
        (kind === "users" && ("activeWorkspace" in data || "defaultWorkspace" in data))) {
        throw new TypeError("Invalid " + kind + " change data.");
    }
}
