import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { createMockClockifyServer } from "../../testkit/index.mjs";
import { capabilityActions, canPerform, type CapabilityContext, type WorkspaceRole } from "../capabilities.js";
import { createClockifyClient } from "../create-client.js";
import { findOperation, operations } from "../operations.js";

import { noMatchingRecords } from "./create-searches.js";

const root = path.resolve(import.meta.dirname, "../..");
const matrix = path.join(root, "spec/evidence/role-access-matrix.json");
const read = (p: string) => readFileSync(path.join(root, p), "utf8");
const ledger = JSON.parse(read("spec/evidence/live-probe-ledger.json")) as {
    elevation: { runs: { cassette: string; feature: string }[] };
};
function capture(label: string) {
    const run = ledger.elevation.runs.find((r) => !r.feature.endsWith("-incomplete") &&
        r.cassette.includes("capabilities-" + label + "-"))!;
    return JSON.parse(read(run.cassette)) as {
        settings: Record<string, Record<string, unknown>>;
        rows: {
            role: WorkspaceRole; plan: string; entity: NonNullable<CapabilityContext["entity"]>;
            settings: string; operationId: string; status: number; case: string;
            request: { path: string }; response?: {
                id?: string; projectId?: string; status?: string; workspaceSettings?: Record<string, unknown>;
            };
        }[];
    };
}
const baseline = Object.values(capture("baseline").settings)[0]!;
const context = {
    role: "member", region: "global", tokenType: "apiKey", plan: "TRIAL", settings: baseline, recordedSettings: "0.11",
} as const;
const client = createClockifyClient({ apiKey: "mock" });
const ws = client.workspace("mock").withContext(context);

