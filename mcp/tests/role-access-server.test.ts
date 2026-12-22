import { readFileSync } from "node:fs";

import { ClockifyApiError } from "@apet97/clockify115-sdk";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";

import { permissionHint } from "../src/access-guidance.js";
import type { Context } from "../src/client.js";
import { buildServer } from "../src/server.js";
import { createWorkspaceAccessMemo, type WorkspaceAccess } from "../src/workspace-diagnostics.js";

const WS = "5f0000000000000000000001";
const PROJECT_ID = "5f0000000000000000000301";
const ME = { id: "5f0000000000000000000002", name: "Mia Member", email: "mia@example.com" };

const forbidden = () => new ClockifyApiError({ statusCode: 403, body: { message: "Access Denied", code: 501 } });

const OPEN: WorkspaceAccess = {
    requiredFields: ["project"],
    adminOnlyPages: [],
    onlyAdminsCreateProject: false,
    onlyAdminsCreateTask: false,
    onlyAdminsCreateTag: false,
    onlyAdminsSeeAllTimeEntries: false,
    onlyAdminsSeeBillableRates: false,
    weekStart: "SUNDAY",
};

function roleContext(access: WorkspaceAccess, allowed: Record<string, Record<string, (...args: unknown[]) => unknown>> = {}): Context {
    const client = new Proxy(
        {},
        {
            get: (_target, namespace: string) =>
                namespace === "health"
                    ? async () => ({ ok: true, user: ME, latencyMs: 1, serverTime: new Date() })
                    : new Proxy(
                          {},
                          {
                              get: (_inner, method: string) =>
                                  allowed[namespace]?.[method] ??
                                  (async () => {
                                      throw forbidden();
                                  }),
                          },
                      ),
        },
    );
    return {
        workspaceId: WS,
        client,
        currentUserId: async () => ME.id,
        workspaceAccess: async () => access,
    } as unknown as Context;
}

const ownAccount = (roles: string[] | "closed") => ({
    users: {
        getCurrentUser: async () => ({ ...ME, settings: { timeZone: "Europe/Berlin" } }),
        list: async () => {
            if (roles === "closed") throw forbidden();
            return [{ ...ME, status: "ACTIVE", roles: roles.map((role) => ({ role })) }];
        },
    },
    timeEntries: { listForUser: async () => [] },
    workspaces: { list: async () => [{ id: WS }] },
});

function capturedCaller(profile: "baseline" | "rates" | "managed", team = false, expires = false,
    { roles = team ? ["TEAM_MANAGER"] : [], settings = {} }: { roles?: string[]; settings?: object } = {}): Context {
    const file = {
        baseline: "full-baseline-20261214001756817", rates: "member-rates-on-20261214044552030",
        managed: "manager-edit-20261214023458281",
    }[profile];
    const path = new URL("../../spec/evidence/cassettes/elevation/capabilities-sweep-" + file + ".json", import.meta.url);
    const run = JSON.parse(readFileSync(path, "utf8")) as {
        rows: Array<{ role: string; operationId: string; response?: { workspaceSettings?: object } }>;
    };
    const role = team ? "team_manager" : "member";
    const workspace = run.rows.find(row => row.operationId === "getWorkspaceInfo" && row.role === role)?.response;
    if (!workspace?.workspaceSettings) throw new Error("Missing recorded caller settings.");
    const ctx = roleContext(OPEN, ownAccount(roles));
    let loaded = false;
    ctx.workspaceAccess = createWorkspaceAccessMemo(async () => {
        if (expires && loaded) throw new Error("Workspace no longer visible.");
        loaded = true;
        return { ...workspace, id: WS, workspaceSettings: { ...workspace.workspaceSettings, ...settings } };
    });
    return ctx;
}

let teardown: () => Promise<void> = async () => {};
afterEach(async () => {
    await teardown();
    teardown = async () => {};
});

