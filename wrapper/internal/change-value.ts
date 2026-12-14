import type { RecordChange } from "../changes.js";
import { looksLikeClockifyId } from "../resolve.js";
import type { ClockifyApi } from "../src/index.js";
import type { SyncKind } from "../sync.js";

import { isRecord } from "./is-record.js";

type Check = (value: unknown) => boolean;
// Require a check for each declared field, including optional fields that
// might appear on a later read. Preserve API extensions on open objects.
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

function oneOf<T extends string>(values: Record<T, true>): Check {
    return value => text(value) && Object.hasOwn(values, value);
}

const day = oneOf<ClockifyApi.UsersDayOfWeek>({
    MONDAY: true, TUESDAY: true, WEDNESDAY: true, THURSDAY: true, FRIDAY: true, SATURDAY: true, SUNDAY: true,
});
const fieldType = oneOf<ClockifyApi.CustomFieldType>({
    TXT: true, NUMBER: true, DROPDOWN_SINGLE: true, DROPDOWN_MULTIPLE: true, CHECKBOX: true, LINK: true,
});
const fieldStatus = oneOf<ClockifyApi.CustomFieldStatus>({ VISIBLE: true, INVISIBLE: true, INACTIVE: true });
const fieldValue: Check = value => value == null || text(value) || numeric(value) || flag(value) || strings(value) || isRecord(value);
const rate = fields<ClockifyApi.OpenapiRateDto>({ amount: optional(numeric), currency: optionalText });
const nullableRate = nullable(rate);

function memberships(rateField: Check): Check {
    return optional(list(fields<ClockifyApi.MembershipDtoV1>({
        costRate: rateField, hourlyRate: rateField, targetId: optionalText, userId: optionalText,
        membershipStatus: optional(oneOf({ PENDING: true, ACTIVE: true, DECLINED: true, INACTIVE: true, ALL: true })),
        membershipType: optional(oneOf({ WORKSPACE: true, PROJECT: true, USERGROUP: true })),
    })));
}

