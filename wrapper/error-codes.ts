import {
    errorsMatchGeneralAbort,
    errorsMatchGeneralAuthorization,
    errorsMatchGeneralConnection,
    errorsMatchGeneralInvalid,
    errorsMatchGeneralMissing,
    errorsMatchGeneralNotFound,
    errorsMatchGeneralPlan,
    errorsMatchGeneralRate,
    errorsMatchGeneralUpstream,
} from "./generated/behavior-policy.js";
import { matches } from "./internal/policy-match.js";

export interface ClockifyErrorCodeEntry {
    code: string;
    reachable?: boolean;
    httpStatus: readonly number[];
    retry: boolean;
    surfaces: readonly string[];
    meaning: string;
    recovery: string;
}

export const CLOCKIFY_ERROR_CODES = [
    {
        "code": "invalid_request",
        "httpStatus": [
            400
        ],
        "retry": false,
        "surfaces": [
            "sdk",
            "cli",
            "mcp"
        ],
        "meaning": "The request is malformed, missing required fields, or locally invalid before Clockify accepts it, including \"Approval period has changed, please update your app version.\" when an approval request's period does not match the workspace approval period.",
        "recovery": "Fix the request fields, IDs, dates, pagination values, or enum values, then retry. For \"Approval period has changed\", send the period matching the workspace's approvalSettings.approvalPeriod (expense approvals: expenseApprovalSettings.approvalPeriod); read it from the workspace settings first. While the two periods differ, submit your own time with the type TIMESHEET and your expenses with the type EXPENSE, each with its period: Clockify refuses a request without a type. For \"Not explicitly possible to change to this status\" on an invoice, record a payment of the balance instead: Clockify sets PAID and PARTIALLY_PAID from the payments.",
        "reachable": true
    },
    {
        "code": "auth_or_permission",
        "httpStatus": [
            401,
            403
        ],
        "retry": false,
        "surfaces": [
            "sdk",
            "cli",
            "mcp"
        ],
        "meaning": "The token is missing, invalid, expired, pointed at the wrong workspace, or lacks permission for the operation.",
        "recovery": "Check CLOCKIFY_API_KEY or addon token, workspace ID, and the user's Clockify role or plan permissions.",
        "reachable": true
    },
    {
        "code": "feature_unavailable",
        "httpStatus": [
            402
        ],
        "retry": false,
        "surfaces": [
            "sdk",
            "cli",
            "mcp"
        ],
        "meaning": "The endpoint exists but the workspace plan or feature configuration does not expose it: HTTP 402, or HTTP 401/403 whose body is exactly \"Wrong subscription plan\" (Clockify's plan gate on Enterprise-only endpoints), or HTTP 400 when a workspace setting the request needs is switched off (\"Action cannot be performed because Original time view is disabled on workspace.\" for timeViewMode=AGGREGATED_TIME_VIEW; \"...since break feature is not enabled.\" for a BREAK entry); HTTP 403 code 501 \"Action not allowed. Enable rates in your workspace settings.\" on a rate write; HTTP 400 code 501 \"Export type: ... is not supported on current plan.\"; HTTP 400 when the plan lacks the feature: \"This feature (BILLABLE_HOURS) is not available on your current plan.\" (code 400), \"To access shared reports upgrade to Basic plan\" (code 402), \"You don't have a permission for attendance reports.\" and \"You don't have permission to update time entry billability.\" (code 501); on any plan, that last sentence and \"You don't have permission to create billable time entry.\" when a workspace setting lets only managers and admins change the billable flag (onlyAdminsCanChangeBillableStatus); or an HTTP 400 plan quota identified by body code alone (4000 seat limit, 4033 custom-field limit, 40999 organization workspace cap).",
        "recovery": "Use a supported workspace plan, skip the gated workflow, or fall back to a lower-level read operation. For a disabled workspace setting, omit the option (timeViewMode, type BREAK) or have an admin enable Original time view or Breaks. For rates, have an admin enable rates in workspace settings. For the billable flag, leave `billable` out, or ask a manager or an admin: a workspace setting can reserve it for them. For an export type, use one the plan supports (or upgrade). For a seat, custom-field, or workspace quota (codes 4000, 4033, 40999), free capacity or upgrade the plan; retrying does not help.",
        "reachable": true
    },
    {
        "code": "not_found",
        "httpStatus": [
            404
        ],
        "retry": false,
        "surfaces": [
            "sdk",
            "cli",
            "mcp"
        ],
        "meaning": "The requested object does not exist, is archived/deleted, or is outside the active workspace.",
        "recovery": "List the resource again, use returned IDs instead of names, and confirm the workspace ID.",
        "reachable": true
    },
    {
        "code": "conflict",
        "httpStatus": [
            409
        ],
        "retry": false,
        "surfaces": [
            "sdk",
            "cli",
            "mcp"
        ],
        "meaning": "Clockify rejected the write because it conflicts with existing state, uniqueness, or a concurrent update.",
        "recovery": "Fetch current state, reuse the existing object when appropriate, or retry with a different name or payload.",
        "reachable": true
    },
    {
        "code": "rate_limited",
        "httpStatus": [
            429
        ],
        "retry": true,
        "surfaces": [
            "sdk",
            "cli",
            "mcp"
        ],
        "meaning": "Clockify rate-limited the caller.",
        "recovery": "Wait out Retry-After or X-RateLimit-Reset if sent, else back off, then repeat a read. A write that Clockify's own rate limit refused (Too many requests!) was not applied and can be sent again, but before you repeat a timer start, a timer stop or an invoice line delete, read the record first. After any other 429, read the write back first.",
        "reachable": true
    },
    {
        "code": "clockify_upstream_error",
        "httpStatus": [
            500,
            502,
            503,
            504
        ],
        "retry": true,
        "surfaces": [
            "sdk",
            "cli",
            "mcp"
        ],
        "meaning": "Clockify returned a server-side or temporary upstream failure. A write can have applied.",
        "recovery": "Repeat a read with backoff. Read a write back first. Keep the request ID for support.",
        "reachable": true
    },
    {
        "code": "connection_error",
        "httpStatus": [],
        "retry": true,
        "surfaces": [
            "sdk",
            "cli",
            "mcp"
        ],
        "meaning": "No usable HTTP answer came. A write can have applied.",
        "recovery": "Check network, proxy, DNS, TLS and base URL, then repeat a read with backoff. Read a write back first. Behind a proxy, set NODE_USE_ENV_PROXY=1 beside HTTPS_PROXY (Node.js 22.21 or later in version 22, or 24 or later).",
        "reachable": true
    },
    {
        "code": "aborted",
        "httpStatus": [],
        "retry": false,
        "surfaces": [
            "sdk",
            "cli",
            "mcp"
        ],
        "meaning": "The caller cancelled the operation with an AbortSignal or equivalent stop request.",
        "recovery": "Do not retry automatically; surface cancellation to the caller.",
        "reachable": true
    },
    {
        "code": "rate_limited_retry_after",
        "httpStatus": [],
        "retry": true,
        "surfaces": [
            "sdk",
            "cli",
            "mcp"
        ],
        "meaning": "Clockify returned 429 with a Retry-After or X-RateLimit-Reset header naming when the caller may resume.",
        "recovery": "Wait the Retry-After seconds or until the X-RateLimit-Reset epoch, then repeat a read once. A write that Clockify's own rate limit refused (Too many requests!) was not applied and can be sent again, but before you repeat a timer start, a timer stop or an invoice line delete, read the record first. After any other 429, read the write back first.",
        "reachable": true
    },
    {
        "code": "addon_token_restricted",
        "httpStatus": [],
        "retry": false,
        "surfaces": [
            "sdk",
            "mcp"
        ],
        "meaning": "An X-Addon-Token request reached an endpoint outside the add-on token's allowed surface.",
        "recovery": "Use a user API key for that endpoint, or restrict the add-on workflow to endpoints its token can call.",
        "reachable": true
    },
    {
        "code": "host_routing_required",
        "httpStatus": [],
        "retry": false,
        "surfaces": [
            "sdk",
            "cli",
            "mcp"
        ],
        "meaning": "Reports, audit-log, or expense-report operations were sent to the default API host instead of their dedicated Clockify host.",
        "recovery": "Let the typed SDK method pick its per-operation host, or pass the matching reports/audit-log base URL explicitly.",
        "reachable": false
    },
    {
        "code": "active_resource_delete_blocked",
        "httpStatus": [],
        "retry": false,
        "surfaces": [
            "sdk",
            "cli",
            "mcp"
        ],
        "meaning": "Clockify rejected a bare DELETE of an entity that is still active: a project, task, or client (\"Cannot delete an active …\"), a time-off policy (\"Policy must be archived in order to be deleted\"), or an expense category (\"Category must be archived to be deleted.\").",
        "recovery": "Archive the project, client, time-off policy, or expense category first, or mark a task done first, then issue the delete.",
        "reachable": true
    },
    {
        "code": "manual_time_tracking_disabled",
        "httpStatus": [],
        "retry": false,
        "surfaces": [
            "sdk",
            "cli",
            "mcp"
        ],
        "meaning": "Clockify returned HTTP 403 with code 4030 because Force timer (`STOPWATCH_ONLY`) blocked this request. The restriction depends on the operation, start time and role.",
        "recovery": "Start a running timer for new work by sending the current time as `start` and omitting `end`. Stop it when work ends. A backdated timer can also fail. Ask a workspace admin about correcting past entries.",
        "reachable": true
    },
    {
        "code": "entry_locked",
        "httpStatus": [],
        "retry": false,
        "surfaces": [
            "sdk",
            "cli",
            "mcp"
        ],
        "meaning": "The time entry or expense falls inside a locked period (lock time entries / automatic lock): Clockify answers HTTP 403 \"Can't edit locked time entry.\" (code 1003) or \"Can't edit locked expense.\" / \"Can't set expense to locked date.\" (code 1006) to non-admin writes.",
        "recovery": "Write to a date outside the locked period, or ask a workspace owner or admin (who bypass the lock) to make the change or move the lock date; retrying the same write does not help.",
        "reachable": true
    },
    {
        "code": "entry_approved",
        "httpStatus": [],
        "retry": false,
        "surfaces": [
            "sdk",
            "cli",
            "mcp"
        ],
        "meaning": "The time entry falls inside an approved timesheet period: Clockify answers HTTP 403 \"Can't edit approved time entry.\" (code 4005). Measured are a member's edit and delete of an own entry and the workspace owner's edit of it; expect the same for every other edit or delete, such as the owner's delete, which was not measured. A GET of the entry still shows isLocked false, so only the refusal tells.",
        "recovery": "Withdraw the approval of that period first, then edit or delete the entry. Whoever approves the timesheet can withdraw it: the workspace owner, an admin, or the manager role that holds \"Approve timesheets\"; ask one of them if that is not you. A new entry can still be added to the period. Retrying the same write does not help.",
        "reachable": true
    },
    {
        "code": "dead_route",
        "httpStatus": [],
        "retry": false,
        "surfaces": [
            "sdk",
            "cli",
            "mcp"
        ],
        "meaning": "A documented Clockify route is not served and returns a static-resource 404 or equivalent unsupported response.",
        "recovery": "Use the replacement route listed in docs/api-behavior.md under \"Routes that do not work\" and treat the response as a quarantined route, not a transient missing object.",
        "reachable": false
    },
    {
        "code": "name_reserved_after_delete",
        "httpStatus": [],
        "retry": false,
        "surfaces": [
            "sdk",
            "cli",
            "mcp"
        ],
        "meaning": "A project, task, tag, client, user group or custom field with that name already exists. Archived entities keep holding their name, and an archived row is easy to miss in a long list even though the list call returns it. (Live probe 2026-08-07: deleting an entity releases its name immediately, so the code's own name is a misnomer kept for compatibility.)",
        "recovery": "List the entity type and look for an archived holder — the list returns archived and active rows by default (live probe 2026-08-09) — then reuse it, rename it, or delete it. Waiting does not help: the name is held for as long as the entity exists.",
        "reachable": true
    },
    {
        "code": "error",
        "httpStatus": [],
        "retry": false,
        "surfaces": [
            "cli",
            "mcp"
        ],
        "meaning": "Unknown local/runtime failure that does not fit a more specific code yet.",
        "recovery": "Read the message. If it does not help, report it with the request ID.",
        "reachable": true
    },
    {
        "code": "setup_required",
        "httpStatus": [],
        "retry": false,
        "surfaces": [
            "mcp"
        ],
        "meaning": "The MCP server started but required credentials (CLOCKIFY_API_KEY and/or CLOCKIFY_WORKSPACE_ID) are not set, so no Clockify call can be made yet.",
        "recovery": "Set CLOCKIFY_API_KEY and CLOCKIFY_WORKSPACE_ID in the MCP client's env block, then restart the server. Get the API key from Clockify Profile Settings -> API; the workspace ID is in the workspace URL.",
        "reachable": true
    },
    {
        "code": "role_access_restricted",
        "httpStatus": [],
        "retry": false,
        "surfaces": [
            "sdk",
            "cli",
            "mcp"
        ],
        "meaning": "The SDK's write guard did not send a write that Clockify refuses to the caller's role in this workspace's settings (`RoleDeniedError`). In the MCP server also: a workspace role setting closes the list that a name lookup needs, and no other readable route gave the answer.",
        "recovery": "For a write, ask a workspace owner or admin to make it, or to change your role or the setting behind the refusal. For a name lookup, follow the recovery hint, which names the web-app switch and who can change it, or pass an ID instead of the name.",
        "reachable": true
    }
] as const satisfies readonly ClockifyErrorCodeEntry[];

