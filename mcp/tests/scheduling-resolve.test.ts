import { ClockifyApiError, ClockifyApiTimeoutError } from "@apet97/clockify115-sdk";
import { describe, expect, it } from "vitest";

import type { Context } from "../src/client.js";

import { callGuarded } from "./guarded-call.js";
import { connectEach } from "./harness.js";

/** A failure that provably never left the SDK. Only such a failure is definite (AM-4). */
function notSent(message: string): ClockifyApiTimeoutError {
    const error = new ClockifyApiTimeoutError(message);
    Object.defineProperty(error, Symbol.for("@apet97/clockify115-sdk.notSent"), { value: true });
    return error;
}

const connect = connectEach();

const ALICE = "aaaaaaaaaaaaaaaaaaaaaaaa";
const SAM1 = "cccccccccccccccccccccccc";
const SAM2 = "dddddddddddddddddddddddd";
const ME = "eeeeeeeeeeeeeeeeeeeeeeee";
const PROJ = "111111111111111111111111";

function schedulingContext(captured: Record<string, unknown>): Context {
    return {
        workspaceId: "ws-1",
        client: {
            scheduling: {
                createRecurring: async (req: unknown) => {
                    captured.createRecurring = req;
                    return [{ id: "asg-1" }];
                },
                publish: async (req: unknown) => {
                    captured.publish = req;
                },
                update: async (req: unknown) => {
                    captured.update = req;
                    return { id: "asg-1" };
                },
                updateRecurring: async (req: unknown) => {
                    captured.updateRecurring = req;
                    return [{ id: "asg-1" }];
                },
                list: async () => [
                    { id: "asg-1", period: { start: "2026-06-01T00:00:00Z", end: "2026-06-03T00:00:00Z" }, hoursPerDay: 4, billable: true },
                ],
            },
            users: {
                list: async () => {
                    captured.usersListCalled = true;
                    return [
                        { id: ALICE, name: "Alice" },
                        { id: SAM1, name: "Sam" },
                        { id: SAM2, name: "Sam" },
                    ];
                },
                getCurrentUser: async () => ({ id: ME }),
            },
            projects: {
                list: async (req: unknown) => {
                    captured.projectsList = req;
                    return [{ id: PROJ, name: "Apollo", archived: false }];
                },
            },
        } as never,
    };
}

function envelope(res: unknown): Record<string, unknown> {
    const text = (res as { content: Array<{ text: string }> }).content[0]?.text ?? "{}";
    return JSON.parse(text) as Record<string, unknown>;
}

