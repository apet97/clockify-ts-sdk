import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it, vi } from "vitest";

import { createClockifyClient, type ClockifyClient } from "../create-client.js";
import { classifyWriteOutcome } from "../errors.js";
import { checkRole, decideWrite, PlanUnavailableError, RoleDeniedError, workspacePlanFacts, writeGuard, type WriteFacts } from "../index.js";
import { callOperation, OperationInputError, operations, type OperationInput, type OperationName } from "../operations.js";

import { inputFor } from "./operation-samples.js";

const workspaceId = "a".repeat(24);
const userId = "b".repeat(24);
const timeEntryId = "e".repeat(24);
const LOCK = "2026-12-20T00:00:00Z";
// The developer workspace's recorded role settings (spec/evidence/role-rows/settings-baseline.json).
const dev = {
    onlyAdminsCreateProject: true, onlyAdminsCreateTag: false, onlyAdminsCreateTask: false,
    onlyAdminsSeeBillableRates: true, timeTrackingMode: "DEFAULT", lockTimeEntries: null as string | null,
};
const invoice = { clientId: "c".repeat(24), currency: "USD", dueDate: "2026-12-31T00:00:00Z", issuedDate: "2026-12-01T00:00:00Z", number: "1" };

interface World {
    plan: string;
    settings: Record<string, unknown>;
    roles: Array<{ role: string }>;
    /** The start of the stored entry. */
    stored: string;
    /** The status of a read that fails, by the end of its path. */
    failing: Record<string, number>;
    /** The workspace custom fields. */
    fields: Array<Record<string, unknown>>;
}

/** A workspace that a guarded client reads and writes. Change `world` between calls to change what Clockify holds. */
function workspace(initial: Partial<World> = {}) {
    const world: World = { plan: "PRO", settings: {}, roles: [], stored: "2026-12-21T09:00:00Z", failing: {}, fields: [], ...initial };
    const reads: string[] = [];
    const writes: string[] = [];
    const warnings: string[] = [];
    const client: ClockifyClient = createClockifyClient({
        apiKey: "k", maxRetries: 0,
        writePolicy: writeGuard(() => client, { onWarning: (warning) => warnings.push(warning) }),
        fetch: async (input, init) => {
            const request = new Request(input, init);
            const { pathname } = new URL(request.url);
            if (request.method !== "GET") {
                writes.push(`${request.method} ${pathname}`);
                return Response.json({ id: "1".repeat(24) });
            }
            reads.push(`GET ${pathname}`);
            const failed = Object.entries(world.failing).find(([end]) => pathname.endsWith(end));
            if (failed) return Response.json({ message: "no" }, { status: failed[1] });
            if (pathname.endsWith("/user")) return Response.json({ id: userId, email: "me@example.com" });
            if (pathname.endsWith(`/workspaces/${workspaceId}`)) {
                return Response.json({ id: workspaceId, featureSubscriptionType: world.plan, workspaceSettings: world.settings });
            }
            if (pathname.endsWith(`/workspaces/${workspaceId}/users`)) return Response.json([{ id: userId, status: "ACTIVE", roles: world.roles }]);
            if (pathname.endsWith("/custom-fields")) return Response.json(world.fields);
            if (pathname.endsWith(`/time-entries/${timeEntryId}`)) {
                return Response.json({ id: timeEntryId, timeInterval: { start: world.stored, end: "2026-12-21T10:00:00Z" } });
            }
            return Response.json([]);
        },
    });
    const call = (name: OperationName, input: OperationInput = {}) => callOperation(client, name, { workspaceId, ...input }) as Promise<unknown>;
    const count = (end: string) => reads.filter((read) => read.endsWith(end)).length;
    return { world, client, call, reads, writes, warnings, count };
}

const locked = { ...dev, lockTimeEntries: LOCK };
/** A timer: it has no end. */
const timer = (start: string | undefined, more: Record<string, unknown> = {}) => ({ body: { ...(start === undefined ? {} : { start }), projectId: "p".repeat(24), ...more } });
/** An entry of one hour. */
const entry = (start: string) => timer(start, { end: new Date(Date.parse(start) + 3_600_000).toISOString() });
const ENTRIES = `POST /api/v1/workspaces/${workspaceId}/time-entries`;

afterEach(() => vi.useRealTimers());

