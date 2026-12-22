import { describe, expect, it } from "vitest";

import type { Context } from "../src/client.js";

import { callGuarded } from "./guarded-call.js";
import { connectEach } from "./harness.js";

const connect = connectEach();

// An assignment as the list reads it back, every carried field away from its default.
const CURRENT_ASSIGNMENT = {
    id: "assign-1", period: { start: "2026-06-30T00:00:00Z", end: "2026-07-02T00:00:00Z" }, hoursPerDay: 5, billable: false,
    note: "Keep me", taskId: "task-1", startTime: "09:00",
};

function schedulingContext(captured: Record<string, unknown>): Context {
    return {
        workspaceId: "ws-1",
        client: {
            scheduling: {
                publish: async (req: unknown) => {
                    captured.publish = req;
                    return undefined;
                },
                getUsersCapacityFiltered: async (req: unknown) => {
                    captured.capacity = req;
                    return [{ userId: "u-1", capacityPerDay: 28800 }];
                },
                updateRecurring: async (req: unknown) => {
                    captured.updateRecurring = req;
                    return [{ id: "assign-1" }];
                },
                list: async (req: unknown) => {
                    captured.list = req;
                    return [CURRENT_ASSIGNMENT];
                },
                update: async (req: unknown) => {
                    captured.update = req;
                    return undefined;
                },
                deleteRecurring: async (req: unknown) => {
                    captured.deleteRecurring = req;
                    return [{ id: "assign-1" }];
                },
                delete: async (req: unknown) => {
                    captured.delete = req;
                    return undefined;
                },
            },
            users: { list: async () => [{ id: "u-1" }] },
            userGroups: { list: async () => [{ id: "g-1", userIds: ["u-1"] }] },
        } as never,
    };
}

function envelope(res: unknown): Record<string, unknown> {
    const text = (res as { content: Array<{ text: string }> }).content[0]?.text ?? "{}";
    return JSON.parse(text) as Record<string, unknown>;
}

