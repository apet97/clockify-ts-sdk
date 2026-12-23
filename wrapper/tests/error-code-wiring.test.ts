import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { CLOCKIFY_ERROR_CODES } from "../error-codes.js";
import {
    AddonTokenRestrictionError,
    classifyClockifyError,
    getStableErrorCode,
    mapAddonTokenRestriction,
} from "../errors.js";
import { ClockifyApiError } from "../src/errors/index.js";

function H(map: Record<string, string>): { headers: { get(name: string): string | null } } {
    const lower = new Map(Object.entries(map).map(([k, v]) => [k.toLowerCase(), v]));
    return { headers: { get: (name: string) => lower.get(name.toLowerCase()) ?? null } };
}

describe("error-code wiring: reachable codes are actually emitted", () => {
    it("addon_token_restricted classifies to its named code", () => {
        const err = new AddonTokenRestrictionError({
            method: "GET",
            path: "/v1/workspaces",
            statusCode: 401,
        });

        expect(err.code).toBe("addon_token_restricted");
        expect(getStableErrorCode(err)).toBe("addon_token_restricted");
    });

    it("addon_token_restricted maps a 401 marker body to the named code", () => {
        const raw = new ClockifyApiError({
            statusCode: 401,
            body: { message: "API is not accessible" },
        });
        const mapped = mapAddonTokenRestriction(raw, {
            authScheme: "addonToken",
            method: "GET",
            path: "/v1/workspaces",
        });

        expect(getStableErrorCode(mapped)).toBe("addon_token_restricted");
    });

    it("bare 401 still stays auth_or_permission", () => {
        expect(getStableErrorCode(new ClockifyApiError({ statusCode: 401, message: "Unauthorized" }))).toBe(
            "auth_or_permission",
        );
    });

    it("400 'doesn't belong to Workspace/Project' classifies to not_found (a wrong id)", () => {
        expect(
            getStableErrorCode(
                new ClockifyApiError({ statusCode: 400, message: "Project doesn't belong to Workspace" }),
            ),
        ).toBe("not_found");
        expect(
            getStableErrorCode(
                new ClockifyApiError({ statusCode: 400, message: "Task doesn't belong to Project" }),
            ),
        ).toBe("not_found");
    });

    it("classifies not_found from the response body message (when err.message does not match)", () => {
        const err = new ClockifyApiError({
            statusCode: 400,
            message: "HTTP 400",
            body: { message: "Client doesn't belong to Workspace", code: 501 },
        });
        err.message = "HTTP 400";
        expect(getStableErrorCode(err)).toBe("not_found");
    });

    it("classifies not_found from a string response body", () => {
        expect(
            getStableErrorCode(
                new ClockifyApiError({
                    statusCode: 400,
                    message: "HTTP 400",
                    body: "Tag doesn't exist",
                }),
            ),
        ).toBe("not_found");
    });

    it("429 with Retry-After classifies to the retry-after code", () => {
        const err = new ClockifyApiError({ statusCode: 429, rawResponse: H({ "Retry-After": "30" }) as never });

        expect(getStableErrorCode(err)).toBe("rate_limited_retry_after");
    });

    it("429 with X-RateLimit-Reset also classifies to the retry-after code", () => {
        const reset = String(Math.floor(Date.now() / 1000) + 60);
        const err = new ClockifyApiError({
            statusCode: 429,
            rawResponse: H({ "X-RateLimit-Reset": reset }) as never,
        });

        expect(getStableErrorCode(err)).toBe("rate_limited_retry_after");
    });

    it("bare 429 still stays rate_limited", () => {
        expect(getStableErrorCode(new ClockifyApiError({ statusCode: 429 }))).toBe("rate_limited");
    });

    it("active_resource_delete_blocked matches the live 400 message", () => {
        for (const kind of ["project", "task", "client"] as const) {
            const err = new ClockifyApiError({
                statusCode: 400,
                message: `Cannot delete an active ${kind}`,
            });

            expect(getStableErrorCode(err)).toBe("active_resource_delete_blocked");
        }
    });

    // Measured answers of writes on clients, tags, projects, tasks, time entries and the workspace rates
    // (spec/evidence/recordings/write-errors.json, owner API key, developer workspace).
    it("classifies the measured write refusals", () => {
        const measured: [number, string, string][] = [
            [400, "Client with name 'zz-measure-m-errors-client-a' already exists", "name_reserved_after_delete"],
            [400, "Tag with name 'zz-measure-m-errors-tag-g' already exists", "name_reserved_after_delete"],
            [400, "Task with name 'zz-measure-m-errors-task-t' already exists", "name_reserved_after_delete"],
            [400, "zz-measure-m-errors-project-p project for client  already exists.", "name_reserved_after_delete"],
            [400, "User group with name 'zz-group' already exists", "name_reserved_after_delete"],
            [400, "Custom field with name 'zz-field' already exists", "name_reserved_after_delete"],
            [400, "Cannot delete an active client", "active_resource_delete_blocked"],
            [400, "Cannot delete an active project", "active_resource_delete_blocked"],
            [400, "Client doesn't belong to Workspace", "not_found"],
            [400, "Task doesn't belong to Project", "not_found"],
            [400, "Time entry doesn't belong to User", "not_found"],
            [400, "User doesn't belong to Project", "not_found"],
            [404, "Currently running time entry doesn't exist on workspace 000000000000000000000001 for user 000000000000000000000009.", "not_found"],
            [400, "Client name is required", "invalid_request"],
            [400, "Amount is required", "invalid_request"],
            [400, "must not be null", "invalid_request"],
            [400, "invalid hexadecimal character: [z]", "invalid_request"],
            [400, "You can not create entities for archived client.", "invalid_request"],
            [400, "Can't create time entry with end time only.", "invalid_request"],
            [500, "Internal server error.", "clockify_upstream_error"],
        ];
        for (const [statusCode, message, code] of measured) {
            const err = new ClockifyApiError({ statusCode, body: { code: statusCode === 404 ? 404 : statusCode === 500 ? 500 : 501, message } });
            expect(getStableErrorCode(err), message).toBe(code);
        }
        const taken = new ClockifyApiError({ statusCode: 400, body: { code: 501, message: "Tag with name 'Sprint' already exists" } });
        expect(getStableErrorCode(taken)).toBe("name_reserved_after_delete");
        // Only the measured name collisions: another 400 that says "already exists" keeps the status answer.
        const other = new ClockifyApiError({ statusCode: 400, body: { code: 501, message: "Approval request already exists" } });
        expect(getStableErrorCode(other)).toBe("invalid_request");
    });

    it("tells a caller to read a write back, for every code that has retry", () => {
        const retryable = CLOCKIFY_ERROR_CODES.filter((entry) => entry.retry);
        expect(retryable.map((entry) => entry.code)).toEqual(["rate_limited", "clockify_upstream_error", "connection_error", "rate_limited_retry_after"]);
        for (const { code, recovery } of retryable) {
            expect(recovery, code).toMatch(/repeat a read.*read (?:a|the) write back first\./iu);
        }
        // After a pause, these three can act on another record than the one that the caller saw.
        for (const { code, recovery } of retryable.filter((entry) => entry.code.startsWith("rate_limited"))) {
            expect(recovery, code).toContain("before you repeat a timer start, a timer stop or an invoice line delete, read the record first.");
        }
    });

    it("active_resource_delete_blocked also matches body.message", () => {
        const err = new ClockifyApiError({
            statusCode: 400,
            body: { message: "Cannot delete an active project" },
        });

        expect(getStableErrorCode(err)).toBe("active_resource_delete_blocked");
    });

    it("active_resource_delete_blocked covers the live policy and expense-category prerequisites", () => {
        for (const message of [
            "Policy must be archived in order to be deleted",
            "Category must be archived to be deleted.",
        ]) {
            const err = new ClockifyApiError({ statusCode: 400, body: { message, code: 501 } });
            expect(getStableErrorCode(err), message).toBe("active_resource_delete_blocked");
        }
        const forbidden = new ClockifyApiError({
            statusCode: 403,
            body: { message: "Policy must be archived in order to be deleted" },
        });
        expect(getStableErrorCode(forbidden)).toBe("auth_or_permission");
    });

    it("manual_time_tracking_disabled: Force-timer 403 by body code 4030 or by its message", () => {
        const byCode = new ClockifyApiError({
            statusCode: 403,
            body: { code: 4030, message: "Manual time tracking disabled on '<workspace>' workspace. Creating time entry with 'end' value is not allowed" },
        });
        const classified = classifyClockifyError(byCode);
        expect(classified?.code).toBe("manual_time_tracking_disabled");
        expect(classified?.serverCode).toBe("4030");
        expect(classified?.retryable).toBe(false);
        expect(classified?.recovery).toMatch(/running timer/);

        expect(getStableErrorCode(new ClockifyApiError({ statusCode: 403, body: { code: 4030 } }))).toBe(
            "manual_time_tracking_disabled",
        );
        expect(
            getStableErrorCode(
                new ClockifyApiError({
                    statusCode: 403,
                    message: "Manual time tracking disabled on '<workspace>' workspace. Updating time entry 'start' value is not allowed",
                }),
            ),
        ).toBe("manual_time_tracking_disabled");
        expect(getStableErrorCode(new ClockifyApiError({ statusCode: 400, body: { code: 4030 } }))).toBe(
            "invalid_request",
        );
    });

    it("entry_locked: locked-period 403s for time entries and expenses", () => {
        for (const [code, message] of [
            [1003, "Can't edit locked time entry."],
            [1006, "Can't edit locked expense."],
            [1006, "Can't set expense to locked date."],
        ] as const) {
            const err = new ClockifyApiError({ statusCode: 403, body: { code, message } });
            expect(getStableErrorCode(err), message).toBe("entry_locked");
        }
        expect(
            getStableErrorCode(new ClockifyApiError({ statusCode: 400, message: "Can't edit locked time entry." })),
        ).toBe("invalid_request");
        expect(getStableErrorCode(new ClockifyApiError({ statusCode: 403, body: { message: "Access Denied", code: 501 } }))).toBe(
            "auth_or_permission",
        );
        expect(getStableErrorCode(new ClockifyApiError({ statusCode: 403, body: { message: "Cant edit locked time entry." } }))).toBe(
            "auth_or_permission",
        );
    });

    it("entry_approved: a refused edit or delete of an entry in an approved period", () => {
        for (const body of [
            { code: 4005, message: "Can't edit approved time entry." },
            { code: 4005, message: "" },
            { code: "4005" },
            { error: { code: 4005, message: "Can't edit approved time entry." } },
        ]) {
            const classified = classifyClockifyError(new ClockifyApiError({ statusCode: 403, body }));
            expect(classified?.code, JSON.stringify(body)).toBe("entry_approved");
            expect(classified?.retryable).toBe(false);
            expect(classified?.recovery).toMatch(/withdraw/i);
            expect(classified?.recovery).toContain("Approve timesheets");
            expect(classified?.recovery).not.toMatch(/CLOCKIFY_API_KEY/);
        }
        expect(getStableErrorCode(new ClockifyApiError({ statusCode: 403, body: { message: "Access Denied", code: 501 } }))).toBe(
            "auth_or_permission",
        );
        expect(getStableErrorCode(new ClockifyApiError({ statusCode: 400, body: { message: "Can't edit approved time entry." } }))).toBe(
            "invalid_request",
        );
        for (const body of [
            { message: "Can't edit approved time entry." },
            { code: 501, message: "Can't edit approved time entry." },
            { code: 4006, message: "Can't edit approved time entry." },
            "Can't edit approved time entry.",
        ]) {
            expect(getStableErrorCode(new ClockifyApiError({ statusCode: 403, body })), JSON.stringify(body)).toBe("auth_or_permission");
        }
        expect(
            getStableErrorCode(new ClockifyApiError({ statusCode: 403, message: "Can't edit approved time entry." })),
        ).toBe("auth_or_permission");
        expect(getStableErrorCode(new ClockifyApiError({ statusCode: 400, body: { code: 4005, message: "Can't edit approved time entry." } }))).toBe(
            "invalid_request",
        );
    });

    it("feature_unavailable: settings-gated 400s (code 501) for Original time view and Breaks", () => {
        for (const message of [
            "Action cannot be performed because Original time view is disabled on workspace.",
            "You don't have permission to create break time entry since break feature is not enabled.",
        ]) {
            const classified = classifyClockifyError(
                new ClockifyApiError({ statusCode: 400, body: { message, code: 501 } }),
            );
            expect(classified?.code, message).toBe("feature_unavailable");
            expect(classified?.retryable, message).toBe(false);
            expect(classified?.recovery, message).toMatch(/Original time view or Breaks/);
        }
        expect(
            getStableErrorCode(
                new ClockifyApiError({ statusCode: 403, body: { message: "break feature is not enabled", code: 501 } }),
            ),
        ).toBe("auth_or_permission");
        expect(getStableErrorCode(new ClockifyApiError({ statusCode: 400, body: { message: "Invalid date", code: 501 } }))).toBe(
            "invalid_request",
        );
    });

    it("feature_unavailable: each recorded refusal of a FREE workspace whose text tells the plan or feature", () => {
        const { rows } = JSON.parse(readFileSync(new URL("../../spec/evidence/plan-free-20261222.json", import.meta.url), "utf8")) as {
            rows: { case: string; status: number; outcome: string; response: { code?: number; message?: string } }[];
        };
        const codes: Record<string, Set<string>> = {};
        for (const { status, outcome, response } of rows) {
            if (outcome !== "refused") continue;
            const code = classifyClockifyError(new ClockifyApiError({ statusCode: status, body: response }))!.code;
            (codes[code] ??= new Set()).add(response.message!);
        }
        expect(codes).toEqual({
            feature_unavailable: new Set([
                "This feature (BILLABLE_HOURS) is not available on your current plan. Please upgrade to continue.",
                "Export type: CSV is not supported on current plan. Please upgrade your subscription plan.",
                "You don't have access to shared reports. To access shared reports upgrade to Basic plan",
                "You don't have a permission for attendance reports.",
                "You don't have permission to update time entry billability.",
                "Your workspace's subscription plan doesn't support the selected date range.",
                "Action not allowed. Enable rates in your workspace settings.",
            ]),
            // These name neither a plan nor a feature. A role gets them too.
            auth_or_permission: new Set([
                "You don't have permission to perform this action.",
                "You don't have permission to update project with id {id}.",
                "Access Denied",
            ]),
        });
        for (const message of ["You don't have a permission for that project.", "Your plan is invalid", "You don't have access to this report."]) {
            expect(getStableErrorCode(new ClockifyApiError({ statusCode: 400, body: { code: 501, message } })), message).toBe("invalid_request");
        }
    });

    it.each([
        "You don't have permission to create billable time entry.",
        "You don't have permission to update time entry billability.",
    ])("names the setting behind a member's refused billable flag, which no plan changes (%s)", (message) => {
        const { rows } = JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/live-settings-billable.json", import.meta.url), "utf8")) as {
            rows: { role: string; status: number; response: { code?: number; message?: string } }[];
        };
        const refused = rows.filter(({ response }) => response.message === message);
        expect(new Set(refused.map(({ role }) => role))).toEqual(new Set(["member"]));
        const { code, recovery } = classifyClockifyError(new ClockifyApiError({ statusCode: refused[0]!.status, body: refused[0]!.response }))!;
        expect(code).toBe("feature_unavailable");
        expect(recovery).toMatch(/billable flag, leave `billable` out, or ask a manager or an admin/);
    });

    it.each([
        [403, 501, "Action not allowed. Enable rates in your workspace settings."],
        [400, 501, "Export type: CSV is not supported on current plan. Please upgrade your subscription plan."],
        [400, 4000, "You’re trying to add more users than your subscription allows."],
        [400, 4000, "Exception occurred while Cake acc was checking seat qty."],
        [400, 4033, "You reached the limit of 50 custom fields."],
        [400, 40999, "[Creating new workspace failed due to exceeding the allowed number of workspaces in Organization 100/100]"],
        [400, 4033, "Vous avez atteint la limite de 50 champs personnalisés."],
    ])("feature_unavailable: %i code %i %s", (statusCode, code, message) => {
        const classified = classifyClockifyError(new ClockifyApiError({ statusCode, body: { message, code } }));
        expect(classified?.code).toBe("feature_unavailable");
        expect(classified?.retryable).toBe(false);
        expect(classified?.statusCode).toBe(statusCode);
        expect(classified?.serverCode).toBe(String(code));
        expect(classified?.recovery).toMatch(/enable rates/i);
        expect(classified?.recovery).toMatch(/seat|quota/i);
    });

    it("plan/quota gating stays status-scoped", () => {
        expect(
            getStableErrorCode(
                new ClockifyApiError({ statusCode: 400, body: { message: "Enable rates in your workspace settings.", code: 501 } }),
            ),
        ).toBe("invalid_request");
        expect(getStableErrorCode(new ClockifyApiError({ statusCode: 403, body: { message: "x", code: 4033 } }))).toBe(
            "auth_or_permission",
        );
        expect(getStableErrorCode(new ClockifyApiError({ statusCode: 400, body: { message: "x", code: 40000 } }))).toBe(
            "invalid_request",
        );
    });

    it("invalid_request: approval period mismatch carries the approvalPeriod recovery", () => {
        const classified = classifyClockifyError(
            new ClockifyApiError({
                statusCode: 400,
                body: { message: "Approval period has changed, please update your app version.", code: 501 },
            }),
        );
        expect(classified?.code).toBe("invalid_request");
        expect(classified?.recovery).toMatch(/approvalSettings\.approvalPeriod/);
        expect(classified?.recovery).toMatch(/expenseApprovalSettings\.approvalPeriod/);
        expect(classified?.recovery).toMatch(/periods differ.*type TIMESHEET/);
    });

    it("invalid_request: a refused PAID status carries the add-a-payment recovery", () => {
        const classified = classifyClockifyError(
            new ClockifyApiError({
                statusCode: 400,
                body: {
                    message:
                        "Not explicitly possible to change to this status. Add payments to invoice to change its status to paid or partially paid.",
                    code: 501,
                },
            }),
        );
        expect(classified?.code).toBe("invalid_request");
        expect(classified?.recovery).toMatch(/payment of the balance/);
    });

    it("unrelated 400 still stays invalid_request", () => {
        expect(getStableErrorCode(new ClockifyApiError({ statusCode: 400, message: "name is required" }))).toBe(
            "invalid_request",
        );
    });

    it("classification carries recovery and retry data for a wired code", () => {
        const c = classifyClockifyError(
            new ClockifyApiError({ statusCode: 429, rawResponse: H({ "Retry-After": "5" }) as never }),
        );

        expect(c?.code).toBe("rate_limited_retry_after");
        expect(c?.retryable).toBe(true);
    });

    it("registry honesty flags unreachable codes and wired codes", () => {
        const by = (code: string) => CLOCKIFY_ERROR_CODES.find((entry) => entry.code === code);
        for (const code of ["host_routing_required", "dead_route"]) {
            expect((by(code) as { reachable?: boolean } | undefined)?.reachable, code).toBe(false);
        }
        for (const code of [
            "addon_token_restricted",
            "rate_limited_retry_after",
            "active_resource_delete_blocked",
            "manual_time_tracking_disabled",
            "entry_locked",
            "entry_approved",
        ]) {
            expect((by(code) as { reachable?: boolean } | undefined)?.reachable, code).toBe(true);
        }
    });
});
