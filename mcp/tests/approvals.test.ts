import { describe, expect, it } from "vitest";

import type { Context } from "../src/client.js";

import { callGuarded } from "./guarded-call.js";
import { connectEach } from "./harness.js";

const connect = connectEach();

interface ApprovalsSpy {
    list: (req: unknown) => Promise<unknown>;
    submit: (req: unknown) => Promise<unknown>;
    updateStatus: (req: unknown) => Promise<unknown>;
    resubmit: (req: unknown) => Promise<unknown>;
    submitWithType: (req: unknown) => Promise<unknown>;
    submitForUserWithType: (req: unknown) => Promise<unknown>;
}

function approvalsContext(
    captured: Record<string, unknown>,
    overrides: Partial<ApprovalsSpy> = {},
): Context {
    const approvals: ApprovalsSpy = {
        list: async (req: unknown) => {
            captured.list = req;
            return [{ id: "ar-1" }, { id: "ar-2" }];
        },
        submit: async (req: unknown) => {
            captured.submit = req;
            return { id: "ar-9", status: { state: "PENDING" } };
        },
        updateStatus: async (req: unknown) => {
            captured.updateStatus = req;
            return { id: "ar-1", status: { state: "APPROVED" } };
        },
        resubmit: async (req: unknown) => {
            captured.resubmit = req;
            return [{ id: "te-1" }];
        },
        submitWithType: async (req: unknown) => {
            captured.submitWithType = req;
            return { id: "ar-7", type: "TIMESHEET", status: { state: "PENDING" } };
        },
        submitForUserWithType: async (req: unknown) => {
            captured.submitForUserWithType = req;
            return { id: "ar-8", type: "EXPENSE", status: { state: "PENDING" } };
        },
        ...overrides,
    };
    return {
        workspaceId: "ws-1",
        client: { approvals } as never,
    };
}

function httpError(message: string, statusCode: number): Error {
    const err = new Error(message) as Error & { statusCode: number };
    err.statusCode = statusCode;
    return err;
}

function envelope(res: unknown): Record<string, unknown> {
    const text = (res as { content: Array<{ text: string }> }).content[0]?.text ?? "{}";
    return JSON.parse(text) as Record<string, unknown>;
}

function rawText(res: unknown): string {
    return (res as { content: Array<{ text: string }> }).content[0]?.text ?? "";
}

describe("clockify_approvals_list", () => {
    it("defaults page/page-size, pins the workspace, omits status, and reports count", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(approvalsContext(captured));
        const res = await client.callTool({
            name: "clockify_approvals_list",
            arguments: {},
        });
        expect(res.isError).toBeFalsy();
        expect(captured.list).toEqual({
            workspaceId: "ws-1",
            types: ["TIMESHEET", "EXPENSE", "TIMESHEET_AND_EXPENSE"],
            page: 1,
            "page-size": 50,
        });
        const json = envelope(res);
        expect(json.ok).toBe(true);
        expect((json.meta as { count?: number }).count).toBe(2);
        expect((json.meta as { workspaceId?: string }).workspaceId).toBe("ws-1");
        expect(Array.isArray(json.data)).toBe(true);
        expect((json.data as unknown[]).length).toBe(2);
    });

    it("forwards an explicit status filter and pagination overrides verbatim", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(approvalsContext(captured));
        const res = await client.callTool({
            name: "clockify_approvals_list",
            arguments: { status: "PENDING", page: 3, pageSize: 25 },
        });
        expect(res.isError).toBeFalsy();
        expect(captured.list).toEqual({
            workspaceId: "ws-1",
            types: ["TIMESHEET", "EXPENSE", "TIMESHEET_AND_EXPENSE"],
            page: 3,
            "page-size": 25,
            status: "PENDING",
        });
    });

    it("is annotated read-only", async () => {
        const client = await connect(approvalsContext({}));
        const tool = (await client.listTools()).tools.find(
            (t) => t.name === "clockify_approvals_list",
        );
        expect(tool?.annotations?.readOnlyHint).toBe(true);
    });

    it.each(["REJECTED", "WITHDRAWN_SUBMISSION", "WITHDRAWN"] as const)(
        "rejects the non-listable status %s at the schema before any list call",
        async (status) => {
            const captured: Record<string, unknown> = {};
            const client = await connect(approvalsContext(captured));
            const res = await client.callTool({
                name: "clockify_approvals_list",
                arguments: { status },
            });
            expect(res.isError).toBe(true);
            expect(rawText(res)).toMatch(/status|-32602|Input validation/i);
            expect(captured.list).toBeUndefined();
        },
    );

    it("rejects an out-of-range pageSize at the schema before any list call", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(approvalsContext(captured));
        const res = await client.callTool({
            name: "clockify_approvals_list",
            arguments: { pageSize: 500 },
        });
        expect(res.isError).toBe(true);
        expect(rawText(res)).toMatch(/-32602|Input validation/i);
        expect(captured.list).toBeUndefined();
    });

    it("classifies an upstream 429 as rate_limited via the defineTool catch path", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(
            approvalsContext(captured, {
                list: async () => {
                    throw httpError("too many requests", 429);
                },
            }),
        );
        const res = await client.callTool({
            name: "clockify_approvals_list",
            arguments: {},
        });
        expect(res.isError).toBe(true);
        const json = envelope(res);
        expect(json.ok).toBe(false);
        expect((json.error as { code?: string }).code).toBe("rate_limited");
        expect((json.recovery as { retryable?: boolean }).retryable).toBe(true);
    });
});