const feature = oneOf<ClockifyApi.WorkspacesFeature>({
    ADD_TIME_FOR_OTHERS: true, ADMIN_PANEL: true, ALERTS: true, APPROVAL: true, AUDIT_LOG: true,
    AUTOMATIC_LOCK: true, BRANDED_REPORTS: true, BULK_EDIT: true, CUSTOM_FIELDS: true, CUSTOM_REPORTING: true,
    CUSTOM_SUBDOMAIN: true, CREATION_PERMISSIONS: true, DECIMAL_FORMAT: true, DISABLE_MANUAL_MODE: true,
    EDIT_MEMBER_PROFILE: true, EXCLUDE_NON_BILLABLE_FROM_ESTIMATE: true, EXPENSES: true, FILE_IMPORT: true,
    TIMESHEET_IMPORT: true, USER_IMPORT: true, HIDE_PAGES: true, HISTORIC_RATES: true, INVOICING: true,
    INVOICE_EMAILS: true, INVOICE_REMINDERS: true, LABOR_COST: true, LOCATIONS: true, MANAGER_ROLE: true,
    MULTI_FACTOR_AUTHENTICATION: true, PROJECT_BUDGET: true, PROJECT_TEMPLATES: true,
    GRANT_PROJECT_MANAGER_ROLE: true, PRIVATE_PROJECT_ACCESS: true, QUICKBOOKS_INTEGRATION: true,
    RECURRING_ESTIMATES: true, RECURRING_INVOICES: true, REQUIRED_FIELDS: true, SCHEDULED_REPORTS: true,
    SCHEDULING: true, SCREENSHOTS: true, SSO: true, SUMMARY_ESTIMATE: true, TARGETS_AND_REMINDERS: true,
    TASK_RATES: true, TIME_OFF: true, UNLIMITED_REPORTS: true, USER_CUSTOM_FIELDS: true,
    WHO_CAN_CHANGE_TIMEENTRY_BILLABILITY: true, BREAKS: true, KIOSK_SESSION_DURATION: true, KIOSK_PIN_REQUIRED: true,
    WHO_CAN_SEE_ALL_TIME_ENTRIES: true, WHO_CAN_SEE_PROJECT_STATUS: true, WHO_CAN_SEE_PUBLIC_PROJECTS_ENTRIES: true,
    WHO_CAN_SEE_TEAMS_DASHBOARD: true, WORKSPACE_LOCK_TIMEENTRIES: true, WORKSPACE_TIME_AUDIT: true,
    WORKSPACE_TIME_ROUNDING: true, KIOSK: true, KIOSK_SIX_DIGIT_PIN: true, KIOSK_QR_CODE: true, LIMITED_USERS: true,
    FORECASTING: true, TIME_TRACKING: true, ATTENDANCE_REPORT: true, WORKSPACE_TRANSFER: true,
    FAVORITE_ENTRIES: true, SPLIT_TIME_ENTRY: true, CLIENT_CURRENCY: true, SCHEDULING_FORECASTING: true, SCIM: true,
    UNLIMITED_USER_SEATS: true, BILLABLE_HOURS: true, PROJECT_ESTIMATE: true, CSV_EXPORT: true, XLSX_EXPORT: true,
    ONE_MONTH_RANGE_REPORTS: true, ONE_YEAR_RANGE_REPORTS: true, SHARED_REPORTS: true,
});
const creationName = oneOf<NonNullable<ClockifyApi.EntityCreationPermission["value"]>>({
    ADMINS: true, ADMINS_AND_PROJECT_MANAGERS: true, EVERYONE: true,
});
const creationDetails = fields<ClockifyApi.EntityCreationPermission>({ value: optional(creationName), creators: optional(strings) });
const creationRule = optional(value => creationName(value) || creationDetails(value));
const settings = fields<NonNullable<Listed<"workspace">["workspaceSettings"]>>({
    activeBillableHours: optionalFlag, adminOnlyPages: optional(list(oneOf({ PROJECT: true, TEAM: true, REPORTS: true }))),
    automaticLock: nullable(fields<ClockifyApi.AutomaticLockDtoV1>({
        changeDay: optional(day), firstDay: optional(day), dayOfMonth: optional(numeric), olderThanValue: optional(numeric),
        olderThanPeriod: optional(oneOf({ DAYS: true, WEEKS: true, MONTHS: true })),
        type: optional(oneOf({ WEEKLY: true, MONTHLY: true, OLDER_THAN: true })),
    })),
    canSeeTimeSheet: optionalFlag, canSeeTracker: optionalFlag,
    currencyFormat: optional(oneOf({
        CURRENCY_SPACE_VALUE: true, VALUE_SPACE_CURRENCY: true, CURRENCY_VALUE: true, VALUE_CURRENCY: true,
    })),
    defaultBillableProjects: optionalFlag,
    durationFormat: optional(oneOf({ FULL: true, COMPACT: true, DECIMAL: true })),
    entityCreationPermissions: optional(fields<ClockifyApi.EntityCreationPermissionsDtoV1>({
        whoCanCreateProjectsAndClients: creationRule, whoCanCreateTags: creationRule, whoCanCreateTasks: creationRule,
    })),
    forceDescription: optionalFlag, forceProjects: optionalFlag, forceTags: optionalFlag, forceTasks: optionalFlag,
    isProjectPublicByDefault: optionalFlag, lockTimeEntries: nullableText, lockTimeZone: nullableText,
    multiFactorEnabled: optionalFlag,
    numberFormat: optional(oneOf({ COMMA_PERIOD: true, PERIOD_COMMA: true, QUOTATION_MARK_PERIOD: true, SPACE_COMMA: true })),
    onlyAdminsCanChangeBillableStatus: optionalFlag, onlyAdminsCreateProject: optionalFlag,
    onlyAdminsCreateTag: optionalFlag, onlyAdminsCreateTask: optionalFlag, onlyAdminsSeeAllTimeEntries: optionalFlag,
    onlyAdminsSeeBillableRates: optionalFlag, onlyAdminsSeeDashboard: optionalFlag, onlyAdminsSeePublicProjectsEntries: optionalFlag,
    projectFavorites: optionalFlag, projectGroupingLabel: optionalText, projectLabel: optionalText, projectPickerSpecialFilter: optionalFlag,
    round: optional(fields<ClockifyApi.RoundDto>({ minutes: optionalText, round: optionalText })),
    taskLabel: optionalText, timeRoundingInReports: optionalFlag,
    timeTrackingMode: optional(oneOf({ DEFAULT: true, STOPWATCH_ONLY: true })),
    trackTimeDownToSecond: optionalFlag, workingDays: optional(list(day)),
});

const userSettings = fields<ClockifyApi.UserSettingsDtoV1>({
    alerts: optionalFlag, approval: optionalFlag, collapseAllProjectLists: optionalFlag, dashboardPinToTop: optionalFlag,
    dashboardSelection: optional(oneOf({ ME: true, TEAM: true })),
    dashboardViewType: optional(oneOf({ PROJECT: true, BILLABILITY: true })),
    dateFormat: text, groupSimilarEntriesDisabled: optionalFlag, invoiceReminders: optionalFlag, isCompactViewOn: optionalFlag,
    lang: optionalText, longRunning: optionalFlag, multiFactorEnabled: optionalFlag, myStartOfDay: optionalText,
    onboarding: optionalFlag, projectListCollapse: optional(numeric), projectPickerTaskFilter: optionalFlag, pto: optionalFlag,
    reminders: optionalFlag, scheduledReports: optionalFlag, scheduling: optionalFlag, sendNewsletter: optionalFlag,
    showOnlyWorkingDays: optionalFlag,
    summaryReportSettings: optional(fields<ClockifyApi.SummaryReportSettingsDtoV1>({ group: text, subgroup: text })),
    theme: optional(oneOf({ DARK: true, DEFAULT: true })), timeFormat: oneOf({ HOUR12: true, HOUR24: true }),
    timeTrackingManual: optionalFlag, timeZone: text, weekStart: optional(day), weeklyUpdates: optionalFlag,
});

