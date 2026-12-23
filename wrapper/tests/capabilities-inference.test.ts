import { readFileSync } from "node:fs";

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { capabilityActions, canPerform, type Action, type Capability, type CapabilityContext, type CapabilityEntity, type DerivedRule, type WorkspaceRole } from "../capabilities.js";
import type { createClockifyClient } from "../create-client.js";
import {
    CAPABILITY_PROFILES, CAPABILITY_ROLES, CAPABILITY_ROWS, CAPABILITY_SOURCES, DERIVED_EXCLUSIONS, DERIVED_FIELD_ANCHORS,
    DERIVED_MODULE_RULES, DERIVED_MONOTONICITY, DERIVED_ROLE_ANCHORS, HISTORICAL_ROWS, MEDIATED_SETTINGS, OBSERVED, OBSERVED_STATUSES,
    SCOPED_IRRELEVANT_SETTINGS,
} from "../internal/capability-data.js";
import { derivedCapability, emptyMatch, ownerForAdmin, planDetails, unionCapability } from "../internal/capability-result.js";
import { operations } from "../operations.js";
import { measuredRole } from "../workspace-access.js";

type Settings = Record<string, unknown>;
interface Row { role: string; status: number; operationId: string; settings: string }
const root = new URL("../../", import.meta.url);
const read = (file: string) => JSON.parse(readFileSync(new URL(file, root), "utf8")) as { settings: Record<string, Settings>; rows: Row[] };
function settingsOf(label: string): Settings {
    const file = CAPABILITY_SOURCES.find((name) => name.includes("/capabilities-sweep-" + label + "-"))!;
    return Object.values(read(file).settings)[0]!;
}
const baseline = settingsOf("full-baseline");
const everyone: readonly WorkspaceRole[] = CAPABILITY_ROLES;
const others = ["admin", "owner", "team_manager", "project_manager", "member"] as const;
const ask = (action: Action, context: CapabilityContext) =>
    canPerform(action, { plan: "PRO", tokenType: "apiKey", settings: baseline, ...context });

describe("an own expense without a project", () => {
    const own = { subject: "self", project: false, billable: false } as const;
    const projectNamed = { status: "restricted", reason: expect.stringContaining("expense without a project"), recovery: "Supply a project that this user can see." };

    // live-expense-writes.json rows 102 and 122: 403 "User assigned to expense does not have permissions to view the expense's project".
    it.each([["member"], ["team_manager"], ["project_manager"], ["team_manager", "project_manager"]] as const)("is refused for its missing project (%s %s)", (...roles) => {
        expect(ask("expenses.create", { roles, entity: own })).toMatchObject(projectNamed);
    });

    it("is not refused for a manager who is also an admin", () => {
        expect(ask("expenses.create", { roles: ["admin", "team_manager"], entity: own }).status).toBe("supported");
        expect(ask("expenses.create", { role: "admin", entity: own }).status).toBe("supported");
    });

    it("is refused for the switched-off expenses, and not for its project, while they are off", () => {
        for (const role of ["owner", "member", "team_manager"] as const) {
            const answer = ask("expenses.create", { role, entity: own, settings: { ...baseline, expensesEnabled: false } });
            expect(answer.status).toBe("restricted");
            expect(answer).not.toMatchObject(projectNamed);
        }
    });
});

