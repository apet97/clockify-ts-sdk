import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { type CassetteRow, createReplay } from "../../testkit/cassettes.mjs";
import type { Action, CapabilityEntity, WorkspaceRole } from "../capabilities.js";
import { createClockifyClient } from "../create-client.js";
import type { WorkspaceChange, WorkspacePlan } from "../plan.js";
import type { ClockifyApi } from "../requests.js";

import { noMatchingRecords } from "./create-searches.js";

type Row = CassetteRow & { case: string; operationId: string };
const roles = ["owner", "team_manager", "project_manager", "member"] as const;
const unknown = { status: "unknown", evidence: "none" };

function capture(name: string) {
    const path = "spec/evidence/cassettes/elevation/capabilities-" + name + ".json";
    const { rows } = JSON.parse(readFileSync(new URL("../../" + path, import.meta.url), "utf8")) as { rows: Row[] };
    const workspace = rows.find((r) => r.case === "workspace")!;
    const { id, workspaceSettings } = workspace.response as { id: string; workspaceSettings: Record<string, unknown> };
    return { path, rows, workspace, id, settings: workspaceSettings };
}

async function bind(run: ReturnType<typeof capture>, role: WorkspaceRole, remaining: Row[] = []) {
    const replay = createReplay({ schemaVersion: 1, rows: [run.workspace, ...remaining] });
    const sdk = createClockifyClient({ apiKey: "offline", fetch: noMatchingRecords(replay.fetch), retryPolicy: false });
    const ws = (await sdk.workspace(run.id).withSettings(role)).withContext({ recordedSettings: "0.11" });
    return { ws, replay };
}

const projects = capture("access-20261213044300889");
const changes = capture("changes-20261213065414871");
const documents = [
    "APPROVAL_REQUESTS", "BALANCE", "CLIENTS", "CUSTOM_FIELDS", "HOLIDAYS", "INVOICES", "PROJECTS",
    "PTO_POLICY", "SCHEDULED_ASSIGNMENT", "TAGS", "TASKS", "TIME_ENTRY", "TIME_ENTRY_CUSTOM_FIELD_VALUE",
    "TIME_ENTRY_RATE", "TIME_OFF_REQUEST", "USER", "USER_GROUPS",
] as const satisfies readonly ClockifyApi.ChangeTrackerDocumentType[];
const history = [
    ["getCreatedEntityInfo", "listCreated"], ["getUpdatedEntityInfo", "listUpdated"], ["getDeletedEntityInfo", "listDeleted"],
] as const;

describe("history access for a single change tracker document type", () => {
    it.each(roles)("replays all 51 %s reads and links each prediction to the actual query", async (role) => {
        for (const run of [projects, changes]) {
            const probes = run.rows.filter((r) => r.role === role && r.case === "probe" &&
                history.some(([id]) => id === r.operationId));
            const { ws, replay } = await bind(run, role, probes);
            const selected = documents.filter((type) => (type === "PROJECTS") === (run === projects));
            expect(probes).toHaveLength(3 * selected.length);
            for (const [id, method] of history) {
                const action = `entityChangesExperimental.${method}` as const;
                expect(ws.can(action)).toMatchObject(unknown);
                for (const type of selected) {
                    const row = probes.find((p) => p.operationId === id && p.request.query.type === type)!;
                    const { start, end, limit } = row.request.query as Record<string, string>;
                    const context = { entity: { changes: type } };
                    const prediction = ws.can(action, context);
                    expect(row.status).toBe(role === "owner" ? 200 : 403);
                    expect(prediction).toMatchObject({
                        status: row.status === 200 ? "supported" : "restricted", evidence: "observed",
                        source: run.path + "#rows/" + String(run.rows.indexOf(row)),
                    });
                    if (method === "listCreated") expect(ws.capabilities(context)[action]).toEqual(prediction);
                    const result = ws.entityChangesExperimental[method]({ type: [type], start: start!, end: end!, limit: Number(limit) });
                    if (row.status === 200) await expect(result).resolves.toEqual([]);
                    else await expect(result).rejects.toMatchObject({ statusCode: 403 });
                }
            }
            replay.assertDone();
        }
    });

    it("does not infer access for unmeasured type combinations, extra details or a different workspace profile", async () => {
        const { ws, replay } = await bind(changes, "owner");
        for (const [, method] of history) {
            const action = `entityChangesExperimental.${method}` as const;
            const entity = { changes: "USER" } as const;
            for (const value of ["USERS", "USER,TASKS", ["USER", "TASKS"], ["TAGS", "TAGS"], ["PROJECTS", "TAGS", "TASKS"], null]) {
                const invalid = JSON.parse(JSON.stringify({ changes: value })) as CapabilityEntity;
                expect(ws.can(action, { entity: invalid })).toMatchObject(unknown);
            }
            expect(ws.can(action, { entity: { ...entity, subject: "self" } })).toMatchObject(unknown);
            expect(ws.can(action, { entity, plan: "FREE" })).toMatchObject({ status: "supported", evidence: "observed" });
            const scheduling = ws.can(action, { entity, settings: { ...changes.settings, schedulingEnabled: false } });
            expect(scheduling).toMatchObject({ status: "supported", evidence: "observed" });
            expect(scheduling.match.ignoredSettings.schedulingEnabled).toContain("/irrelevant/");
            const missing = ws.can(action, { entity, settings: { ...changes.settings, lockTimeZone: "Pacific/Apia" } });
            expect(missing).toMatchObject(unknown);
            expect(missing.match.blockedSettings).toContain("lockTimeZone");
        }
        replay.assertDone();
    });
});