describe("the write guard under a lock date", () => {
    it("refuses a member's entry that starts before the lock and sends one at the lock exactly", async () => {
        const { call, writes } = workspace({ settings: locked });
        await expect(call("timeEntries.create", entry("2026-12-19T23:59:59Z"))).rejects.toBeInstanceOf(RoleDeniedError);
        expect(writes).toEqual([]);
        await call("timeEntries.create", entry(LOCK));
        expect(writes).toEqual([ENTRIES]);
    });

    it("compares the instant, not the wall clock, of a start with an offset", async () => {
        const { call, writes } = workspace({ settings: locked });
        // 01:00 at +02:00 is 23:00 UTC the day before the lock.
        await expect(call("timeEntries.create", entry("2026-12-20T01:00:00+02:00"))).rejects.toBeInstanceOf(RoleDeniedError);
        await call("timeEntries.create", entry("2026-12-19T23:00:00-02:00"));
        expect(writes).toEqual([ENTRIES]);
    });

    it("sends a timer that starts before the lock date, as recorded, and warns that it cannot be stopped", async () => {
        // The start and the stop of such a timer, for a team manager, a project manager and a member.
        const { rows } = JSON.parse(readFileSync(new URL("../../spec/evidence/cassettes/elevation/capabilities-sweep-locks-fixed-20261215210326909.json", import.meta.url), "utf8")) as
            { rows: Array<{ role: string; method: string; status: number; code?: number; request: { body: Record<string, unknown> } }> };
        for (const [start, stop, role, code] of [[112, 114, "team_manager", "TEAM_MANAGER"], [182, 184, "project_manager", "PROJECT_MANAGER"], [252, 254, "member", undefined]] as const) {
            expect([rows[start]!.role, rows[start]!.method, rows[start]!.status, rows[start]!.request.body.end]).toEqual([role, "POST", 201, undefined]);
            expect([rows[stop]!.role, rows[stop]!.method, rows[stop]!.status, rows[stop]!.code]).toEqual([role, "PATCH", 403, 1003]);
            const { call, writes, warnings } = workspace({ settings: locked, roles: code === undefined ? [] : [{ role: code }] });
            await call("timeEntries.create", timer("2026-12-19T09:00:00Z"));
            expect(writes).toEqual([ENTRIES]);
            expect(warnings).toEqual([expect.stringMatching(new RegExp(`from the ${role} role and then refuses to stop the timer \\(403 code 1003\\)`))]);
        }
    });

    it("takes an omitted timer start as now", async () => {
        const past = workspace({ settings: locked });
        await past.call("timeEntries.create", timer(undefined));
        expect([past.writes, past.warnings]).toEqual([[ENTRIES], []]);
        const future = workspace({ settings: { ...dev, lockTimeEntries: new Date(Date.now() + 86_400_000).toISOString() } });
        await future.call("timeEntries.create", timer(undefined));
        expect([future.writes, future.warnings]).toEqual([[ENTRIES], [expect.stringMatching(/refuses to stop the timer/)]]);
    });

    it("refuses an update that moves an entry across the lock, either way, and sends one that stays after it", async () => {
        const path = { timeEntryId };
        const after = workspace({ settings: locked, stored: "2026-12-21T09:00:00Z" });
        await expect(after.call("timeEntries.update", { path, body: { start: "2026-12-19T09:00:00Z" } })).rejects.toBeInstanceOf(RoleDeniedError);
        expect(after.writes).toEqual([]);
        await after.call("timeEntries.update", { path, body: { start: "2026-12-22T09:00:00Z" } });
        expect(after.writes).toEqual([`PUT /api/v1/workspaces/${workspaceId}/time-entries/${timeEntryId}`]);
        expect(after.reads).toContain(`GET /api/v1/workspaces/${workspaceId}/time-entries/${timeEntryId}`);
        const before = workspace({ settings: locked, stored: "2026-12-19T09:00:00Z" });
        await expect(before.call("timeEntries.update", { path, body: { start: "2026-12-22T09:00:00Z" } })).rejects.toBeInstanceOf(RoleDeniedError);
        await expect(before.call("timeEntries.delete", { path })).rejects.toBeInstanceOf(RoleDeniedError);
        expect(before.writes).toEqual([]);
    });

    it("refuses a value outside a measured limit before it reads or sends anything", async () => {
        const w = workspace();
        const name = "x".repeat(101);
        const refused = await w.client.tags.create({ workspaceId, name }).then(() => undefined, (error: unknown) => error);
        expect(refused).toBeInstanceOf(OperationInputError);
        expect(refused).toMatchObject({ operation: "tags.create", problems: [expect.stringContaining("Tag name cannot be longer than 100.")] });
        expect(classifyWriteOutcome(refused)).toBe("definitely-failed");
        await expect(w.client.fetch(`/workspaces/${workspaceId}/tags`, { method: "POST", body: JSON.stringify({ name }) })).rejects.toBeInstanceOf(OperationInputError);
        expect([...w.reads, ...w.writes]).toEqual([]);
        await w.client.tags.create({ workspaceId, name: name.slice(1) });
        expect(w.writes).toEqual([`POST /api/v1/workspaces/${workspaceId}/tags`]);
    });

    it("warns and sends when the lock date cannot be read, and refuses a start without a zone", async () => {
        const unreadable = workspace({ settings: locked });
        await expect(unreadable.client.timeEntries.create({ workspaceId, ...timer("2026-12-19T09:00:00", { end: "2026-12-19T10:00:00" }) }))
            .rejects.toBeInstanceOf(OperationInputError);
        expect(unreadable.writes).toEqual([]);
        const lockless = workspace({ settings: { ...dev, lockTimeEntries: "soon" } });
        await lockless.call("timeEntries.create", entry("2026-12-19T09:00:00Z"));
        expect(lockless.warnings).toEqual([expect.stringMatching(/could not be read/)]);
        expect(lockless.writes).toEqual([ENTRIES]);
    });

    it("sends a timer stop, a duplicate and the bulk writes, because it does not know whether their entries are locked", async () => {
        const { call, writes, warnings } = workspace({ settings: locked });
        await call("timeEntries.updateForUser", { path: { userId }, body: { end: "2026-12-21T10:00:00Z" } });
        await call("timeEntries.duplicate", { path: { userId, timeEntryId } });
        await call("timeEntries.startTimer", { path: { userId }, body: [{ id: timeEntryId, start: "2026-12-21T09:00:00Z", end: "2026-12-21T10:00:00Z" }] });
        await call("timeEntries.deleteMany", { path: { userId }, query: { "time-entry-ids": [timeEntryId] } });
        expect(writes.map((write) => write.split(" ")[0])).toEqual(["PATCH", "POST", "PUT", "DELETE"]);
        expect(warnings).toEqual([]);
    });

    it("cites the refusal of a locked entry, not an accepted one", async () => {
        const { call } = workspace({ settings: locked });
        const refusal = await call("timeEntries.create", entry("2026-12-19T09:00:00Z")).catch((error: unknown) => error);
        expect(refusal).toMatchObject({ role: "member", denial: { status: 403, code: 1003 } });
        const { source, denial } = refusal as RoleDeniedError;
        expect(denial!.source).toBe(source);
        const [file = "", row = ""] = source!.split("#/rows/");
        const cited = JSON.parse(readFileSync(new URL("../../" + file, import.meta.url), "utf8")).rows[Number(row)];
        expect([cited.role, cited.status, cited.response.code]).toEqual(["member", 403, 1003]);
    });

    it("never refuses an exempt role and does not warn it", async () => {
        const { call, writes, warnings } = workspace({ settings: locked, roles: [{ role: "WORKSPACE_ADMIN" }] });
        await call("timeEntries.create", entry("2026-12-01T09:00:00Z"));
        await call("timeEntries.create", timer("2026-12-01T09:00:00Z"));
        expect(writes).toEqual([ENTRIES, ENTRIES]);
        expect(warnings).toEqual([]);
    });
});