describe("disabled workspace features", () => {
    it("does not infer a scheduling refusal from conflicting module switches", () => {
        for (const enabled of [true, false]) {
            const settings = { ...baseline, schedulingEnabled: !enabled, schedulingSettings: { enabled } };
            expect(ask("scheduling.list", { role: "admin", settings }).status).toBe("unknown");
        }
    });

    it("keeps the recorded anchors private across individual and combined lookups", () => {
        const settings = { ...baseline, taskRateEnabled: false };
        const lookup = () => ask("tasks.updateCostRate", { role: "admin", settings });
        const result = lookup();
        if (result.evidence !== "derived") throw new Error("expected a derived refusal");
        const original = [...result.derivedFrom];
        (result.derivedFrom as string[]).splice(0);
        const combined = ask("tasks.updateCostRate", { roles: ["admin", "member"], settings });
        const member = combined.match.combinedEvidence!["member"]!;
        expect(member.derivedFrom).toEqual(original);
        (member.derivedFrom as string[]).splice(0);
        expect(lookup()).toMatchObject({ source: original[0], derivedFrom: original, match: { derivedFrom: original } });
    });

    it("refuses rate changes for every role while rates are off", () => {
        for (const [action, setting] of [
            ["tasks.updateCostRate", "isCostRateActive"], ["tasks.updateCostRate", "taskRateEnabled"],
            ["tasks.updateBillableRate", "taskRateEnabled"], ["projects.updateUserCostRate", "isCostRateActive"],
        ] as const) {
            const settings = { ...baseline, [setting]: false };
            for (const role of others) {
                for (const entity of [undefined, {}, { managed: false }, { managed: true }, { subject: "other" }] as const) {
                    const result = ask(action, { role, settings, ...(entity && { entity }) });
                    expect(result, [action, role, JSON.stringify(entity)].join(" ")).toMatchObject({
                        status: "restricted", evidence: "derived", rule: "disabled-module", match: { derivedRule: "disabled-module" },
                    });
                    if (result.evidence !== "derived") throw new Error("expected a derived refusal");
                    expect(result.reason).toContain(setting);
                    expect(result.recovery).toBeTruthy();
                    expect(result.source).toBe(result.derivedFrom[0]);
                    expect(result.match.derivedFrom).toEqual(result.derivedFrom);
                    for (const source of result.derivedFrom) {
                        const [file, row] = source.split("#rows/") as [string, string];
                        expect(read(file).rows[Number(row)]).toMatchObject({ role: "owner", status: 403 });
                    }
                }
            }
        }
    });

    it("answers even when a manager's own choice is missing", () => {
        const settings = { ...baseline, expensesEnabled: false, canManagerEditUsersTime: true };
        const entity = { subject: "other" } as const;
        expect(ask("expenses.create", { role: "team_manager", settings, entity })).toMatchObject({ evidence: "derived", rule: "disabled-module" });
        expect(ask("expenses.create", { role: "team_manager", entity, settings: { ...settings, expensesEnabled: true } }))
            .toMatchObject({ status: "unknown", reason: expect.stringContaining("managedUser") });
    });

    it("needs the recorded switch, a covered plan and an API key", () => {
        const action = "tasks.updateCostRate", role = "project_manager";
        const settings = { ...baseline, isCostRateActive: false };
        expect(ask(action, { role, settings, plan: "ENTERPRISE" }).evidence).toBe("derived");
        expect(ask(action, { role, settings, tokenType: "addonToken" }).status).toBe("unknown");
        expect(ask(action, { role, settings, plan: "FREE" }).evidence).toBe("documented");
        expect(ask(action, { role }).status).toBe("unknown");
        expect(ask(action, { role, settings: { ...baseline, isCostRateActive: undefined } }).status).toBe("unknown");
    });
});

describe("roles refused under more permissive settings", () => {
    const entity = { webhookEvent: "NEW_TAG" } as const;
    const settings = { ...baseline, timeTrackingMode: "STOPWATCH_ONLY" };

    it("keeps the observed refusal across irrelevant visibility switches", () => {
        for (const change of [{ onlyAdminsSeeDashboard: true, adminOnlyPages: ["TEAM"] }, { onlyAdminsSeeDashboard: undefined }]) {
            expect(ask("webhooks.create", { role: "member", entity, settings: { ...baseline, ...change } }))
                .toMatchObject({ status: "restricted", evidence: "observed" });
        }
    });

    it("carries a refusal to stricter settings only", () => {
        const context = { role: "member", entity } as const;
        expect(ask("webhooks.create", context).evidence).toBe("observed");
        const stricter = ask("webhooks.create", { ...context, settings });
        expect(stricter).toMatchObject({ status: "restricted", evidence: "derived", rule: "refused-role" });
        const [file, row] = stricter.source!.split("#rows/") as [string, string];
        expect(read(file).rows[Number(row)]).toMatchObject({ role: "member", status: 403 });
        for (const change of [
            { numberFormat: "unmeasured" }, { workingDays: ["MONDAY"] }, { newPermission: true }, { timeTrackingMode: undefined },
        ]) expect(ask("webhooks.create", { ...context, settings: { ...settings, ...change } }).evidence, JSON.stringify(change)).toBe("inferred");
    });

    it("needs the same role and entity", () => {
        expect(ask("webhooks.create", { role: "member", settings, entity: { ...entity, managed: true } }).evidence).toBe("inferred");
        expect(ask("webhooks.create", { role: "owner", settings, entity }).status).toBe("unknown");
        expect(ask("webhooks.create", { role: "admin", settings, entity }).status).toBe("unknown");
    });

    it("has no order for settings without a restrictive direction", () => {
        for (const name of ["round.round", "round.minutes", "defaultBillableProjects", "weekStart", "durationFormat"]) {
            expect(DERIVED_MONOTONICITY).not.toHaveProperty([name]);
        }
    });
});

