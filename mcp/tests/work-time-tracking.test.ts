import { ClockifyApiError } from "@apet97/clockify115-sdk";
import { describe, expect, it } from "vitest";

import { PartialWorkflowError } from "../src/result.js";
import { startWork, stopWork, switchWork } from "../src/tools/workflows/time-tracking.js";
import type { WorkflowContext } from "../src/tools/workflows/types.js";

interface Calls {
    create: Record<string, unknown>[];
    listForUser: Record<string, unknown>[];
    listInProgress: number;
    updateForUser: Record<string, unknown>[];
    getCurrentUser: number;
}

const accessDenied = (): ClockifyApiError =>
    new ClockifyApiError({ statusCode: 403, body: { message: "Access Denied", code: 501 } });

function makeCtx(
    opts: {
        inProgress?: () => Promise<unknown[]>;
        updateForUser?: (req: Record<string, unknown>) => Promise<unknown>;
        create?: (body: Record<string, unknown>) => Promise<unknown>;
    } = {},
): { ctx: WorkflowContext; calls: Calls } {
    const calls: Calls = { create: [], listForUser: [], listInProgress: 0, updateForUser: [], getCurrentUser: 0 };
    const client = {
        users: {
            getCurrentUser: async () => {
                calls.getCurrentUser += 1;
                return { id: "user-1" };
            },
        },
        timeEntries: {
            create:
                opts.create ??
                (async (body: Record<string, unknown>) => {
                    calls.create.push(body);
                    return { id: "te-1", ...body };
                }),
            listForUser: async (req: Record<string, unknown>) => {
                calls.listForUser.push(req);
                return opts.inProgress ? await opts.inProgress() : [];
            },
            listInProgress: async () => {
                calls.listInProgress += 1;
                throw accessDenied();
            },
            updateForUser:
                opts.updateForUser ??
                (async (req: Record<string, unknown>) => {
                    calls.updateForUser.push(req);
                    return { id: "te-1", ...req };
                }),
        },
    };
    return { ctx: { workspaceId: "ws-1", client } as unknown as WorkflowContext, calls };
}

const SELF_IN_PROGRESS = { workspaceId: "ws-1", userId: "user-1", "in-progress": true, "page-size": 1 };

function envelopeOf(res: unknown): Record<string, unknown> {
    return JSON.parse((res as { content: Array<{ text: string }> }).content[0]?.text ?? "{}") as Record<string, unknown>;
}

const runningForUser = async () => [{ id: "te-1", userId: "user-1" }];

describe("clockify_start_work", () => {
    it("creates a running entry (no end) and surfaces stop/switch as next steps", async () => {
        const { ctx, calls } = makeCtx();
        const env = envelopeOf(await startWork(ctx, { description: "writing", start: "2026-06-01T08:00:00.000Z" }));
        expect(env.ok).toBe(true);
        expect(env.action).toBe("clockify_start_work");
        expect(calls.create).toHaveLength(1);
        expect(calls.create[0]).toMatchObject({ workspaceId: "ws-1", start: "2026-06-01T08:00:00.000Z", description: "writing" });
        expect(calls.create[0]!.end).toBeUndefined();
        expect((env.changed as { created?: unknown[] }).created).toHaveLength(1);
        expect((env.next as Array<{ tool: string }>).map((n) => n.tool)).toEqual([
            "clockify_stop_work",
            "clockify_switch_work",
        ]);
    });

    it("defaults a missing start to now and records the resolved value in meta", async () => {
        const { ctx, calls } = makeCtx();
        const env = envelopeOf(await startWork(ctx, { description: "x" }));
        const sentStart = calls.create[0]!.start as string;
        expect(typeof sentStart).toBe("string");
        expect(Number.isNaN(Date.parse(sentStart))).toBe(false);
        const meta = env.meta as { startWasDefaulted?: boolean; resolvedStart?: string };
        expect(meta.startWasDefaulted).toBe(true);
        expect(meta.resolvedStart).toBe(sentStart);
    });
});