describe("history access with repeated type parameters", () => {
    const run = capture("changes-combined-20261213080835622");
    const filters = [["PROJECTS", "TAGS"], ["TAGS", "PROJECTS"]] as const;
    const interval = { start: "2026-12-08T03:17:00Z", end: "2026-12-08T03:18:00Z", limit: 1 };

    it.each(roles)("replays both query orders for %s and cites the exact wire request", async (role) => {
        const probes = run.rows.filter((r) => r.case === "probe" && r.role === role);
        expect(probes).toHaveLength(6);
        const { ws, replay } = await bind(run, role, probes);
        for (const [id, method] of history) {
            const action = `entityChangesExperimental.${method}` as const;
            for (const changes of filters) {
                const row = probes.find((r) => r.operationId === id &&
                    Array.isArray(r.request.query.type) && r.request.query.type[0] === changes[0])!;
                expect(row.request.query).toEqual({ ...interval, limit: "1", type: changes });
                expect(row.status).toBe(role === "owner" ? 200 : 403);
                const context = { entity: { changes } };
                const prediction = ws.can(action, context);
                expect(prediction).toMatchObject({
                    status: row.status === 200 ? "supported" : "restricted", evidence: "observed",
                    source: run.path + "#rows/" + String(run.rows.indexOf(row)),
                });
                expect(ws.capabilities(context)[action]).toEqual(prediction);
                expect(ws.can(action, { entity: { changes, empty: false } })).toMatchObject(unknown);
                const result = ws.entityChangesExperimental[method]({ ...interval, type: [...changes] });
                if (row.status === 200) await expect(result).resolves.toEqual([]);
                else await expect(result).rejects.toMatchObject({ statusCode: 403 });
            }
        }
        replay.assertDone();
    });
});

const other = capture("access-20261213065314687");
const selfOwner = capture("access-20261213044014330");
const reads = {
    getMemberProfile: "memberProfiles.get", findUserTeamManagers: "users.findUserTeamManagers",
    getWorkspacesWorkspaceIdUserUserIdTimeEntries: "timeEntries.listForUser",
    getWorkspacesWorkspaceIdTimeEntriesTimeEntryId: "timeEntries.get",
    getMultipleTimeEntries: "timeEntries.getMultipleTimeEntries", getWorkspaceHolidaysInPeriod: "holidays.listInPeriod",
    getUserCapacityTotal: "scheduling.getUserCapacity", generateSummaryReport: "reports.summary",
    generateDetailedReport: "reports.detailed", generateWeeklyReport: "reports.weekly",
} as const satisfies Record<string, Action>;