it("keeps a lock refusal when an admin and team manager disagree after billable edits are restricted", () => {
    const profile = CAPABILITY_PROFILES[2]!;
    const entity = { approved: false, locked: true, mode: "manual", project: false, subject: "self" } as const;
    for (const onlyAdminsCanChangeBillableStatus of [false, true]) {
        const context = { ...profile, entity, settings: { ...profile.settings, onlyAdminsCanChangeBillableStatus } };
        expect(canPerform("timeEntries.create", { ...context, role: "admin" }).status).toBe("supported");
        expect(canPerform("timeEntries.create", { ...context, roles: ["admin", "team_manager"] })).toMatchObject({
            status: "unknown", reason: expect.stringContaining("disagree"),
        });
        expect(canPerform("timeEntries.create", { ...context, role: "team_manager" })).toMatchObject({
            status: "restricted", reason: expect.stringContaining("locked period"),
            ...(onlyAdminsCanChangeBillableStatus && { rule: "entry-policy" }),
        });
    }
});

it("does not let a grant override a derived Force timer refusal", () => {
    const profile = CAPABILITY_PROFILES[64]!;
    const entity = { approved: false, archived: false, locked: false, project: true, subject: "self",
        tag: true, task: true, taskStatus: "ACTIVE", visibility: "public" } as const;
    const refused = canPerform("timeEntries.duplicate", { ...profile, role: "project_manager", entity,
        settings: { ...profile.settings, forceProjects: true } });
    expect(refused).toMatchObject({ status: "restricted", rule: "entry-policy", reason: expect.stringContaining("Force timer") });
    const match = emptyMatch(planDetails("PRO"));
    const grant = { status: "supported", evidence: "observed", source: "run#rows/1", match: { ...match, recordedCase: "run#rows/1" } } as const;
    expect(unionCapability([["admin", grant], ["project_manager", refused]], match).status).toBe("unknown");
});

describe("limits of derived refusals", () => {
    it("derives nothing for the excluded actions and roles", () => {
        expect(DERIVED_EXCLUSIONS.map(({ action }) => action)).toEqual(expect.arrayContaining(["expenses.delete", "projects.updateTemplate"]));
        for (const { action, roles } of DERIVED_EXCLUSIONS) {
            for (const role of roles as WorkspaceRole[]) {
                expect(DERIVED_MODULE_RULES[action]?.some((rule) => rule.roles.includes(role)) ?? false).toBe(false);
                expect(DERIVED_ROLE_ANCHORS.some(([row]) => CAPABILITY_ROWS[row]![0] === action && CAPABILITY_ROWS[row]![1] === role)).toBe(false);
                const settings = { ...baseline, expensesEnabled: false, onlyAdminsSeeDashboard: true };
                for (const entity of [{}, { subject: "self" }, { managed: false }] as const) {
                    expect(ask(action, { role, settings, entity }).evidence).not.toBe("derived");
                }
            }
        }
        expect(ask("expenses.delete", { role: "admin", settings: { ...baseline, expensesEnabled: false } }).evidence).toBe("derived");
    });

    it("never replaces a recorded answer", () => {
        const cells = CAPABILITY_ROWS.flatMap(([action, role, entity, cases]) =>
            cases.filter((item) => item[5] === undefined).map(([profile, status]) => ({ action, role, entity, profile, status: OBSERVED_STATUSES[status] })));
        const sample = cells.filter((_, i) => i % 41 === 0);
        expect(sample.length).toBeGreaterThan(900);
        for (const { action, role, entity, profile, status } of sample) {
            const answer = canPerform(action, { role, entity, ...CAPABILITY_PROFILES[profile]! });
            expect(answer.evidence).not.toBe("derived");
            if (answer.evidence === "observed") expect(answer.status).toBe(status);
        }
    }, 60_000);

    it("never derives access", () => {
        const strict = { ...baseline, expensesEnabled: false, invoicingEnabled: false, isCostRateActive: false, onlyAdminsSeeDashboard: true };
        let derived = 0;
        for (const action of capabilityActions) for (const role of everyone) {
            const answer = ask(action, { role, settings: strict });
            if (answer.evidence !== "derived") continue;
            derived++;
            expect(answer.status).toBe("restricted");
        }
        expect(derived).toBeGreaterThan(50);
    });
});