describe("the write guard under Force timer", () => {
    it("sends a timer start and refuses an end time", async () => {
        const { call, writes } = workspace({ settings: { ...dev, timeTrackingMode: "STOPWATCH_ONLY" }, roles: [{ role: "WORKSPACE_ADMIN" }] });
        await call("timeEntries.create", timer("2026-12-21T09:00:00Z"));
        expect(writes).toEqual([ENTRIES]);
        // The settings check refuses the end time before the role table is asked.
        await expect(call("timeEntries.create", entry("2026-12-21T09:00:00Z"))).rejects.toMatchObject({ code: "settings_conflict" });
        expect(writes).toEqual([ENTRIES]);
    });

    it("lets an owner add an entry for a person and give a stored entry its end, and refuses a member the end", async () => {
        // The owner: 201 for a person (rows 809, 810 and 831) and 200 for a change (812, 815 and 833) of
        // capabilities-sweep-targets-timer-mode-20261214070656640.json. The member: 403 code 4030 (role-rows/settings-one.json row 24).
        const settings = { ...dev, timeTrackingMode: "STOPWATCH_ONLY" };
        const owner = workspace({ settings, roles: [{ role: "OWNER" }] });
        const person = { path: { userId: "d".repeat(24) }, ...entry("2026-12-21T09:00:00Z") }, change = { path: { timeEntryId }, ...entry("2026-12-21T09:00:00Z") };
        await owner.call("timeEntries.createForUser", person);
        await owner.call("timeEntries.update", change);
        expect(owner.writes.map((write) => write.split(" ")[0])).toEqual(["POST", "PUT"]);
        const member = workspace({ settings });
        await expect(member.call("timeEntries.update", change)).rejects.toMatchObject({ role: "member", denial: { status: 403, code: 4030 } });
        expect(member.writes).toEqual([]);
    });
});

describe("the write guard on a path ID the client refuses", () => {
    it.each(["", ".", ".."])("reads nothing for a tag ID of %j, which is never sent", async (tagId) => {
        const { client, reads, writes } = workspace();
        await expect(client.tags.delete({ workspaceId, tagId })).rejects.toBeInstanceOf(TypeError);
        expect(reads).toEqual([]);
        expect(writes).toEqual([]);
    });
});