type Envelope = {
    ok: boolean;
    data: {
        access?: {
            role: string;
            roles: string[] | string;
            requiredFields: string[];
            limits: Array<{ setting: string; where: string; effect: string }>;
            can: string[];
            cannot: string[];
            statements: Array<{ text: string; state: string; action: string; evidence: string; source: string }>;
        };
        checks?: Array<{ name: string; ok: boolean; detail: string }>;
        time?: { now: string; timeZone?: string };
        request?: { body?: { period?: string; periodStart?: string } };
    };
    next?: Array<{ tool: string }>;
    warnings?: Array<{ code: string; message: string }>;
    error?: { code: string; status?: number };
    recovery?: { hint: string; retryable?: boolean };
};

async function call(ctx: Context, name: string, args: Record<string, unknown> = {}): Promise<Envelope> {
    const server = buildServer(ctx, { statelessToolGroups: "all" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    const client = new Client({ name: "role-test", version: "0.0.0" });
    await client.connect(clientTransport);
    teardown = async () => {
        await client.close();
        await server.close();
    };
    const result = await client.callTool({ name, arguments: args });
    return result.structuredContent as unknown as Envelope;
}

async function callConfirmed(ctx: Context, name: string, args: Record<string, unknown>): Promise<Envelope> {
    const server = buildServer(ctx, { statelessToolGroups: "all" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    const client = new Client({ name: "role-test", version: "0.0.0" });
    await client.connect(clientTransport);
    teardown = async () => {
        await client.close();
        await server.close();
    };
    const preview = (await client.callTool({ name, arguments: { ...args, dry_run: true } })).structuredContent as { data: { confirm_token: string } };
    const result = await client.callTool({ name, arguments: { ...args, confirm_token: preview.data.confirm_token } });
    return result.structuredContent as unknown as Envelope;
}

describe("clockify_status tells the role what it may do", () => {
    it("reports a member, the required fields and the switches that limit the role", async () => {
        const access = { ...OPEN, requiredFields: ["project", "task"] as WorkspaceAccess["requiredFields"], adminOnlyPages: ["PROJECT"] };

        const status = await call(roleContext(access, ownAccount([])), "clockify_status");

        expect(status.ok).toBe(true);
        expect(status.data.access).toMatchObject({ role: "member", roles: [], requiredFields: ["project", "task"] });
        expect(status.data.access?.limits).toEqual(
            expect.arrayContaining([
                expect.objectContaining({ setting: "Time entry required fields", where: "Workspace settings > Time tracking" }),
                expect.objectContaining({ setting: "Access projects information", where: "Workspace settings > Roles & permissions" }),
            ]),
        );
        expect(status.data.access?.statements.find(s => s.action === "invoices.list"))
            .toMatchObject({ state: "unknown", evidence: "none" });
        expect(status.data.access?.can).toEqual([]);
    });

    it("shows both roles without inferring the permissions of a combined role", async () => {
        const access = { ...OPEN, approvalRoles: ["TEAM_MANAGER", "ADMIN"] };
        const status = await call(roleContext(access, ownAccount(["PROJECT_MANAGER", "TEAM_MANAGER"])), "clockify_status");

        expect(status.data.access?.role).toBe("project manager and team manager");
        expect(status.data.access?.can).toEqual([]);
        expect(status.data.access?.cannot).toEqual([]);
        expect(status.data.access?.statements.find(s => s.action === "approvals.updateStatus"))
            .toMatchObject({ state: "unknown", evidence: "none" });
    });

    it("explains the inference behind a combined caller's refusals in doctor and keeps status short", async () => {
        const roles = ["TEAM_MANAGER", "PROJECT_MANAGER"];
        const ctx = () => capturedCaller("baseline", true, false, { roles, settings: { expensesEnabled: false, breakSettings: { breaksEnabled: false } } });
        const doctor = await call(ctx(), "clockify_doctor");
        const full = doctor.data.access!;
        expect(full.role).toBe("project manager and team manager");
        expect(full.statements.find(s => s.action === "expenses.create")).toMatchObject({
            state: "denied", evidence: "derived", rule: "disabled-module", combinedRoles: ["team_manager", "project_manager"],
            derivedFrom: expect.arrayContaining([expect.stringMatching(/^spec\/evidence\/cassettes\/.+#rows\/\d+$/)]),
        });
        expect(Buffer.byteLength(JSON.stringify(full))).toBeLessThan(12_000);
        await teardown();
        const status = await call(ctx(), "clockify_status");
        expect(status.data.access!.statements.find(s => s.action === "invoices.list")).toMatchObject({ state: "denied", evidence: "derived" });
        for (const statement of status.data.access!.statements) {
            for (const key of ["rule", "derivedFrom", "derivedFromCount", "combinedRoles", "combinedEvidence"]) expect(statement).not.toHaveProperty(key);
        }
        expect(Buffer.byteLength(JSON.stringify(status.data.access))).toBeLessThan(6_000);
    });

    it("says the roles are hidden when the user list is closed to the role", async () => {
        const status = await call(roleContext({ ...OPEN, adminOnlyPages: ["TEAM"] }, ownAccount("closed")), "clockify_status");

        expect(status.ok).toBe(true);
        expect(status.data.access).toMatchObject({ role: "unknown", roles: "hidden", admin: null, can: [], cannot: [] });
        expect(status.data.access?.limits.map((limit) => limit.setting)).toContain("Access team information");
    });

    it("allows a public project preview from a captured profile and withdraws it after a failed refresh", async () => {
        const ctx = capturedCaller("baseline", false, true);
        const first = await call(ctx, "clockify_status");
        expect(first.data.access?.statements.find(s => s.action === "projects.create"))
            .toMatchObject({ state: "allowed", evidence: "observed" });
        expect(first.next?.map(a => a.tool)).toContain("clockify_create_work_package");
        await teardown();
        const second = await call(ctx, "clockify_status");
        expect(second.data.access).toMatchObject({ settings: "cached", can: [], cannot: [] });
        expect(second.next?.map(a => a.tool)).not.toContain("clockify_create_work_package");
    });

    it("recognizes the documented invoice plan exclusion even when the caller's roles are hidden", async () => {
        const ctx = roleContext(OPEN, ownAccount("closed"));
        ctx.workspaceAccess = createWorkspaceAccessMemo(async () => ({ id: WS, featureSubscriptionType: "BASIC", workspaceSettings: {} }));
        const status = await call(ctx, "clockify_status");
        expect(status.data.access).toMatchObject({ roles: "hidden", admin: null, can: [] });
        expect(status.data.access?.statements.find(s => s.action === "invoices.list"))
            .toMatchObject({ state: "denied", evidence: "documented", reason: "plan_feature_unavailable" });
        await teardown();
        const denied = await call(ctx, "clockify_invoices_list");
        expect(denied.recovery?.hint).toContain("Upgrade the workspace to Standard");
    });

    it("refreshes the plan before giving a 403 hint", async () => {
        const ctx = roleContext(OPEN, ownAccount([]));
        let plan = "BASIC";
        ctx.workspaceAccess = createWorkspaceAccessMemo(async () => ({ id: WS, featureSubscriptionType: plan, workspaceSettings: {} }));
        await ctx.workspaceAccess();
        plan = "PRO";
        const denied = await call(ctx, "clockify_invoices_list");
        expect(denied.recovery?.hint).toContain("invoice management access");
        expect(denied.recovery?.hint).not.toContain("Upgrade");
    });

    it("reports no role limits for an owner", async () => {
        const status = await call(roleContext({ ...OPEN, adminOnlyPages: ["PROJECT"] }, ownAccount(["OWNER"])), "clockify_status");

        expect(status.data.access).toMatchObject({ role: "owner", admin: true, cannot: [], can: [] });
        expect(status.data.access?.limits.map((limit) => limit.setting)).not.toContain("Access projects information");
    });
});

describe("clockify_doctor", () => {
    it("adds a role check that names the role and its limits", async () => {
        const doctor = await call(roleContext({ ...OPEN, adminOnlyPages: ["PROJECT"] }, ownAccount([])), "clockify_doctor");

        const role = doctor.data.checks?.find((check) => check.name === "role");
        expect(role).toMatchObject({ ok: true });
        expect(role?.detail).toContain("member");
        expect(role?.detail).toContain("Access projects information");
        expect(doctor.data.access?.role).toBe("member");
    });
});

describe("a 403 names the switch or the role that is needed", () => {
    it("names \"Create tasks on projects\" when task creation is closed to the role", async () => {
        const refused = await call(roleContext({ ...OPEN, onlyAdminsCreateTask: true }), "clockify_tasks_create", { projectId: PROJECT_ID, name: "Research" });

        expect(refused.error).toMatchObject({ code: "auth_or_permission", status: 403 });
        expect(refused.recovery?.hint).toContain('"Create tasks on projects"');
        expect(refused.recovery?.hint).toContain("Workspace settings > Roles & permissions");
        expect(refused.recovery?.hint).toContain("owner or admin");
        expect(refused.recovery?.retryable).toBe(false);
    });

    it("names \"Access projects information\" when the task list is closed to the role", async () => {
        const refused = await call(roleContext({ ...OPEN, adminOnlyPages: ["PROJECT"] }), "clockify_tasks_list", { projectId: PROJECT_ID });

        expect(refused.error).toMatchObject({ code: "auth_or_permission", status: 403 });
        expect(refused.recovery?.hint).toContain('"Access projects information"');
        expect(refused.recovery?.hint).toContain("clockify_log_work");
    });

    it("lists a project's tasks from the project when the task list itself is closed to the role", async () => {
        const project = { id: PROJECT_ID, name: "Website", tasks: [{ id: "5f0000000000000000000401", name: "Design" }, { id: "5f0000000000000000000402", name: "Build" }] };
        const ctx = roleContext({ ...OPEN, adminOnlyPages: ["PROJECT"] }, { projects: { get: async () => project } });

        const listed = await call(ctx, "clockify_tasks_list", { projectId: PROJECT_ID, name: "des" });

        expect(listed.error).toBeUndefined();
        expect(listed.data).toEqual([{ id: "5f0000000000000000000401", name: "Design" }]);
    });

    it("points the caller to invoice management permissions", async () => {
        const refused = await call(roleContext(OPEN), "clockify_invoices_list");

        expect(refused.error).toMatchObject({ code: "auth_or_permission", status: 403 });
        expect(refused.recovery?.hint).toContain("invoice management access");
        expect(refused.recovery?.hint).toContain("workspace plan");
    });

    it("distinguishes report visibility from the owner's role and names the sharing control", async () => {
        const report = { name: "Week 2", type: "SUMMARY", filter: { dateRangeStart: "2026-01-05T00:00:00Z", dateRangeEnd: "2026-01-12T00:00:00Z", exportType: "JSON_V1" } };

        const refused = await callConfirmed(roleContext(OPEN), "clockify_shared_reports_create", report);

        expect(refused.error).toMatchObject({ code: "auth_or_permission", status: 403 });
        expect(refused.recovery?.hint).toContain("View hourly rates and amounts");
        expect(refused.recovery?.hint).not.toContain("owners and admins only");
        expect(refused.recovery?.hint).toContain("Reports");
        expect(refused.recovery?.hint).toContain("share icon");
        expect(refused.recovery?.retryable).toBe(false);
    });

    it("names the rates switch when a rate on a project is refused, in either wording of Clockify", async () => {
        const ratesOff = () => new ClockifyApiError({ statusCode: 403, body: { message: "Action not allowed. Enable rates in your workspace settings.", code: 501 } });
        const rate = { projectId: PROJECT_ID, userId: ME.id, rateKind: "HOURLY", amount: 75 };
        for (const [refusal, code] of [[ratesOff, "feature_unavailable"], [forbidden, "auth_or_permission"]] as const) {
            const updateUserHourlyRate = async () => {
                throw refusal();
            };
            const refused = await callConfirmed(roleContext(OPEN, { projects: { updateUserHourlyRate } }), "clockify_projects_set_member_rate", rate);
            await teardown();

            expect(refused.error).toMatchObject({ code, status: 403 });
            expect(refused.recovery?.hint).toContain('"View hourly rates and amounts"');
            expect(refused.recovery?.hint).toContain("Project manager");
            expect(refused.recovery?.hint).toContain("Workspace settings > Roles & permissions");
            expect(refused.recovery?.hint).toContain("owner or admin");
            expect(refused.recovery?.hint).not.toContain("can change or open this project");
            expect(refused.recovery?.hint).not.toContain("supported workspace plan");
            expect(refused.recovery?.retryable).toBe(false);
        }
    });

    it("keeps the general hint for a switched-off feature on a tool without a rule for it", async () => {
        const updateUserHourlyRate = async () => {
            throw new ClockifyApiError({ statusCode: 403, body: { message: "Action not allowed. Enable rates in your workspace settings.", code: 501 } });
        };
        const refused = await callConfirmed(roleContext(OPEN, { workspaces: { updateUserHourlyRate } }), "clockify_users_set_member_rate", { userId: ME.id, rateKind: "HOURLY", amount: 75 });

        expect(refused.error).toMatchObject({ code: "feature_unavailable", status: 403 });
        expect(refused.recovery?.hint).toContain("have an admin enable rates in workspace settings");
    });

    it.each([["baseline", "denied", "cannot"], ["rates", "allowed", "can"]] as const)(
        "reports the observed private report decision for %s", async (profile, state, bucket) => {
            const { data: { access } } = await call(capturedCaller(profile), "clockify_status");
            const report = access?.statements.find(s => s.action === "sharedReports.create");
            expect(report).toMatchObject({ state, evidence: "observed", entity: { visibility: "private" } });
            expect(report?.source).toContain("spec/evidence/cassettes/elevation/");
            expect(access?.[bucket]).toContain(report?.text);
            expect(access?.cannot).toContain("list invoices");
        },
    );

    it("leaves a 403 on the credentials check to the credentials hint", async () => {
        const refused = await call(roleContext(OPEN), "clockify_status");

        expect(refused.error?.code).toBe("auth_or_permission");
        expect(refused.recovery?.hint).toContain("API key");
    });
});

describe("two switches the workspace settings show", () => {
    it("says that \"View everyone’s assignments\" is off when the assignment list is refused", async () => {
        const refused = await call(roleContext({ ...OPEN, everyoneSeesAssignments: false }), "clockify_scheduling_assignments_list", { start: "2026-01-05T00:00:00Z", end: "2026-01-12T00:00:00Z" });

        expect(refused.error).toMatchObject({ code: "auth_or_permission", status: 403 });
        expect(refused.recovery?.hint).toContain('"View everyone’s assignments" is off');
        expect(refused.recovery?.hint).toContain("Workspace settings > Roles & permissions");
        expect(refused.recovery?.hint).toContain("owner or admin");
    });

    it("does not send the role to \"View everyone’s assignments\" for the totals of a project, which that switch leaves closed", async () => {
        for (const everyoneSeesAssignments of [false, true]) {
            const refused = await call(roleContext({ ...OPEN, everyoneSeesAssignments }), "clockify_scheduling_assignments_list_per_project", { projectId: PROJECT_ID, start: "2026-01-05T00:00:00Z", end: "2026-01-12T00:00:00Z" });
            await teardown();

            expect(refused.error).toMatchObject({ code: "auth_or_permission", status: 403 });
            expect(refused.recovery?.hint).toContain('"Create and manage assignments"');
            expect(refused.recovery?.hint).toContain("clockify_scheduling_assignments_list");
            expect(refused.recovery?.hint).toContain("not these totals");
            expect(refused.recovery?.hint).not.toContain("is off");
            expect(refused.recovery?.hint).not.toContain("to turn on");
        }
    });

    it("names the other switch when the assignments are visible and the call is still refused", async () => {
        const refused = await call(roleContext({ ...OPEN, everyoneSeesAssignments: true }), "clockify_scheduling_assignments_list", { start: "2026-01-05T00:00:00Z", end: "2026-01-12T00:00:00Z" });

        expect(refused.recovery?.hint).not.toContain("is off");
        expect(refused.recovery?.hint).toContain('"Create and manage assignments"');
    });

    it("says that \"Edit time and expenses for others\" is off when another user's entry is refused", async () => {
        const refused = await call(roleContext({ ...OPEN, managersEditTeamTime: false }), "clockify_entries_get", { timeEntryId: "5f0000000000000000000501" });

        expect(refused.error).toMatchObject({ code: "auth_or_permission", status: 403 });
        expect(refused.recovery?.hint).toContain('"Edit time and expenses for others" is off');
        expect(refused.recovery?.hint).toContain("team manager");
        expect(refused.recovery?.hint).toContain("Workspace settings > Roles & permissions");
    });

    it("says that the switch is on and the user is outside the team when the entry is still refused", async () => {
        const refused = await call(roleContext({ ...OPEN, managersEditTeamTime: true }), "clockify_entries_get", { timeEntryId: "5f0000000000000000000501" });

        expect(refused.recovery?.hint).toContain('"Edit time and expenses for others" is on');
        expect(refused.recovery?.hint).toContain("the users they manage");
    });

    it("lists both switches in the status of a team manager while they are off", async () => {
        const status = await call(capturedCaller("baseline", true), "clockify_status");

        expect(status.data.access?.limits.map((limit) => limit.setting)).toEqual(expect.arrayContaining(["View everyone’s assignments", "Edit time and expenses for others"]));
        expect(status.data.access?.cannot.join(" ")).toContain("add time for a user you manage");
        expect(status.data.access?.statements.find(s => s.action === "timeEntries.createForUser"))
            .toMatchObject({ state: "denied", evidence: "observed", entity: { managedUser: true, subject: "other" } });
    });

    it("tells a team manager that the team's time can be changed once the switch is on", async () => {
        const status = await call(capturedCaller("managed", true), "clockify_status");

        expect(status.data.access?.limits.map((limit) => limit.setting)).not.toContain("Edit time and expenses for others");
        expect(status.data.access?.limits.map((limit) => limit.setting)).toContain("View everyone’s assignments");
        expect(status.data.access?.can.join(" ")).toContain("add time for a user you manage");
        expect(status.data.access?.statements.find(s => s.action === "timeEntries.createForUser"))
            .toMatchObject({ state: "allowed", evidence: "observed", entity: { managedUser: true, subject: "other" } });
        expect(status.data.access?.cannot.join(" ")).not.toContain("another user's time");
    });

    it("keeps both enabled switches out of the limits without assuming a grant", async () => {
        const ctx = roleContext({ ...OPEN, everyoneSeesAssignments: true, managersEditTeamTime: true }, ownAccount(["TEAM_MANAGER"]));
        const { data: { access } } = await call(ctx, "clockify_status");
        const limits = access?.limits.map(item => item.setting);
        expect(limits).not.toContain("View everyone’s assignments");
        expect(limits).not.toContain("Edit time and expenses for others");
        expect(access?.can).toEqual([]);
    });

    it("does not list the team-time switch for a member, who cannot use it", async () => {
        const status = await call(roleContext({ ...OPEN, everyoneSeesAssignments: false, managersEditTeamTime: false }, ownAccount([])), "clockify_status");

        expect(status.data.access?.limits.map((limit) => limit.setting)).toContain("View everyone’s assignments");
        expect(status.data.access?.limits.map((limit) => limit.setting)).not.toContain("Edit time and expenses for others");
    });
});

describe("clockify_status helps with dates and with the first step", () => {
    it("returns the current time and the user's time zone", async () => {
        const status = await call(roleContext(OPEN, ownAccount([])), "clockify_status");

        expect(Math.abs(Date.parse(status.data.time?.now ?? "") - Date.now())).toBeLessThan(60_000);
        expect(status.data.time?.timeZone).toBe("Europe/Berlin");
    });

    it("leads a member to tracking, not to creating projects", async () => {
        const status = await call(roleContext({ ...OPEN, onlyAdminsCreateProject: true }, ownAccount([])), "clockify_status");

        const next = status.next?.map((action) => action.tool) ?? [];
        expect(next).toContain("clockify_review_day");
        expect(next).toContain("clockify_start_work");
        expect(next).not.toContain("clockify_create_work_package");
    });

    it("tells a role that amounts are hidden from it", async () => {
        const status = await call(roleContext({ ...OPEN, onlyAdminsSeeBillableRates: true }, ownAccount([])), "clockify_status");

        expect(status.data.access?.limits.map((limit) => limit.setting)).toContain("View hourly rates and amounts");
    });
});

describe("a 403 with no rule of its own", () => {
    it("recommends checking the role without assuming the cause of the refusal", async () => {
        const refused = await call(roleContext(OPEN), "clockify_tags_list");

        expect(refused.error).toMatchObject({ code: "auth_or_permission", status: 403 });
        expect(refused.recovery?.hint).toContain("role");
        expect(refused.recovery?.hint).toContain("clockify_status");
        expect(refused.recovery?.hint).not.toContain("CLOCKIFY_API_KEY");
    });
});

describe("a report for a role that may not see amounts", () => {
    const WEEK = { dateRangeStart: "2026-01-04T00:00:00.000Z", dateRangeEnd: "2026-01-10T23:59:59.000Z", summaryFilter: { groups: ["USER"] } };
    const reportsFor = (sent: unknown[]) => ({
        reports: {
            summary: async (...args: unknown[]) => {
                const request = args[0] as { amountShown?: string };
                sent.push(request.amountShown);
                if (request.amountShown !== "HIDE_AMOUNT") throw forbidden();
                return { totals: [], groupOne: [] };
            },
        },
    });

    it("asks again with the amounts hidden, and says that they are hidden", async () => {
        const sent: unknown[] = [];

        const report = await call(roleContext({ ...OPEN, onlyAdminsSeeBillableRates: true }, reportsFor(sent)), "clockify_reports_summary", WEEK);

        expect(report.error).toBeUndefined();
        expect(sent).toEqual([undefined, "HIDE_AMOUNT"]);
        expect(report.warnings?.map((warning) => warning.code)).toEqual(["amounts_hidden"]);
        expect(report.warnings?.[0]?.message).toContain('"View hourly rates and amounts"');
        expect(report.warnings?.[0]?.message).not.toMatch(/complete/i);
        expect(report.warnings?.[0]?.message).toMatch(/allowed to see/);
        expect((report as { meta?: { coverage?: unknown } }).meta?.coverage).toEqual({ hidden: ["amounts"], visibility: "permitted" });
    });

    it("keeps the refusal when the caller asked for an amount by name", async () => {
        const sent: unknown[] = [];

        const report = await call(roleContext(OPEN, reportsFor(sent)), "clockify_reports_summary", { ...WEEK, extra: { amountShown: "EARNED" } });

        expect(report.error).toMatchObject({ code: "auth_or_permission", status: 403 });
        expect(sent).toEqual(["EARNED"]);
    });
});

describe("submitting a timesheet", () => {
    it("takes any day of the period and finds the period and its first day itself", async () => {
        // The account's own week starts on Sunday, the workspace's on Monday.
        const ctx: Context = {
            ...roleContext({ ...OPEN, weekStart: "MONDAY", approvalPeriod: "WEEKLY" }, ownAccount([])),
            calendar: async () => ({ timeZone: "Europe/Berlin", weekStart: "SUNDAY" }),
        };

        const preview = await call(ctx, "clockify_approvals_submit", { date: "2026-01-07", dry_run: true });

        expect(preview.ok).toBe(true);
        expect(JSON.stringify(preview)).toContain('"period":"WEEKLY"');
        expect(JSON.stringify(preview)).toContain('"periodStart":"2026-01-04T00:00:00Z"');
    });

    it("starts a monthly period on the first of the month", async () => {
        const ctx = roleContext({ ...OPEN, approvalPeriod: "MONTHLY" }, ownAccount([]));

        const preview = await call(ctx, "clockify_approvals_submit", { date: "2026-01-07", dry_run: true });

        expect(JSON.stringify(preview)).toContain('"periodStart":"2026-01-01T00:00:00Z"');
    });

    it("still takes an explicit period and periodStart", async () => {
        const preview = await call(roleContext(OPEN, ownAccount([])), "clockify_approvals_submit", {
            period: "WEEKLY",
            periodStart: "2026-01-05T00:00:00Z",
            dry_run: true,
        });

        expect(JSON.stringify(preview)).toContain('"periodStart":"2026-01-05T00:00:00Z"');
    });
});

describe("the writes that stay with a manager or an admin", () => {
    it("names the rates switch when a rate on a task is refused, in either wording of Clockify", async () => {
        const ratesOff = () => new ClockifyApiError({ statusCode: 403, body: { message: "Action not allowed. Enable rates in your workspace settings.", code: 501 } });
        const TASK_ID = "5f0000000000000000000401";
        for (const rateKind of ["HOURLY", "COST"]) {
            for (const [refusal, code] of [[ratesOff, "feature_unavailable"], [forbidden, "auth_or_permission"]] as const) {
                const refuse = async () => {
                    throw refusal();
                };
                const refused = await callConfirmed(roleContext(OPEN, { tasks: { updateBillableRate: refuse, updateCostRate: refuse } }), "clockify_tasks_set_rate", {
                    projectId: PROJECT_ID,
                    taskId: TASK_ID,
                    rateKind,
                    amount: 75,
                });
                await teardown();

                expect(refused.error).toMatchObject({ code, status: 403 });
                expect(refused.recovery?.hint).toContain('"View hourly rates and amounts"');
                expect(refused.recovery?.hint).toContain("Project manager");
                expect(refused.recovery?.hint).toContain("Workspace settings > Roles & permissions");
                expect(refused.recovery?.hint).not.toContain("may not read or change tasks");
                expect(refused.recovery?.hint).not.toContain("supported workspace plan");
            }
        }
    });

    it("keeps the rates switch ahead of the task switch for a rate on a task", () => {
        expect(permissionHint("clockify_tasks_set_rate", { ...OPEN, onlyAdminsCreateTask: true })).toContain('"View hourly rates and amounts"');
    });

    it.each([
        ["clockify_tasks_delete", ["Ask the project's manager", "clockify_tasks_update", "DONE"], "public projects"],
        ["clockify_tags_update", ["Tags and clients", "owner or admin"], "API key"],
        ["clockify_tags_delete", ["Tags and clients", "owner or admin"], "API key"],
        ["clockify_clients_update", ["Tags and clients", "owner or admin"], "API key"],
        ["clockify_clients_delete", ["Tags and clients", "owner or admin"], "API key"],
        ["clockify_expenses_categories_create", ["expense category", "owner or admin", "clockify_expenses_categories_list"], "team manager"],
        ["clockify_expenses_create", ["Another user's expenses", '"Edit time and expenses for others"', "team manager", "Workspace settings > Roles & permissions"], "API key"],
        ["clockify_expenses_update", ["Another user's expenses", '"Edit time and expenses for others"'], "API key"],
        ["clockify_expenses_delete", ["Another user's expenses", '"Edit time and expenses for others"'], "API key"],
        ["clockify_approvals_update_state", ['"Approve timesheets"', '"Approve expenses"', "team manager", "project's manager", "clockify_approvals_submit submits your own"], "Only an owner, an admin or the user's team manager can see"],
        ["clockify_approvals_submit_for_user_with_type", ["submitted for another user", "team manager"], "Only an owner, an admin or the user's team manager can see"],
        ["clockify_time_off_balances_update", ["policies and balances", "owner or admin", "who approves the request"], "team manager can approve time off or manage policies"],
        ["clockify_time_off_policies_create", ["policies and balances", "owner or admin"], "team manager can approve time off or manage policies"],
    ])("explains a refused %s", (tool, phrases, absent) => {
        const hint = permissionHint(tool, OPEN) ?? "";

        for (const phrase of phrases) expect(hint).toContain(phrase);
        expect(hint).not.toContain(absent);
        expect(hint).toContain("clockify_status lists the SDK checks for this workspace.");
    });

    it("distinguishes a task deletion from permission to create tasks", () => {
        expect(permissionHint("clockify_tasks_delete", { ...OPEN, onlyAdminsCreateTask: true })).toContain("Ask the project's manager");
    });
});