describe("workspace admins", () => {
    it("follows the owner without claiming an observation", () => {
        const owner = ask("projects.create", { role: "owner" });
        const admin = ask("projects.create", { role: "admin" });
        expect(owner).toMatchObject({ status: "supported", evidence: "observed" });
        expect(admin).toMatchObject({ status: "supported", evidence: "inferred",
            source: "spec/evidence/capability-roles.json#/admin", match: { corroboratingCase: owner.source } });
        expect(admin.match.recordedCase).toBeUndefined();
        const target = CAPABILITY_ROWS.find(([action, role, facts]) => action === "customFields.removeFromProject" &&
            role === "owner" && facts.fieldStatus === "VISIBLE")![2];
        const refused = ask("customFields.removeFromProject", { role: "admin", entity: target });
        expect(refused).toMatchObject({ status: "restricted", evidence: "inferred", reason: expect.stringContaining("workspace-visible field") });
    });

    it("keeps the documented limits on other admins and the owner", () => {
        for (const [action, targetRole] of [
            ["users.removeRole", "admin"], ["workspaces.updateUserStatus", "admin"], ["workspaces.updateUserStatus", "owner"],
        ] as const) {
            const answer = ask(action, { role: "admin", entity: { targetRole }, settings: { ...baseline, numberFormat: "unmeasured" } });
            expect(answer).toMatchObject({ status: "restricted", evidence: "inferred", reason: "role_permission_unavailable",
                source: expect.stringContaining("capability-roles.json#/admin/exceptions/") });
            expect(answer.recovery).toBeTruthy();
        }
        for (const action of ["users.removeRole", "workspaces.updateUserStatus"] as const) {
            for (const entity of [undefined, {}]) {
                expect(ask(action, { role: "admin", ...(entity && { entity }) })).toMatchObject({
                    status: "unknown", reason: expect.stringContaining("targetRole"),
                });
            }
            expect(ask(action, { role: "owner", entity: { targetRole: "admin" } }).status).toBe("unknown");
        }
    });

    it("does not apply the admin removal refusal to a different grant on the same user", () => {
        const actor = { role: "admin", entity: { targetRole: "admin", assignedRole: "PROJECT_MANAGER" } } as const;
        expect(ask("users.removeRole", actor).status).toBe("unknown");
    });

    it("uses the owner recording for an ordinary target and still requires the role being removed", () => {
        const actor = { role: "admin", entity: { targetRole: "other" } } as const;
        expect(ask("users.removeRole", actor).status).toBe("unknown");
        const allowed = { status: "supported", evidence: "inferred", match: { corroboratingCase: expect.stringContaining("#rows/") } };
        expect(ask("users.removeRole", { ...actor, entity: { ...actor.entity, assignedRole: "PROJECT_MANAGER" } })).toMatchObject(allowed);
        expect(ask("workspaces.updateUserStatus", actor)).toMatchObject(allowed);
    });

    it("recognizes admin after the four historical columns without borrowing a matrix result", () => {
        expect(measuredRole(["WORKSPACE_ADMIN"])).toBe("admin");
        expect(measuredRole(["WORKSPACE_ADMIN", "TEAM_MANAGER"])).toBeUndefined();
        expect(CAPABILITY_ROLES).toEqual(["owner", "team_manager", "project_manager", "member", "admin"]);
        expect(new Set(HISTORICAL_ROWS.map(([, , , statuses]) => statuses.length))).toEqual(new Set([4]));
        const [action, profile, scenario] = HISTORICAL_ROWS.find(([, , , statuses]) => statuses.every((status) => status === 200))!;
        const historical = { profile, case: scenario };
        for (const role of everyone) {
            expect(canPerform(action, { role, plan: "PRO", tokenType: "apiKey", historical }).status).toBe(role === "admin" ? "unknown" : "supported");
        }
    });
});