describe("the write guard on a plan without custom fields or breaks", () => {
    // No recording has a time entry with a custom field value or a break on such a plan, so nothing shows that Clockify refuses one.
    const customFields = [{ customFieldId: "f".repeat(24), value: "kept" }];
    const change = (more: Record<string, unknown>) => ({ path: { timeEntryId }, body: { ...entry("2026-12-21T09:00:00Z").body, description: "A new description", ...more } });

    it.each([
        ["STANDARD", { customFields }, /STANDARD plan does not have custom-fields/],
        ["FREE", { type: "BREAK" }, /FREE plan does not have breaks/],
        ["FREE", { customFields, type: "BREAK" }, /FREE plan does not have breaks and custom-fields/],
    ] as const)("sends a change of an entry that holds one on %s, and says what it could not check", async (plan, kept, warning) => {
        const { call, writes, warnings } = workspace({ plan });
        await call("timeEntries.update", change(kept));
        await call("timeEntries.create", { body: change(kept).body });
        expect(writes.map((write) => write.split(" ")[0])).toEqual(["PUT", "POST"]);
        expect(warnings).toEqual([expect.stringMatching(warning)]);
    });

    it("still refuses what the plan lacks beside them", async () => {
        const { call, writes } = workspace({ plan: "FREE" });
        await expect(call("timeEntries.create", { body: { ...change({ customFields, type: "BREAK" }).body, billable: true } }))
            .rejects.toMatchObject({ code: "plan_feature_unavailable", features: ["billable-rates"] });
        expect(writes).toEqual([]);
    });
});