describe("scheduling assignments resolve NAME -> id", () => {
    it("assignments_create resolves a user NAME and a project NAME to ids", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(schedulingContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_scheduling_assignments_create",
            arguments: {
                userId: "Alice",
                projectId: "Apollo",
                start: "2026-06-01T00:00:00Z",
                end: "2026-06-07T00:00:00Z",
                hoursPerDay: 8,
            },
        });
        expect(res.isError).toBeFalsy();
        const create =
            (captured.createRecurring as { body?: { userId?: string; projectId?: string } }).body ??
            {};
        expect(create.userId).toBe(ALICE);
        expect(create.projectId).toBe(PROJ);
        expect(
            (envelope(res).changed as { created?: Array<{ id?: string }> })?.created?.[0]?.id,
        ).toBe("asg-1");
    });

    it("assignments_create clarifies + does not create on an unknown project name", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(schedulingContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_scheduling_assignments_create",
            arguments: {
                userId: "Alice",
                projectId: "Nonexistent",
                start: "2026-06-01T00:00:00Z",
                end: "2026-06-07T00:00:00Z",
                hoursPerDay: 8,
            },
        });
        expect(res.isError).toBeFalsy();
        const env = envelope(res);
        expect(env.ok).toBe(true);
        expect((env.clarification as { field?: string }).field).toBe("projectId");
        expect(captured.createRecurring).toBeUndefined();
    });

    it("assignments_create clarifies on an ambiguous user name and does not create", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(schedulingContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_scheduling_assignments_create",
            arguments: {
                userId: "Sam",
                projectId: "Apollo",
                start: "2026-06-01T00:00:00Z",
                end: "2026-06-07T00:00:00Z",
                hoursPerDay: 8,
            },
        });
        expect(res.isError).toBeFalsy();
        const env = envelope(res);
        expect(env.ok).toBe(true);
        expect((env.clarification as { field?: string }).field).toBe("userId");
        expect(captured.createRecurring).toBeUndefined();
    });

    it("assignments_create passes 24-hex userId + projectId through (resolved id equals input)", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(schedulingContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_scheduling_assignments_create",
            arguments: {
                userId: ALICE,
                projectId: PROJ,
                start: "2026-06-01T00:00:00Z",
                end: "2026-06-07T00:00:00Z",
                hoursPerDay: 8,
            },
        });
        expect(res.isError).toBeFalsy();
        const create =
            (captured.createRecurring as { body?: { userId?: string; projectId?: string } }).body ??
            {};
        expect(create.userId).toBe(ALICE);
        expect(create.projectId).toBe(PROJ);
        expect(
            (envelope(res).changed as { created?: Array<{ id?: string }> })?.created?.[0]?.id,
        ).toBe("asg-1");
    });

    it("asks for clarification when a different user has the requested ID as a display name", async () => {
        const captured: Record<string, unknown> = {};
        const ctx = schedulingContext(captured);
        Object.assign(ctx.client.users, { list: async () => [{ id: SAM1, name: ALICE }] });
        const client = await connect(ctx);
        const result = await callGuarded(client, {
            name: "clockify_scheduling_assignments_create",
            arguments: { userId: ALICE, projectId: PROJ, start: "2026-06-01T00:00:00Z", end: "2026-06-07T00:00:00Z", hoursPerDay: 8 },
        });
        expect(envelope(result)).toMatchObject({ ok: true, clarification: { field: "userId" } });
        expect(captured.createRecurring).toBeUndefined();
    });

    it("asks for clarification when the named project is listed without an ID", async () => {
        const captured: Record<string, unknown> = {};
        const ctx = schedulingContext(captured);
        Object.assign(ctx.client.projects, { list: async () => [{ name: "Apollo" }] });
        const client = await connect(ctx);
        const result = await callGuarded(client, {
            name: "clockify_scheduling_assignments_create",
            arguments: { userId: "Alice", projectId: "Apollo", start: "2026-06-01T00:00:00Z", end: "2026-06-07T00:00:00Z", hoursPerDay: 8 },
        });
        expect(envelope(result)).toMatchObject({ ok: true, clarification: { field: "projectId" } });
        expect(captured.createRecurring).toBeUndefined();
    });

    it.each(["users", "projects"] as const)("does not schedule against a partial %s list", async resource => {
        const captured: Record<string, unknown> = {};
        const ctx = schedulingContext(captured);
        const data = resource === "users" ? [{ id: ALICE, name: "Alice" }] : [{ id: PROJ, name: "Apollo" }];
        Object.assign(ctx.client[resource], {
            list: () => Object.assign(Promise.resolve(data), {
                withRawResponse: async () => ({ data, rawResponse: { status: 206, headers: new Headers() } }),
            }),
        });
        const client = await connect(ctx);
        const result = await callGuarded(client, {
            name: "clockify_scheduling_assignments_create",
            arguments: { userId: "Alice", projectId: "Apollo", start: "2026-06-01T00:00:00Z", end: "2026-06-07T00:00:00Z", hoursPerDay: 8 },
        });
        expect(envelope(result)).toMatchObject({ ok: false, error: { message: expect.stringContaining("incomplete") } });
        expect(captured.createRecurring).toBeUndefined();
    });

    it("assignments_create with published:true publishes the range and reports meta.published", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(schedulingContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_scheduling_assignments_create",
            arguments: {
                userId: "Alice",
                projectId: "Apollo",
                start: "2026-06-01T00:00:00Z",
                end: "2026-06-07T00:00:00Z",
                hoursPerDay: 8,
                published: true,
            },
        });
        expect(res.isError).toBeFalsy();
        expect(envelope(res)).toMatchObject({ data: [{ published: true }], meta: { published: true } });
        expect(captured.publish).toEqual({
            workspaceId: "ws-1",
            start: "2026-06-01T00:00:00Z",
            end: "2026-06-07T00:00:00Z",
            userFilter: { contains: "CONTAINS", ids: [ALICE] },
        });
    });

    it("assignments_create defaults to a draft: no publish call and meta.published false", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(schedulingContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_scheduling_assignments_create",
            arguments: {
                userId: "Alice",
                projectId: "Apollo",
                start: "2026-06-01T00:00:00Z",
                end: "2026-06-07T00:00:00Z",
                hoursPerDay: 8,
            },
        });
        expect(res.isError).toBeFalsy();
        expect((envelope(res).meta as { published?: boolean }).published).toBe(false);
        expect(captured.publish).toBeUndefined();
    });

    it("assignments_create resolves a project NAME that only appears on page 2", async () => {
        const captured: Record<string, unknown> = {};
        const ctx = schedulingContext(captured);
        const pagesSeen: number[] = [];
        (ctx.client as unknown as { projects: { list: (req: unknown) => Promise<unknown> } }
        ).projects.list = async (req: unknown) => {
            const page = (req as { page?: number }).page ?? 1;
            pagesSeen.push(page);
            if (page === 1) {
                return Array.from({ length: 200 }, (_unused, index) => ({
                    id: String(index).padStart(24, "9"),
                    name: `Filler ${index}`,
                    archived: false,
                }));
            }
            if (page === 2) return [{ id: PROJ, name: "Apollo", archived: false }];
            return [];
        };
        const client = await connect(ctx);
        const res = await callGuarded(client, {
            name: "clockify_scheduling_assignments_create",
            arguments: {
                userId: "Alice",
                projectId: "Apollo",
                start: "2026-06-01T00:00:00Z",
                end: "2026-06-07T00:00:00Z",
                hoursPerDay: 8,
            },
        });
        expect(res.isError).toBeFalsy();
        expect(envelope(res).clarification).toBeUndefined();
        expect(pagesSeen).toContain(2);
        const create =
            (captured.createRecurring as { body?: { projectId?: string } }).body ?? {};
        expect(create.projectId).toBe(PROJ);
    });

    it.each([true, false, undefined, "read failed"] as const)(
        "reads back ambiguous publication (observed %s)",
        async (observed) => {
            const ctx = schedulingContext({});
            let reads = 0;
            Object.assign(ctx.client.scheduling, {
                publish: async () => { throw new ClockifyApiError({ statusCode: 502 }); },
                list: async () => {
                    reads++;
                    if (observed === "read failed") throw new ClockifyApiError({ statusCode: 403 });
                    return [{ id: "asg-1", published: observed }];
                },
            });
            const client = await connect(ctx);
            const res = await callGuarded(client, {
                name: "clockify_scheduling_assignments_create",
                arguments: {
                    userId: "Alice", projectId: "Apollo", start: "2000-01-01T00:00:00Z",
                    end: "2000-01-02T00:00:00Z", hoursPerDay: 8, published: true,
                },
            });
            expect(reads).toBe(1);
            const published = typeof observed === "boolean" ? observed : "unknown";
            expect(envelope(res)).toMatchObject({
                changed: { created: [{ id: "asg-1" }] },
                meta: { published },
            });
            if (published === "unknown") {
                expect(envelope(res).next).toMatchObject([{ tool: "clockify_scheduling_assignments_list" }]);
            }
        },
    );

    it.each(["clockify_schedule_work", "clockify_scheduling_assignments_create"])(
        "%s receipts every distinct created occurrence",
        async (name) => {
            const ctx = schedulingContext({});
            Object.assign(ctx.client.scheduling, {
                createRecurring: async () => [{ id: "one" }, { id: "two" }, { id: "one" }],
            });
            const client = await connect(ctx);
            const args = name === "clockify_schedule_work"
                ? { user_id: ALICE, project_id: PROJ, hours_per_day: 8 }
                : { userId: ALICE, projectId: PROJ, hoursPerDay: 8 };
            const result = await callGuarded(client, {
                name, arguments: { ...args, start: "2000-01-01T00:00:00Z", end: "2000-01-02T00:00:00Z" },
            });
            expect(envelope(result)).toMatchObject({
                ok: true, changed: { created: [{ id: "one" }, { id: "two" }] },
            });
        },
    );

    it("assignments_create reports the created draft when publishing fails", async () => {
        const captured: Record<string, unknown> = {};
        const ctx = schedulingContext(captured);
        (
            ctx.client as unknown as { scheduling: { publish: () => Promise<void> } }
        ).scheduling.publish = async () => {
            throw notSent("publish exploded");
        };
        const client = await connect(ctx);
        const res = await callGuarded(client, {
            name: "clockify_scheduling_assignments_create",
            arguments: {
                userId: "Alice",
                projectId: "Apollo",
                start: "2026-06-01T00:00:00Z",
                end: "2026-06-07T00:00:00Z",
                hoursPerDay: 8,
                published: true,
            },
        });
        expect(res.isError).toBeFalsy();
        const env = envelope(res);
        expect((env.changed as { created?: Array<{ id?: string }> })?.created?.[0]?.id).toBe(
            "asg-1",
        );
        expect((env.meta as { published?: boolean }).published).toBe(false);
        expect((env.warnings as Array<{ code?: string; message?: string }>)[0]?.code).toBe(
            "publish_failed",
        );
        expect((env.warnings as Array<{ message?: string }>)[0]?.message).toMatch(
            /publish exploded/,
        );
        expect((env.next as Array<{ tool?: string }>)[0]?.tool).toBe(
            "clockify_scheduling_publish",
        );
    });

    it("assignments_update no longer resolves/forwards user or project — the recurring edit route cannot reassign them", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(schedulingContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_scheduling_assignments_update",
            arguments: {
                assignmentId: "asg-1",
                start: "2026-06-01T00:00:00Z",
                end: "2026-06-07T00:00:00Z",
                userId: "Alice",
            },
        });
        expect(res.isError).toBe(true);
        const env = envelope(res);
        expect(env.ok).toBe(false);
        expect((env.error as { code?: string }).code).toBe("invalid_request");
        expect(captured.usersListCalled).toBeUndefined();
        expect(captured.update).toBeUndefined();
        expect(captured.updateRecurring).toBeUndefined();
    });

    it("assignments_update forwards a plain field edit to updateRecurring (PATCH), not the dead bare update", async () => {
        const captured: Record<string, unknown> = {};
        const client = await connect(schedulingContext(captured));
        const res = await callGuarded(client, {
            name: "clockify_scheduling_assignments_update",
            arguments: {
                assignmentId: "asg-1",
                start: "2026-06-01T00:00:00Z",
                end: "2026-06-07T00:00:00Z",
                note: "moved",
            },
        });
        expect(res.isError).toBeFalsy();
        expect(captured.update).toBeUndefined();
        expect(captured.updateRecurring).toEqual({
            workspaceId: "ws-1",
            assignmentId: "asg-1",
            body: { start: "2026-06-01T00:00:00Z", end: "2026-06-07T00:00:00Z", hoursPerDay: 4, billable: true, note: "moved" },
        });
    });
});