describe("combined roles", () => {
    const managers = ["team_manager", "project_manager"] as const;
    let ask: (action: Action, context: CapabilityContext) => Capability;
    let createClient: typeof createClockifyClient;
    beforeAll(async () => {
        vi.resetModules();
        vi.doMock("../internal/capability-data.js", async (original) => ({ ...await original<object>(), COMBINED_ROWS: [] }));
        const { canPerform: lookup } = await import("../capabilities.js");
        ({ createClockifyClient: createClient } = await import("../create-client.js"));
        ask = (action, context) => lookup(action, { plan: "PRO", tokenType: "apiKey", settings: baseline, ...context });
    });
    afterAll(() => {
        vi.doUnmock("../internal/capability-data.js");
        vi.resetModules();
    });
    function expectSingles(action: Action, context: CapabilityContext, roles: readonly WorkspaceRole[], statuses: string[]) {
        expect(roles.map((role) => ask(action, { ...context, role }).status)).toEqual(statuses);
        return ask(action, { ...context, roles });
    }

    it("is supported when each role is", () => {
        const answer = expectSingles("projects.create", {}, managers, ["supported", "supported"]);
        expect(answer).toMatchObject({ status: "supported", evidence: "inferred", source: expect.stringContaining("#/sources/permissions") });
        expect(Object.keys(answer.match.combinedRoles!).sort()).toEqual([...managers].sort());
        expect(answer.match.recordedCase).toBeUndefined();
    });

    it("adds up the permissions of both roles", () => {
        for (const [action, entity, statuses] of [
            ["memberProfiles.get", { subject: "self" }, ["restricted", "supported"]],
            ["approvals.list", { approvalState: "PENDING" }, ["supported", "restricted"]],
        ] as const) {
            const answer = expectSingles(action, { entity }, managers, [...statuses]);
            expect(answer).toMatchObject({ status: "supported", evidence: "inferred" });
            const allowed = managers[statuses.indexOf("supported" as never)]!;
            expect(answer.match.corroboratingCase).toBe(ask(action, { entity, role: allowed }).source);
            expect(ask(action, { entity, roles: [...managers].reverse() })).toEqual(answer);
        }
    });

    it("stays restricted when both roles are refused", () => {
        const entity = { archived: false, managed: false, visibility: "public" } as const;
        expect(expectSingles("projects.update", { entity }, managers, ["restricted", "restricted"])).toMatchObject({
            status: "restricted", evidence: "inferred", reason: "role_permission_unavailable",
        });
        const settings = { ...baseline, isCostRateActive: false };
        const derived = expectSingles("tasks.updateCostRate", { settings }, managers, ["restricted", "restricted"]);
        expect(derived).toMatchObject({ status: "restricted", evidence: "derived", rule: "disabled-module" });
    });

    it("stays unknown when a role has no answer", () => {
        const entity = { approved: false, archived: false, locked: false, managed: true, subject: "other", visibility: "public" } as const;
        expect(expectSingles("timeEntries.createForUser", { entity }, managers, ["unknown", "restricted"])).toMatchObject({
            status: "unknown", reason: expect.stringContaining("team_manager"),
        });
        const settings = settingsOf("member-tags-off");
        expect(expectSingles("tags.create", { settings }, ["owner", "team_manager"], ["supported", "unknown"]).status).toBe("unknown");
    });

    it("stays unknown when one role is refused for another reason", () => {
        const settings = settingsOf("member-billable-off");
        const entity: CapabilityEntity = { subject: "self", project: false, approved: false, locked: false, mode: "manual", billable: true };
        expect(expectSingles("timeEntries.create", { settings, entity }, ["owner", "member"], ["supported", "restricted"])).toMatchObject({
            status: "unknown", reason: expect.stringContaining("disagree"),
        });
    });

    it("treats one role as a single role and rejects an unclear selection", () => {
        expect(ask("projects.create", { roles: ["member"] })).toEqual(ask("projects.create", { role: "member" }));
        expect(ask("projects.create", { roles: ["member", "member"] })).toEqual(ask("projects.create", { role: "member" }));
        expect(ask("projects.create", { role: "member", roles: ["member"] })).toMatchObject({
            status: "unknown", reason: "Supply either role or roles, not both.",
        });
        for (const roles of [[], new Array<WorkspaceRole>(1), ["finance"], ["member", "finance"]]) {
            expect(ask("projects.create", { roles: roles as WorkspaceRole[] })).toMatchObject({ status: "unknown", reason: expect.stringContaining("role") });
        }
    });

    it("checks the plan before the roles", () => {
        expect(ask("invoices.create", { plan: "BASIC", roles: managers })).toMatchObject({ evidence: "documented", requiredPlan: "STANDARD" });
        expect(ask("invoices.create", { plan: "BASIC", role: "owner", roles: managers }).evidence).toBe("documented");
        expect(ask("projects.create", { plan: "BASIC", roles: managers }).status).toBe("unknown");
    });

    it("replaces the role of a bound workspace instead of adding to it", () => {
        const ws = createClient({ apiKey: "mock" }).workspace("mock").withContext({ role: "member", plan: "PRO", settings: baseline });
        expect(ws.can("approvals.list", { roles: managers, entity: { approvalState: "PENDING" } }).status).toBe("supported");
        const both = ws.withContext({ roles: managers });
        expect(both.can("projects.create").match.combinedRoles).toBeDefined();
        expect(both.can("projects.create", { role: "owner" }).evidence).toBe("observed");
        const bound = ws.withContext({ userId: "a".repeat(24), roles: managers, settings: baseline });
        expect(bound.can("projects.create").status).toBe("supported");
        expect(bound.can("projects.create", { roles: [...managers].reverse() })).toEqual(bound.can("projects.create"));
        expect(bound.can("projects.create", { roles: {} as WorkspaceRole[] }).status).toBe("unknown");
        expect(bound.can("projects.create", { roles: ["team_manager", "member"] }).status).toBe("unknown");
    });
});