describe("the write guard on the plan and the role", () => {
    it("refuses a write the plan lacks, as a write that was never sent", async () => {
        const { call, writes } = workspace({ plan: "FREE" });
        const refusal = await call("invoices.create", { body: invoice }).catch((error: unknown) => error);
        expect(refusal).toBeInstanceOf(PlanUnavailableError);
        expect(refusal).toMatchObject({ action: "invoices.create", requiredPlan: "STANDARD" });
        expect(classifyWriteOutcome(refusal)).toBe("definitely-failed");
        expect(writes).toEqual([]);
    });

    it("refuses a write the measured role table denies, and sends it for a role the table allows", async () => {
        const member = workspace();
        await expect(member.call("invoices.create", { body: invoice })).rejects.toBeInstanceOf(RoleDeniedError);
        expect(member.writes).toEqual([]);
        const admin = workspace({ roles: [{ role: "WORKSPACE_ADMIN" }] });
        await admin.call("invoices.create", { body: invoice });
        expect(admin.writes).toEqual([`POST /api/v1/workspaces/${workspaceId}/invoices`]);
    });

    const planners = (whoCanCreateAssignments: string) => ({ settings: { ...dev, schedulingSettings: { whoCanCreateAssignments } } });

    it.each([
        ["a team manager", "scheduling.publish", [{ role: "TEAM_MANAGER" }]],
        ["a member", "scheduling.deleteRecurring", []],
    ] as const)("refuses %s %s only while neither may create assignments, and reads nothing more to find out", async (_who, name, roles) => {
        const { workspaceId: _sample, ...input } = inputFor(operations().get(name)!, false);
        const refused = workspace({ roles: [...roles], ...planners("ADMINS") });
        for (const { world, call, writes } of [refused, workspace({ roles: [...roles], ...planners("ADMINS_AND_PROJECT_MANAGERS") })]) {
            await expect(call(name, input), JSON.stringify(world.settings)).rejects.toBeInstanceOf(RoleDeniedError);
            expect(writes).toEqual([]);
        }
        for (const world of [planners("ANYONE"), { settings: dev }]) {
            const { call, writes, reads } = workspace({ roles: [...roles], ...world });
            await call(name, input);
            expect(writes, JSON.stringify(world)).toHaveLength(1);
            expect(reads.sort()).toEqual(refused.reads.sort());
        }
        // The settings cannot be read: the write is sent, and they are not asked for again.
        const unread = workspace({ roles: [...roles], failing: { [`/workspaces/${workspaceId}`]: 500 } }), other = workspace({ failing: { [`/workspaces/${workspaceId}`]: 500 } });
        await unread.call(name, input);
        await other.call("tags.create", { body: { name: "Tag" } });
        expect([unread.writes.length, unread.reads.sort()]).toEqual([1, other.reads.sort()]);
    });

    it("refuses a member's assignment for another person while everybody plans, and sends the own one", async () => {
        // recordings/live-settings-everyone-plans.json rows 27, 41 and 80. Nobody in the rows of a team manager is in the manager's team.
        const body = (person: string) => ({ body: { userId: person, projectId: "p".repeat(24), start: LOCK, end: LOCK, hoursPerDay: 2 } }), stranger = "d".repeat(24);
        const member = workspace(planners("ANYONE")), manager = workspace({ roles: [{ role: "TEAM_MANAGER" }], ...planners("ANYONE") });
        const refusal = await member.call("scheduling.createRecurring", body(stranger)).catch((error: unknown) => error);
        expect(refusal).toBeInstanceOf(RoleDeniedError);
        expect(refusal).toMatchObject({ ownOnly: true, denial: { status: 403, code: 501 }, source: "spec/evidence/recordings/live-settings-everyone-plans.json#/rows/41" });
        expect(String(refusal)).toContain("The member role cannot call createRecurring for another person in this workspace's settings");
        expect(member.writes).toEqual([]);
        await member.call("scheduling.createRecurring", body(userId));
        await manager.call("scheduling.createRecurring", body(stranger));
        // An assignment in the path can be the own one.
        await member.call("scheduling.updateRecurring", { path: { assignmentId: "f".repeat(24) }, body: { start: LOCK, end: LOCK, hoursPerDay: 2 } });
        expect([member.writes.length, manager.writes.length]).toEqual([2, 1]);
        expect([...member.warnings, ...manager.warnings]).toEqual([]);
        // Without the caller's ID nobody is another person.
        const facts = { plan: undefined, customFields: [], storedStart: undefined, now: 0 }, caller = { role: "member", ...planners("ANYONE") };
        expect(decideWrite("scheduling.createRecurring", body(stranger), { ...facts, caller })).toEqual({ kind: "allow", warnings: [] });
        expect(decideWrite("scheduling.createRecurring", body(stranger), { ...facts, caller: { ...caller, userId } })).toMatchObject({ kind: "refuse" });
    });

    it("refuses a team manager who leaves a group, and sends each other change of its members", async () => {
        // recordings/live-own-group.json row 14. Nobody recorded a person of the manager's own team, or a team manager who adds himself.
        const manager = workspace({ roles: [{ role: "TEAM_MANAGER" }] }), groupId = "e".repeat(24), stranger = "d".repeat(24);
        const refusal = await manager.call("userGroups.removeMember", { path: { groupId, userId } }).catch((error: unknown) => error);
        expect(refusal).toBeInstanceOf(RoleDeniedError);
        expect(refusal).toMatchObject({ ownRefused: true, ownOnly: false, denial: { status: 403, code: 501 }, source: "spec/evidence/recordings/live-own-group.json#/rows/14" });
        expect(String(refusal)).toContain("The team_manager role cannot call deleteUser for the caller in this workspace's settings");
        expect(manager.writes).toEqual([]);
        await manager.call("userGroups.removeMember", { path: { groupId, userId: stranger } });
        for (const person of [userId, stranger]) await manager.call("userGroups.addMembers", { path: { groupId }, body: { userId: person } });
        expect([manager.writes.length, manager.warnings]).toEqual([3, []]);
    });

    it("refuses no creation that Clockify accepted from the same role under the same policy", async () => {
        // The right to create can be a grant in Roles & permissions, which no request shows. Four recordings of one workspace: with either
        // policy a team manager got 201 with the grant and 403 without it. A refusal by the role alone would be wrong for one of them.
        interface Recording { settings: Record<string, Record<string, unknown>>; rows: Array<{ role: string; method: string; path: string; settings: string; status: number }> }
        const creations: Record<string, [name: OperationName, input: OperationInput]> = {
            clients: ["clients.create", { body: { name: "New" } }], projects: ["projects.create", { body: { name: "New" } }],
            tags: ["tags.create", { body: { name: "New" } }], tasks: ["tasks.create", { path: { projectId: "p".repeat(24) }, body: { name: "New" } }],
        };
        const codes: Record<string, string> = { owner: "OWNER", team_manager: "TEAM_MANAGER", project_manager: "PROJECT_MANAGER" };
        const found = new Map<string, { statuses: Set<number>; refused: Set<boolean> }>();
        for (const name of ["062936918", "063057786", "063218389", "063328538"]) {
            const file = new URL(`../../spec/evidence/cassettes/elevation/capabilities-creation-20261213${name}.json`, import.meta.url);
            const { settings, rows } = JSON.parse(readFileSync(file, "utf8")) as Recording;
            for (const row of rows) {
                const kind = /\/(clients|projects|tags|tasks)$/.exec(row.path)?.[1];
                if (row.method !== "POST" || kind === undefined) continue;
                const recorded = settings[row.settings]!, code = codes[row.role];
                const { whoCanCreateProjectsAndClients: policy } = recorded.entityCreationPermissions as Record<string, string>;
                const key = [row.role, kind, policy].join(" "), seen = found.get(key) ?? { statuses: new Set(), refused: new Set() };
                found.set(key, seen);
                seen.statuses.add(row.status);
                // As recorded, and with only the switch of this creation beside onlyAdminsCreateProject, as in the role table.
                for (const switches of [{}, { onlyAdminsCreateTag: kind === "tags", onlyAdminsCreateTask: kind === "tasks" }]) {
                    const { call, writes } = workspace({ plan: "ENTERPRISE", settings: { ...recorded, ...switches }, roles: code === undefined ? [] : [{ role: code }] });
                    const refusal = await call(...creations[kind]!).then(() => undefined, (error: unknown) => error);
                    if (refusal !== undefined) expect(refusal).toBeInstanceOf(RoleDeniedError);
                    expect(writes).toHaveLength(refusal === undefined ? 1 : 0);
                    seen.refused.add(refusal !== undefined);
                }
            }
        }
        for (const [key, { statuses, refused }] of found) if (statuses.has(201)) expect([...refused], key).toEqual([false]);
        for (const policy of ["ADMINS", "ADMINS_AND_PROJECT_MANAGERS"]) {
            for (const kind of Object.keys(creations)) expect([...found.get(`team_manager ${kind} ${policy}`)!.statuses].sort(), kind).toEqual([201, 403]);
            // The guard still refuses what every recording refuses.
            for (const kind of ["clients", "projects"]) expect(found.get(`member ${kind} ${policy}`)!.refused, kind).toContain(true);
        }
        expect(found.get("project_manager clients ADMINS")!.refused).toContain(true);
    });

    it("reads nothing for a read", async () => {
        const { client, reads } = workspace();
        await client.tags.list({ workspaceId });
        expect(reads).toEqual([`GET /api/v1/workspaces/${workspaceId}/tags`]);
    });
});