describe("evidence-backed predictions", () => {
    it("checks the initial billable flag separately from a later change", () => {
        const settings = Object.values(capture("sweep-member-billable-off").settings)[0]!;
        const member = ws.withContext({ settings });
        const item = { subject: "self", project: false, approved: false, locked: false } as const;
        const entity = { ...item, mode: "manual", billable: true } as const;
        const creation = member.can("timeEntries.create", { entity });
        expect(creation).toMatchObject({
            status: "restricted", evidence: "observed", reason: expect.stringContaining("creating"),
            recovery: expect.stringContaining("nonbillable"),
        });
        expect(creation.match.relevantSettings.onlyAdminsCanChangeBillableStatus).toContain("/relevant/");
        expect(member.can("timeEntries.update", { entity: { ...item, billable: false, changesBillable: false } }).status)
            .toBe("supported");
        expect(member.can("timeEntries.update", { entity: { ...item, billable: false, changesBillable: true } }))
            .toMatchObject({ status: "restricted", reason: expect.stringContaining("changing") });
        expect(member.can("timeEntries.create", {
            settings: { ...settings, onlyAdminsCanChangeBillableStatus: false }, entity,
        }).status).toBe("supported");
        for (const role of ["team_manager", "project_manager"] as const) {
            expect(member.can("timeEntries.create", { role, entity }))
                .toMatchObject({ status: "unknown", reason: expect.stringContaining("managerBillableEdit") });
            expect(member.can("timeEntries.create", { role, entity: { ...entity, managerBillableEdit: true } }).status)
                .toBe("supported");
            expect(member.can("timeEntries.create", { role, entity: { ...entity, managerBillableEdit: false } }).status)
                .toBe("unknown");
        }
    });

    it("uses the caller's own creation settings, including the project manager's unmanaged task", async () => {
        async function readAs(label: string, role: WorkspaceRole) {
            const { rows } = capture("sweep-member-" + label + "-off");
            const current = rows.find((r) => r.case === "probe" && r.role === role && r.operationId === "getWorkspaceInfo")!;
            const local = createClockifyClient({ apiKey: "mock", fetch: async () => Response.json(current.response) });
            return local.workspace(current.response!.id!).withSettings(role);
        }
        const member = await readAs("projects", "member");
        const decision = member.can("projects.create");
        expect(decision).toMatchObject({ status: "restricted", evidence: "inferred" });
        expect(decision.match.callerSettingsSource).toContain("sweep-member-projects-off-");
        expect(decision.match.ownerCreationPolicy).toBe("ADMINS_AND_PROJECT_MANAGERS");
        expect(decision.match.creationControls?.disabled).toContain("capabilities-creation-20261213063057786");
        expect(decision.match.creationControls?.enabled).toContain("capabilities-creation-20261213062936918");
        const other = await readAs("projects", "team_manager");
        expect(other.can("projects.create").status).toBe("supported");
        expect(other.can("projects.create", { role: "member" }).status).toBe("unknown");
        expect(other.capabilities({ role: "member" })["clients.create"].status).toBe("unknown");
        expect(other.withContext({ timeZone: "UTC" }).withContext({ role: "member" }).can("projects.create").status)
            .toBe("unknown");
        const snapshot = capture("sweep-member-projects-off").rows.find((r) =>
            r.case === "probe" && r.role === "member" && r.operationId === "getWorkspaceInfo")!;
        const explicit = { role: "member", settings: snapshot.response!.workspaceSettings! } as const;
        expect(other.can("projects.create", explicit)).toEqual(decision);
        expect(other.withContext(explicit).can("projects.create")).toEqual(decision);
        expect(other.can("projects.create").status).toBe("supported");
        expect(member.can("clients.list").status).toBe("supported");
        const client = member.can("clients.get", { entity: { archived: false } });
        expect(client).toMatchObject({ status: "restricted", evidence: "observed" });
        expect(client.match.callerSettingsSource).toBe(decision.match.callerSettingsSource);
        const manager = await readAs("tasks", "project_manager");
        const entity = { archived: false, visibility: "public", managed: false } as const;
        const task = manager.can("tasks.create", { entity });
        expect(task).toMatchObject({ status: "restricted", evidence: "inferred" });
        expect(task.match.callerSettingsSource).toContain("sweep-member-tasks-off-");
        expect(manager.can("tasks.update", { entity: { ...entity, taskStatus: "ACTIVE" } })).toMatchObject({
            status: "supported", evidence: "observed",
        });
        expect(manager.can("tasks.create", { entity: { ...entity, managed: true } }).status).toBe("unknown");
        expect((await readAs("tasks", "team_manager")).can("tasks.create", { entity }).status).toBe("supported");
    });

    it("asks for the manager's grant for a new project even when the workspace policy matches exactly", () => {
        const run = capture("sweep-member-projects-off");
        const manager = ws.withContext({ role: "team_manager", settings: Object.values(run.settings)[0]! });
        for (const action of ["projects.create", "projects.createFromTemplate", "clients.create"] as const) {
            expect(manager.can(action)).toMatchObject({
                status: "unknown", reason: expect.stringContaining("teamManagerCreation"),
                match: { blockedSettings: ["onlyAdminsCreateProject"] },
            });
        }
        expect(manager.can("projects.create", { entity: { teamManagerCreation: true } }).status).toBe("supported");
        expect(manager.can("projects.create", { entity: { teamManagerCreation: false } }).status).toBe("restricted");
    });

    it("does not guess which project visibility will be requested when the inputs conflict", () => {
        for (const visibility of ["public", "private"] as const) {
            const input = { ...context, plan: "FREE", entity: { usesProjectDefault: true, visibility } } as const;
            expect(canPerform("projects.create", input)).toMatchObject({
                status: "unknown", reason: expect.stringContaining("visibility"),
            });
            expect(canPerform("projects.create", { ...input, entity: { ...input.entity, budget: true } })).toMatchObject({
                status: "restricted", requiredPlan: "PRO", requiredFeatures: expect.not.arrayContaining(["private-projects"]),
            });
        }
    });

    it("checks the request in a named historical case before using a plan exclusion", () => {
        const local = client.workspace("mock");
        const owner = { role: "owner", plan: "STANDARD", historical: { profile: "a", case: "approval.submit_own_expense" } } as const;
        expect(local.can("approvals.submitWithType", owner)).toMatchObject({
            status: "restricted", evidence: "documented", requiredPlan: "PRO",
            match: { recordedCase: expect.stringContaining("a/owner/approval.submit_own_expense") },
        });
        expect(local.can("approvals.submitWithType", { ...owner, plan: "FREE" })).toMatchObject({
            status: "restricted", requiredPlan: "PRO", requiredFeatures: expect.arrayContaining(["expenses"]),
        });
        expect(local.can("approvals.submitWithType", { ...owner, historical: { ...owner.historical, profile: "g" } }).status)
            .toBe("unknown");
        expect(local.can("approvals.resubmit", owner).status).toBe("unknown");
        const edit = { ...owner, plan: "FREE", historical: { profile: "a", case: "entry.update_other" } } as const;
        expect(local.can("timeEntries.update", edit)).toMatchObject({
            status: "restricted", requiredPlan: "BASIC", requiredFeatures: expect.arrayContaining(["edit-time-for-others"]),
        });
        // Free has editing one's own time, so the measured case answers (capability-plans.json#/roles).
        const own = local.can("timeEntries.update", { ...edit, historical: { profile: "a", case: "entry.update_own" } });
        expect(own.status).toBe("supported");
        expect(own.match.plan.inheritanceSource).toContain("#/roles");
        expect(local.can("timeEntries.createForUser", {
            ...edit, role: "team_manager", historical: { profile: "g", case: "entry.create_for_other_switch_on" },
        })).toMatchObject({ status: "restricted", requiredPlan: "BASIC" });
    });

    it("uses the manager's creation switch to distinguish client reads and task edits on the same owner settings", () => {
        const role = "team_manager";
        const task = { archived: false, visibility: "public", managed: false, taskStatus: "ACTIVE" } as const;
        for (const [name, action, entity] of [
            ["projects", "clients.get", { archived: false }],
            ["tasks", "tasks.update", task],
        ] as const) {
            const run = capture("sweep-team-" + name + "-off");
            const manager = ws.withContext({ role, settings: Object.values(run.settings)[0]! });
            expect(manager.can(action, { entity })).toMatchObject({
                status: "unknown", reason: expect.stringContaining("teamManagerCreation"),
            });
            expect(manager.can(action, { entity: { ...entity, teamManagerCreation: true } }).status).toBe("supported");
            const off = { ...entity, teamManagerCreation: false };
            const blocked = manager.can(action, { entity: off });
            expect(blocked).toMatchObject({ status: "restricted", evidence: "observed" });
            expect(blocked.source).toContain("sweep-team-" + name + "-off-");
            const actor = run.rows.find((r) => r.role === role && r.operationId === "getWorkspaceInfo")!;
            const view = manager.withContext({ settings: actor.response!.workspaceSettings! });
            expect(view.can(action, { entity: off }).status).toBe("restricted");
            expect(view.can(action, { entity: { ...entity, teamManagerCreation: true } }).status).toBe("unknown");
        }
    });

    it("recognizes the explicitly public requests and keeps private projects separate", () => {
        expect(ws.can("projects.create", { entity: { visibility: "public" } })).toEqual(ws.can("projects.create"));
        expect(ws.can("projects.create", { entity: { visibility: "private" } }).status).toBe("unknown");
        expect(ws.can("projects.create", { entity: { visibility: "public", template: true } }).status).toBe("unknown");
    });

    it("checks a proposed project against the actual visibility in the POST, including an omitted flag", async () => {
        const { rows } = capture("sweep-visibility-private");
        const workspace = rows[0]!.response!;
        const local = createClockifyClient({ apiKey: "offline", fetch: noMatchingRecords(async (request, init) => {
            expect(new Request(request, init).method).toBe("GET");
            return Response.json(workspace);
        }) });
        const member = local.workspace(workspace.id!).withContext({ role: "member" });
        const { items } = await member.plan([
            { key: "default", action: "projects.create", body: { name: "No preference" }, entity: { visibility: "public" } },
            { key: "hidden", action: "projects.create", body: { name: "Private", isPublic: false } },
            { key: "public", action: "projects.create", body: { name: "Public", isPublic: true }, entity: { usesProjectDefault: true } },
        ]);
        for (const [i, { capability }] of items.entries()) {
            expect(capability).toMatchObject({ status: "supported", evidence: "observed" });
            const [file, index] = capability.match.recordedCase!.split("#rows/");
            const receipt = JSON.parse(read(file!)).rows[Number(index)];
            expect(receipt.role).toBe("member");
            expect(receipt.request.body.isPublic).toEqual([undefined, false, true][i]);
        }
        expect(items).toHaveLength(3);
        expect(items[0]!.capability.source).toContain("sweep-visibility-private-");
        expect(items[0]!.request.body).not.toHaveProperty("isPublic");
    });

    it("requires the manager's visibility for the workspace-wide timer list", () => {
        const settings = Object.values(capture("sweep-members-own").settings)[0]!;
        for (const role of ["team_manager", "project_manager"] as const) {
            const manager = ws.withContext({ role, settings });
            expect(manager.can("timeEntries.listInProgress")).toMatchObject({
                status: "unknown", reason: expect.stringContaining("managerEntryVisibility"),
            });
            expect(manager.can("timeEntries.listInProgress", { entity: { managerEntryVisibility: "all" } }).status)
                .toBe("supported");
            expect(manager.can("timeEntries.listInProgress", { entity: { managerEntryVisibility: "own" } }).status)
                .toBe("unknown");
        }
    });

    it("can explain a webhook refusal without knowing a manager's time visibility", () => {
        const settings = Object.values(capture("sweep-members-own").settings)[0]!;
        for (const role of ["team_manager", "project_manager"] as const) {
            const result = ws.can("webhooks.get", { settings, role, entity: { subject: "other", webhookEvent: "NEW_TAG" } });
            expect(result).toMatchObject({
                status: "restricted", evidence: "derived", rule: "refused-role", source: expect.stringContaining("#rows/"),
            });
        }
    });

    it("distinguishes a manager's own team from an unassigned workspace member", () => {
        const settings = Object.values(capture("sweep-manager-edit").settings)[0]!;
        const manager = ws.withContext({ role: "team_manager", plan: "PRO", settings });
        const entry = { subject: "other", project: false, locked: false, approved: false } as const;
        const expense = { subject: "other", project: false, locked: false, billable: false } as const;
        for (const action of ["timeEntries.createForUser", "timeEntries.update", "timeEntries.delete", "expenses.delete"] as const) {
            const target = action === "expenses.delete" ? expense : entry;
            expect(manager.can(action, { entity: target })).toMatchObject({ status: "unknown", reason: expect.stringContaining("managedUser") });
            const entity = { ...target, managedUser: true };
            const allowed = manager.can(action, { entity });
            expect(allowed.status).toBe("supported");
            expect(allowed.match.matchedSettings).toContain("canManagerEditUsersTime");
            expect(manager.can(action, { entity: { ...target, managedUser: false } }).status).toBe("restricted");
            expect(manager.can(action, { entity, settings: { ...settings, canManagerEditUsersTime: false } }).status).toBe("restricted");
        }
        expect(manager.can("expenses.update", { entity: { ...expense, managedUser: true } }).status).toBe("restricted");
        expect(manager.can("expenses.create", { entity: {
            subject: "other", managedUser: true, project: false, billable: false,
        } }).status).toBe("restricted");
    });

    it("distinguishes the two timed starts from manual entries when Force timer is enabled", () => {
        const profiles = Object.values(capture("sweep-targets-timer-mode").settings);
        const settings = profiles.find((s) => s.timeTrackingMode === "STOPWATCH_ONLY")!;
        const regular = profiles.find((s) => s.timeTrackingMode === "DEFAULT")!;
        const recorded = { subject: "self", approved: false, locked: false, project: true, visibility: "public",
            archived: false, task: true, taskStatus: "ACTIVE", tag: true } as const;
        for (const role of ["owner", "team_manager", "project_manager", "member"] as const) {
            const caller = { role, plan: "PRO", tokenType: "apiKey", settings } as const;
            const timer = { ...recorded, mode: "timer" } as const;
            const earlier = { ...timer, timerStart: "backdated" } as const;
            expect(canPerform("timeEntries.create", { ...caller, entity: { ...timer, timerStart: "current" } }).status)
                .toBe("supported");
            expect(canPerform("timeEntries.create", { ...caller, entity: timer }).status).toBe("unknown");
            expect(canPerform("timeEntries.create", { ...caller, settings: regular, entity: earlier }).status).toBe("supported");
            for (const entity of [earlier, { ...recorded, mode: "manual" } as const]) {
                const denied = canPerform("timeEntries.create", { ...caller, entity });
                expect(denied).toMatchObject({ status: "restricted", reason: expect.stringMatching(/Force timer/) });
                expect(denied.match.matchedSettings).toContain("timeTrackingMode");
            }
            expect(canPerform("timeEntries.createForUser", { ...caller,
                entity: { ...recorded, description: true, kiosk: false },
            }).status).toBe(role === "owner" ? "supported" : "restricted");
            expect(canPerform("timeEntries.updateForUser", { ...caller, entity: { ...recorded, running: true } }).status)
                .toBe("supported");
        }
    });

    it("separates public-project access from dashboard access on another person's entry and expense", () => {
        const member = { role: "member", plan: "PRO", tokenType: "apiKey" } as const;
        const entry = { subject: "other", project: true, visibility: "public", archived: false, approved: false, locked: false } as const;
        const expense = { subject: "other", billable: false, project: false, locked: false } as const;
        for (const label of ["public", "dashboard", "own"]) {
            const settings = Object.values(capture("sweep-wide-members-" + label).settings)[0]!;
            const expected = label === "own" ? "restricted" : "supported";
            const direct = canPerform("timeEntries.get", { ...member, entity: entry, settings });
            expect(direct.status).toBe(expected);
            expect(direct.match.ignoredSettings.onlyAdminsSeeDashboard).toContain("/irrelevant/");
            expect(direct.match.matchedSettings).toContain("onlyAdminsSeePublicProjectsEntries");
            expect(canPerform("expenses.get", { ...member, entity: expense, settings }).status).toBe(expected);
            expect(canPerform("expenses.get", { ...member, entity: { ...expense, subject: "self" }, settings }).status)
                .toBe("supported");
        }
    });

    it("does not infer a manager's UI choice from a missing workspace switch", () => {
        const settings = Object.values(capture("sweep-full-baseline").settings)[0]!;
        const manager = { ...context, role: "team_manager", settings } as const;
        const entity = { subject: "other", project: false, billable: false, locked: false } as const;
        const complete = canPerform("expenses.get", { ...manager, entity });
        expect(complete.status).toBe("supported");
        expect(complete.match.matchedSettings).toContain("onlyAdminsSeeAllTimeEntries");
        expect(complete.match.ignoredSettings).not.toHaveProperty("onlyAdminsSeeAllTimeEntries");
        const { onlyAdminsSeeAllTimeEntries: _visibility, ...partial } = settings;
        const read = canPerform("expenses.get", { ...manager, settings: partial, entity });
        expect(read.status).toBe("unknown");
        expect(read.match.blockedSettings).toContain("onlyAdminsSeeAllTimeEntries");
        const own = { subject: "self", locked: false, approved: false, project: true, visibility: "public",
            archived: false, task: true, taskStatus: "ACTIVE", tag: true, description: true, kiosk: false } as const;
        const editable = canPerform("timeEntries.update", { ...manager, entity: own });
        expect(editable.status).toBe("supported");
        expect(editable.match.matchedSettings).toContain("onlyAdminsCanChangeBillableStatus");
        const { onlyAdminsCanChangeBillableStatus: _edit, ...missing } = settings;
        const write = canPerform("timeEntries.update", { ...manager, settings: missing, entity: own });
        expect(write.status).toBe("unknown");
        expect(write.match.blockedSettings).toContain("onlyAdminsCanChangeBillableStatus");
    });

    it("separates task-specific rates from workspace cost rates for the same owner", () => {
        const settings = Object.values(capture("sweep-full-baseline").settings)[0]!;
        const target = { visibility: "public", managed: true, archived: false } as const;
        const task = { ...target, taskStatus: "ACTIVE" } as const;
        const project = { ...target, subject: "self" } as const;
        const owner = { ...context, plan: "PRO", region: "euc1", role: "owner" } as const;
        const rates = (changes: Record<string, boolean>) => {
            const current = { ...owner, settings: { ...settings, ...changes } };
            return [
                canPerform("tasks.updateBillableRate", { ...current, entity: task }).status,
                canPerform("tasks.updateCostRate", { ...current, entity: task }).status,
                canPerform("projects.updateUserCostRate", { ...current, entity: project }).status,
            ];
        };
        expect(rates({})).toEqual(["supported", "supported", "supported"]);
        expect(rates({ taskRateEnabled: false })).toEqual(["restricted", "restricted", "supported"]);
        expect(rates({ isCostRateActive: false })).toEqual(["supported", "restricted", "restricted"]);
        const both = { taskRateEnabled: false, isCostRateActive: false };
        expect(rates(both)).toEqual(["restricted", "restricted", "restricted"]);
        expect(canPerform("tasks.updateCostRate", { ...owner, settings: { ...settings, ...both }, entity: task }).evidence).toBe("derived");
    });

    it("separates member access to monetary amounts, hidden time, and private sharing", () => {
        const reference = Object.values(capture("sweep-reference-start").settings)[0]!;
        const hidden = ws.withContext({ settings: reference });
        const visible = ws.withContext({ settings: { ...reference, onlyAdminsSeeBillableRates: false } });
        for (const action of ["reports.summary", "reports.detailed", "reports.weekly"] as const) {
            for (const measure of ["EARNED", "COST", "PROFIT"] as const) {
                const entity = { subject: "self", measure } as const;
                expect(hidden.can(action, { entity }).status).toBe("restricted");
                const answer = visible.can(action, { entity });
                expect(answer).toMatchObject({ status: "supported", evidence: "observed" });
                expect(answer.match.relevantSettings.onlyAdminsSeeBillableRates).toContain("/relevant/");
            }
            const entity = { subject: "self", measure: "HIDE_AMOUNT" } as const;
            expect(hidden.can(action, { entity }).status).toBe("supported");
            expect(visible.can(action, { entity }).status).toBe("supported");
        }
        const report = { visibility: "private" } as const;
        expect(hidden.can("sharedReports.create", { entity: report }).status).toBe("restricted");
        expect(visible.can("sharedReports.create", { entity: report }).status).toBe("supported");
        expect(visible.can("sharedReports.update", { entity: { ...report, subject: "self" } }).status).toBe("supported");
        expect(visible.can("sharedReports.update", { entity: { ...report, subject: "other" } }).status).toBe("unknown");
    });

    it("ties cost and profit reports to the observed cost switch and keeps earnings available", () => {
        const settings = Object.values(capture("sweep-full-baseline").settings)[0]!;
        const owner = { ...context, plan: "ENTERPRISE", role: "owner" } as const;
        for (const action of ["reports.summary", "reports.detailed", "reports.weekly"] as const) {
            for (const measure of ["COST", "PROFIT", "EARNED", "HIDE_AMOUNT"] as const) {
                const entity = { subject: "self", measure } as const;
                expect(canPerform(action, { ...owner, settings, entity }).status).toBe("supported");
                const result = canPerform(action, { ...owner, settings: { ...settings, isCostRateActive: false }, entity });
                expect(result.match.relevantSettings).toHaveProperty("isCostRateActive");
                if (measure === "COST" || measure === "PROFIT") {
                    expect(result.status).toBe("restricted");
                    expect(result.recovery).toContain("earnings");
                } else {
                    expect(result.status).toBe("supported");
                }
            }
        }
    });

    it("keeps an empty add-on webhook filter separate from an installed add-on", () => {
        const settings = Object.values(capture("sweep-reference-start").settings)[0]!;
        for (const role of ["owner", "team_manager", "project_manager", "member"] as const) {
            const options = { role, settings, plan: "PRO" };
            const result = ws.can("webhooks.listForAddon", { ...options, entity: { addonFilter: "zero-id" } });
            expect(result.status).toBe(role === "owner" ? "supported" : "restricted");
            expect(result.source).toContain("/capabilities-sweep-reference-addon-");
            expect(ws.can("webhooks.listForAddon", options).status).toBe("unknown");
        }
    });

    it("does not mistake a partial live response for a recording that predates time-off controls", async () => {
        const settings = Object.values(capture("sweep-full-baseline").settings)[0]!;
        const off = { ...settings, timeOff: { ...settings.timeOff as object, active: false } };
        const partial = Object.fromEntries(Object.keys(baseline).map((k) => [k, off[k as keyof typeof off]]));
        const current = { role: "owner", plan: "PRO", tokenType: "apiKey", settings: partial } as const;
        expect(canPerform("timeOffPolicies.list", { ...current, settings: off }).status).toBe("restricted");
        const decision = canPerform("timeOffPolicies.list", current);
        expect(decision.status).toBe("unknown");
        expect(decision.match.blockedSettings).toContain("timeOff.active");
        const replay = canPerform("timeOffPolicies.list", { ...current, recordedSettings: "0.11" });
        expect(replay.status).toBe("supported");
        expect(replay.match.unrecordedSettings).toContain("timeOff.active");
        const local = createClockifyClient({ apiKey: "mock", fetch: async () => Response.json({
            id: "mock", workspaceSettings: partial, featureSubscriptionType: "PRO",
        }) });
        const historical = local.workspace("mock").withContext({ recordedSettings: "0.11", ...current });
        expect(historical.can("timeOffPolicies.list")).toEqual(replay);
        const live = historical.withContext({ settings });
        expect(live.can("timeOffPolicies.list", { settings: partial })).toEqual(decision);
        expect(live.withContext({ settings: partial }).capabilities()["timeOffPolicies.list"]).toEqual(decision);
        expect((await historical.withSettings("owner")).can("timeOffPolicies.list")).toEqual(decision);
    });

    it("explains a missing manager permission and identifies the switch requiring it", () => {
        const settings = Object.values(capture("sweep-full-baseline").settings)[0]!;
        const entity = { subject: "self", project: false, approved: false, locked: false } as const;
        const options = { ...context, role: "team_manager", settings, entity } as const;
        expect(canPerform("timeEntries.update", options).status).toBe("supported");
        const result = canPerform("timeEntries.update", { ...options,
            settings: { ...settings, onlyAdminsCanChangeBillableStatus: true } });
        expect(result.status).toBe("unknown");
        expect(result.reason).toContain("managerBillableEdit");
        expect(result.match.blockedSettings).toContain("onlyAdminsCanChangeBillableStatus");
    });

    it("names previously unseen switches without exposing their values", () => {
        const settings = Object.values(capture("sweep-full-baseline").settings)[0]!;
        const expanded = { ...settings, newApprovalPolicy: "privateValue", timeOff: {
            ...settings.timeOff as object, managerCanEdit: false,
        } };
        const local = client.workspace("mock").withContext({ plan: "PRO", role: "member", settings: expanded });
        const decision = local.can("projects.create");
        expect(decision.status).toBe("unknown");
        expect(decision.match.blockedSettings).toEqual(["newApprovalPolicy", "timeOff.managerCanEdit"]);
        expect(JSON.stringify(decision)).not.toContain("privateValue");
        const schedule = local.can("projects.create", { settings: { ...settings, automaticLock: { skipManagers: true } } });
        expect(schedule.match.blockedSettings).toContain("automaticLock.skipManagers");
        expect(local.capabilities()["projects.create"]).toEqual(decision);
        expect(local.can("invoices.list", { plan: "BASIC" })).toMatchObject({
            status: "restricted", evidence: "documented", requiredPlan: "STANDARD",
        });
    });

    it("uses the complete live settings response without borrowing unknown values from older cases", async () => {
        const settings = Object.values(capture("sweep-reference-start").settings)[0]!;
        const mock = createMockClockifyServer({ roleProfile: { matrix, role: "member" } });
        try {
            const raw: Record<string, unknown> = {
                ...settings, workingDays: [...settings.workingDays as string[]].reverse(),
                companyAddress: "private", customLabels: { projectLabel: "internal" },
            };
            Object.assign(mock.workspace!, { featureSubscriptionType: "PRO", workspaceSettings: raw });
            const local = createClockifyClient({ apiKey: "mock", baseUrl: await mock.listen() });
            const bound = await local.workspace(mock.workspaceId).withSettings("member");
            const answer = bound.can("projects.create");
            expect(answer.status).toBe("supported");
            expect(answer.match.recordedCase).toContain("/capabilities-sweep-full-baseline-");
            expect(answer.match.matchedSettings).toContain("multiFactorEnabled");
            expect(answer.match.unrecordedSettings).toBeUndefined();
            expect(answer.match.omittedMetadata).toEqual(["companyAddress", "customLabels"]);
            expect(JSON.stringify(answer)).not.toContain("private");
            expect(mock.requests).toHaveLength(1);
            const { multiFactorEnabled, ...incomplete } = raw;
            expect(multiFactorEnabled).toBe(false);
            for (const changed of [incomplete, { ...raw, multiFactorEnabled: true }]) {
                const decision = bound.can("projects.create", { settings: changed });
                expect(decision.status).toBe("unknown");
                expect(decision.match.blockedSettings).toEqual(["multiFactorEnabled"]);
            }
            const older = ws.can("projects.create");
            expect(older.status).toBe("supported");
            expect(older.match.unrecordedSettings).toContain("multiFactorEnabled");
            expect(older.match.matchedSettings).not.toContain("multiFactorEnabled");
            expect(older.match.ignoredSettings).not.toHaveProperty("multiFactorEnabled");
            const partial = ws.can("projects.create", { settings: { ...baseline, multiFactorEnabled } });
            expect(partial.status).toBe("unknown");
            expect(partial.match.blockedSettings).toContain("auditLogSettings.auditEnabled");
        } finally {
            await mock.close();
        }
    });

    it("predicts four-role outcomes against the second, independently executed run", () => {
        const run = capture("validation-holdout");
        const task = run.rows.find((r) => r.case === "setup" && r.operationId === "addTaskOnProject")?.response;
        expect(task).toMatchObject({ status: "ACTIVE" });
        const observed = new Map<string, Set<string>>();
        for (const row of run.rows.filter((item) => item.case === "probe")) {
            const op = findOperation(row.operationId)!;
            const params = { role: row.role, settings: run.settings[row.settings]!, entity: row.entity };
            if (["tasks.update", "tasks.updateCostRate", "tasks.updateBillableRate"].includes(op.name)) {
                expect(row.request.path).toContain(`/projects/${task!.projectId}/tasks/${task!.id}`);
                const incomplete = ws.can(op.name, params);
                if ((row.role === "member" || row.role === "team_manager") && op.name !== "tasks.update") {
                    expect(row.status).toBe(403);
                    expect(incomplete).toMatchObject({
                        status: "restricted", evidence: "inferred", reason: "role_permission_unavailable",
                        source: expect.stringContaining("taskRates"),
                    });
                    expect(incomplete.match.corroboratingCase).toBeDefined();
                } else {
                    expect(incomplete).toMatchObject({ status: "unknown", evidence: "none" });
                }
                params.entity = { ...params.entity, taskStatus: "ACTIVE" };
            }
            const prediction = ws.can(op.name, params);
            expect(prediction.status).toBe(row.status === 403 ? "restricted" : row.status >= 200 && row.status < 300 ? "supported" : "unknown");
            expect(prediction.evidence).toBe("observed");
            expect(prediction.source).toMatch(/capabilities-(measure|verify)-/);
            if (op.effect === "privileged") {
                const previous = observed.get(op.name) ?? new Set<string>();
                previous.add(row.role);
                observed.set(op.name, previous);
            }
        }
        expect([...observed.values()].filter((roles) => roles.size === 4).length).toBeGreaterThanOrEqual(10);
    });

    it("reads scoped settings once and returns all catalog names without testing permissions on the wire", async () => {
        const mock = createMockClockifyServer({ roleProfile: { matrix, role: "member" } });
        try {
            Object.assign(mock.workspace!, { featureSubscriptionType: "TRIAL", workspaceSettings: baseline });
            const local = createClockifyClient({ apiKey: "mock", baseUrl: await mock.listen() });
            const current = await local.workspace(mock.workspaceId).withContext({ region: "global" }).withSettings("member");
            expect(current.can("projects.create").status).toBe("unknown");
            const bound = current.withContext({ recordedSettings: "0.11" });
            const snapshot = bound.capabilities();
            expect(Object.keys(snapshot).sort()).toEqual([...operations().keys()].sort());
            expect(capabilityActions).toHaveLength(175);
            expect(snapshot["invoices.list"]).toMatchObject({ status: "restricted", evidence: "observed" });
            expect(snapshot["projects.create"].status).toBe("supported");
            expect(snapshot["tasks.update"].status).toBe("unknown");
            expect(snapshot["files.uploadImage"].status).toBe("unknown");
            const entity = { archived: false, visibility: "public", managed: false } as const;
            expect(bound.can("tasks.update", { entity }).status).toBe("unknown");
            expect(bound.can("tasks.update", { entity: { ...entity, taskStatus: "ACTIVE" } }).status).toBe("supported");
            expect(mock.requests).toHaveLength(1);
        } finally {
            await mock.close();
        }
    });

    it("distinguishes a lock, a missing project and an archived project", () => {
        const own = { mode: "manual", subject: "self", approved: false, locked: false, project: false } as const;
        const required = Object.values(capture("required").settings)[0]!;
        const locked = Object.values(capture("locked").settings)[0]!;
        expect(ws.can("timeEntries.create", { entity: own }).status).toBe("supported");
        const timer = ws.can("timeEntries.create", { entity: { ...own, mode: "timer" } });
        expect(timer.status).toBe("supported");
        expect(timer.source).toContain("capabilities-time-timers-");
        expect(timer.match.ignoredSettings.lockTimeZone).toContain("/irrelevant/lockTimeZone");
        expect(ws.can("timeEntries.create", { entity: { ...own, mode: "timer", approved: true } }).status).toBe("unknown");
        expect(ws.can("timeEntries.create", { settings: required, entity: own }).recovery).toMatch(/project/i);
        const past = { settings: locked, entity: { ...own, locked: true } };
        expect(ws.can("timeEntries.create", past).reason).toMatch(/locked/);
        expect(ws.can("timeEntries.create", { ...past, role: "owner" }).status).toBe("supported");
        const schedule = Object.values(capture("fields-automatic").settings)[0]!;
        expect(schedule.automaticLock).toBeTruthy();
        const incomplete = ws.can("timeEntries.create", {
            settings: { ...schedule, lockTimeEntries: null }, entity: own,
        });
        expect(incomplete.status).toBe("unknown");
        expect(incomplete.match.blockedSettings).toContain("lockTimeEntries");
        const archived = { ...own, project: true, visibility: "public", archived: true } as const;
        const settings = Object.values(capture("entities-public-entries").settings)[0]!;
        expect(ws.can("timeEntries.create", { settings, entity: archived }).reason).toMatch(/archived/);
        expect(ws.can("timeEntries.create", { settings, role: "owner", entity: archived }).status).toBe("supported");
        for (const role of ["owner", "member"] as const) {
            const projected = ws.can("timeEntries.create", { role, entity: archived });
            expect(projected.status).toBe(role === "owner" ? "supported" : "restricted");
            expect(projected.source).toContain("entities-public-entries");
            expect(projected.match.ignoredSettings.lockTimeZone).toContain("/irrelevant/lockTimeZone");
            expect(ws.can("timeEntries.create", { role, entity: { ...archived, visibility: "private" } }).status).toBe("unknown");
        }
        expect(ws.can("timeEntries.create", { entity: { ...own, approved: true } }).status).toBe("unknown");
    });

    it("keeps unmeasured entities and conflicting transport claims unknown", () => {
        const { forceTasks: _absent, ...partial } = baseline;
        for (const change of [
            { entity: { archived: false } }, { region: "eu" }, { tokenType: "addonToken" }, { settings: {} },
        ] satisfies CapabilityContext[]) {
            expect(ws.can("projects.create", change)).toMatchObject({ status: "unknown", evidence: "none" });
        }
        expect(ws.can("projects.create", { plan: "BASIC" })).toMatchObject({ status: "supported", evidence: "observed" });
        for (const [key, settings] of [
            ["forceTasks", partial], ["canManagerEditUsersTime", { ...baseline, canManagerEditUsersTime: true }],
        ] as const) {
            const answer = ws.can("projects.create", { settings });
            expect(answer.status).toBe("supported");
            expect(answer.match.ignoredSettings[key]).toContain("/irrelevant/" + key);
        }
        const cadence = ws.can("projects.create", { settings: {
            ...baseline, approvalSettings: { ...baseline.approvalSettings as object, approvalPeriod: "MONTHLY" },
        } });
        expect(cadence.status).toBe("unknown");
        expect(cadence.match.blockedSettings).toEqual(["approvalSettings.approvalPeriod"]);
        for (const adminOnlyPages of [["NEW_PAGE"], ["TEAM", "TEAM"], null, "PROJECT"]) {
            const invalid = ws.can("projects.create", { settings: { ...baseline, adminOnlyPages } });
            expect(invalid).toMatchObject({ status: "unknown", match: { blockedSettings: ["adminOnlyPages"] } });
        }
        expect(client.workspace("mock").can("projects.create").status).toBe("unknown");
        const keyless = createClockifyClient({ addonToken: "mock" }).workspace("mock");
        expect(keyless.can("projects.create", { settings: baseline, role: "owner", plan: "TRIAL" }).status).toBe("unknown");
        expect(keyless.withContext(context).can("projects.create").status).toBe("unknown");
        const regional = createClockifyClient({ apiKey: "mock", routing: { profile: "eu", acknowledgeUnconfirmedRegion: true } });
        expect(regional.workspace("mock").capabilities(context)["projects.create"].status).toBe("unknown");
        expect(canPerform("projects.create", { ...context, settings: { ...baseline,
            approvalSettings: { approvalRoles: ["TEAM_MANAGER", "ADMIN"], approvalPeriod: "WEEKLY", approvalEnabled: true },
        } }).status).toBe("supported");
    });

    it("distinguishes listing tasks from working with one task when the project page is hidden", () => {
        const reference = Object.values(capture("sweep-reference-start").settings)[0]!;
        const settings = { ...reference, adminOnlyPages: ["PROJECT"] };
        const project = { archived: false, managed: false, visibility: "public" } as const;
        const task = { ...project, taskStatus: "ACTIVE" } as const;
        const creation = ws.can("projects.create", { settings });
        expect(creation.status).toBe("supported");
        expect(creation.match.ignoredSettings["adminOnlyPages.PROJECT"]).toContain("/irrelevant/");
        expect(ws.can("tasks.list", { settings: reference, entity: project }).status).toBe("supported");
        const listed = ws.can("tasks.list", { settings, entity: project });
        expect(listed).toMatchObject({ status: "restricted", evidence: "observed" });
        expect(listed.match.relevantSettings["adminOnlyPages.PROJECT"]).toContain("/relevant/");
        expect(ws.can("tasks.create", { settings, entity: project }).status).toBe("supported");
        expect(ws.can("tasks.get", { settings, entity: task }).status).toBe("supported");
        expect(ws.can("tasks.update", { settings, entity: task }).status).toBe("supported");
    });

    it("checks the team page for member directories without blocking project work", () => {
        const reference = Object.values(capture("sweep-reference-start").settings)[0]!;
        const settings = { ...reference, adminOnlyPages: ["TEAM"] };
        for (const action of ["users.list", "users.filterWorkspaceUsers", "userGroups.list"] as const) {
            expect(ws.can(action, { settings: reference }).status).toBe("supported");
            const directory = ws.can(action, { settings });
            expect(directory).toMatchObject({ status: "restricted", evidence: "observed" });
            expect(directory.match.relevantSettings["adminOnlyPages.TEAM"]).toContain("/relevant/");
            expect(ws.can(action, { settings, role: "team_manager" }).status).toBe("supported");
        }
        const project = ws.can("projects.create", { settings });
        expect(project.status).toBe("supported");
        expect(project.match.ignoredSettings["adminOnlyPages.TEAM"]).toContain("/irrelevant/");
    });

    it("uses the recorded member case across regions and inherited tiers and explains the decisions", () => {
        const exact = canPerform("projects.create", context);
        expect(exact.status).toBe("supported");
        expect(exact.match.plan).toMatchObject({ supplied: "TRIAL", normalized: "PRO", recorded: "TRIAL" });
        expect(exact.match.plan.source).toContain("#/sources/trial");
        const { region: _routing, ...withoutRouting } = context;
        expect(canPerform("projects.create", withoutRouting)).toEqual(exact);
        for (const region of ["global", "eu", "euc1", "use2", "euw2", "apse2", "developer"] as const) {
            for (const plan of ["PRO", "ENTERPRISE"]) {
                const answer = canPerform("projects.create", { ...context, region, plan,
                    settings: { ...baseline, forceDescription: true } });
                expect(answer.status).toBe("supported");
                expect(answer.evidence).toBe("observed");
                expect(answer.match.plan).toMatchObject({ supplied: plan, normalized: plan, recorded: "TRIAL" });
                expect(answer.match.plan.recordedSource).toContain("#/sources/trial");
                if (plan === "ENTERPRISE") expect(answer.match.plan.inheritanceSource).toContain("#/sources/cumulative");
                expect(answer.match.recordedCase).toBe(answer.source);
                expect(answer.source).toBe(exact.source);
                expect(answer.match.ignoredSettings.forceDescription).toBe(
                    "spec/evidence/capability-settings.json#/actions/projects.create/irrelevant/forceDescription",
                );
                expect(answer.match.matchedSettings).not.toContain("forceDescription");
                expect(answer.match.blockedSettings).toEqual([]);
            }
        }
        for (const plan of ["FREE", "BASIC", "STANDARD"]) {
            const lower = canPerform("projects.create", { ...context, plan });
            expect(lower.status).toBe(canPerform("projects.create", { ...context, plan: "PRO" }).status);
            expect(lower.match.plan.inheritanceSource).toContain("#/roles");
        }
        // FeaturePlan names carry their tier as the leading word (spec/model/plans.json#/planNames).
        expect(canPerform("projects.create", { ...context, plan: "STANDARD_2021" }).status)
            .toBe(canPerform("projects.create", { ...context, plan: "STANDARD" }).status);
        expect(canPerform("projects.create", { ...context, plan: "STANDARD_2021" }).match.plan.normalized).toBe("STANDARD");
        expect(canPerform("projects.create", { ...context, plan: "unknown" }).status).toBe("unknown");
    });

    it("names the missing creation policy while ignoring controlled differences", () => {
        const { entityCreationPermissions: _creation, ...settings } = baseline;
        const missing = ws.can("projects.create", { settings: { ...settings, forceDescription: true } });
        expect(missing.status).toBe("unknown");
        expect(missing.match.recordedCase).toBeUndefined();
        expect(missing.match.blockedSettings).toContain("entityCreationPermissions.whoCanCreateProjectsAndClients");
        expect(missing.match.blockedSettings.every((key) => key.startsWith("entityCreationPermissions."))).toBe(true);
        expect(missing.match.ignoredSettings.forceDescription).toContain("/irrelevant/forceDescription");
        expect(missing.match.matchedSettings).not.toContain("entityCreationPermissions.whoCanCreateProjectsAndClients");
    });

    it("uses a regional Pro workspace with multiple changes and keeps the expense report separate", () => {
        const settings = { ...Object.values(capture("sweep-baseline").settings)[0]!,
            forceDescription: true, expensesEnabled: false };
        const regional = createClockifyClient({ apiKey: "offline", routing: {
            profile: "us", acknowledgeUnconfirmedRegion: true,
        } }).workspace("mock").withContext({ plan: "PRO", role: "member", settings, recordedSettings: "0.11" });
        const create = regional.can("projects.create", { region: "use2" });
        expect(create).toMatchObject({ status: "supported", evidence: "observed" });
        expect(create.match.ignoredSettings.expensesEnabled).toContain("/projects.create/irrelevant/expensesEnabled");
        expect(create.match.ignoredSettings.forceDescription).toContain("/projects.create/irrelevant/forceDescription");
        const owner = regional.withContext({ role: "owner" });
        const refusal = owner.can("expenses.list");
        expect(refusal).toMatchObject({ status: "restricted", evidence: "observed" });
        expect(refusal.match.matchedSettings).toContain("expensesEnabled");
        expect(refusal.match.ignoredSettings).not.toHaveProperty("expensesEnabled");
        expect(owner.can("expenses.list", { settings: { ...settings, expensesEnabled: true } }).status).toBe("supported");
        expect(owner.can("expenseReport.generateDetailedReportV1")).toMatchObject({ status: "supported", evidence: "observed" });
    });

    it("distinguishes a disabled invoicing module from a plan without invoices", () => {
        const settings = Object.values(capture("sweep-baseline").settings)[0]!;
        const owner = ws.withContext({ role: "owner", plan: "PRO", settings });
        const off = { ...settings, invoicingEnabled: false };
        const entity = { subject: "self", approved: false, locked: false, project: true, visibility: "public",
            archived: false, task: true, taskStatus: "ACTIVE", tag: true, invoiced: false } as const;
        expect(owner.can("timeEntries.markInvoiced", { entity }).status).toBe("supported");
        const stopped = owner.can("timeEntries.markInvoiced", { settings: off, entity });
        expect(stopped).toMatchObject({ status: "restricted", evidence: "observed" });
        expect(stopped.match.matchedSettings).toContain("invoicingEnabled");
        expect(owner.can("invoices.list", { settings: off })).toMatchObject({
            status: "restricted", evidence: "observed",
        });
        expect(owner.can("invoices.list", { settings: off, plan: "BASIC" })).toMatchObject({
            status: "restricted", evidence: "documented", requiredPlan: "STANDARD",
        });
    });

    it("ignores lock time zone only on operations with a controlled comparison", () => {
        const recorded = Object.values(capture("sweep-baseline").settings)[0]!;
        const { lockTimeZone, ...rest } = recorded;
        expect(lockTimeZone).toBe("America/Los_Angeles");
        expect(ws.can("clients.create", { settings: recorded }).status).toBe("supported");
        for (const settings of [rest, { ...rest, lockTimeZone: null }, { ...rest, lockTimeZone: "Pacific/Auckland" }]) {
            const project = ws.can("projects.create", { settings });
            expect(project.status).toBe("supported");
            expect(project.match.ignoredSettings.lockTimeZone).toContain("/irrelevant/lockTimeZone");
            const answer = ws.can("clients.create", { settings });
            expect(answer.status).toBe("unknown");
            expect(answer.match.blockedSettings).toEqual(["lockTimeZone"]);
            expect(answer.match.ignoredSettings).not.toHaveProperty("lockTimeZone");
        }
    });

    it("does not infer task creation from a contradictory nested permission", () => {
        const settings = Object.values(capture("sweep-baseline").settings)[0]!;
        expect(settings.onlyAdminsCreateTask).toBe(false);
        const policy = settings.entityCreationPermissions as Record<string, string>;
        const entity = { visibility: "public", managed: false, archived: false } as const;
        expect(ws.can("tasks.create", { settings, entity }).status).toBe("supported");
        const answer = ws.can("tasks.create", { entity, settings: { ...settings,
            entityCreationPermissions: { ...policy, whoCanCreateTasks: "ADMINS" } } });
        expect(answer.status).toBe("unknown");
        expect(answer.match.blockedSettings).toContain("entityCreationPermissions.whoCanCreateTasks");
    });

    it("distinguishes reading a personal expense from another person's under own-only visibility", () => {
        const member = { ...context, plan: "PRO" };
        const expense = { billable: false, locked: false, project: false };
        const other = { ...expense, subject: "other" } as const;
        const visible = Object.values(capture("sweep-members-public").settings)[0]!;
        const privateOnly = Object.values(capture("sweep-members-own").settings)[0]!;
        expect(canPerform("expenses.get", { ...member, settings: visible, entity: other }).status).toBe("supported");
        const refusal = canPerform("expenses.get", { ...member, settings: privateOnly, entity: other });
        expect(refusal).toMatchObject({ status: "restricted", evidence: "observed" });
        expect(refusal.match.matchedSettings).toContain("onlyAdminsSeePublicProjectsEntries");
        expect(canPerform("expenses.get", { ...member, settings: privateOnly,
            entity: { ...expense, subject: "self" } }).status).toBe("supported");
    });

    it("binds region aliases to the same transport without accepting a conflicting route", () => {
        for (const routing of [
            { profile: "eu", acknowledgeUnconfirmedRegion: true },
            { profile: "subdomain", subdomain: "example", region: "eu", acknowledgeUnconfirmedRegion: true },
        ] as const) {
            const local = createClockifyClient({ apiKey: "mock", routing }).workspace("mock");
            expect(local.can("projects.create", { ...context, region: "euc1" }).status).toBe("supported");
            expect(local.can("projects.create", { ...context, region: "eu" }).status).toBe("supported");
            expect(local.can("projects.create", { ...context, region: "use2" }).status).toBe("unknown");
            const clash = local.can("auditLogReport.search", { ...context, plan: "PRO" });
            expect(clash).toMatchObject({ status: "unknown", evidence: "none" });
            expect(clash.reason).toMatch(/region/);
        }
    });

    it("does not project a Kiosk-off control onto contradictory entry facts", () => {
        const settings = Object.values(capture("sweep-reference-start").settings)[0]!;
        const entity = { subject: "self", approved: false, locked: false, project: true, task: true, taskStatus: "ACTIVE",
            tag: true, description: false, visibility: "public", archived: false, kiosk: false, mode: "manual" } as const;
        expect(ws.can("timeEntries.create", { settings, entity }).status).toBe("supported");
        const result = ws.can("timeEntries.create", { settings: { ...settings, kioskEnabled: true }, entity });
        expect(result.status).toBe("unknown");
        expect(result.match.blockedSettings).toEqual(["kioskEnabled"]);
    });

    it("checks the required description separately for a completed entry and a timer", () => {
        const base = Object.values(capture("sweep-baseline").settings)[0]!;
        const settings = { ...base, forceDescription: true };
        const entry = { subject: "self", approved: false, locked: false, project: true, task: true, taskStatus: "ACTIVE",
            tag: true, description: false, visibility: "public", archived: false, kiosk: false } as const;
        const manual = { ...entry, mode: "manual" } as const;
        expect(ws.can("timeEntries.create", { settings: base, entity: manual }).status).toBe("supported");
        expect(ws.can("timeEntries.create", { settings, entity: { ...entry, mode: "timer" } }).status).toBe("supported");
        const refusal = ws.can("timeEntries.create", { settings, entity: manual });
        expect(refusal.status).toBe("restricted");
        expect(refusal.reason).toMatch(/description/);
        expect(refusal.match.matchedSettings).toContain("forceDescription");
        expect(refusal.match.relevantSettings.forceDescription)
            .toContain("#/actions/timeEntries.create/relevant/forceDescription");
        expect(refusal.match.ignoredSettings).not.toHaveProperty("forceDescription");
        const { forceDescription: _absent, ...partial } = settings;
        const unknown = ws.can("timeEntries.create", { settings: partial, entity: manual });
        expect(unknown.status).toBe("unknown");
        expect(unknown.match.blockedSettings).toEqual(["forceDescription"]);
        expect(unknown.match.relevantSettings.forceDescription).toBe(refusal.match.relevantSettings.forceDescription);
    });

    it("checks the original entry when a workspace starts requiring a field before duplication", () => {
        const settings = Object.values(capture("sweep-baseline").settings)[0]!;
        const entity = { subject: "self", approved: false, locked: false, project: false,
            task: false, tag: false, description: true } as const;
        expect(ws.can("timeEntries.duplicate", { settings, entity }).status).toBe("supported");
        for (const flag of ["forceTags", "forceProjects"] as const) {
            const required = { ...settings, [flag]: true };
            const copy = ws.can("timeEntries.duplicate", { settings: required, entity });
            expect(copy.status).toBe("restricted");
            expect(copy.recovery).toMatch(/original entry/);
            expect(copy.match.matchedSettings).toContain(flag);
            expect(copy.source).toContain("sweep-targets-");
        }
        const { tag: _unknown, ...partial } = entity;
        expect(ws.can("timeEntries.duplicate", { settings: { ...settings, forceTags: true },
            entity: partial }).status).toBe("unknown");
        const empty = { ...entity, project: true, description: false, visibility: "public", archived: false } as const;
        expect(ws.can("timeEntries.duplicate", { settings, entity: empty }).status).toBe("supported");
        expect(ws.can("timeEntries.duplicate", { settings: { ...settings, forceDescription: true },
            entity: empty }).status).toBe("restricted");
    });

    it("keeps bulk updates distinct from starting and stopping a timer without a required tag", () => {
        const settings = Object.values(capture("sweep-force-tags").settings)[0]!;
        const entry = { subject: "self", approved: false, locked: false, project: true, task: true, taskStatus: "ACTIVE",
            tag: false, description: true, visibility: "public", archived: false, kiosk: false } as const;
        const bulk = ws.can("timeEntries.startTimer", { settings, entity: entry });
        expect(bulk.status).toBe("restricted");
        expect(bulk.recovery).toContain("timeEntries.update");
        expect(ws.can("timeEntries.update", { settings, entity: { ...entry, tag: true } }).status).toBe("supported");
        expect(ws.can("timeEntries.create", { settings, entity: { ...entry, mode: "timer" } }).status).toBe("supported");
        const stop = ws.can("timeEntries.updateForUser", { settings, entity: { ...entry, running: true } });
        expect(stop.status).toBe("restricted");
        expect(stop.reason).toMatch(/tag/);
    });

    it("keeps historical observations bound to their named profile and exact case", () => {
        const previous = { role: "member", plan: "TRIAL", historical: { profile: "a", case: "entry.update_in_approved_week" } } as const;
        const local = client.workspace("mock");
        expect(local.can("timeEntries.update", previous)).toMatchObject({ status: "restricted", reason: expect.stringMatching(/approved/) });
        expect(local.can("timeEntries.update", { ...previous, role: "team_manager" }).status).toBe("unknown");
        expect(local.can("timeEntries.create", previous).status).toBe("unknown");
        expect(ws.can("timeEntries.update", previous).status).toBe("unknown");
        expect(local.can("timeEntries.create", { ...previous, historical: { profile: "a", case: "entry.create_in_approved_week" } }).status).toBe("supported");
    });

    it("requires separate evidence for tasks embedded in a project creation", async () => {
        const member = capture("sweep-member-tasks-off").rows.find((r) => r.case === "probe" &&
            r.role === "member" && r.operationId === "getWorkspaceInfo")!.response!;
        const local = createClockifyClient({ apiKey: "mock", fetch: noMatchingRecords(async () => Response.json(member)) });
        const bound = await local.workspace(member.id!).withSettings("member");
        const create = { action: "projects.create", body: { name: "One", isPublic: true } } as const;
        const nested = { key: "nested", action: create.action, body: {
            name: "Two", isPublic: true, tasks: [{ name: "Embedded" }],
        } };
        const results = await bound.plan([{ key: "plain", ...create }, nested]);
        expect(results.items[0]?.capability.status).toBe("supported");
        expect(results.items[1]?.capability).toMatchObject({ status: "unknown", reason: expect.stringMatching(/nested tasks/) });
        const free = bound.withContext({ plan: "FREE" });
        const denied = await free.plan([{ ...nested, body: { ...nested.body, isPublic: false } }]);
        expect(denied.items[0]?.capability).toMatchObject({ status: "restricted", reason: "plan_feature_unavailable" });
    });

    it("keeps a role comparison local through planning, applying and intents", async () => {
        const reads = capture("sweep-member-projects-off").rows.filter((r) =>
            r.case === "probe" && r.operationId === "getWorkspaceInfo");
        const manager = reads.find((r) => r.role === "team_manager")!.response!;
        const member = reads.find((r) => r.role === "member")!.response!;
        let calls = 0;
        const client = createClockifyClient({ apiKey: "mock", fetch: noMatchingRecords(async () => {
            calls++;
            return Response.json(manager);
        }) });
        const bound = await client.workspace(manager.id!).withSettings("team_manager");
        const changes = [{ key: "new", action: "projects.create", body: { name: "New", isPublic: true } }] as const;
        const plan = await bound.plan(changes);
        expect(plan.items[0]?.capability.status).toBe("supported");
        const other = bound.withContext({ role: "member" }).withContext({ timeZone: "UTC" });
        expect(other.can("projects.create").status).toBe("unknown");
        const explicit = other.withContext({ settings: member.workspaceSettings! });
        expect(explicit.can("projects.create").status).toBe("restricted");
        const ambiguous = bound.withContext({ role: "team_manager", roles: ["owner"] });
        for (const view of [other, explicit, ambiguous]) {
            await expect(view.plan(changes)).rejects.toMatchObject({ code: "scope" });
            await expect(view.apply(plan, { budget: 1 })).rejects.toMatchObject({ code: "scope" });
            await expect(view.projects.ensure("New")).rejects.toMatchObject({ action: "projects.create" });
            await expect(view.withSettings("member")).rejects.toMatchObject({ code: "scope" });
            await expect(view.ensureProject("New")).rejects.toMatchObject({ action: "projects.create" });
            await expect(view.ensureTag("New")).rejects.toMatchObject({ action: "tags.create" });
            await expect(view.ensureClient("New")).rejects.toMatchObject({ action: "clients.create" });
            await expect(view.work.start({ userId: "me" })).rejects.toMatchObject({ action: "timeEntries.create" });
            await expect(view.work.stop({ userId: "me" })).rejects.toMatchObject({ action: "timeEntries.updateForUser" });
        }
        expect(calls).toBe(1);
    });

    it("keeps a manager's team assignment attached to the right entry owner during planning", async () => {
        const settings = Object.values(capture("sweep-manager-edit").settings)[0]!;
        const workspaceId = "a".repeat(24), actor = "b".repeat(24), userId = "c".repeat(24);
        const timeEntryId = "d".repeat(24), otherId = "e".repeat(24);
        const client = createClockifyClient({ apiKey: "mock", fetch: async () => Response.json({
            id: timeEntryId, workspaceId, userId, projectId: null, approvalRequestId: null, isLocked: false,
            timeInterval: { start: "2026-12-12T14:00:00Z", end: "2026-12-12T14:20:00Z" },
            description: "Review", billable: false, type: "REGULAR",
        }) });
        const manager = client.workspace(workspaceId).withContext({ role: "team_manager", plan: "PRO", settings,
            userId: actor, entity: { userId: otherId, managedUser: true } });
        const change = { key: "delete", action: "timeEntries.delete", path: { timeEntryId } } as const;
        async function predict(entity: CapabilityContext["entity"]) {
            const plan = await manager.plan([{ ...change, ...(entity && { entity }) }]);
            return plan.items[0]!.capability.status;
        }
        expect(await predict(undefined)).toBe("unknown");
        expect(await predict({ userId })).toBe("unknown");
        expect(await predict({ managedUser: true, userId: otherId })).toBe("unknown");
        expect(await predict({ userId, managedUser: false })).toBe("restricted");
        expect(await predict({ managedUser: true })).toBe("supported");
    });

    it("requires fresh team assignments when only the manager ID changes", async () => {
        const settings = Object.values(capture("sweep-manager-edit").settings)[0]!;
        const id = "a".repeat(24);
        const client = createClockifyClient({ apiKey: "mock", fetch: async () => Response.json({
            id, workspaceSettings: settings, featureSubscriptionType: "TRIAL",
        }) });
        const target = { userId: "b".repeat(24), project: false, locked: false, approved: false };
        const first = (await client.workspace(id).withSettings("team_manager")).withContext({
            userId: "c".repeat(24), entity: { ...target, managedUser: true },
        });
        const action = "timeEntries.update";
        const second = { userId: "d".repeat(24), settings };
        expect(first.can(action).status).toBe("supported");
        expect(first.can(action, second).status).toBe("unknown");
        expect(first.capabilities(second)[action].status).toBe("unknown");
        const compared = first.withContext(second).withContext({ timeZone: "UTC" });
        expect(compared.can(action).status).toBe("unknown");
        expect(compared.can(action, { entity: { ...target, managedUser: false } }).status).toBe("restricted");
        await expect(compared.plan([])).rejects.toMatchObject({ code: "scope" });
        await expect(compared.withSettings("team_manager")).rejects.toMatchObject({ code: "scope" });
        await expect(compared.work.start({ userId: second.userId })).rejects.toMatchObject({ action: "timeEntries.create" });
        expect(first.can(action).status).toBe("supported");
    });

    it("recomputes ownership of the same entry when comparing another caller", async () => {
        const id = "1".repeat(24);
        const userId = "2".repeat(24);
        const settings = Object.values(capture("sweep-full-baseline").settings)[0]!;
        const local = createClockifyClient({ apiKey: "mock", fetch: async () => Response.json({
            id, featureSubscriptionType: "TRIAL", workspaceSettings: settings,
        }) });
        const owner = (await local.workspace(id).withSettings("owner")).withContext({
            userId, entity: { subject: "self", userId, approved: false, locked: false, project: false },
        });
        const other = { role: "member", settings } as const;
        const actor = { ...other, userId: "3".repeat(24) };
        expect(owner.can("timeEntries.update", other).status).toBe("unknown");
        expect(owner.capabilities(other)["timeEntries.update"].status).toBe("unknown");
        expect(owner.withContext(other).can("timeEntries.update").status).toBe("unknown");
        expect(owner.can("timeEntries.update", actor).status).toBe("restricted");
        expect(owner.withContext(actor).can("timeEntries.update").status).toBe("restricted");

        const saved = local.workspace(id).withContext({ role: "owner", userId, settings, plan: "PRO" });
        const self = saved.withContext({ entity: { userId, subject: "self", approved: false, locked: false, project: false } });
        expect(self.can("timeEntries.update", other).status).toBe("unknown");
        expect(self.withContext(other).capabilities()["timeEntries.update"].status).toBe("unknown");
        expect(self.can("timeEntries.update", actor).status).toBe("restricted");
        const member = await saved.withSettings("member");
        const entity = { userId, approved: false, locked: false, project: false };
        expect(member.can("timeEntries.update", { entity }).status).toBe("unknown");
        expect(member.can("timeEntries.update", { entity, userId: actor.userId }).status).toBe("restricted");
    });

    it("refreshes an old named case before applying today's plan restrictions", async () => {
        const id = "a".repeat(24);
        const local = createClockifyClient({ apiKey: "mock", fetch: async () => Response.json({
            id, featureSubscriptionType: "FREE", workspaceSettings: baseline,
        }) });
        const old = local.workspace(id).withContext({
            role: "member", plan: "TRIAL", historical: { profile: "a", case: "entry.update_in_approved_week" },
        });
        const now = await old.withSettings("member");
        expect(now.can("invoices.list")).toMatchObject({ status: "restricted", reason: "plan_feature_unavailable" });
        const plan = await now.plan([{ key: "one", action: "projects.create", body: { name: "New", isPublic: false } }]);
        expect(plan.items[0]?.capability).toMatchObject({ status: "restricted", reason: "plan_feature_unavailable" });
    });

    it("refuses an incomplete or mismatched workspace when loading settings", async () => {
        const bad = createClockifyClient({ apiKey: "mock", fetch: async () => Response.json({ id: "different" }) });
        await expect(bad.workspace("mock").withSettings("member")).rejects.toThrow(/confirmed/);
    });
});