const estimateType = optional(oneOf({ AUTO: true, MANUAL: true }));
const reset = oneOf<NonNullable<ClockifyApi.TimeEstimateDto["resetOption"]>>({ WEEKLY: true, MONTHLY: true, YEARLY: true });
const resetDate = fields<ClockifyApi.EstimateResetDto>({
    dayOfMonth: optional(numeric), dayOfWeek: optional(day), hour: optional(numeric), interval: optional(reset),
    month: optional(oneOf({
        JANUARY: true, FEBRUARY: true, MARCH: true, APRIL: true, MAY: true, JUNE: true, JULY: true, AUGUST: true,
        SEPTEMBER: true, OCTOBER: true, NOVEMBER: true, DECEMBER: true,
    })),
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
        featureSubscriptionType: optionalText, features: optional(list(feature)),
        subdomain: optional(fields<ClockifyApi.WorkspaceSubdomainDtoV1>({ enabled: optionalFlag, name: nullableText })),
        workspaceSettings: optional(settings),
    },
    users: {
        id, name: text, email: optionalText, profilePicture: optionalText, roles: records,
        settings: optional(userSettings), memberships: memberships(optional(rate)),
        customFields: optional(list(fields<ClockifyApi.UserCustomFieldValueDtoV1>({
            customFieldId: optionalText, customFieldName: optionalText, customFieldType: optional(fieldType),
            userId: optionalText, value: () => true, // The generated DTO deliberately leaves this JSON value open.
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
        estimate: optional(fields<ClockifyApi.EstimateDtoV1>({ estimate: optionalText, type: estimateType })),
        estimateReset: optional(resetDate),
        budgetEstimate: nullable(fields<ClockifyApi.EstimateWithOptionsDto>({
            active: optionalFlag, estimate: optional(numeric), includeExpenses: optionalFlag,
            type: estimateType, resetOption: optional(reset),
        })),
        timeEstimate: optional(fields<ClockifyApi.TimeEstimateDto>({
            active: optionalFlag, estimate: optionalText, includeNonBillable: optionalFlag,
            type: estimateType, resetOption: nullable(reset),
        })),
    },
    clients: {
        ...named, address: nullableText, ccEmails: nullable(strings), currencyCode: optionalText, currencyId: nullableText,
        email: nullableText, note: nullableText,
    },
    tags: named,
    tasks: {
        id, name: text, projectId: id, billable: flag, duration: nullableText, costRate: nullableRate, hourlyRate: nullableRate,
        active: optionalFlag, estimate: optionalText, budgetEstimate: optional(numeric),
        assigneeId: nullableText, assigneeIds: optional(strings), userGroupIds: optional(strings),
        status: oneOf<ClockifyApi.TaskStatus>({ ACTIVE: true, DONE: true, ALL: true }),
    },
    timeEntries: {
        id, workspaceId: id, userId: id, billable: flag, isLocked: flag, timeInterval: interval,
        projectId: nullableText, taskId: nullableText, tagIds: nullable(strings), approvalRequestId: nullableText,
        hourlyRate: nullableRate, costRate: nullableRate, customFieldValues: records, kioskId: nullableText,
        kiosk: nullableObject, project: nullableObject, tags: records, task: nullableObject, user: nullableObject,
        // A submitted entry can have no description. A missing required
        // property is still malformed and must not advance the mirror.
        description: value => value === null || text(value),
        type: oneOf<ClockifyApi.TimeEntry["type"]>({ REGULAR: true, BREAK: true, TIMEOFF: true, HOLIDAY: true, OVERTIME: true }),
    },
    customFields: {
        id, name: optionalText, description: nullableText, workspaceId: optionalText, placeholder: optionalText,
        onlyAdminCanEdit: optionalFlag, required: optionalFlag, allowedValues: optional(strings),
        entityType: optional(oneOf<ClockifyApi.CustomFieldEntityType>({ TIMEENTRY: true, USER: true })),
        status: optional(fieldStatus), type: optional(fieldType), workspaceDefaultValue: fieldValue,
        projectDefaultValues: optional(list(fields<ClockifyApi.CustomFieldDefaultValue>({
            projectId: optionalText, status: optional(fieldStatus), value: fieldValue,
        }))),
    },
} satisfies { [K in SyncKind]: Checks<Listed<K>> };

// The scanner removes account preferences on ingress. A storage adapter
// must not reintroduce those references on either side of a transition.
export function validateChangeData(kind: SyncKind, data: Readonly<Record<string, unknown>>): void {
    if (Object.entries<Check>(checks[kind]).some(([field, valid]) => !valid(data[field])) ||
        (kind === "users" && ("activeWorkspace" in data || "defaultWorkspace" in data))) {
        throw new TypeError("Invalid " + kind + " change data.");
    }
}
