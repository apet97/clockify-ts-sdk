import fs from "node:fs";
import path from "node:path";

import { canPerform } from "@apet97/clockify115-sdk/capabilities";
import { describe, expect, it } from "vitest";

import { accessReport } from "../src/capability-report.js";
import { type WorkspaceAccess } from "../src/workspace-diagnostics.js";

const ROOT = path.resolve(import.meta.dirname, "../..");
const MATRIX = JSON.parse(fs.readFileSync(path.join(ROOT, "spec/evidence/role-access-matrix.json"), "utf8")) as { rows: Array<{ case: string }> };
const DOC = fs.readFileSync(path.join(ROOT, "docs/roles-and-permissions.md"), "utf8");
const anchors = new Set(
    [...DOC.matchAll(/^#{2,3} (.+)$/gm)].map(([, heading]) =>
        heading!.toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, "").trim().replace(/\s+/g, "-"),
    ),
);
const cases = new Set(MATRIX.rows.map((row) => row.case));

const OPEN: WorkspaceAccess = {
    requiredFields: [],
    adminOnlyPages: [],
    onlyAdminsCreateProject: false,
    onlyAdminsCreateTask: false,
    onlyAdminsCreateTag: false,
    onlyAdminsSeeAllTimeEntries: false,
    onlyAdminsSeeBillableRates: false,
};
const toProjectManagers = { ...OPEN, approvalRoles: ["PROJECT_MANAGER", "ADMIN"] } as WorkspaceAccess;
const toTeamManagers = { ...OPEN, approvalRoles: ["TEAM_MANAGER", "ADMIN"] } as WorkspaceAccess;

type Statement = { state: string; text: string; source: string };
const statementsOf = (report: unknown) => (report as { statements: Statement[] }).statements;
const about = (report: unknown, pattern: RegExp) => statementsOf(report).filter((statement) => pattern.test(statement.text));