describe("clockify_approvals_submit", () => {
    it("wraps period/periodStart in a typed body envelope and pins the workspace", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(approvalsContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_approvals_submit",
            arguments: { period: "SEMI_MONTHLY", periodStart: "2026-06-01T00:00:00Z" },
        });
        expect(res.isError).toBeFalsy();
        expect(captured.submit).toEqual({
            workspaceId: "ws-1",
            body: { period: "SEMI_MONTHLY", periodStart: "2026-06-01T00:00:00Z" },
        });
        const json = envelope(res);
        expect(json.ok).toBe(true);
        expect((json.meta as { workspaceId?: string }).workspaceId).toBe("ws-1");
        expect((json.changed as { created: Array<{ type: string; id: string }> }).created).toEqual([
            { type: "approval_request", id: "ar-9" },
        ]);
    });

    it("rejects BIWEEKLY (not a live Clockify period) at the schema before any submit call", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(approvalsContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_approvals_submit",
            arguments: { period: "BIWEEKLY", periodStart: "2026-06-01T00:00:00Z" },
        });
        expect(res.isError).toBe(true);
        expect(rawText(res)).toMatch(/period|BIWEEKLY|-32602|Input validation/i);
        expect(captured.submit).toBeUndefined();
    });

    it("is annotated as a (non-idempotent) write", async () => {
        const client = await connect(approvalsContext({}));
        const tool = (await client.listTools()).tools.find(
            (t) => t.name === "clockify_approvals_submit",
        );
        expect(tool?.annotations?.readOnlyHint).toBe(false);
        expect(tool?.annotations?.idempotentHint).toBe(false);
    });

    it("rejects a missing period at the schema before any submit call", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(approvalsContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_approvals_submit",
            arguments: { periodStart: "2026-06-01T00:00:00Z" },
        });
        expect(res.isError).toBe(true);
        expect(rawText(res)).toMatch(/period/);
        expect(captured.submit).toBeUndefined();
    });

    it("rejects an empty periodStart (min length 1) before any submit call", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(approvalsContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_approvals_submit",
            arguments: { period: "WEEKLY", periodStart: "" },
        });
        expect(res.isError).toBe(true);
        expect(captured.submit).toBeUndefined();
    });

    it("surfaces an upstream 500 as clockify_upstream_error", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(
            approvalsContext(captured, {
                submit: async () => {
                    throw httpError("server exploded", 500);
                },
            }),
        );
        const res = await callGuarded(client, {
            name: "clockify_approvals_submit",
            arguments: { period: "WEEKLY", periodStart: "2026-06-01T00:00:00Z" },
        });
        expect(res.isError).toBe(true);
        const json = envelope(res);
        expect((json.error as { code?: string }).code).toBe("clockify_upstream_error");
        expect((json.error as { message?: string }).message).toBe("server exploded");
    });
});

