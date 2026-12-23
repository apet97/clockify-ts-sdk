import type { RecordChange } from "../changes.js";
import { looksLikeClockifyId } from "../resolve.js";
import type { ClockifyApi } from "../src/index.js";
import type { SyncKind } from "../sync.js";

import { isRecord } from "./is-record.js";

type Check = (value: unknown) => boolean;
type Checks<T> = { [K in keyof T as string extends K ? never : number extends K ? never : K]-?: Check };
type Listed<K extends SyncKind> = NonNullable<RecordChange<K>["after"]>;

const text = (value: unknown) => typeof value === "string";
const flag = (value: unknown) => typeof value === "boolean";
const numeric = (value: unknown) => typeof value === "number" && Number.isFinite(value);
const id = (value: unknown) => text(value) && value.length === 24 && looksLikeClockifyId(value);
const optional = (check: Check): Check => value => value === undefined || check(value);
const nullable = (check: Check): Check => value => value == null || check(value);
const list = (check: Check): Check => value => Array.isArray(value) && value.every(check);
const strings = list(text);
const optionalText = optional(text);
const optionalFlag = optional(flag);
const nullableText = nullable(text);
const nullableObject = nullable(isRecord);
const records = optional(list(isRecord));

function fields<T>(checks: Checks<T>): Check {
    const entries = Object.entries<Check>(checks);
    return value => isRecord(value) && entries.every(([key, check]) => check(value[key]));
}

/**
 * A state that a reader of the feed decides by. Every other name that Clockify chooses from a list (a feature, a format, a day) only has
 * to be text: Clockify adds such names, and one new name must not stop the feed.
 */
function oneOf<T extends string>(values: Record<T, true>): Check {
    return value => text(value) && Object.hasOwn(values, value);
}

const fieldValue: Check = value => value == null || text(value) || numeric(value) || flag(value) || strings(value) || isRecord(value);
const rate = fields<ClockifyApi.OpenapiRateDto>({ amount: optional(numeric), currency: optionalText });
const nullableRate = nullable(rate);

function memberships(rateField: Check): Check {
    return optional(list(fields<ClockifyApi.MembershipDtoV1>({
        costRate: rateField, hourlyRate: rateField, targetId: optionalText, userId: optionalText,
        membershipStatus: optionalText,
        membershipType: optionalText,
    })));
}

const creationDetails = fields<{ value?: string; creators?: string[] }>({ value: optionalText, creators: optional(strings) });
const creationRule = optional(value => text(value) || creationDetails(value));
const settings = fields<NonNullable<Listed<"workspace">["workspaceSettings"]>>({
    activeBillableHours: optionalFlag, adminOnlyPages: optional(strings),
    automaticLock: nullable(fields<ClockifyApi.AutomaticLockDtoV1>({
        changeDay: optionalText, firstDay: optionalText, dayOfMonth: optional(numeric), olderThanValue: optional(numeric),
        olderThanPeriod: optionalText,
        type: optionalText,
    })),
    canSeeTimeSheet: optionalFlag, canSeeTracker: optionalFlag,
    currencyFormat: optionalText,
    defaultBillableProjects: optionalFlag,
    durationFormat: optionalText,
    entityCreationPermissions: optional(fields<ClockifyApi.EntityCreationPermissionsDtoV1>({
        whoCanCreateProjectsAndClients: creationRule, whoCanCreateTags: creationRule, whoCanCreateTasks: creationRule,
    })),
    forceDescription: optionalFlag, forceProjects: optionalFlag, forceTags: optionalFlag, forceTasks: optionalFlag,
    isProjectPublicByDefault: optionalFlag, lockTimeEntries: nullableText, lockTimeZone: nullableText,
    multiFactorEnabled: optionalFlag,
    numberFormat: optionalText,
    onlyAdminsCanChangeBillableStatus: optionalFlag, onlyAdminsCreateProject: optionalFlag,
    onlyAdminsCreateTag: optionalFlag, onlyAdminsCreateTask: optionalFlag, onlyAdminsSeeAllTimeEntries: optionalFlag,
    onlyAdminsSeeBillableRates: optionalFlag, onlyAdminsSeeDashboard: optionalFlag, onlyAdminsSeePublicProjectsEntries: optionalFlag,
    projectFavorites: optionalFlag, projectGroupingLabel: optionalText, projectLabel: optionalText, projectPickerSpecialFilter: optionalFlag,
    round: optional(fields<ClockifyApi.RoundDto>({ minutes: optionalText, round: optionalText })),
    taskLabel: optionalText, timeRoundingInReports: optionalFlag,
    timeTrackingMode: optionalText,
    trackTimeDownToSecond: optionalFlag, workingDays: optional(strings),
});

const userSettings = fields<ClockifyApi.UserSettingsDtoV1>({
    alerts: optionalFlag, approval: optionalFlag, collapseAllProjectLists: optionalFlag, dashboardPinToTop: optionalFlag,
    dashboardSelection: optionalText,
    dashboardViewType: optionalText,
    dateFormat: text, groupSimilarEntriesDisabled: optionalFlag, invoiceReminders: optionalFlag, isCompactViewOn: optionalFlag,
    lang: optionalText, longRunning: optionalFlag, multiFactorEnabled: optionalFlag, myStartOfDay: optionalText,
    onboarding: optionalFlag, projectListCollapse: optional(numeric), projectPickerTaskFilter: optionalFlag, pto: optionalFlag,
    reminders: optionalFlag, scheduledReports: optionalFlag, scheduling: optionalFlag, sendNewsletter: optionalFlag,
    showOnlyWorkingDays: optionalFlag,
    summaryReportSettings: optional(fields<ClockifyApi.SummaryReportSettingsDtoV1>({ group: text, subgroup: text })),
    theme: optionalText, timeFormat: text,
    timeTrackingManual: optionalFlag, timeZone: text, weekStart: optionalText, weeklyUpdates: optionalFlag,
});

