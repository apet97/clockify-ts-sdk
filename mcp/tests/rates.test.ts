import { describe, expect, it } from "vitest";

import { workspaceCalendar } from "../src/calendar.js";
import type { Context } from "../src/client.js";

import { callGuarded } from "./guarded-call.js";
import { connectEach } from "./harness.js";

const connect = connectEach();

function ratesContext(captured: Record<string, unknown>): Context {
    return {
        workspaceId: "ws-1",
        calendar: async () => ({ timeZone: "UTC", weekStart: "MONDAY" }),
        client: {
            projects: {
                updateUserHourlyRate: async (r: unknown) => {
                    captured.projHourly = r;
                    return { id: "proj-1" };
                },
                updateUserCostRate: async (r: unknown) => {
                    captured.projCost = r;
                    return { id: "proj-1" };
                },
            },
            tasks: {
                updateBillableRate: async (r: unknown) => {
                    captured.taskHourly = r;
                    return { id: "task-1" };
                },
                updateCostRate: async (r: unknown) => {
                    captured.taskCost = r;
                    return { id: "task-1" };
                },
            },
            workspaces: {
                updateUserHourlyRate: async (r: unknown) => {
                    captured.wsHourly = r;
                    return {};
                },
                updateUserCostRate: async (r: unknown) => {
                    captured.wsCost = r;
                    return {};
                },
            },
        } as never,
    };
}

it("the set-rate tools say which entries a new rate changes, with and without since", async () => {
    // live-rates-on-entries.json: without since the entries of earlier days kept their rate (row 49); with it they changed, the invoiced one too (row 59).
    const { tools } = await (await connect(ratesContext({}))).listTools();
    for (const name of ["clockify_projects_set_member_rate", "clockify_tasks_set_rate", "clockify_users_set_member_rate"]) {
        const { since } = tools.find((tool) => tool.name === name)!.inputSchema.properties as Record<string, { description: string }>;
        expect(since!.description, name).toMatch(/repriced, invoiced ones too\. Without it only entries from today/);
    }
});

describe("rate-setting tools convert MAJOR → integer minor and route by kind", () => {
    it("clockify_projects_set_member_rate HOURLY → updateUserHourlyRate with minor units", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(ratesContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_projects_set_member_rate",
            arguments: { projectId: "proj-1", userId: "u1", rateKind: "HOURLY", amount: 75 },
        });
        expect(res.isError).toBeFalsy();
        expect(captured.projHourly).toEqual({ workspaceId: "ws-1", projectId: "proj-1", userId: "u1", amount: 7500 });
        expect(captured.projCost).toBeUndefined();
    });

    it("clockify_projects_set_member_rate coerces a numeric-string amount (\"75\" → 75 → 7500 minor)", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(ratesContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_projects_set_member_rate",
            arguments: { projectId: "proj-1", userId: "u1", rateKind: "HOURLY", amount: "75" },
        });
        expect(res.isError).toBeFalsy();
        expect(captured.projHourly).toEqual({ workspaceId: "ws-1", projectId: "proj-1", userId: "u1", amount: 7500 });
    });

    it("clockify_projects_set_member_rate COST → updateUserCostRate, with float-safe rounding", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(ratesContext(captured));
        await callGuarded(client, {
            name: "clockify_projects_set_member_rate",
            arguments: { projectId: "proj-1", userId: "u1", rateKind: "COST", amount: 75.5, since: "2026-06-01" },
        });
        expect(captured.projCost).toEqual({
            workspaceId: "ws-1",
            projectId: "proj-1",
            userId: "u1",
            amount: 7550,
            since: "2026-06-01T00:00:00Z",
        });
    });

    it("clockify_tasks_set_rate HOURLY → tasks.updateBillableRate", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(ratesContext(captured));
        await callGuarded(client, {
            name: "clockify_tasks_set_rate",
            arguments: { projectId: "proj-1", taskId: "task-1", rateKind: "HOURLY", amount: 120 },
        });
        expect(captured.taskHourly).toEqual({
            workspaceId: "ws-1",
            projectId: "proj-1",
            taskId: "task-1",
            amount: 12000,
        });
    });

    it.each([
        ["no calendar", {}],
        ["the fallback calendar", { calendar: async () => workspaceCalendar() }],
    ])("asks for a timestamp and sends nothing when the account's time zone is not known: %s", async (_case, calendar) => {
        const captured: Record<string, unknown> = {};
        const client = await connect({ ...ratesContext(captured), calendar: undefined, ...calendar } as Context);
        const res = await client.callTool({
            name: "clockify_users_set_member_rate",
            arguments: { userId: "u1", rateKind: "COST", amount: 60, since: "2026-06-01", dry_run: true },
        });
        expect(res.isError).toBe(true);
        expect(JSON.stringify(res.structuredContent)).toContain("2026-06-01T00:00:00Z");
        expect(captured).toEqual({});
    });

    it("clockify_users_set_member_rate COST → workspaces.updateUserCostRate", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(ratesContext(captured));
        await callGuarded(client, {
            name: "clockify_users_set_member_rate",
            arguments: { userId: "u1", rateKind: "COST", amount: 60, since: "2026-06-01" },
        });
        expect(captured.wsCost).toEqual({
            workspaceId: "ws-1",
            userId: "u1",
            amount: 6000,
            since: "2026-06-01T00:00:00Z",
        });
    });

    it("clockify_users_set_member_rate emits a writeReceipt (entity + changed.updated)", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(ratesContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_users_set_member_rate",
            arguments: { userId: "u1", rateKind: "HOURLY", amount: 80 },
        });
        const text = (res as { content: Array<{ text: string }> }).content[0]?.text ?? "{}";
        const json = JSON.parse(text) as {
            ok: boolean;
            entity?: string;
            changed?: { updated?: Array<{ type: string; id: string }> };
        };
        expect(json.ok).toBe(true);
        expect(json.entity).toBe("workspace_member");
        expect(json.changed?.updated).toEqual([{ type: "workspace_member", id: "u1" }]);
    });
});