describe("access to a different workspace member", () => {
    it.each(roles)("compares ten %s reads with the separate self observations using the recorded user IDs", async (role) => {
        const { ws, replay } = await bind(other, role);
        const entry = (who: WorkspaceRole) => other.rows.find((row) => row.role === who &&
            row.case === "other-identity")!.response as { id: string; userId: string };
        const actor = entry(role);
        const target = entry(role === "owner" ? "member" : "owner");
        expect(actor.userId).not.toBe(target.userId);
        expect(target).toMatchObject({ projectId: null, isLocked: false });
        const bound = ws.withContext({ userId: actor.userId });
        const self = role === "owner" ? selfOwner : projects;
        const { onlyAdminsSeeAllTimeEntries, ...incomplete } = other.settings;
        expect(onlyAdminsSeeAllTimeEntries).toBe(false);
        const altered = { ...other.settings, onlyAdminsSeeAllTimeEntries: true, onlyAdminsCanChangeBillableStatus: true };
        for (const [operationId, action] of Object.entries(reads)) {
            const matches = (row: Row) => row.role === role && row.case === "probe" && row.operationId === operationId;
            const row = other.rows.find(matches)!;
            const own = self.rows.find(matches)!;
            const { path, query, body } = row.request;
            const facts: CapabilityEntity = { userId: target.userId };
            let entity = facts;
            if (action === "timeEntries.get" || action === "timeEntries.getMultipleTimeEntries") {
                if (action === "timeEntries.get") expect(path.split("/").at(-1)).toBe(target.id);
                else expect(body).toEqual({ timeEntryIds: [target.id] });
                entity = { ...facts, approved: false, locked: false, project: false };
            } else if (action.startsWith("reports.")) {
                expect(body).toMatchObject({ amountShown: "HIDE_AMOUNT", users: { ids: [target.userId] } });
                entity = { ...facts, measure: "HIDE_AMOUNT" };
            } else if (action === "holidays.listInPeriod") {
                expect(query["assigned-to"]).toBe(target.userId);
            } else {
                expect(path.split("/")).toContain(target.userId);
            }
            for (const [observed, userId] of [[row, target.userId], [own, actor.userId]] as const) {
                expect([200, 403]).toContain(observed.status);
                expect(bound.can(action, { entity: { ...entity, userId } })).toMatchObject({
                    status: observed.status === 200 ? "supported" : "restricted", evidence: "observed",
                });
            }
            expect(ws.can(action, { entity })).toMatchObject(unknown);
            expect(bound.can(action, { entity: { ...entity, subject: "self" } })).toMatchObject(unknown);
            const partial = bound.can(action, { settings: incomplete, entity });
            const scoped = role === "owner" && ["timeEntries.listForUser", "timeEntries.get",
                "timeEntries.getMultipleTimeEntries"].includes(action);
            if (!role.endsWith("_manager") && ["memberProfiles.get", "users.findUserTeamManagers", "holidays.listInPeriod",
                "scheduling.getUserCapacity"].includes(action)) {
                expect(partial).toMatchObject({ status: row.status === 200 ? "supported" : "restricted", evidence: "observed" });
                expect(partial.match.ignoredSettings.onlyAdminsSeeAllTimeEntries).toContain("/irrelevant/onlyAdminsSeeAllTimeEntries");
            } else if (scoped) {
                expect(partial).toMatchObject({ status: "supported", evidence: "observed" });
                expect(partial.match.ignoredSettings.onlyAdminsSeeAllTimeEntries).toContain("/scoped/owner/");
            } else {
                expect(partial).toMatchObject(unknown);
                expect(partial.match.blockedSettings).toEqual(["onlyAdminsSeeAllTimeEntries"]);
            }
            const combined = bound.can(action, { settings: altered, entity });
            if (role.endsWith("_manager")) {
                expect(combined).toMatchObject(unknown);
                expect(combined.reason).toContain("managerEntryVisibility");
            } else {
                expect(combined.match.ignoredSettings.onlyAdminsCanChangeBillableStatus)
                    .toContain("/irrelevant/onlyAdminsCanChangeBillableStatus");
                if (role === "member" && action.startsWith("reports.")) {
                    expect(combined).toMatchObject(unknown);
                    expect(combined.match.blockedSettings).toContain("onlyAdminsSeeAllTimeEntries");
                } else {
                    const allowed = role === "owner" || action === "holidays.listInPeriod";
                    expect(combined).toMatchObject({ status: allowed ? "supported" : "restricted", evidence: "observed" });
                }
            }
            expect(bound.can(action, { settings: { ...altered, timeViewMode: "DURATION_ONLY" }, entity })).toMatchObject(unknown);
        }
        replay.assertDone();
    });
});

describe("serialized plan contexts", () => {
    const valid = [{ changes: "TAGS" }, { changes: ["TAGS", "PROJECTS"] }] as const;
    it.each(valid)("round trips %o without treating read access as permission to write", async (entity) => {
        const run = capture("project-timers-20261213065831388");
        const tag = run.rows.find((r) => r.case === "setup" && r.operationId === "postWorkspacesWorkspaceIdTags")!;
        const { ws, replay } = await bind(run, "owner", [run.workspace, tag]);
        const change = { key: "tag", action: "tags.create", body: tag.request.body as { name: string } } as const;
        const plan = await ws.plan([{ ...change, entity }]);
        const restored = JSON.parse(JSON.stringify(plan)) as WorkspacePlan;
        expect(restored.items[0]).toMatchObject({ change: { entity }, capability: unknown });
        const tampered = JSON.parse(JSON.stringify(restored).replace('"TAGS"', '"TASKS"')) as WorkspacePlan;
        await expect(ws.apply(tampered, { budget: 1 })).rejects.toMatchObject({ code: "invalid" });
        expect(replay.remaining).toBe(2);
        await expect(ws.apply(restored, { budget: 1 })).resolves.toMatchObject({ applied: 1, complete: true });
        replay.assertDone();
    });

    it("rejects malformed document types from JSON before looking up settings", async () => {
        const replay = createReplay({ schemaVersion: 1, rows: [changes.workspace] });
        const sdk = createClockifyClient({ apiKey: "offline", fetch: replay.fetch, retryPolicy: false });
        for (const value of ["USERS", "user", [], ["TAGS"], ["TAGS", "USERS"], [null, "TAGS"], { type: "PROJECTS" }, true, null]) {
            const data = [{ key: "tag", action: "tags.create", body: { name: "test" }, entity: { changes: value } }];
            const input = JSON.parse(JSON.stringify(data)) as WorkspaceChange[];
            await expect(sdk.workspace(changes.id).plan(input)).rejects.toThrow(/Invalid entity field changes/);
            expect(replay.remaining).toBe(1);
        }
    });
});