describe("the write guard on a fact it does not know", () => {
    it.each([
        ["the workspace cannot be read", { failing: { [`/workspaces/${workspaceId}`]: 500 } }],
        ["the current user cannot be read", { failing: { "/user": 500 } }],
        ["the workspace hides its roles", { failing: { "/users": 403 } }],
        ["the role list cannot be read", { failing: { "/users": 500 } }],
        ["the caller holds a role that was not measured", { roles: [{ role: "SOMETHING_NEW" }] }],
        ["the caller holds two roles", { roles: [{ role: "TEAM_MANAGER" }, { role: "PROJECT_MANAGER" }] }],
    ] as const)("sends a write that a member is refused when %s", async (_name, change) => {
        const { call, writes } = workspace(change as Partial<World>);
        await call("invoices.create", { body: invoice });
        expect(writes).toEqual([`POST /api/v1/workspaces/${workspaceId}/invoices`]);
    });

    it("still refuses for the plan when only the role cannot be read", async () => {
        const { call, writes } = workspace({ plan: "FREE", failing: { "/users": 500 } });
        await expect(call("invoices.create", { body: invoice })).rejects.toBeInstanceOf(PlanUnavailableError);
        expect(writes).toEqual([]);
    });

    it("sends a write whose role cell was never measured, and says so once", async () => {
        const { call, writes, warnings } = workspace();
        const { workspaceId: _sample, ...invite } = inputFor(operations().get("workspaces.addUser")!, false);
        await call("workspaces.addUser", invite);
        await call("workspaces.addUser", invite);
        expect(writes).toHaveLength(2);
        expect(warnings).toEqual([expect.stringMatching(/No measured answer for member/)]);
    });

    it("keeps a failed read as any other: the next write costs no read, and the facts are read again after 60 seconds", async () => {
        vi.useFakeTimers({ toFake: ["Date", "performance"] });
        const { world, call, writes, count } = workspace({ failing: { "/user": 500 } });
        await call("invoices.create", { body: invoice });
        world.failing = {};
        await call("invoices.create", { body: invoice });
        expect(writes).toHaveLength(2);
        expect(count("/user")).toBe(1);
        vi.advanceTimersByTime(61_000);
        await expect(call("invoices.create", { body: invoice })).rejects.toBeInstanceOf(RoleDeniedError);
        expect(count("/user")).toBe(2);
    });
});