const resetDate = fields<ClockifyApi.EstimateResetDto>({
    dayOfMonth: optional(numeric), dayOfWeek: optionalText, hour: optional(numeric), interval: optionalText,
    month: optionalText,
});
const interval = fields<ClockifyApi.DateTimeInterval>({
    start: optionalText, end: nullableText, duration: nullableText, timeZone: nullableText,
    offStart: nullable(numeric), offEnd: nullable(numeric), zonedStart: nullableText, zonedEnd: nullableText,
});

const named = { id, name: text, archived: flag, workspaceId: id };
const checks = {
    workspace: {
        id, memberships: memberships(nullableRate), costRate: nullableRate, hourlyRate: optional(rate),
        cakeOrganizationId: nullableText, imageUrl: optionalText, name: optionalText,
        currencies: optional(list(fields<ClockifyApi.CurrencyWithDefaultInfoDtoV1>({
            code: optionalText, id: optionalText, isDefault: optionalFlag,
        }))),
        featureSubscriptionType: optionalText, features: optional(strings),
        subdomain: optional(fields<ClockifyApi.WorkspaceSubdomainDtoV1>({ enabled: optionalFlag, name: nullableText })),
        workspaceSettings: optional(settings),
    },
    users: {
        id, name: text, email: optionalText, profilePicture: optionalText, roles: records,
        settings: optional(userSettings), memberships: memberships(optional(rate)),
        customFields: optional(list(fields<ClockifyApi.UserCustomFieldValueDtoV1>({
            customFieldId: optionalText, customFieldName: optionalText, customFieldType: optionalText,
            userId: optionalText, value: () => true,
        }))),
        status: oneOf<ClockifyApi.AccountStatus>({
            ACTIVE: true, PENDING_EMAIL_VERIFICATION: true, DELETED: true,
            NOT_REGISTERED: true, LIMITED: true, LIMITED_DELETED: true,
        }),
    },
    projects: {
        ...named, billable: flag, public: flag, color: optionalText, template: optionalFlag, favorite: optionalFlag,
        client: nullableObject, clientId: optionalText, clientName: optionalText, note: optionalText, currency: nullableText,
        duration: nullableText, costRate: nullableRate, hourlyRate: nullableRate, memberships: memberships(nullableRate),
        customFields: records, tasks: records, expenses: records,
        estimate: optional(fields<ClockifyApi.EstimateDtoV1>({ estimate: optionalText, type: optionalText })),
        estimateReset: nullable(resetDate),
        budgetEstimate: nullable(fields<ClockifyApi.EstimateWithOptionsDto>({
            active: optionalFlag, estimate: nullable(numeric), includeExpenses: optionalFlag,
            type: optionalText, resetOption: nullableText,
        })),
        timeEstimate: optional(fields<ClockifyApi.TimeEstimateDto>({
            active: optionalFlag, estimate: optionalText, includeNonBillable: optionalFlag,
            type: optionalText, resetOption: nullableText,
        })),
    },
    clients: {
        ...named, address: nullableText, ccEmails: nullable(strings), currencyCode: optionalText, currencyId: nullableText,
        email: nullableText, note: nullableText,
    },
    tags: named,
    tasks: {
        id, name: text, projectId: id, billable: flag, duration: nullableText, costRate: nullableRate, hourlyRate: nullableRate,
        active: optionalFlag, estimate: optionalText, budgetEstimate: nullable(numeric),
        assigneeId: nullableText, assigneeIds: optional(strings), userGroupIds: optional(strings),
        status: oneOf<ClockifyApi.TaskStatus>({ ACTIVE: true, DONE: true, ALL: true }),
    },
    timeEntries: {
        id, workspaceId: id, userId: id, billable: flag, isLocked: flag, timeInterval: interval,
        projectId: nullableText, taskId: nullableText, tagIds: nullable(strings), approvalRequestId: nullableText,
        approvalStatus: nullableText, detailedApprovalStatus: nullableText, currentApprovalLevel: nullable(numeric),
        hourlyRate: nullableRate, costRate: nullableRate, customFieldValues: records, kioskId: nullableText,
        kiosk: nullableObject, project: nullableObject, tags: records, task: nullableObject, user: nullableObject,
        description: value => value === null || text(value),
        type: oneOf<ClockifyApi.TimeEntryType>({ REGULAR: true, BREAK: true, HOLIDAY: true, TIME_OFF: true }),
    },
    customFields: {
        id, name: optionalText, description: nullableText, workspaceId: optionalText, placeholder: nullableText,
        onlyAdminCanEdit: optionalFlag, required: optionalFlag, allowedValues: optional(strings),
        entityType: optionalText,
        status: optionalText, type: optionalText, workspaceDefaultValue: fieldValue,
        projectDefaultValues: optional(list(fields<ClockifyApi.CustomFieldDefaultValue>({
            projectId: optionalText, status: optionalText, value: fieldValue,
        }))),
    },
} satisfies { [K in SyncKind]: Checks<Listed<K>> };

export function validateChangeData(kind: SyncKind, data: Readonly<Record<string, unknown>>): void {
    if (Object.entries<Check>(checks[kind]).some(([field, valid]) => !valid(data[field])) ||
        (kind === "users" && ("activeWorkspace" in data || "defaultWorkspace" in data))) {
        throw new TypeError("Invalid " + kind + " change data.");
    }
}