describe("the access report", () => {
    it("shows the project approval scope without inferring authority from an approval role", () => {
        const report = accessReport(["PROJECT_MANAGER"], toProjectManagers);
        const [approval] = about(report, /approve .*timesheets/);
        expect(approval).toMatchObject({ state: "unknown", source: "docs:measured-answers", evidence: "none", action: "approvals.updateStatus" });
        expect(approval!.text).toContain("projects you manage");
        expect(report.cannot.join(" ")).not.toMatch(/approve .*timesheets/);
    });

    it("identifies the configured project approval role without promoting the team manager", () => {
        const report = accessReport(["TEAM_MANAGER"], toProjectManagers);
        expect(about(report, /approve .*timesheets/)).toMatchObject([
            { state: "unknown", evidence: "none", text: expect.stringContaining("configured role project manager") },
        ]);
        expect(report.can.join(" ")).not.toMatch(/approve .*timesheets/);
    });

    it("separates the configured team approval role from a supported API operation", () => {
        const report = accessReport(["TEAM_MANAGER"], toTeamManagers);
        const [approval] = about(report, /approve .*timesheets/);
        expect(approval).toMatchObject({ state: "unknown", action: "approvals.updateStatus", evidence: "none" });
        expect(report.can).not.toContain(approval!.text);
        expect(approval!.text).toContain("users you manage");
    });

    it("makes the approval conditional when the workspace does not say which role holds it", () => {
        const report = accessReport(["PROJECT_MANAGER"], OPEN);
        expect(about(report, /approve .*timesheets/).map((statement) => statement.state)).toEqual(["conditional"]);
    });

    it("says unknown, not cannot, when the role is not known", () => {
        const report = accessReport("unknown", OPEN);
        expect(report.cannot).toEqual([]);
        expect(about(report, /approve .*timesheets/).map((statement) => statement.state)).toEqual(["unknown"]);
        expect(about(report, /invoices/).map((statement) => statement.state)).toEqual(["unknown"]);
    });

    it("does not tie a workspace-wide switch to this caller's role", () => {
        const report = accessReport([], { ...OPEN, onlyAdminsCreateProject: true, onlyAdminsSeeBillableRates: true });
        for (const setting of ["Create projects and clients", "View hourly rates and amounts"]) {
            const limit = report.limits.find((candidate) => candidate.setting === setting) as { effect: string; state?: string } | undefined;
            expect(limit?.state).toBe("conditional");
            expect(limit?.effect).toMatch(/where it is off/i);
        }
    });

    it("keeps the scope of Their own only for a manager", () => {
        const teamManager = accessReport(["TEAM_MANAGER"], { ...OPEN, onlyAdminsSeeAllTimeEntries: true });
        const projectManager = accessReport(["PROJECT_MANAGER"], { ...OPEN, onlyAdminsSeeAllTimeEntries: true });
        const effect = (report: ReturnType<typeof accessReport>) => report.limits.find((limit) => limit.setting.startsWith("Whose time"))?.effect ?? "";
        expect(effect(teamManager)).toContain("users you manage");
        expect(effect(teamManager)).not.toContain("only your own time");
        expect(effect(projectManager)).toContain("projects you manage");
    });

    it.each([
        ["a member", [] as string[], OPEN],
        ["a project manager", ["PROJECT_MANAGER"], toProjectManagers],
        ["a team manager", ["TEAM_MANAGER"], { ...toTeamManagers, managersEditTeamTime: true, onlyAdminsSeeAllTimeEntries: true, onlyAdminsCreateTask: true }],
        ["a hidden role", "hidden" as const, OPEN],
        ["an unknown role", "unknown" as const, OPEN],
    ])("traces every statement for %s to a matrix row or a heading of the roles page", (_label, roles, access) => {
        const report = accessReport(roles as string[] | "hidden" | "unknown", access);
        const sources = [...statementsOf(report).map((statement) => statement.source), ...report.limits.map((limit) => (limit as { source?: string }).source ?? "")];
        for (const source of sources) {
            const [kind, name] = source.split(":");
            if (kind === "matrix") expect(cases, source).toContain(name);
            else expect(kind === "docs" && anchors.has(name!), source).toBe(true);
        }
        expect(statementsOf(report).map((statement) => statement.text).sort()).toEqual(
            [...report.can, ...report.cannot, ...statementsOf(report).filter((s) => s.state === "conditional" || s.state === "unknown").map((s) => s.text)].sort(),
        );
    });

    describe("for a team manager who is also a project manager", () => {
        const BOTH = ["TEAM_MANAGER", "PROJECT_MANAGER"];
        const run = JSON.parse(fs.readFileSync(path.join(ROOT,
            "spec/evidence/cassettes/elevation/capabilities-sweep-full-baseline-20261214001756817.json"), "utf8")) as {
            rows: Array<{ role: string; operationId: string; response?: { workspaceSettings?: Record<string, unknown> } }>;
        };
        const settings = run.rows.find((row) => row.role === "team_manager" && row.operationId === "getWorkspaceInfo")!.response!.workspaceSettings!;
        const facts = { plan: "TRIAL", userId: "me", settings: { ...settings, expensesEnabled: false, breakSettings: { breaksEnabled: false } } };

        it("gives the SDK's combined answer, its rule and its recordings", () => {
            const report = accessReport(BOTH, OPEN, facts);
            for (const statement of report.statements) {
                const answer = canPerform(statement.action, { ...facts, tokenType: "apiKey", roles: ["team_manager", "project_manager"],
                    ...(statement.entity && { entity: statement.entity }) });
                expect(answer.reason ?? "").not.toMatch(/role or roles|unrecognized role/);
                expect(statement).toMatchObject({ evidence: answer.evidence, combinedRoles: ["team_manager", "project_manager"] });
                if (answer.evidence !== "derived") continue;
                expect(statement).toMatchObject({ state: "denied", rule: answer.rule, derivedFrom: answer.derivedFrom.slice(0, 3) });
            }
            expect(new Set(report.statements.map(({ rule }) => rule))).toEqual(new Set([undefined, "disabled-module", "refused-role"]));
        });

        it("adds the hints of both roles and leaves managed records conditional", () => {
            const report = accessReport(BOTH, { ...OPEN, managersEditTeamTime: false });
            expect(about(report, /add time for a user you manage/)).toMatchObject([{ state: "conditional" }]);
            expect(about(report, /create tasks on an active public project you manage/)).toMatchObject([{ state: "conditional" }]);
            expect(report.limits.filter(({ state }) => state === "applies").map(({ effect }) => effect).join(" ")).toContain("team manager switch");
            expect(about(accessReport(BOTH, toTeamManagers), /approve .*timesheets for users you manage \(/)).toHaveLength(1);
            expect(about(accessReport(BOTH, toProjectManagers), /approve .*timesheets on projects you manage \(/)).toHaveLength(1);
            const either = { ...OPEN, approvalRoles: ["TEAM_MANAGER", "PROJECT_MANAGER"] };
            expect(about(accessReport(BOTH, either), /for users you manage or on projects you manage/)).toHaveLength(1);
        });

        it("does not narrow an admin to the records a manager role covers", () => {
            const report = accessReport(["WORKSPACE_ADMIN", "TEAM_MANAGER"], toTeamManagers);
            expect(about(report, /users? you manage/)).toEqual([]);
            expect(about(report, /a project you do not manage/)).toEqual([]);
        });

        it("keeps the admin's derived expense denial beside the team manager's observation", () => {
            const context = { plan: "TRIAL", settings: { ...settings, expensesEnabled: false } };
            const report = accessReport(["WORKSPACE_ADMIN", "TEAM_MANAGER"], OPEN, context);
            const expense = report.statements.find(({ action }) => action === "expenses.create")!;
            const answer = canPerform("expenses.create", { ...context, tokenType: "apiKey", roles: ["admin", "team_manager"],
                entity: expense.entity! });
            expect(expense).toMatchObject({ state: "denied", evidence: "inferred", source: answer.source, combinedEvidence: {
                admin: { evidence: "derived", derivedRule: "disabled-module", derivedFrom: answer.match.combinedEvidence!["admin"]!.derivedFrom },
                team_manager: { evidence: "observed", source: answer.match.combinedEvidence!["team_manager"]!.source },
            } });
            expect(expense.combinedEvidence!["admin"]!.derivedFrom).toHaveLength(2);
            expect(expense).not.toHaveProperty("rule");
        });

        it("uses the measured roles for the label and retains the original codes", () => {
            const roles = ["OWNER", "WORKSPACE_ADMIN", "TEAM_MANAGER"];
            const report = accessReport(roles, OPEN, facts);
            expect(report).toMatchObject({ role: "owner and team manager", roles, admin: true });
            for (const statement of report.statements) expect(statement.combinedRoles).toEqual(["owner", "team_manager"]);
        });

        it("makes no claim for a combination with an unrecognized role", () => {
            const report = accessReport([...BOTH, "FINANCE_MANAGER"], OPEN, facts);
            expect(report.can).toEqual([]);
            for (const statement of report.statements) expect(statement).not.toHaveProperty("combinedRoles");
        });

        it("adds nothing to the statements of a single role", () => {
            for (const statement of accessReport(["TEAM_MANAGER"], OPEN, facts).statements) expect(statement).not.toHaveProperty("combinedRoles");
        });
    });
});