describe("scheduling completion tools", () => {
    it("clockify_scheduling_publish is a write that pins the workspace and forwards only typed extra filters", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(schedulingContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_scheduling_publish",
            arguments: {
                start: "2026-06-01T00:00:00Z",
                end: "2026-06-07T00:00:00Z",
                notifyUsers: true,
                search: "bob",
                extra: {
                    userFilter: {
                        contains: "CONTAINS",
                        ids: ["u-1"],
                        sourceType: "USER_GROUP",
                        status: "ACTIVE",
                        statuses: ["ACTIVE", "PENDING"],
                    },
                    userGroupFilter: { contains: "CONTAINS_ONLY", ids: ["g-1"], status: "ALL" },
                    viewType: "TEAM",
                },
            },
        });
        expect(res.isError).toBeFalsy();
        expect(captured.publish).toEqual({
            workspaceId: "ws-1",
            start: "2026-06-01T00:00:00Z",
            end: "2026-06-07T00:00:00Z",
            notifyUsers: true,
            search: "bob",
            userFilter: {
                contains: "CONTAINS",
                ids: ["u-1"],
                sourceType: "USER_GROUP",
                status: "ACTIVE",
                statuses: ["ACTIVE", "PENDING"],
            },
            userGroupFilter: { contains: "CONTAINS_ONLY", ids: ["g-1"], status: "ALL" },
            viewType: "TEAM",
        });
        const json = envelope(res);
        expect(json.ok).toBe(true);
        expect((json.data as { published?: boolean }).published).toBe(true);
        expect(json.entity).toBe("scheduling_assignment");
        expect(json.changed).toBeUndefined();

        const tool = (await client.listTools()).tools.find(
            (t) => t.name === "clockify_scheduling_publish",
        );
        expect(tool?.annotations?.readOnlyHint).toBe(false);
        expect(tool?.description).toMatch(/everybody's, unless a filter finds someone/);
    });

    it("clockify_scheduling_publish reads every page of the people, and sends nothing when a page cannot be read", async () => {
        const args = { start: "2026-06-01T00:00:00Z", end: "2026-06-07T00:00:00Z", extra: { userFilter: { ids: ["u-200"] } } };
        const everyone = Array.from({ length: 201 }, (_, index) => ({ id: `u-${index}` }));
        let readable = true;
        const captured: Record<string, unknown> = {}, context = schedulingContext(captured);
        (context.client as unknown as { users: unknown }).users = {
            list: async ({ page }: { page: number }) => {
                if (page > 1 && !readable) throw new Error("page 2 failed");
                return everyone.slice((page - 1) * 200, page * 200);
            },
        };
        const client = await connect(context), publish = (more: object) => client.callTool({ name: "clockify_scheduling_publish", arguments: { ...args, ...more } });
        const { confirm_token } = envelope(await publish({ dry_run: true })).data as { confirm_token: string };

        readable = false;
        for (const more of [{ dry_run: true }, { confirm_token }]) expect((await publish(more)).isError).toBe(true);
        expect(captured.publish).toBeUndefined();

        readable = true;
        expect((await callGuarded(client, { name: "clockify_scheduling_publish", arguments: args })).isError).toBeFalsy();
        expect(captured.publish).toMatchObject({ userFilter: { ids: ["u-200"] } });
    });

    it.each([
        ["body", { start: "1900-01-01T00:00:00Z", end: "2100-01-01T00:00:00Z" }],
        ["workspaceId", "attacker-workspace"],
        ["start", "1900-01-01T00:00:00Z"],
        ["end", "2100-01-01T00:00:00Z"],
        ["page", 99],
        ["pageSize", 999],
        ["notifyUsers", true],
        ["search", "attacker-filter"],
    ])("clockify_scheduling_publish rejects reserved extra key %s before preview", async (key, value) => {
        const captured: Record<string, unknown> = {};
        const client = await connect(schedulingContext(captured));
        const res = await client.callTool({
            name: "clockify_scheduling_publish",
            arguments: {
                start: "2026-06-01T00:00:00Z",
                end: "2026-06-07T00:00:00Z",
                extra: { [key]: value },
                dry_run: true,
            },
        });

        expect(res.isError).toBe(true);
        expect(captured.publish).toBeUndefined();
    });

    it("clockify_scheduling_capacity passes pagination + filters and returns the rows read-only", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(schedulingContext(captured));
        const res = await client.callTool({
            name: "clockify_scheduling_capacity",
            arguments: {
                start: "2026-06-01T00:00:00Z",
                end: "2026-06-07T00:00:00Z",
                page: 2,
                pageSize: 10,
                search: "bob",
                extra: {
                    statusFilter: "PUBLISHED",
                    userFilter: { contains: "CONTAINS", ids: ["u-1"], status: "ACTIVE" },
                    userGroupFilter: { contains: "DOES_NOT_CONTAIN", ids: ["g-1"] },
                },
            },
        });
        expect(res.isError).toBeFalsy();
        expect(captured.capacity).toEqual({
            workspaceId: "ws-1",
            start: "2026-06-01T00:00:00Z",
            end: "2026-06-07T00:00:00Z",
            search: "bob",
            page: 2,
            pageSize: 10,
            statusFilter: "PUBLISHED",
            userFilter: { contains: "CONTAINS", ids: ["u-1"], status: "ACTIVE" },
            userGroupFilter: { contains: "DOES_NOT_CONTAIN", ids: ["g-1"] },
        });
        const json = envelope(res);
        expect(json.ok).toBe(true);
        expect(json.changed).toBeUndefined();
        expect((json.meta as { count?: number }).count).toBe(1);

        const tool = (await client.listTools()).tools.find(
            (t) => t.name === "clockify_scheduling_capacity",
        );
        expect(tool?.annotations?.readOnlyHint).toBe(true);
    });

    it.each([
        ["body", { start: "1900-01-01T00:00:00Z", end: "2100-01-01T00:00:00Z" }],
        ["workspaceId", "attacker-workspace"],
        ["start", "1900-01-01T00:00:00Z"],
        ["end", "2100-01-01T00:00:00Z"],
        ["page", 99],
        ["pageSize", 999],
        ["notifyUsers", true],
        ["search", "attacker-filter"],
    ])("clockify_scheduling_capacity rejects reserved extra key %s before the SDK", async (key, value) => {
        const captured: Record<string, unknown> = {};
        const client = await connect(schedulingContext(captured));
        const res = await client.callTool({
            name: "clockify_scheduling_capacity",
            arguments: {
                start: "2026-06-01T00:00:00Z",
                end: "2026-06-07T00:00:00Z",
                extra: { [key]: value },
            },
        });

        expect(res.isError).toBe(true);
        expect(captured.capacity).toBeUndefined();
    });
});

