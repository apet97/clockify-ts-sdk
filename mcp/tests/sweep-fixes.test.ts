import { describe, expect, it } from "vitest";

import type { Context } from "../src/client.js";

import { callGuarded } from "./guarded-call.js";
import { connectEach } from "./harness.js";

const connect = connectEach();

function dataOf(res: unknown): Record<string, unknown> {
    return JSON.parse(
        (res as { content: Array<{ text: string }> }).content[0]?.text ?? "{}",
    ) as Record<string, unknown>;
}

describe("clockify_time_off_requests_update_status — correct method, path, and field", () => {
    const POLICY_ID = "000000000000000000000301";

    it("calls changeTimeOffRequestStatus (policy-scoped) with the `status` wire field, not updateStatus/statusType", async () => {
        const captured: Record<string, unknown> = {};
        const ctx: Context = {
            workspaceId: "ws-1",
            client: {
                timeOff: {
                    changeTimeOffRequestStatus: async (r: unknown) => {
                        captured.change = r;
                        return { id: "req-1" };
                    },
                    updateStatus: async (r: unknown) => {
                        captured.updateStatus = r;
                        return {};
                    },
                },
            } as never,
        };
        const client = await connect(ctx);
        const res = await callGuarded(client, {
            name: "clockify_time_off_requests_update_status",
            arguments: {
                policyId: POLICY_ID,
                requestId: "req-1",
                statusType: "APPROVED",
                note: "ok",
            },
        });
        expect(res.isError).toBeFalsy();
        expect(captured.change).toEqual({
            workspaceId: "ws-1",
            policyId: POLICY_ID,
            requestId: "req-1",
            body: { status: "APPROVED", note: "ok" },
        });
        expect(captured.updateStatus).toBeUndefined();
    });

    it("omits note from the body when not provided (note is live-optional)", async () => {
        const captured: Record<string, unknown> = {};
        const ctx: Context = {
            workspaceId: "ws-1",
            client: {
                timeOff: {
                    changeTimeOffRequestStatus: async (r: unknown) => {
                        captured.change = r;
                        return { id: "req-1" };
                    },
                },
            } as never,
        };
        const client = await connect(ctx);
        const res = await callGuarded(client, {
            name: "clockify_time_off_requests_update_status",
            arguments: { policyId: POLICY_ID, requestId: "req-1", statusType: "REJECTED" },
        });
        expect(res.isError).toBeFalsy();
        expect(captured.change).toEqual({
            workspaceId: "ws-1",
            policyId: POLICY_ID,
            requestId: "req-1",
            body: { status: "REJECTED" },
        });
    });

    it("rejects PENDING and WITHDRAWN at the input layer (only APPROVED/REJECTED are valid targets)", async () => {
        const captured: Record<string, unknown> = {};
        const ctx: Context = {
            workspaceId: "ws-1",
            client: {
                timeOff: {
                    changeTimeOffRequestStatus: async (r: unknown) => {
                        captured.change = r;
                        return { id: "req-1" };
                    },
                },
            } as never,
        };
        const client = await connect(ctx);
        for (const statusType of ["PENDING", "WITHDRAWN"]) {
            const res = await client.callTool({
                name: "clockify_time_off_requests_update_status",
                arguments: { policyId: POLICY_ID, requestId: "req-1", statusType },
            });
            expect(res.isError).toBeTruthy();
        }
        expect(captured.change).toBeUndefined();
    });
});

describe("clockify_expenses_categories_delete — archive before delete", () => {
    it("archives (PATCH status) the category before deleting it", async () => {
        const order: string[] = [];
        const captured: Record<string, unknown> = {};
        const ctx: Context = {
            workspaceId: "ws-1",
            client: {
                expenseCategories: {
                    archive: async (r: unknown) => {
                        order.push("archive");
                        captured.archive = r;
                        return {};
                    },
                    delete: async (r: unknown) => {
                        order.push("delete");
                        captured.delete = r;
                        return {};
                    },
                },
            } as never,
        };
        const client = await connect(ctx);
        const dry = dataOf(
            await client.callTool({
                name: "clockify_expenses_categories_delete",
                arguments: { categoryId: "cat-1", dry_run: true },
            }),
        );
        const token = (dry.data as { confirm_token?: string }).confirm_token;
        expect(token).toBeTruthy();
        expect(order).toEqual([]);
        const res = await client.callTool({
            name: "clockify_expenses_categories_delete",
            arguments: { categoryId: "cat-1", confirm_token: token },
        });
        expect(res.isError).toBeFalsy();
        expect(order).toEqual(["archive", "delete"]);
        expect(captured.archive).toEqual({
            workspaceId: "ws-1",
            categoryId: "cat-1",
            archived: true,
        });
        expect(captured.delete).toEqual({ workspaceId: "ws-1", categoryId: "cat-1" });
    });
});
