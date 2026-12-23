import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { checkRole } from "../index.js";

// The developer workspace's recorded role settings (spec/evidence/role-rows/settings-baseline.json).
const dev = {
    onlyAdminsCreateProject: true, onlyAdminsCreateTag: false, onlyAdminsCreateTask: false,
    onlyAdminsSeeBillableRates: true, timeTrackingMode: "DEFAULT", lockTimeEntries: null,
};

describe("checkRole", () => {
    it("blocks a project manager's new project where only admins create projects, and no creation that depends on a grant", () => {
        const policy = (whoCanCreateProjectsAndClients: string) => ({ ...dev, entityCreationPermissions: { whoCanCreateProjectsAndClients } });
        const result = checkRole("createNewProject", "project_manager", policy("ADMINS"));
        expect(result.ok).toBe(false);
        expect(result.denial).toMatchObject({ status: 403, code: 501 });
        expect(result.source).toMatch(/^spec\/evidence\/role-rows\/settings-baseline\.json#\/rows\/\d+$/);
        // Clockify took and refused these under the same settings.
        for (const [role, who] of [["project_manager", "ADMINS_AND_PROJECT_MANAGERS"], ["team_manager", "ADMINS_AND_PROJECT_MANAGERS"], ["team_manager", "ADMINS"]] as const) {
            expect(checkRole("createNewProject", role, policy(who)), role + "/" + who).toMatchObject({ ok: true, decision: "varies", denial: { status: 403, code: 501 } });
        }
        expect(checkRole("createNewProject", "member", policy("ADMINS_AND_PROJECT_MANAGERS")).ok).toBe(false);
    });

    it("keeps a creation switch when another setting differs from the recorded workspace", () => {
        // Four recordings with every creation switch on, two for each policy. Clockify refused each creation of the member.
        const actions: Record<string, string> = { clients: "clients.create", tags: "tags.create", projects: "projects.create", tasks: "tasks.create" };
        for (const name of ["062936918", "063057786", "063218389", "063328538"]) {
            const { settings, rows } = JSON.parse(readFileSync(new URL(
                `../../spec/evidence/cassettes/elevation/capabilities-creation-20261213${name}.json`, import.meta.url), "utf8")) as {
                settings: Record<string, Record<string, unknown>>;
                rows: { settings: string; role: string; method: string; path: string; status: number }[];
            };
            const creations = rows.filter(({ method, path }) => method === "POST" && actions[path.split("/").pop()!]);
            expect(creations.filter(({ role, status }) => role === "member" && status === 403)).toHaveLength(4);
            for (const { role, path, status, settings: profile } of creations) {
                const action = actions[path.split("/").pop()!]!, answer = checkRole(action, role, settings[profile]);
                if (role === "member") expect(answer, action).toMatchObject({ ok: false, decision: "deny", denial: { status: 403, code: 501 } });
                else if (status === 201) expect(answer.ok, action + "/" + role).toBe(true);
            }
        }
        for (const other of [{ onlyAdminsCreateTag: true }, { onlyAdminsSeeBillableRates: false }]) {
            for (const action of ["clients.create", "projects.create"]) expect(checkRole(action, "member", { ...dev, ...other }).ok, action).toBe(false);
        }
        expect(checkRole("tags.create", "member", { ...dev, onlyAdminsCreateTag: true }).ok).toBe(false);
        // Where everybody creates, the member does.
        expect(checkRole("projects.create", "member", { ...dev, onlyAdminsCreateProject: false }).decision).toBe("allow");
        // Without settings, nothing says who creates.
        expect(checkRole("projects.create", "member")).toMatchObject({ ok: true, decision: "unknown" });
    });

    it("keeps the refusal of a setting when another setting differs from the recorded workspace", () => {
        for (const [action, setting] of [["timeOffPolicies.list", { timeOff: { active: false } }], ["invoices.list", { invoicingEnabled: false }],
            ["approvals.list", { timeApprovalEnabled: false }]] as const) {
            expect(checkRole(action, "owner", { ...dev, ...setting, onlyAdminsCreateTag: true }), action).toMatchObject({ ok: false, denial: { status: 403 } });
        }
        expect(checkRole("timeEntries.listInProgress", "member", { ...dev, onlyAdminsSeeAllTimeEntries: true, onlyAdminsCreateTag: true }).ok).toBe(false);
        // Recordings of other settings accepted these requests. They do not name the setting that refuses here.
        for (const other of [{ onlyAdminsCreateTag: true }, { onlyAdminsSeeBillableRates: false }, { lockTimeEntries: "2026-01-01T00:00:00Z" }]) {
            for (const role of ["owner", "admin", "member"]) expect(checkRole("timeEntries.create", role, { ...dev, timeTrackingMode: "STOPWATCH_ONLY", ...other }), role)
                .toMatchObject({ ok: false, denial: { status: 403, code: 4030 } });
            expect(checkRole("expenses.list", "member", { ...dev, expensesEnabled: false, ...other }).ok).toBe(false);
            expect(checkRole("approvals.list", "owner", { ...dev, timeApprovalEnabled: false, ...other }).ok).toBe(false);
        }
        // A second role keeps what it may do: a project manager publishes.
        const planners = { ...dev, onlyAdminsCreateTag: true, schedulingSettings: { whoCanCreateAssignments: "ADMINS_AND_PROJECT_MANAGERS" } };
        expect(["team_manager", "team_manager+project_manager"].map((role) => checkRole("scheduling.publish", role, planners).ok)).toEqual([false, true]);
    });

    it("passes admin and owner under a lock date, and gives a member the refusal of a locked entry (code 1003) without refusing every entry", () => {
        const locked = { ...dev, lockTimeEntries: "2026-12-20T00:00:00Z" };
        expect(checkRole("createTimeEntry", "owner", locked).ok).toBe(true);
        expect(checkRole("createTimeEntry", "admin", locked).ok).toBe(true);
        expect(checkRole("createTimeEntry", "member", locked)).toMatchObject({ ok: true, decision: "varies", denial: { code: 1003 } });
    });

    it("refuses the owner too under force timer", () => {
        expect(checkRole("createTimeEntry", "owner", { ...dev, timeTrackingMode: "STOPWATCH_ONLY" }).denial)
            .toMatchObject({ status: 403, code: 4030 });
    });

    it("refuses what Clockify refused under the recorded settings, nested ones included", () => {
        const recording = JSON.parse(readFileSync(
            new URL("../../spec/evidence/recordings/settings-variation.json", import.meta.url), "utf8")) as {
            snapshots: Record<string, Record<string, unknown>>;
            rows: { snapshot: string; role: string; method: string; path: string; status: number }[];
        };
        const off = recording.rows.filter(({ method, status }) => method === "GET" && status === 403);
        expect(off).toHaveLength(25);
        const actions: Record<string, string> = {
            "approval-requests": "approvals.list", expenses: "expenses.list", invoices: "invoices.list",
            "time-off/policies": "timeOffPolicies.list", "scheduling/assignments/all": "scheduling.list",
        };
        for (const { snapshot, role, path } of off) {
            const action = actions[path.replace("/workspaces/{workspaceId}/", "")]!;
            expect(checkRole(action, role, recording.snapshots[snapshot]), action + "/" + role)
                .toMatchObject({ ok: false, denial: { status: 403 } });
        }
    });

    it("refuses a task rate only while the workspace has task rates off", () => {
        for (const role of ["owner", "admin", "project_manager"]) {
            expect(checkRole("tasks.updateCostRate", role, { ...dev, taskRateEnabled: false }), role).toMatchObject({ ok: false, denial: { status: 403 } });
            expect(checkRole("tasks.updateCostRate", role, { ...dev, taskRateEnabled: true }).ok, role).toBe(true);
        }
    });

    it("answers a team manager and a member who plan by the setting that says who may create assignments", () => {
        const verbs = ["createRecurring", "updateRecurring", "deleteRecurring", "changeRecurringPeriod", "copy", "publish"], other = { ...dev, onlyAdminsCreateTag: true };
        const planners = (role: string, verb: string, whoCanCreateAssignments?: string, settings: Record<string, unknown> = dev) =>
            checkRole(`scheduling.${verb}`, role, { ...settings, schedulingSettings: { enabled: true, ...(whoCanCreateAssignments && { whoCanCreateAssignments }) } });
        for (const role of ["team_manager", "member"]) for (const verb of verbs) {
            const name = `${role} ${verb}`;
            for (const value of ["ADMINS", "ADMINS_AND_PROJECT_MANAGERS"]) for (const settings of [dev, other]) {
                expect(planners(role, verb, value, settings), name).toMatchObject({ ok: false, decision: "deny", denial: { status: 403 } });
            }
            // No recording shows a refusal without this setting. EVERYONE is the value that the official specification names and Clockify does not have.
            for (const sent of [planners(role, verb, "EVERYONE"), planners(role, verb), checkRole(`scheduling.${verb}`, role)]) expect(sent, name).toMatchObject({ ok: true, decision: "unknown" });
        }
        // recordings/live-settings-everyone-plans.json: with ANYONE both plan their own work and copy nothing. A team manager's rows have nobody of the own team.
        for (const settings of [dev, other]) {
            expect(verbs.map((verb) => planners("member", verb, "ANYONE", settings).decision)).toEqual(["varies", "varies", "varies", "varies", "deny", "deny"]);
            expect(verbs.map((verb) => planners("team_manager", verb, "ANYONE", settings).decision)).toEqual(["varies", "varies", "varies", "varies", "varies", "allow"]);
        }
        expect(planners("member", "createRecurring", "ANYONE")).toMatchObject({ ownOnly: true, denial: { status: 403, source: "spec/evidence/recordings/live-settings-everyone-plans.json#/rows/41" } });
        expect(planners("team_manager", "createRecurring", "ANYONE")).not.toHaveProperty("ownOnly");
        expect(["ADMINS", "ADMINS_AND_PROJECT_MANAGERS", "ANYONE"].map((value) => planners("member", "list", value).decision)).toEqual(["deny", "deny", "allow"]);
        // A project manager's answer depends on the project. It is the same for every value, and names the recorded refusal.
        for (const name of ["scheduling.publish", "scheduling.createRecurring"]) {
            const manager = (value?: string) => checkRole(name, "project_manager", { ...dev, schedulingSettings: { ...(value && { whoCanCreateAssignments: value }) } });
            expect(manager("ADMINS"), name).toMatchObject({ ok: true, decision: "varies", denial: { status: 403 } });
            for (const value of ["ADMINS_AND_PROJECT_MANAGERS", "ANYONE", undefined]) expect(manager(value), name).toEqual(manager("ADMINS"));
        }
        // Two roles together may do what one of them may. The setting does not make a refusal more specific than the accepted request of the other role.
        for (const roles of ["owner+member", "project_manager+team_manager", "project_manager+member"]) for (const value of ["ADMINS_AND_PROJECT_MANAGERS", "ANYONE"]) {
            for (const verb of verbs) for (const settings of [dev, other]) {
                const both = planners(roles, verb, value, settings), name = [roles, verb, value].join(" ");
                expect(both.ok, name).toBe(true);
                expect(both, name).not.toHaveProperty("ownOnly");
            }
        }
        expect(checkRole("scheduling.publish", "owner+team_manager", { ...dev, schedulingSettings: { whoCanCreateAssignments: "ADMINS" } }).ok).toBe(true);
    });

    it("says that a team manager may not leave a group, and lets each other change of its members through", () => {
        // Nobody recorded a person of the manager's own team, so a refusal of somebody else does not settle the role. The own removal is live-own-group.json row 14.
        for (const settings of [dev, { ...dev, onlyAdminsCreateTag: true }, { onlyAdminsCreateProject: false }, undefined]) {
            expect(checkRole("userGroups.removeMember", "team_manager", settings).denial?.source).toBe("spec/evidence/recordings/live-own-group.json#/rows/14");
        }
        for (const name of ["userGroups.removeMember", "userGroups.addMembers"]) {
            for (const settings of [dev, { ...dev, onlyAdminsCreateTag: true }, undefined]) {
                const answer = checkRole(name, "team_manager", settings);
                expect(answer, name).toMatchObject({ ok: true, decision: "varies", denial: { status: 403 } });
                expect(answer.ownRefused, name).toBe(name === "userGroups.removeMember" ? true : undefined);
            }
            expect(checkRole(name, "member", dev), name).toMatchObject({ ok: false, decision: "deny" });
            expect(checkRole(name, "project_manager+team_manager", dev), name).toMatchObject({ ok: true });
        }
    });

    it("lets a request through when no recording shows why it was refused, and gives the refusal", () => {
        // recordings/effects-w-e3.json rows 54 to 56: nobody got the removal of a member accepted.
        for (const role of ["project_manager", "team_manager", "member"]) {
            expect(checkRole("removeMember", role, dev), role).toMatchObject({ ok: true, decision: "varies", denial: { status: 403 } });
        }
    });

    it("does not take a project that the caller cannot see for a refusal of the role", () => {
        expect(checkRole("users.giveRole", "owner", dev).decision).toBe("allow");
    });

    it("does not deny a report to a role that is refused only its amounts", () => {
        // spec/evidence/recordings/report-surface-detailed.json: 403 with amounts and 200 with HIDE_AMOUNT, for the same role and settings.
        // With forceDescription, only the refused requests are recorded for the detailed and the summary report.
        for (const operation of ["generateDetailedReport", "generateSummaryReport", "generateWeeklyReport"] as const) {
            for (const settings of [dev, { ...dev, forceDescription: true }]) {
                for (const role of ["team_manager", "project_manager", "member"] as const) {
                    expect(checkRole(operation, role, settings)).toMatchObject({ ok: true, decision: "varies" });
                }
            }
            expect(checkRole(operation, "owner", dev).decision).toBe("allow");
        }
    });

    it("warns and does not block when no measured row decides", () => {
        const result = checkRole("createTimeEntry", "project_manager", { ...dev, timeTrackingMode: "STOPWATCH_ONLY", lockTimeEntries: "x" });
        expect(result.decision).not.toBe("deny");
        // Creating a workspace is outside any workspace's role table: no measured row decides it.
        const unknown = checkRole("createWorkspace", "admin");
        expect(unknown).toMatchObject({ ok: true, decision: "unknown" });
        expect(unknown.warning).toMatch(/No measured answer/);
    });
});