describe("recordings of an admin or a combination", () => {
    afterEach(() => {
        vi.doUnmock("../internal/capability-data.js");
        vi.resetModules();
    });

    const combined = ["team_manager", "project_manager"] as const;
    interface Wire { case: string; role: string; operationId: string; status: number; settings: string; entity?: CapabilityEntity }
    function capture(name: string): { rows: Wire[]; settings: Record<string, Record<string, unknown>> } {
        return JSON.parse(readFileSync(new URL("../../spec/evidence/cassettes/elevation/" + name, import.meta.url), "utf8"));
    }
    const names = new Map([...operations()].map(([name, { operationId }]) => [operationId, name as Action]));
    function answers(file: string) {
        const { rows, settings } = capture(file);
        return rows.filter((row) => row.case === "probe" && row.role.includes("+")).map((row) => ({
            status: row.status === 403 ? "restricted" : "supported",
            answer: canPerform(names.get(row.operationId)!, { roles: combined, plan: "TRIAL", tokenType: "apiKey",
                settings: settings[row.settings]!, entity: row.entity! }),
        }));
    }

    it("answers every combined request on the reference profile from its own recording", () => {
        const file = "capabilities-sweep-team-manager-project-manager-reference-20261216003331358.json";
        const results = answers(file);
        expect(results).toHaveLength(244);
        for (const { status, answer } of results) {
            expect(answer).toMatchObject({ status, evidence: "observed", source: expect.stringContaining(file) });
        }
    });

    it("has no mismatch on a held-out combination", () => {
        const results = answers("capabilities-validation-sweep-team-manager-project-manager-heldout-a-20261216004308698.json");
        expect(results).toHaveLength(244);
        expect(results.filter(({ answer }) => answer.evidence === "observed")).toHaveLength(242);
        expect(results.filter(({ answer }) => answer.evidence === "inferred")).toHaveLength(2);
        for (const { status, answer } of results) {
            expect(answer.status).toBe(status);
            expect(answer.source).not.toContain("validation");
        }
    });

    it("cites an admin's refusals, also where the API answered 400", () => {
        const file = "spec/evidence/cassettes/elevation/capabilities-sweep-admin-exceptions-20261215230002632.json";
        const { rows, settings } = capture(file.split("/").at(-1)!);
        const row = rows.find(({ case: name }) => name === "probe")!;
        const context = { role: "admin", plan: "TRIAL", tokenType: "apiKey", settings: settings[row.settings]! } as const;
        expect(row).toMatchObject({ operationId: "removeUserManagerRole", status: 400 });
        expect(canPerform("users.removeRole", { ...context, entity: { targetRole: "admin" } })).toMatchObject({
            status: "restricted", evidence: "inferred", match: { corroboratingCase: file + "#rows/17" },
        });
        for (const [targetRole, index] of [["admin", 20], ["owner", 23]] as const) {
            expect(canPerform("workspaces.updateUserStatus", { ...context, entity: { targetRole } })).toMatchObject({
                status: "restricted", evidence: "observed", source: file + "#rows/" + String(index),
            });
        }
        expect(canPerform("workspaces.updateUserStatus", { ...context, settings: {}, entity: { targetRole: "owner" } })).toMatchObject({
            status: "restricted", evidence: "inferred", match: { corroboratingCase: file + "#rows/23" },
        });
    });

    it("takes precedence over the owner, the exceptions and the union", async () => {
        vi.resetModules();
        const entity = { targetRole: "admin" } as const;
        const profile = CAPABILITY_ROWS.find(([action, role]) => action === "webhooks.create" && role === "member")![3][0]![0];
        vi.doMock("../internal/capability-data.js", async (original) => ({
            ...await original<object>(),
            CAPABILITY_ROWS: [...CAPABILITY_ROWS, ["users.removeRole", "admin", entity, [[profile, OBSERVED.supported, 0, 0]]],
                ["projects.create", "admin", {}, [[profile, OBSERVED.restricted, 0, 1]]]],
            COMBINED_ROWS: [["projects.create", "project_manager+team_manager", {}, [[profile, OBSERVED.restricted, 0, 2]]]],
        }));
        const { canPerform: lookup } = await import("../capabilities.js");
        const context = { ...CAPABILITY_PROFILES[profile]!, tokenType: "apiKey" } as const;
        expect(lookup("users.removeRole", { ...context, role: "admin", entity })).toMatchObject({ status: "supported", evidence: "observed" });
        expect(lookup("projects.create", { ...context, role: "owner" }).status).toBe("supported");
        expect(lookup("projects.create", { ...context, role: "admin" })).toMatchObject({ status: "restricted", evidence: "observed" });
        expect(lookup("projects.create", { ...context, roles: ["team_manager", "project_manager"] })).toMatchObject({
            status: "restricted", evidence: "observed", source: CAPABILITY_SOURCES[0]! + "#rows/2",
        });
        expect(lookup("projects.create", { ...context, roles: ["team_manager", "member"] }).evidence).toBe("inferred");
    });
});

