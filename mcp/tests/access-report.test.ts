import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { accessReport, type WorkspaceAccess } from "../src/role-access.js";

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
    it("lets a project manager approve when Approve timesheets is given to project managers", () => {
        const report = accessReport(["PROJECT_MANAGER"], toProjectManagers);
        const [approval] = about(report, /approve .*timesheets/);
        expect(approval).toMatchObject({ state: "allowed", source: "matrix:approval.approve_other_switch_on" });
        expect(approval!.text).toContain("projects you manage");
        expect(report.cannot.join(" ")).not.toMatch(/approve .*timesheets/);
    });

    it("does not let a team manager approve when Approve timesheets is given to project managers", () => {
        const report = accessReport(["TEAM_MANAGER"], toProjectManagers);
        expect(about(report, /approve .*timesheets/).map((statement) => statement.state)).toEqual(["denied"]);
        expect(report.can.join(" ")).not.toMatch(/approve .*timesheets/);
    });

    it("lets a team manager approve the timesheets of the users they manage when it is theirs", () => {
        const report = accessReport(["TEAM_MANAGER"], toTeamManagers);
        const [approval] = about(report, /approve .*timesheets/);
        expect(approval).toMatchObject({ state: "allowed" });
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
});