describe("clockify_approvals_update_state", () => {
    it("omits note from the body when not supplied and reports the approval id", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(approvalsContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_approvals_update_state",
            arguments: { approvalRequestId: "ar-1", state: "APPROVED" },
        });
        expect(res.isError).toBeFalsy();
        expect(captured.updateStatus).toEqual({
            workspaceId: "ws-1",
            approvalRequestId: "ar-1",
            body: { state: "APPROVED" },
        });
        const json = envelope(res);
        expect(json.ok).toBe(true);
        expect((json.meta as { approvalRequestId?: string }).approvalRequestId).toBe("ar-1");
        expect((json.changed as { updated: Array<{ type: string; id: string }> }).updated).toEqual([
            { type: "approval_request", id: "ar-1" },
        ]);
    });

    it("includes note in the body when supplied", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(approvalsContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_approvals_update_state",
            arguments: { approvalRequestId: "ar-7", state: "REJECTED", note: "Missing entries" },
        });
        expect(res.isError).toBeFalsy();
        expect(captured.updateStatus).toEqual({
            workspaceId: "ws-1",
            approvalRequestId: "ar-7",
            body: { state: "REJECTED", note: "Missing entries" },
        });
    });

    it("is annotated as an idempotent write", async () => {
        const client = await connect(approvalsContext({}));
        const tool = (await client.listTools()).tools.find(
            (t) => t.name === "clockify_approvals_update_state",
        );
        expect(tool?.annotations?.readOnlyHint).toBe(false);
        expect(tool?.annotations?.idempotentHint).toBe(true);
    });

    it("rejects an empty approvalRequestId before any update call", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(approvalsContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_approvals_update_state",
            arguments: { approvalRequestId: "", state: "APPROVED" },
        });
        expect(res.isError).toBe(true);
        expect(captured.updateStatus).toBeUndefined();
    });

    it("rejects a state outside the APPROVAL_STATES enum before any update call", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(approvalsContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_approvals_update_state",
            arguments: { approvalRequestId: "ar-1", state: "MAYBE" },
        });
        expect(res.isError).toBe(true);
        expect(rawText(res)).toMatch(/state/);
        expect(captured.updateStatus).toBeUndefined();
    });

    it("maps a 404 from the update call to not_found", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(
            approvalsContext(captured, {
                updateStatus: async () => {
                    throw httpError("approval request not found", 404);
                },
            }),
        );
        const res = await callGuarded(client, {
            name: "clockify_approvals_update_state",
            arguments: { approvalRequestId: "ar-x", state: "WITHDRAWN_APPROVAL" },
        });
        expect(res.isError).toBe(true);
        const json = envelope(res);
        expect((json.error as { code?: string }).code).toBe("not_found");
    });

    it.each(["WITHDRAWN_APPROVAL", "WITHDRAWN_SUBMISSION"] as const)(
        "accepts the real withdrawn state %s and forwards it verbatim",
        async (state) => {
            const captured: Record<string, unknown> = {};
            const client = await connect(approvalsContext(captured));
            const res = await callGuarded(client, {
                name: "clockify_approvals_update_state",
                arguments: { approvalRequestId: "ar-1", state },
            });
            expect(res.isError).toBeFalsy();
            expect(captured.updateStatus).toEqual({
                workspaceId: "ws-1",
                approvalRequestId: "ar-1",
                body: { state },
            });
        },
    );

    it("rejects the bare WITHDRAWN value (not a live state) before any update call", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(approvalsContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_approvals_update_state",
            arguments: { approvalRequestId: "ar-1", state: "WITHDRAWN" },
        });
        expect(res.isError).toBe(true);
        expect(rawText(res)).toMatch(/state|WITHDRAWN|-32602|Input validation/i);
        expect(captured.updateStatus).toBeUndefined();
    });
});

