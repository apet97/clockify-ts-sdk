// Role pre-checks made before a request is sent. The answers come only from the measured
// role x setting table (spec/model/roles.json) through generated data; nothing here restates
// a role rule. Run the plan check first: a plan refusal wins over a role answer.
import { createRoleLookup, type MeasuredRoleAnswer } from "./internal/role-lookup.js";
import { ROLE_DATA } from "./internal/role-matrix.generated.js";

const measured = /* @__PURE__ */ createRoleLookup(ROLE_DATA, { source: "decisive" });

export type MeasuredRole = "owner" | "admin" | "project_manager" | "team_manager" | "member";

export interface RoleCheck {
    /** false only when every measured request in the matching state was refused. */
    readonly ok: boolean;
    readonly decision: MeasuredRoleAnswer["decision"];
    readonly operationId: string;
    /** The measured refusal Clockify returned (status, code, message) and the recording row behind it. */
    readonly denial?: MeasuredRoleAnswer["denial"];
    /** Rate fields the measured answer showed or hid for this role. */
    readonly fields?: MeasuredRoleAnswer["fields"];
    /** The recording row behind the decision. */
    readonly source?: string;
    /** With `varies`: Clockify accepts this request about the caller and refused each recorded one that names another person. `denial` is one of these. */
    readonly ownOnly?: boolean;
    /** With `varies`: Clockify refused each recorded request about the caller, and nobody recorded it for a person of the caller's team. `denial` is one of these. */
    readonly ownRefused?: boolean;
    /** Set when no measured row decides: the SDK lets the request through. */
    readonly warning?: string;
}

/** The SDK action of an official operationId of the role table, or the input unchanged. The package does not export it. */
export function roleAction(operationId: string): string {
    return measured.action(operationId);
}

/** Flatten WorkspaceSettingsDtoV1 to the keys the table records (entityCreationPermissions are nested). */
export function roleSettings(settings: Readonly<Record<string, unknown>> = {}): Record<string, unknown> {
    const nested = settings.entityCreationPermissions;
    return nested !== null && typeof nested === "object" ? { ...nested as Record<string, unknown>, ...settings } : { ...settings };
}

/**
 * The measured answer for a role calling an operation (official operationId or SDK action name)
 * under the workspace settings. An unknown cell warns and does not block.
 */
export function checkRole(operation: string, role: string, settings?: Readonly<Record<string, unknown>>): RoleCheck {
    const operationId = measured.operationId(operation);
    const answer = measured.answer(operationId, role, roleSettings(settings));
    if (answer.decision === "unknown") {
        return { ok: true, decision: "unknown", operationId,
            warning: `No measured answer for ${role} calling ${operationId} in these settings; the request is sent unchecked.` };
    }
    return {
        ok: answer.decision !== "deny", decision: answer.decision, operationId,
        ...(answer.denial ? { denial: answer.denial } : {}),
        ...(answer.fields ? { fields: answer.fields } : {}),
        ...(answer.source ? { source: answer.source } : {}),
        ...(answer.ownOnly ? { ownOnly: true } : {}),
        ...(answer.ownRefused ? { ownRefused: true } : {}),
    };
}