describe("clockify_stop_work", () => {
    it("looks up the caller's own in-progress entry, then stops it via updateForUser (never stopTimer)", async () => {
        const { ctx, calls } = makeCtx({ inProgress: runningForUser });
        const env = envelopeOf(await stopWork(ctx, { end: "2026-06-01T10:00:00.000Z" }));
        expect(calls.getCurrentUser).toBe(1);
        expect(calls.listForUser).toEqual([SELF_IN_PROGRESS]);
        expect(calls.listInProgress).toBe(0);
        expect(calls.updateForUser).toHaveLength(1);
        expect(calls.updateForUser[0]).toEqual({ workspaceId: "ws-1", userId: "user-1", end: "2026-06-01T10:00:00.000Z" });
        expect(env.ok).toBe(true);
        expect(env.action).toBe("clockify_stop_work");
        expect((env.changed as { updated?: unknown[] }).updated).toHaveLength(1);
    });

    it("reports 'no timer running' WITHOUT any update when nothing is in progress", async () => {
        const { ctx, calls } = makeCtx({ inProgress: async () => [] });
        const env = envelopeOf(await stopWork(ctx, {}));
        expect(calls.listForUser).toEqual([SELF_IN_PROGRESS]);
        expect(calls.updateForUser).toHaveLength(0);
        expect(env.ok).toBe(true);
        const data = env.data as { stopped?: boolean; reason?: string };
        expect(data.stopped).toBe(false);
        expect(data.reason).toMatch(/no timer running/i);
    });

    it.each([
        ["belongs to a different user", { id: "other", userId: "user-2" }],
        ["has already ended", { id: "te-1", userId: "user-1", timeInterval: { end: "2026-06-01T09:00:00Z" } }],
    ])("ignores a returned entry that %s", async (_label, entry) => {
        const { ctx, calls } = makeCtx({ inProgress: async () => [entry] });
        const env = envelopeOf(await stopWork(ctx, {}));
        expect(calls.updateForUser).toHaveLength(0);
        expect((env.data as { stopped?: boolean }).stopped).toBe(false);
    });
});

describe("clockify_switch_work", () => {
    it("rejects an invalid start before stopping the running timer", async () => {
        const { ctx, calls } = makeCtx({ inProgress: runningForUser });
        await expect(switchWork(ctx, { start: "invalid" })).rejects.toThrow(/invalid start/);
        expect(calls.updateForUser).toEqual([]);
    });

    it("prepares the new entry before touching the running timer", async () => {
        const { ctx, calls } = makeCtx({ inProgress: runningForUser });
        await expect(switchWork(ctx, { billable: "invalid" })).rejects.toThrow("billable");
        expect(calls.updateForUser).toEqual([]);
    });

    it("stops the current timer then starts the new one, returning both", async () => {
        const { ctx, calls } = makeCtx({ inProgress: runningForUser });
        const env = envelopeOf(await switchWork(ctx, { description: "new task", start: "2026-06-01T09:00:00.000Z" }));
        expect(env.ok).toBe(true);
        expect(env.action).toBe("clockify_switch_work");
        expect(calls.getCurrentUser).toBe(1);
        expect(calls.listForUser).toEqual([SELF_IN_PROGRESS]);
        expect(calls.listInProgress).toBe(0);
        expect(calls.updateForUser).toHaveLength(1);
        expect(calls.create).toHaveLength(1);
        expect(calls.create[0]).toMatchObject({ description: "new task" });
        const data = env.data as { status?: string; started?: unknown };
        expect(data.status).toBe("ok");
        expect(data.started).toBeTruthy();
        const changed = env.changed as { updated?: unknown[]; created?: unknown[] };
        expect(changed.updated).toHaveLength(1);
        expect(changed.created).toHaveLength(1);
        expect((env.next as Array<{ tool: string }>).map((n) => n.tool)).toEqual(["clockify_stop_work"]);
    });

    it("reports the observed entry and verifies an ambiguous stop before starting again", async () => {
        const { ctx, calls } = makeCtx({ inProgress: runningForUser, updateForUser: async () => {
            throw new ClockifyApiError({statusCode: 502});
        } });
        await expect(switchWork(ctx, {description: "next"})).rejects.toThrow(/te-1.*stop.*unconfirmed.*verify/i);
        expect(calls.create).toEqual([]);
    });

    it("requires a successful timer lookup to validate an explicit switch boundary before writing", async () => {
        const { ctx, calls } = makeCtx({ inProgress: async () => { throw new Error("timer read failed"); } });
        await expect(switchWork(ctx, { start: "2026-06-01T09:00:00.000Z" })).rejects.toThrow("timer read failed");
        expect(calls.updateForUser).toEqual([]);
        expect(calls.create).toEqual([]);
    });

    it("when starting fails AFTER a successful stop, the error reports the timer was already stopped", async () => {
        const { ctx } = makeCtx({
            inProgress: runningForUser,
            create: async () => {
                throw new Error("start boom");
            },
        });
        await expect(switchWork(ctx, { description: "next" })).rejects.toThrow(
            /previous timer was stopped.*te-1.*starting the new timer failed: start boom/,
        );
    });

    it("when starting fails AFTER stopWork found no running timer, the error reports NO timer was running (not 'was stopped')", async () => {
        const { ctx } = makeCtx({
            inProgress: async () => [],
            create: async () => {
                throw new Error("start boom");
            },
        });
        await expect(switchWork(ctx, { description: "next" })).rejects.toThrow(
            /no timer was running.*starting the new timer failed: start boom/,
        );
    });
});