describe("the facts the write guard keeps", () => {
    it("reads the workspace and the caller once for several writes", async () => {
        const { client, writes, count } = workspace();
        for (const name of ["one", "two", "three"]) await client.tags.create({ workspaceId, name });
        expect(writes).toHaveLength(3);
        expect([count("/user"), count(`/workspaces/${workspaceId}/users`)]).toEqual([1, 1]);
    });

    it("reads them again for a write that comes more than 60 seconds later", async () => {
        vi.useFakeTimers({ toFake: ["Date", "performance"] });
        const { client, count } = workspace();
        await client.tags.create({ workspaceId, name: "one" });
        vi.advanceTimersByTime(59_000);
        await client.tags.create({ workspaceId, name: "two" });
        expect(count("/user")).toBe(1);
        // The clock of the computer goes back by an hour. The facts still get old.
        vi.setSystemTime(Date.now() - 3_600_000);
        vi.advanceTimersByTime(2_000);
        await client.tags.create({ workspaceId, name: "three" });
        expect(count("/user")).toBe(2);
    });

    it("refuses only on facts read for the call: a kept refusal is read again", async () => {
        const { world, call, writes, count } = workspace({ plan: "FREE" });
        await expect(call("invoices.create", { body: invoice })).rejects.toBeInstanceOf(PlanUnavailableError);
        expect(count("/user")).toBe(1);
        // The workspace is upgraded, and the kept facts still say Free.
        world.plan = "PRO";
        await expect(call("invoices.create", { body: invoice })).rejects.toBeInstanceOf(RoleDeniedError);
        expect(count("/user")).toBe(2);
        // The caller becomes an admin, and the kept facts still say member.
        world.roles = [{ role: "WORKSPACE_ADMIN" }];
        await call("invoices.create", { body: invoice });
        expect(count("/user")).toBe(3);
        expect(writes).toEqual([`POST /api/v1/workspaces/${workspaceId}/invoices`]);
    });

    it("sends a write that kept facts allow, without a read, and leaves the answer to Clockify", async () => {
        const { world, call, writes, count } = workspace({ roles: [{ role: "WORKSPACE_ADMIN" }] });
        await call("invoices.create", { body: invoice });
        world.roles = [];
        await call("invoices.create", { body: invoice });
        expect(writes).toHaveLength(2);
        expect(count("/user")).toBe(1);
    });

    it("reads the facts again after its own client changes a custom field, so it warns about each timer without the new field", async () => {
        const { world, call, writes, warnings } = workspace({ settings: dev, roles: [{ role: "WORKSPACE_ADMIN" }] });
        await call("timeEntries.create", timer("2026-12-21T09:00:00Z"));
        const customFieldId = "f".repeat(24);
        world.fields = [{ id: customFieldId, name: "Ticket", required: true, status: "VISIBLE", entityType: "TIMEENTRY" }];
        await call("customFields.updateForWorkspace", { path: { customFieldId }, body: { name: "Ticket", type: "TXT", required: true } });
        expect(warnings).toEqual([]);
        await call("timeEntries.create", timer("2026-12-21T10:00:00Z"));
        await call("timeEntries.create", timer("2026-12-21T11:00:00Z"));
        expect(writes).toHaveLength(4);
        const warning = expect.stringMatching(/custom field "Ticket" .* refuses to stop the timer/) as unknown;
        expect(warnings).toEqual([warning, warning]);
        await expect(call("timeEntries.create", entry("2026-12-21T09:00:00Z"))).rejects.toMatchObject({ reason: "required-custom-field" });
        expect(writes).toHaveLength(4);
    });

    it("reads the custom fields once for several entry creates", async () => {
        const { call, count } = workspace({ roles: [{ role: "WORKSPACE_ADMIN" }] });
        await call("timeEntries.create", timer("2026-12-21T09:00:00Z"));
        await call("timeEntries.create", timer("2026-12-21T10:00:00Z"));
        expect(count("/custom-fields")).toBe(1);
    });
});

describe("the write guard on a raw write", () => {
    const refusalOf = (error: unknown) => {
        const { name, code, action, operationId } = error as Record<string, unknown>;
        return { name, code, action, operationId };
    };
    const wire = (body: unknown): BodyInit | null => {
        if (body === undefined) return null;
        const fields = Object.entries(body as Record<string, unknown>);
        if (!fields.some(([, value]) => value instanceof Blob)) return JSON.stringify(body);
        const form = new FormData();
        for (const [name, value] of fields) form.append(name, value as Blob);
        return form;
    };

    it("judges every write operation as the client call of the same method, path and body is judged", async () => {
        const refused: string[] = [];
        for (const operation of operations().values()) {
            if (operation.effect === "read" || operation.service !== "regular" || !operation.path.includes("{workspaceId}")) continue;
            const { workspaceId: _sample, ...input } = inputFor(operation, false);
            const typed = workspace({ plan: "FREE" });
            const expected = await typed.call(operation.name, input).then(() => "sent", refusalOf);
            const raw = workspace({ plan: "FREE" });
            const ids: Record<string, unknown> = { workspaceId, ...input.path };
            const path = operation.path.replace(/\{(\w+)\}/g, (_match, name: string) => encodeURIComponent(String(ids[name])));
            const query = new URLSearchParams(Object.entries(input.query ?? {}).flatMap(([name, value]) => (Array.isArray(value) ? value : [value]).map((item) => [name, String(item)])));
            const actual = await raw.client.fetch(`${path}?${query.toString()}`, { method: operation.method, body: wire(input.body) }).then(() => "sent", refusalOf);
            expect([operation.name, actual]).toEqual([operation.name, expected]);
            if (expected !== "sent") refused.push(operation.name);
        }
        // A path that fits two templates is the operation with the literal segment.
        expect(refused).toEqual(expect.arrayContaining(["approvals.resubmit", "approvals.resubmitForUser", "invoiceSettings.update", "invoices.create"]));
        expect(refused.length).toBeGreaterThan(40);
    });

    it("sends a raw write whose body it cannot read, and one that fits no operation", async () => {
        const { client, writes, reads } = workspace({ plan: "FREE" });
        await client.fetch(`/workspaces/${workspaceId}/invoices`, { method: "POST", body: "{not json" });
        await client.fetch(`/workspaces/${workspaceId}/no-such-route`, { method: "POST", body: "{}" });
        expect(writes).toHaveLength(2);
        expect(reads).toEqual([]);
    });
});