describe("requests without a required field", () => {
    const { row: [action, role, entity], anchor } = DERIVED_FIELD_ANCHORS.flatMap(([index, ...positions]) => {
        const row = CAPABILITY_ROWS[index]!;
        return positions.map((position) => ({ row, anchor: row[3][position]! }));
    }).find(({ row: [action, role], anchor: [profile, , , , reason] }) => action === "timeEntries.create" && role === "owner" &&
        reason === "required-description" && !CAPABILITY_PROFILES[profile]!.recordedSettings)!;
    const recorded = CAPABILITY_PROFILES[anchor[0]]!.settings;
    const stricter = { ...recorded, breakSettings: { ...recorded["breakSettings"] as object, breaksEnabled: false } };

    it("carries the refusal to stricter settings and names the missing field", () => {
        expect(ask(action, { role, entity, settings: recorded }).evidence).toBe("observed");
        const answer = ask(action, { role, entity, settings: stricter });
        expect(answer).toMatchObject({ status: "restricted", evidence: "derived", rule: "required-field" satisfies DerivedRule,
            reason: expect.stringContaining("A required description is missing."), recovery: "Supply a description." });
        const [file, row] = answer.source!.split("#rows/") as [string, string];
        expect(read(file).rows[Number(row)]).toMatchObject({ role, status: 400 });
        expect(ask(action, { role, entity, settings: { ...stricter, forceDescription: false } }).evidence).not.toBe("derived");
        expect(ask(action, { role, entity, settings: { ...stricter, numberFormat: "unmeasured" } }).status).toBe("unknown");
        expect(ask(action, { role, entity: { ...entity, description: true }, settings: stricter }).evidence).not.toBe("derived");
    });

    it("isn't a refused role, so another role's access doesn't override it", () => {
        const match = emptyMatch(planDetails("PRO"));
        const missing = derivedCapability(["run.json#rows/1"], match, "required-field", "A required tag is missing.", "Supply a tag.");
        const allowed = { status: "supported", evidence: "observed", source: "run.json#rows/2", match: { ...match, recordedCase: "run.json#rows/2" } } as const;
        expect(unionCapability([["member", missing], ["owner", allowed]], match).status).toBe("unknown");
    });
});

describe("lock dates", () => {
    const cutoff = "2031-05-01T00:00:00Z";
    const rows = CAPABILITY_ROWS.flatMap(([action, role, entity, cases]) => MEDIATED_SETTINGS[action] && typeof entity.locked === "boolean"
        ? cases.filter(([profile, , , , , caller]) => caller === undefined && typeof CAPABILITY_PROFILES[profile]!.settings["lockTimeEntries"] === "string")
            .map(([profile, status]) => ({ action, role, entity, status: OBSERVED_STATUSES[status], profile: CAPABILITY_PROFILES[profile]! })) : []);

    it("requires a real instant with a timezone before using the entry's locked state", () => {
        const profile = CAPABILITY_PROFILES[2]!;
        const lookup = (lockTimeEntries: unknown, locked = true) => canPerform("timeEntries.create", {
            ...profile, role: "owner", entity: { approved: false, locked, mode: "manual", project: false, subject: "self" },
            settings: { ...profile.settings, lockTimeEntries },
        });
        expect(lookup("2032-02-29T01:23:45.123+01:00")).toMatchObject({ status: "supported", evidence: "observed" });
        for (const value of ["", "not-a-date", "0", "2026-12-12", "2026-12-12T08:00:00", "2026-02-29T00:00:00Z", "2026-12-12T24:00:00Z", 1]) {
            for (const locked of [false, true]) expect(lookup(value, locked)).toMatchObject({
                status: "unknown", match: { blockedSettings: ["lockTimeEntries"] },
            });
        }
    });

    it("answers for any effective cutoff once the entry's locked state is known", () => {
        expect(rows.length).toBeGreaterThan(50);
        for (const { action, role, entity, status, profile } of rows) {
            const answer = ask(action, { role, entity, ...profile, plan: "PRO", settings: { ...profile.settings, lockTimeEntries: cutoff } });
            expect([action, role, entity, answer.status]).toEqual([action, role, entity, status]);
            expect(answer.evidence).toBe("observed");
            expect(Object.keys(answer.match.mediatedSettings!)).toContain("lockTimeEntries");
            expect(answer.match.matchedSettings).not.toContain("lockTimeEntries");
        }
        const refusals = rows.filter(({ entity, status }) => entity.locked && status === "restricted");
        expect(new Set(refusals.map(({ action }) => action)).size).toBe(Object.keys(MEDIATED_SETTINGS).length);
    });

    it("never takes a missing lock or an undated schedule for a cutoff", () => {
        const before = rows.filter(({ entity }) => entity.locked);
        const schedule = CAPABILITY_PROFILES.find(({ settings }) => settings["automaticLock"])!.settings["automaticLock"];
        for (const { action, role, entity, profile } of before) {
            for (const lock of [{ lockTimeEntries: null, automaticLock: null }, { lockTimeEntries: null, automaticLock: schedule }]) {
                const answer = ask(action, { role, entity, ...profile, plan: "PRO", settings: { ...profile.settings, ...lock } });
                expect([action, role, answer.evidence]).not.toEqual([action, role, "observed"]);
                expect(answer.match.mediatedSettings).toBeUndefined();
            }
            const { lockTimeEntries: _missing, ...partial } = profile.settings;
            expect(ask(action, { role, entity, ...profile, plan: "PRO", settings: partial }).evidence).not.toBe("observed");
        }
    });

    it("still needs the date while the locked state is unknown", () => {
        const { action, role, entity, profile } = rows.find(({ entity }) => entity.locked)!;
        const { locked: _unknown, ...facts } = entity;
        expect(ask(action, { role, entity: facts, ...profile, plan: "PRO", settings: { ...profile.settings, lockTimeEntries: cutoff } }).status).toBe("unknown");
    });
});