describe("non-admin self-timer lookup (onlyAdminsSeeAllTimeEntries=true)", () => {
    it("stop_work and switch_work succeed while the workspace-wide in-progress list 403s", async () => {
        for (const run of [
            (ctx: WorkflowContext) => stopWork(ctx, { end: "2026-06-01T10:00:00.000Z" }),
            (ctx: WorkflowContext) => switchWork(ctx, { description: "next", start: "2026-06-01T10:00:00.000Z" }),
        ]) {
            const { ctx, calls } = makeCtx({ inProgress: runningForUser });
            const env = envelopeOf(await run(ctx));
            expect(env.ok).toBe(true);
            expect(env.warnings).toBeUndefined();
            expect(calls.listForUser).toEqual([SELF_IN_PROGRESS]);
            expect(calls.updateForUser).toHaveLength(1);
            expect(calls.updateForUser[0]).toMatchObject({ workspaceId: "ws-1", userId: "user-1" });
        }
    });
});

describe("clockify_stop_work with fields, when the stop's answer is lost", () => {
    const running = {
        id: "te-7",
        userId: "user-1",
        description: "",
        billable: false,
        projectId: "p-1",
        taskId: "",
        tagIds: [],
        customFieldValues: [],
        type: "REGULAR",
        timeInterval: { start: "2026-06-01T08:00:00.000Z", end: null },
    };

    it("keeps the repair under the entry's own ID, and does not claim the timer still runs", async () => {
        const { ctx } = makeCtx({
            inProgress: async () => [running],
            updateForUser: async () => {
                throw new ClockifyApiError({ statusCode: 503, body: { message: "unavailable" } });
            },
        });
        // The repair is acknowledged with an empty body.
        (ctx.client.timeEntries as unknown as { update: () => Promise<unknown> }).update = async () => undefined;

        const failure = await stopWork(ctx, { description: "Repaired" }).then(
            () => undefined,
            (error: unknown) => error,
        );

        expect(failure).toBeInstanceOf(PartialWorkflowError);
        const updated = (failure as PartialWorkflowError).changed?.updated ?? [];
        expect(updated.map((item) => item.id)).toEqual(["te-7"]);
        expect(updated[0]).not.toHaveProperty("state", "running");
    });
});