describe("clockify_approvals_resubmit", () => {
    it("names the type of the request in the body, which Clockify refuses to do without, and pins the workspace", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(approvalsContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_approvals_resubmit",
            arguments: { period: "MONTHLY", periodStart: "2026-06-01T00:00:00Z" },
        });
        expect(res.isError).toBeFalsy();
        expect(captured.resubmit).toEqual({
            workspaceId: "ws-1",
            body: { period: "MONTHLY", periodStart: "2026-06-01T00:00:00Z", type: "TIMESHEET" },
        });
        const json = envelope(res);
        expect(json.ok).toBe(true);
        expect((json.meta as { workspaceId?: string }).workspaceId).toBe("ws-1");
        expect(json.entity).toBe("approval_request");
        expect(json.changed).toBeUndefined();
    });

    it("adds to an expense request when the type says so", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(approvalsContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_approvals_resubmit",
            arguments: { period: "WEEKLY", periodStart: "2026-06-01T00:00:00Z", type: "EXPENSE" },
        });
        expect(res.isError).toBeFalsy();
        expect(captured.resubmit).toEqual({
            workspaceId: "ws-1",
            body: { period: "WEEKLY", periodStart: "2026-06-01T00:00:00Z", type: "EXPENSE" },
        });
    });

    it("rejects BIWEEKLY which submit allows but resubmit's narrower enum does not", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(approvalsContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_approvals_resubmit",
            arguments: { period: "BIWEEKLY", periodStart: "2026-06-01T00:00:00Z" },
        });
        expect(res.isError).toBe(true);
        expect(rawText(res)).toMatch(/period|BIWEEKLY/);
        expect(captured.resubmit).toBeUndefined();
    });

    it("maps a 403 from the resubmit call to auth_or_permission", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(
            approvalsContext(captured, {
                resubmit: async () => {
                    throw httpError("forbidden", 403);
                },
            }),
        );
        const res = await callGuarded(client, {
            name: "clockify_approvals_resubmit",
            arguments: { period: "WEEKLY", periodStart: "2026-06-01T00:00:00Z" },
        });
        expect(res.isError).toBe(true);
        const json = envelope(res);
        expect((json.error as { code?: string }).code).toBe("auth_or_permission");
        expect((json.recovery as { retryable?: boolean }).retryable).toBe(false);
    });
});

describe("clockify_approvals_submit_with_type", () => {
    it("sends the type in the approvalRequestId path slot and omits an unset period", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(approvalsContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_approvals_submit_with_type",
            arguments: { type: "TIMESHEET", periodStart: "2026-08-03T00:00:00Z" },
        });
        expect(res.isError).toBeFalsy();
        expect(captured.submitWithType).toEqual({
            workspaceId: "ws-1",
            approvalRequestId: "TIMESHEET",
            body: { periodStart: "2026-08-03T00:00:00Z" },
        });
    });

    it("rejects the combined type that only the for-user route accepts", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(approvalsContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_approvals_submit_with_type",
            arguments: {
                type: "TIMESHEET_AND_EXPENSE",
                periodStart: "2026-08-03T00:00:00Z",
            },
        });
        expect(res.isError).toBe(true);
        expect(captured.submitWithType).toBeUndefined();
    });

    it("classifies a 4xx from the wire as an error envelope", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(
            approvalsContext(captured, {
                submitWithType: async () => {
                    throw httpError("period start does not match the workspace setting", 400);
                },
            }),
        );
        const res = await callGuarded(client, {
            name: "clockify_approvals_submit_with_type",
            arguments: { type: "EXPENSE", periodStart: "2026-08-03T00:00:00Z" },
        });
        expect(res.isError).toBe(true);
        expect(envelope(res).error).toBeDefined();
    });
});

describe("clockify_approvals_submit_for_user_with_type", () => {
    it("accepts the combined type and forwards period when given", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(approvalsContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_approvals_submit_for_user_with_type",
            arguments: {
                userId: "0000000000000000000000a9",
                type: "TIMESHEET_AND_EXPENSE",
                periodStart: "2026-08-03T00:00:00Z",
                period: "WEEKLY",
            },
        });
        expect(res.isError).toBeFalsy();
        expect(captured.submitForUserWithType).toEqual({
            workspaceId: "ws-1",
            userId: "0000000000000000000000a9",
            type: "TIMESHEET_AND_EXPENSE",
            body: { periodStart: "2026-08-03T00:00:00Z", period: "WEEKLY" },
        });
    });
});