it("clockify_scheduling_assignments_list asks for its pages in the order of the ID", async () => {
    const captured: Record<string, unknown> = {};
    const client = await connect(schedulingContext(captured));
    const window = { start: "2026-06-01T00:00:00Z", end: "2026-07-01T00:00:00Z" };
    await client.callTool({ name: "clockify_scheduling_assignments_list", arguments: { ...window, page: 2, pageSize: 2 } });
    expect(captured.list).toEqual({ workspaceId: "ws-1", ...window, "sort-column": "ID", page: 2, "page-size": 2 });
});

describe("scheduling edit/delete re-point to the live recurring routes", () => {
    it("clockify_scheduling_assignments_update calls updateRecurring (PATCH), never the dead bare update", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(schedulingContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_scheduling_assignments_update",
            arguments: {
                assignmentId: "assign-1",
                start: "2026-07-01T00:00:00Z",
                end: "2026-07-05T00:00:00Z",
                hoursPerDay: 6,
                note: "shifted",
                billable: true,
                seriesUpdateOption: "THIS_AND_FOLLOWING",
            },
        });
        expect(res.isError).toBeFalsy();
        expect(captured.update).toBeUndefined();
        expect(captured.updateRecurring).toEqual({
            workspaceId: "ws-1",
            assignmentId: "assign-1",
            body: {
                start: "2026-07-01T00:00:00Z",
                end: "2026-07-05T00:00:00Z",
                hoursPerDay: 6,
                note: "shifted",
                billable: true,
                taskId: "task-1",
                startTime: "09:00",
                seriesUpdateOption: "THIS_AND_FOLLOWING",
            },
        });
        const json = envelope(res);
        expect(json.ok).toBe(true);
        expect(json.entity).toBe("scheduling_assignment");
        expect(
            (json.changed as { updated?: Array<{ type?: string; id?: string }> }).updated?.[0],
        ).toMatchObject({ type: "scheduling_assignment", id: "assign-1" });
    });

    it("clockify_scheduling_assignments_update keeps the note, task, start time, billable and hours it read when only moving dates", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(schedulingContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_scheduling_assignments_update",
            arguments: {
                assignmentId: "assign-1",
                start: "2026-07-01T00:00:00Z",
                end: "2026-07-05T00:00:00Z",
            },
        });
        expect(res.isError).toBeFalsy();
        expect(captured.updateRecurring).toEqual({
            workspaceId: "ws-1",
            assignmentId: "assign-1",
            body: {
                start: "2026-07-01T00:00:00Z", end: "2026-07-05T00:00:00Z",
                hoursPerDay: 5, billable: false, note: "Keep me", taskId: "task-1", startTime: "09:00",
            },
        });
        expect(captured.list).toMatchObject({ workspaceId: "ws-1", start: "2026-07-01T00:00:00Z", end: "2026-07-05T00:00:00Z" });
    });

    // Clockify refuses a plain date and a time without a zone (live-edges-of-a-period.json rows 57 and 59, live-plan-forms.json rows 44 to 59).
    it("says that start and end need a time and a zone", async () => {
        const { tools } = await (await connect(schedulingContext({}))).listTools();
        for (const name of ["clockify_scheduling_assignments_create", "clockify_schedule_work", "clockify_scheduling_publish", "clockify_scheduling_capacity"]) {
            const { start } = tools.find((tool) => tool.name === name)!.inputSchema.properties as Record<string, { description?: string }>;
            expect(start!.description, name).toMatch(/end.*time and zone/);
        }
    });

    // No answer of Clockify has the flag (omissions-scheduling-owner.json rows 17 to 19), so the update cannot keep it.
    it.each([
        [undefined, ["value_not_carried"]],
        [true, []],
        [false, []],
    ])("clockify_scheduling_assignments_update sends includeNonWorkingDays %s and names its reset in %j", async (includeNonWorkingDays, codes) => {
        const captured: Record<string, unknown> = {};
        const client = await connect(schedulingContext(captured));
        const args = { assignmentId: "assign-1", start: "2026-07-01T00:00:00Z", end: "2026-07-05T00:00:00Z", ...(includeNonWorkingDays !== undefined && { includeNonWorkingDays }) };
        const of = (warnings: unknown) => ((warnings ?? []) as { code: string }[]).map(({ code }) => code);

        const preview = envelope(await client.callTool({ name: "clockify_scheduling_assignments_update", arguments: { ...args, dry_run: true } })).data as { preview: { warnings?: unknown } };
        expect(of(preview.preview.warnings)).toEqual(codes);
        const done = envelope(await callGuarded(client, { name: "clockify_scheduling_assignments_update", arguments: args }));

        expect(done.ok).toBe(true);
        expect(of(done.warnings)).toEqual(codes);
        expect((captured.updateRecurring as { body: Record<string, unknown> }).body.includeNonWorkingDays).toBe(includeNonWorkingDays);
    });

    it("clockify_scheduling_assignments_update sends an empty note so the note can be cleared", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(schedulingContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_scheduling_assignments_update",
            arguments: { assignmentId: "assign-1", start: "2026-07-01T00:00:00Z", end: "2026-07-05T00:00:00Z", note: "" },
        });
        expect(res.isError).toBeFalsy();
        expect((captured.updateRecurring as { body: Record<string, unknown> }).body).toMatchObject({ note: "" });
    });

    it("clockify_scheduling_assignments_update refuses before any write when the assignment is not in the window", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(schedulingContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_scheduling_assignments_update",
            arguments: { assignmentId: "assign-missing", start: "2026-07-01T00:00:00Z", end: "2026-07-05T00:00:00Z" },
        });
        expect(res.isError).toBe(true);
        expect(captured.updateRecurring).toBeUndefined();
    });

    it("clockify_scheduling_assignments_update rejects user/project reassignment without calling the SDK", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(schedulingContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_scheduling_assignments_update",
            arguments: {
                assignmentId: "assign-1",
                start: "2026-07-01T00:00:00Z",
                end: "2026-07-05T00:00:00Z",
                userId: "u-2",
            },
        });
        expect(res.isError).toBe(true);
        expect(captured.updateRecurring).toBeUndefined();
        expect(captured.update).toBeUndefined();
        const json = envelope(res);
        expect(json.ok).toBe(false);
        expect((json.error as { code?: string }).code).toBe("invalid_request");
    });

    it("clockify_scheduling_assignments_delete calls deleteRecurring after confirmation, forwarding seriesUpdateOption", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(schedulingContext(captured));
        const dry = envelope(
            await client.callTool({
                name: "clockify_scheduling_assignments_delete",
                arguments: {
                    assignmentId: "assign-1",
                    seriesUpdateOption: "ALL",
                    dry_run: true,
                },
            }),
        );
        const token = (dry.data as { confirm_token?: string }).confirm_token;
        expect(token).toBeTruthy();
        const res = await client.callTool({
            name: "clockify_scheduling_assignments_delete",
            arguments: {
                assignmentId: "assign-1",
                seriesUpdateOption: "ALL",
                confirm_token: token,
            },
        });
        expect(res.isError).toBeFalsy();
        expect(captured.delete).toBeUndefined();
        expect(captured.deleteRecurring).toEqual({
            workspaceId: "ws-1",
            assignmentId: "assign-1",
            seriesUpdateOption: "ALL",
        });
        const json = envelope(res);
        expect(json.ok).toBe(true);
        expect((json.data as { deleted?: boolean }).deleted).toBe(true);
    });

    it("clockify_scheduling_assignments_delete omits seriesUpdateOption when not supplied", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(schedulingContext(captured));
        const dry = envelope(
            await client.callTool({
                name: "clockify_scheduling_assignments_delete",
                arguments: { assignmentId: "assign-1", dry_run: true },
            }),
        );
        const token = (dry.data as { confirm_token?: string }).confirm_token;
        await client.callTool({
            name: "clockify_scheduling_assignments_delete",
            arguments: { assignmentId: "assign-1", confirm_token: token },
        });
        expect(captured.deleteRecurring).toEqual({
            workspaceId: "ws-1",
            assignmentId: "assign-1",
        });
    });
});