describe("settings that only affect other roles", () => {
    it("cites the role's own comparisons", () => {
        expect(SCOPED_IRRELEVANT_SETTINGS["timeEntries.createForUser"]?.["member"]).toContain("canManagerEditUsersTime");
        const entity = { approved: false, locked: false, project: false, subject: "other" } as const;
        const settings = { ...baseline, canManagerEditUsersTime: !baseline["canManagerEditUsersTime"] };
        const answer = ask("timeEntries.createForUser", { role: "member", entity, settings });
        expect(answer).toMatchObject({ status: "restricted", evidence: "observed" });
        expect(answer.match.ignoredSettings["canManagerEditUsersTime"])
            .toBe("spec/evidence/capability-settings.json#/actions/timeEntries.createForUser/scoped/member/canManagerEditUsersTime");
        expect(answer.match.relevantSettings).toHaveProperty("canManagerEditUsersTime");
        const manager = ask("timeEntries.createForUser", { role: "team_manager", entity, settings: { ...baseline, canManagerEditUsersTime: true } });
        expect(manager.status).toBe("unknown");
    });
});

describe("provenance", () => {
    const match = emptyMatch(planDetails("PRO"));
    const module = derivedCapability(["run.json#rows/1"], match, "disabled-module", "invoicingEnabled was false");
    const role = derivedCapability(["run.json#rows/2"], match, "refused-role");
    const observed: Capability = { status: "restricted", evidence: "observed", reason: role.reason, recovery: role.recovery,
        source: "run.json#rows/3", match: { ...match, recordedCase: "run.json#rows/3" } };
    const model = "spec/evidence/capability-roles.json#/admin";

    it("names the admin model next to the owner's refusal", () => {
        const settings = { ...baseline, isCostRateActive: false, taskRateEnabled: false };
        const entity = { archived: false, managed: true, taskStatus: "ACTIVE", visibility: "public" } as const;
        const admin = ownerForAdmin(module, model);
        expect(admin).toMatchObject({ evidence: "derived", rule: "disabled-module", source: "run.json#rows/1",
            match: { corroboratingCase: model, derivedFrom: ["run.json#rows/1"] } });
        expect(module.match.corroboratingCase).toBeUndefined();
        expect(ownerForAdmin(observed, model)).toMatchObject({ evidence: "inferred", source: model, match: { corroboratingCase: "run.json#rows/3" } });
        expect(ask("tasks.updateCostRate", { role: "admin", entity, settings }).status).toBe("restricted");
    });

    it("keeps the proof of each role apart when the kinds differ", () => {
        for (const [answers, kinds] of [
            [[module, role], ["disabled-module", "refused-role"]], [[observed, role], [undefined, "refused-role"]], [[role, observed], ["refused-role", undefined]],
        ] as const) {
            const answer = unionCapability([["member", answers[0]], ["team_manager", answers[1]]], match);
            expect(answer).toMatchObject({ status: "restricted", evidence: "inferred" });
            expect(answer.match).not.toHaveProperty("derivedRule");
            expect(answer.match).not.toHaveProperty("derivedFrom");
            expect(answer.match).not.toHaveProperty("recordedCase");
            const evidence = answer.match.combinedEvidence!;
            expect([evidence["member"]!.derivedRule, evidence["team_manager"]!.derivedRule]).toEqual(kinds);
            expect(Object.values(evidence).map(({ source }) => source)).toEqual(answers.map(({ source }) => source));
        }
    });

    it("stays derived when every role rests on the same rule", () => {
        const answer = unionCapability([["admin", ownerForAdmin(module, model)], ["member", module]], match);
        expect(answer).toMatchObject({ evidence: "derived", rule: "disabled-module", match: { derivedRule: "disabled-module", derivedFrom: ["run.json#rows/1"] } });
        expect(answer.match.combinedRoles).toEqual({ admin: "run.json#rows/1", member: "run.json#rows/1" });
        expect(answer.match.combinedEvidence).toMatchObject({ admin: { corroboratingCase: model }, member: { derivedRule: "disabled-module" } });
        expect(answer.match.corroboratingCase).toBeUndefined();
    });
});
