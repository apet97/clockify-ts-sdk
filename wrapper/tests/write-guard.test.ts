import { describe, expect, it } from "vitest";

import { createClockifyClient } from "../create-client.js";
import { guardWrite, RoleDeniedError } from "../index.js";

const workspaceId = "a".repeat(24);
const userId = "b".repeat(24);
const timeEntryId = "e".repeat(24);
const LOCK = "2026-12-20T00:00:00Z";
// The developer workspace's recorded role settings (spec/evidence/role-rows/settings-baseline.json).
const dev = {
    onlyAdminsCreateProject: true, onlyAdminsCreateTag: false, onlyAdminsCreateTask: false,
    onlyAdminsSeeBillableRates: true, timeTrackingMode: "DEFAULT", lockTimeEntries: null as string | null,
};

/** A PRO workspace with `settings`, a caller holding `roles`, and a stored entry that started at `stored`. */
function workspace(settings: Record<string, unknown>, roles: Array<{ role: string }> = [], stored = "2026-12-21T09:00:00Z") {
    const reads: string[] = [];
    const client = createClockifyClient({
        apiKey: "k", maxRetries: 0,
        fetch: async (input, init) => {
            const request = new Request(input, init);
            const { pathname } = new URL(request.url);
            reads.push(`${request.method} ${pathname}`);
            if (pathname.endsWith("/user")) return Response.json({ id: userId, email: "me@example.com" });
            if (pathname.endsWith(`/workspaces/${workspaceId}`)) {
                return Response.json({ id: workspaceId, featureSubscriptionType: "PRO", workspaceSettings: settings });
            }
            if (pathname.endsWith(`/workspaces/${workspaceId}/users`)) return Response.json([{ id: userId, status: "ACTIVE", roles }]);
            if (pathname.endsWith(`/time-entries/${timeEntryId}`)) {
                return Response.json({ id: timeEntryId, timeInterval: { start: stored, end: "2026-12-21T10:00:00Z" } });
            }
            return Response.json([]);
        },
    });
    return { client, reads };
}

const locked = { ...dev, lockTimeEntries: LOCK };
const create = (start: string | undefined) => ({ body: { ...(start === undefined ? {} : { start }), projectId: "p".repeat(24) } });

describe("guardWrite under a lock date", () => {
    it("refuses a member's entry that starts before the lock and passes one at the lock exactly", async () => {
        const { client } = workspace(locked);
        await expect(guardWrite(client, workspaceId, "timeEntries.create", create("2026-12-19T23:59:59Z"))).rejects.toBeInstanceOf(RoleDeniedError);
        await expect(guardWrite(client, workspaceId, "timeEntries.create", create(LOCK))).resolves.toEqual({ warnings: [] });
    });

    it("compares the instant, not the wall clock, of a start with an offset", async () => {
        const { client } = workspace(locked);
        // 01:00 at +02:00 is 23:00 UTC the day before the lock.
        await expect(guardWrite(client, workspaceId, "timeEntries.create", create("2026-12-20T01:00:00+02:00"))).rejects.toBeInstanceOf(RoleDeniedError);
        await expect(guardWrite(client, workspaceId, "timeEntries.create", create("2026-12-19T23:00:00-02:00"))).resolves.toEqual({ warnings: [] });
    });

    it("takes an omitted timer start as now", async () => {
        await expect(guardWrite(workspace(locked).client, workspaceId, "timeEntries.create", create(undefined))).resolves.toEqual({ warnings: [] });
        const future = { ...dev, lockTimeEntries: new Date(Date.now() + 86_400_000).toISOString() };
        await expect(guardWrite(workspace(future).client, workspaceId, "timeEntries.create", create(undefined))).rejects.toBeInstanceOf(RoleDeniedError);
    });

    it("refuses an update that moves an entry across the lock, either way, and passes one that stays after it", async () => {
        const path = { timeEntryId };
        const after = workspace(locked, [], "2026-12-21T09:00:00Z");
        await expect(guardWrite(after.client, workspaceId, "timeEntries.update", { path, body: { start: "2026-12-19T09:00:00Z" } }))
            .rejects.toBeInstanceOf(RoleDeniedError);
        await expect(guardWrite(after.client, workspaceId, "timeEntries.update", { path, body: { start: "2026-12-22T09:00:00Z" } }))
            .resolves.toEqual({ warnings: [] });
        expect(after.reads).toContain(`GET /api/v1/workspaces/${workspaceId}/time-entries/${timeEntryId}`);
        const before = workspace(locked, [], "2026-12-19T09:00:00Z");
        await expect(guardWrite(before.client, workspaceId, "timeEntries.update", { path, body: { start: "2026-12-22T09:00:00Z" } }))
            .rejects.toBeInstanceOf(RoleDeniedError);
        await expect(guardWrite(before.client, workspaceId, "timeEntries.delete", { path })).rejects.toBeInstanceOf(RoleDeniedError);
    });

    it("warns and sends when the start or the lock date cannot be read", async () => {
        const unreadable = await guardWrite(workspace(locked).client, workspaceId, "timeEntries.create", create("2026-12-19T09:00:00"));
        expect(unreadable.warnings).toEqual([expect.stringMatching(/could not be read/)]);
        const lockless = await guardWrite(workspace({ ...dev, lockTimeEntries: "soon" }).client, workspaceId, "timeEntries.create", create("2026-12-19T09:00:00Z"));
        expect(lockless.warnings).toEqual([expect.stringMatching(/could not be read/)]);
    });

    it("never refuses an exempt role", async () => {
        const { client } = workspace(locked, [{ role: "WORKSPACE_ADMIN" }]);
        await expect(guardWrite(client, workspaceId, "timeEntries.create", create("2026-12-01T09:00:00Z"))).resolves.toHaveProperty("warnings");
    });
});

describe("guardWrite under Force timer", () => {
    it("passes a timer start and refuses an end time", async () => {
        const { client } = workspace({ ...dev, timeTrackingMode: "STOPWATCH_ONLY" }, [{ role: "WORKSPACE_ADMIN" }]);
        await expect(guardWrite(client, workspaceId, "timeEntries.create", create("2026-12-21T09:00:00Z"))).resolves.toEqual({ warnings: [] });
        // The plan guard's own Force timer check refuses the end time first.
        await expect(guardWrite(client, workspaceId, "timeEntries.create", { body: { start: "2026-12-21T09:00:00Z", end: "2026-12-21T10:00:00Z" } }))
            .rejects.toMatchObject({ code: "settings_conflict" });
    });
});

describe("guardWrite on a path ID the client refuses", () => {
    it.each(["", ".", ".."])("reads nothing for a tag ID of %j, which is never sent", async (tagId) => {
        const { client, reads } = workspace(dev);
        await expect(guardWrite(client, workspaceId, "tags.delete", { path: { tagId } })).resolves.toEqual({ warnings: [] });
        expect(reads).toEqual([]);
    });
});
