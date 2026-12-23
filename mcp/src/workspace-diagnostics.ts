import type { ClockifyErrorCode } from "@apet97/clockify115-sdk/error-codes";
import { entryLacks, type RequiredEntryField } from "@apet97/clockify115-sdk/timer";
import { readWorkspaceAccess, type WorkspaceAccess } from "@apet97/clockify115-sdk/workspace-access";

import type { RecoveryHint } from "./result.js";

export { readWorkspaceAccess, type WorkspaceAccess };
export type RequiredField = RequiredEntryField;

export type WorkspaceAccessMemo = ((options?: { fresh?: boolean }) => Promise<WorkspaceAccess | undefined>) & {
    /** The newest read that succeeded, without reading again; undefined when none has. */
    lastGood?: () => Promise<WorkspaceAccess | undefined> | undefined;
};

export const ROLES_PAGE = "Workspace settings > Roles & permissions";
const TIME_TRACKING_PAGE = "Workspace settings > Time tracking";
export const WHO = "Ask a workspace owner or admin";

/** Web-app switches, by the names the web app shows. */
export const ROLE_SETTINGS = {
    projectsInformation: { name: "Access projects information", where: ROLES_PAGE },
    createTasks: { name: "Create tasks on projects", where: ROLES_PAGE },
    createProjects: { name: "Create projects and clients", where: ROLES_PAGE },
    createTags: { name: "Create tags", where: ROLES_PAGE },
    teamInformation: { name: "Access team information", where: ROLES_PAGE },
    timeVisibility: { name: "Whose time and expenses can this role see", where: ROLES_PAGE },
    rates: { name: "View hourly rates and amounts", where: ROLES_PAGE },
    requiredFields: { name: "Time entry required fields", where: TIME_TRACKING_PAGE },
    editOthersTime: { name: "Edit time and expenses for others", where: ROLES_PAGE },
    assignmentsVisibility: { name: "View everyone’s assignments", where: ROLES_PAGE },
} as const;

export type RoleSetting = (typeof ROLE_SETTINGS)[keyof typeof ROLE_SETTINGS];

export const switchOn = (setting: RoleSetting): string =>
    `${WHO} to turn on "${setting.name}" for your role (${setting.where})`;

/** An error that carries its own next step. */
export class GuidedError extends Error {
    readonly code: ClockifyErrorCode;
    readonly recovery: RecoveryHint;

    constructor(code: ClockifyErrorCode, message: string, recovery: RecoveryHint, options?: ErrorOptions) {
        super(message, options);
        this.name = "GuidedError";
        this.code = code;
        this.recovery = recovery;
    }
}

/** A role setting closes the list, and no other route gave the answer. */
export class RoleRestrictedError extends GuidedError {
    readonly statusCode = 403;

    constructor(message: string, recovery: RecoveryHint, options?: ErrorOptions) {
        super("role_access_restricted", message, recovery, options);
        this.name = "RoleRestrictedError";
    }
}

export function isForbidden(err: unknown): boolean {
    return (err as { statusCode?: unknown } | null)?.statusCode === 403;
}

/**
 * One read of the workspace settings for the session; `fresh` reads them again. A failed read leaves the last good
 * one in place, so a tool that does not need the newest settings still gets them.
 */
export function createWorkspaceAccessMemo(readWorkspace: () => Promise<unknown>): WorkspaceAccessMemo {
    let cached: Promise<WorkspaceAccess | undefined> | undefined;
    let lastGood: Promise<WorkspaceAccess | undefined> | undefined;
    let started = 0;
    let newestGood = 0;
    const memo = (options?: { fresh?: boolean }) => {
        if (cached === undefined || options?.fresh) {
            const order = ++started;
            const lookup = readWorkspace().then(workspace => {
                const access = readWorkspaceAccess(workspace);
                if (access && typeof workspace === "object" && workspace) originals.set(access, workspace);
                return access;
            });
            cached = lookup;
            lookup.then(
                () => {
                    if (order < newestGood) return;
                    newestGood = order;
                    lastGood = lookup;
                },
                () => {
                    if (cached === lookup) cached = lastGood;
                },
            );
        }
        return cached;
    };
    return Object.assign(memo, { lastGood: () => lastGood });
}

/**
 * The settings for a diagnostic, read again: an admin may just have changed them. When that read fails, the session's
 * earlier read is used and labelled "cached": only a read that already succeeded, since a new read here would not be
 * "cached". A provider without lastGood keeps the settings of its last diagnostic.
 */