describe("decideWrite", () => {
    it("judges a write alike under the SDK name, its operationId and the official operationId", () => {
        const person = "a".repeat(24), input = { path: { groupId: "b".repeat(24), userId: person }, body: { userId: person } };
        const facts: WriteFacts = { plan: undefined, customFields: [], storedStart: undefined, now: 0, caller: { role: "member", userId: person, settings: {} } };
        let refused = 0;
        for (const { name, operationId } of operations().values()) {
            const official = checkRole(name, "member").operationId, [kind, ...others] = [name, operationId, official].map((id) => decideWrite(id, input, facts).kind);
            expect(others, `${name} as ${operationId} and ${official}`).toEqual([kind, kind]);
            if (kind === "refuse") refused++;
        }
        expect(refused).toBeGreaterThan(50);
        expect(decideWrite("deleteUser", input, facts)).toMatchObject({ kind: "refuse", error: { operationId: "deleteUser" } });
        expect(decideWrite("noSuchOperation", input, facts)).toEqual({ kind: "allow", warnings: [] });
    });

    const facts = (plan: string | undefined, role: string | undefined, settings: Record<string, unknown> = {}): WriteFacts => ({
        plan: plan === undefined ? undefined : workspacePlanFacts({ featureSubscriptionType: plan, workspaceSettings: settings }),
        caller: role === undefined ? undefined : { role, settings },
        customFields: [], storedStart: undefined, now: Date.parse("2026-12-21T12:00:00Z"),
    });

    it("refuses for the plan first, then for the role, and allows when both allow", () => {
        expect(decideWrite("invoices.create", { body: invoice }, facts("FREE", "member"))).toMatchObject({ kind: "refuse", error: expect.any(PlanUnavailableError) as unknown });
        expect(decideWrite("invoices.create", { body: invoice }, facts("PRO", "member"))).toMatchObject({ kind: "refuse", error: expect.any(RoleDeniedError) as unknown });
        expect(decideWrite("invoices.create", { body: invoice }, facts("PRO", "admin"))).toEqual({ kind: "allow", warnings: [] });
    });

    it("sends a timer without a required field and says what Clockify will refuse, and refuses the finished entry", () => {
        const decide = (body: Record<string, unknown>, settings: Record<string, unknown> = {}, role = "admin") =>
            decideWrite("timeEntries.create", { body }, facts("PRO", role, { ...dev, forceProjects: true, ...settings }));
        const start = "2026-12-21T09:00:00Z", needs = { reason: "required-fields", missing: ["project"], text: expect.stringMatching(/projectId \(forceProjects\).*timeEntryUpdate sets it/) as unknown };
        expect(decide({ start })).toEqual({ kind: "allow", warnings: [], timer: [needs] });
        // The timer starts before the lock date too, which binds a member.
        expect(decide({ start: "2026-12-19T09:00:00Z" }, locked, "member")).toEqual({ kind: "allow", warnings: [], timer: [needs, { reason: "lock-date", missing: [], text: expect.any(String) as unknown }] });
        expect(decide({ start, projectId: "p" })).toEqual({ kind: "allow", warnings: [] });
        expect(decide({ start, end: "2026-12-21T10:00:00Z" })).toMatchObject({ kind: "refuse", error: { reason: "required-project" } });
    });

    it("allows on an undefined fact, for a read and for an operation it does not know", () => {
        expect(decideWrite("invoices.create", { body: invoice }, facts(undefined, undefined))).toEqual({ kind: "allow", warnings: [] });
        expect(decideWrite("invoices.create", { body: invoice }, facts("PRO", undefined))).toEqual({ kind: "allow", warnings: [] });
        expect(decideWrite("invoices.create", { body: invoice }, facts(undefined, "member"))).toMatchObject({ kind: "refuse", error: expect.any(RoleDeniedError) as unknown });
        expect(decideWrite("invoices.list", {}, facts("FREE", "member"))).toEqual({ kind: "allow", warnings: [] });
        expect(decideWrite("no.suchOperation", {}, facts("FREE", "member"))).toEqual({ kind: "allow", warnings: [] });
    });

    it("allows an unmeasured role cell with a warning", () => {
        expect(decideWrite("workspaces.addUser", { body: { email: "new@example.com" } }, facts("PRO", "member", {})))
            .toEqual({ kind: "allow", warnings: [expect.stringMatching(/No measured answer for member/)] });
    });

    it("takes the stored start and the time from the facts", () => {
        const update = { path: { timeEntryId }, body: { end: "2026-12-22T10:00:00Z" } };
        const at = (storedStart: unknown) => decideWrite("timeEntries.update", update, { ...facts("PRO", "member", locked), storedStart });
        expect(at("2026-12-19T09:00:00Z").kind).toBe("refuse");
        expect(at("2026-12-21T09:00:00Z").kind).toBe("allow");
        expect(at(undefined)).toEqual({ kind: "allow", warnings: [expect.stringMatching(/could not be read/)] });
        const start = (now: string) => decideWrite("timeEntries.create", timer(undefined), { ...facts("PRO", "member", locked), now: Date.parse(now) });
        expect(start("2026-12-19T12:00:00Z")).toEqual({ kind: "allow", warnings: [], timer: [{ reason: "lock-date", missing: [], text: expect.stringMatching(/refuses to stop the timer/) as unknown }] });
        expect(start("2026-12-21T12:00:00Z")).toEqual({ kind: "allow", warnings: [] });
    });
});
