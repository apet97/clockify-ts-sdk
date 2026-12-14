import type { CapabilityEntity } from "../capabilities.js";
import { SHARED_REPORT_TYPES } from "../requests.js";
import { looksLikeClockifyId } from "../resolve.js";
import { CHANGE_TRACKER_DOCUMENT_TYPES } from "../src/api/types/ChangeTrackerDocumentType.js";
import { CUSTOM_FIELD_TYPES } from "../src/api/types/CustomFieldType.js";

import { isRecord } from "./is-record.js";
import { snapshotJson } from "./plan-digest.js";

export function identifier(value: unknown, field: string): void {
    if (typeof value !== "string" || value.trim() !== value || !looksLikeClockifyId(value)) {
        throw new TypeError(`${field} must be a 24-character hexadecimal ID.`);
    }
}

// Every capability dimension must survive a journal round trip. Reject unknown
// keys and values before preparing a request, even for JSON plans from disk.
const flag = [true, false] as const;
const entityValues = {
    subject: ["self", "other"], mode: ["manual", "timer"], timerStart: ["current", "backdated"],
    taskStatus: ["ACTIVE", "DONE"],
    visibility: ["public", "private"], measure: ["HIDE_AMOUNT", "COST", "EARNED", "PROFIT"],
    requestedVisibility: ["public", "private"], usesProjectDefault: [true], budget: flag, timeEstimate: flag,
    hourlyRate: flag, costRate: flag, taskRate: flag,
    projectAccess: flag, userGroups: flag, clientCurrency: flag, entryType: ["REGULAR", "BREAK"],
    approvalType: ["TIMESHEET", "EXPENSE", "TIMESHEET_AND_EXPENSE"], importExpenses: flag,
    reportType: SHARED_REPORT_TYPES, exportType: ["CSV", "XLSX", "JSON", "JSON_V1", "PDF", "ZIP"],
    rounding: flag, timeAudit: flag, filterByApproval: flag, filterByInvoice: flag, over31Days: flag,
    assignedRole: ["WORKSPACE_ADMIN", "TEAM_MANAGER", "PROJECT_MANAGER"],
    invoiceStatus: ["UNSENT"], approvalState: ["APPROVED", "PENDING", "WITHDRAWN_APPROVAL"],
    policyScope: ["none", "emptyGroup"], fieldTarget: ["TIMEENTRY", "USER"], webhookEvent: ["NEW_TAG"],
    addonFilter: ["zero-id"],
    fieldStatus: ["INACTIVE", "VISIBLE"],
    managerEntryVisibility: ["all", "public", "own"],
    teamManagerCreation: flag, managerBillableEdit: flag, customFieldSupplied: flag, customFieldChecked: flag, changesBillable: flag,
    approved: flag, archived: flag, locked: flag, project: flag, managed: flag, managedUser: flag, task: flag, kiosk: flag,
    requiredCustomField: flag, tag: flag, description: flag, projectMember: flag, running: flag,
    billable: flag, invoiced: flag, empty: flag, template: flag, unchanged: flag, fieldOverride: flag,
    recurring: flag, published: flag, notifyUsers: flag, groupOnly: flag, receipt: flag, onlyAdminCanEdit: flag,
} as const satisfies { [K in Exclude<keyof CapabilityEntity, "userId" | "changes" | "fieldType" | "checkboxDefault">]-?: readonly NonNullable<CapabilityEntity[K]>[] };

export function checkEntity(entity: unknown): asserts entity is CapabilityEntity {
    if (!isRecord(entity)) throw new TypeError("Expected an entity context.");
    for (const [key, value] of Object.entries(entity)) {
        if (key === "checkboxDefault" && (value === null || typeof value === "boolean")) continue;
        if (key === "userId") {
            identifier(value, key);
            continue;
        }
        if (key === "changes") {
            const allowed: readonly unknown[] = CHANGE_TRACKER_DOCUMENT_TYPES;
            if (Array.isArray(value) ? value.length < 2 || !Array.from<unknown>(value).every((item) => allowed.includes(item))
                : !allowed.includes(value)) throw new TypeError("Invalid entity field changes.");
            continue;
        }
        if (key === "fieldType") {
            const types: readonly unknown[] = CUSTOM_FIELD_TYPES;
            if (!types.includes(value)) throw new TypeError("Invalid entity field fieldType.");
            continue;
        }
        if (!Object.hasOwn(entityValues, key) ||
            !entityValues[key as keyof typeof entityValues].some((option) => option === value)) {
            throw new TypeError(`Invalid entity field ${key}.`);
        }
    }
}

/** Validate a JSON entity argument before asking a capability question. Returns a frozen snapshot. */
export function parseCapabilityEntity(value: unknown): CapabilityEntity {
    const entity = snapshotJson(value);
    checkEntity(entity);
    return entity;
}