export type ClockifyErrorCode = (typeof CLOCKIFY_ERROR_CODES)[number]["code"];

export function errorCodeForStatus(status: number | undefined): ClockifyErrorCode | undefined {
    if (status == null) return undefined;
    return CLOCKIFY_ERROR_CODES.find((entry) => (entry.httpStatus as readonly number[]).includes(status))?.code;
}

// Tried in order: the first matcher that matches the message names the code.
const MESSAGE_CODES: readonly (readonly [Parameters<typeof matches>[0], ClockifyErrorCode])[] = [
    [errorsMatchGeneralMissing, "not_found"],
    [errorsMatchGeneralPlan, "feature_unavailable"],
    [errorsMatchGeneralAuthorization, "auth_or_permission"],
    [errorsMatchGeneralUpstream, "clockify_upstream_error"],
    [errorsMatchGeneralInvalid, "invalid_request"],
    [errorsMatchGeneralNotFound, "not_found"],
    [errorsMatchGeneralRate, "rate_limited"],
    [errorsMatchGeneralConnection, "connection_error"],
    [errorsMatchGeneralAbort, "aborted"],
];

export function errorCodeForMessage(message: string): ClockifyErrorCode {
    return MESSAGE_CODES.find(([matcher]) => matches(matcher, message))?.[1] ?? "error";
}

export function errorCodeEntry(code: ClockifyErrorCode): ClockifyErrorCodeEntry {
    return CLOCKIFY_ERROR_CODES.find((entry) => entry.code === code) ?? CLOCKIFY_ERROR_CODES[0];
}

export function recoveryForCode(code: ClockifyErrorCode): string {
    return errorCodeEntry(code).recovery;
}

export function retryableForCode(code: ClockifyErrorCode): boolean {
    return errorCodeEntry(code).retry;
}