export async function diagnosticAccess(memo: WorkspaceAccessMemo | undefined): Promise<{ access: WorkspaceAccess | undefined; settings?: "fresh" | "cached" }> {
    if (memo === undefined) return { access: undefined };
    try {
        const access = await memo({ fresh: true });
        if (access !== undefined) lastDiagnostic.set(memo, access);
        return { access, settings: "fresh" };
    } catch {
        const access = (await memo.lastGood?.()?.catch(() => undefined)) ?? lastDiagnostic.get(memo);
        return access === undefined ? { access } : { access, settings: "cached" };
    }
}

const lastDiagnostic = new WeakMap<WorkspaceAccessMemo, WorkspaceAccess>();

interface EntryFields {
    projectId?: string | null | undefined;
    taskId?: string | null | undefined;
    tagIds?: readonly string[] | null | undefined;
    description?: string | null | undefined;
}

export function missingRequiredFields(access: WorkspaceAccess | undefined, entry: EntryFields): RequiredField[] {
    return access ? entryLacks(access.requiredFields, entry) : [];
}

const FIELD_ARGS: Record<RequiredField, string> = {
    project: "project or project_id",
    task: "task or task_id",
    tag: "tag or tag_ids",
    description: "description",
};

export function isRequiredField(field: string): field is RequiredField {
    return Object.hasOwn(FIELD_ARGS, field);
}

export function fieldList(fields: readonly RequiredField[]): string {
    const named = fields.map((field) => `a ${field}`);
    return named.length > 1 ? `${named.slice(0, -1).join(", ")} and ${named.at(-1)}` : (named[0] ?? "");
}

export function requiredFieldsMessage(fields: readonly RequiredField[]): string {
    return `This workspace requires ${fieldList(fields)} on every time entry.`;
}

export function requiredFieldsHint(fields: readonly RequiredField[]): string {
    const setting = ROLE_SETTINGS.requiredFields;
    return `Pass ${fields.map((field) => FIELD_ARGS[field]).join(", ")}. The rule is "${setting.name}" (${setting.where}); only a workspace owner or admin can change it.`;
}

/** For an entry that exists: the tool that sets its missing fields. */
export function setOnEntryHint(fields: readonly RequiredField[]): string {
    const setting = ROLE_SETTINGS.requiredFields;
    return `Set ${fields.join(", ")} on the entry with clockify_fix_entry. The rule is "${setting.name}" (${setting.where}); only a workspace owner or admin can change it.`;
}

export function missingRequiredFieldsError(fields: readonly RequiredField[], recovery?: Partial<RecoveryHint>): GuidedError {
    return new GuidedError("invalid_request", requiredFieldsMessage(fields), {
        hint: requiredFieldsHint(fields),
        retryable: false,
        ...recovery,
    });
}

export function taskLookupRestricted(taskName: string, tried: readonly string[], cause: unknown): RoleRestrictedError {
    return new RoleRestrictedError(
        `Cannot look up the task ${JSON.stringify(taskName)}: this role may not read the project's tasks. Tried: ${tried.join("; ")}.`,
        {
            hint: `${switchOn(ROLE_SETTINGS.projectsInformation)}, or pass task_id.`,
            retryable: false,
        },
        { cause },
    );
}

export function userLookupRestricted(userName: string, cause: unknown): RoleRestrictedError {
    return new RoleRestrictedError(
        `Cannot look up the user ${JSON.stringify(userName)}: this role may not read the workspace's user list. Tried: the user list (refused); your own name and email (no match).`,
        {
            hint: `${switchOn(ROLE_SETTINGS.teamInformation)}, or pass user_id.`,
            retryable: false,
        },
        { cause },
    );
}

const originals = new WeakMap<WorkspaceAccess, object>();

/**
 * The plan and settings of the workspace read behind `access`, as Clockify sent them. The display adapter defaults
 * absent switches; the snapshot kept privately here means a diagnostic never passes those defaults to the capability
 * matcher.
 */
export function accessFacts(access: WorkspaceAccess | undefined, workspaceId: string) {
    const original = access && originals.get(access) as Record<string, unknown> | undefined;
    if (!original || original.id !== workspaceId) return {};
    const { workspaceSettings, featureSubscriptionType } = original;
    return {
        ...(typeof featureSubscriptionType === "string" && { plan: featureSubscriptionType }),
        ...(workspaceSettings && typeof workspaceSettings === "object" && !Array.isArray(workspaceSettings) ?
            { settings: workspaceSettings as Record<string, unknown> } : {}),
    };
}

/**
 * The workspace plan, or undefined when it cannot be read. Project updates pass it to projectUpdate.body: on FREE a
 * project PUT must send isPublic: true (updateProject.free-plan-public, owner-stated). It is read again for each
 * update: a FREE kept from before an upgrade would make a private project public.
 */
export async function workspacePlan(memo: WorkspaceAccessMemo | undefined, workspaceId: string): Promise<string | undefined> {
    const access = await memo?.({ fresh: true }).catch(() => undefined);
    return accessFacts(access, workspaceId).plan;
}
