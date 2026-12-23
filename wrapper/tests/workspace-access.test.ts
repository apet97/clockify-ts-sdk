import path from "node:path";

import { describe, expect, it } from "vitest";

import { createMockClockifyServer } from "../../scripts/mock-clockify-server.mjs";
import { createClockifyClient } from "../create-client.js";
import { entryLacks } from "../timer.js";
import { readWorkspaceAccess } from "../workspace-access.js";

describe("workspace permission diagnostics", () => {
    it("reads the member's required fields and the separate approval switches from a workspace response", async () => {
        const matrix = path.resolve(import.meta.dirname, "../../spec/evidence/role-access-matrix.json");
        const mock = createMockClockifyServer({ roleProfile: { role: "member", profile: "b", matrix } });
        try {
            const client = createClockifyClient({ apiKey: "mock", environment: await mock.listen(), maxRetries: 0 });
            const access = readWorkspaceAccess(await client.workspaces.get({ workspaceId: mock.workspaceId }));
            expect(access).toMatchObject({
                adminOnlyPages: ["PROJECT"],
                approvalEnabled: true,
                approvalPeriod: "WEEKLY",
                approvalRoles: ["TEAM_MANAGER", "ADMIN"],
                expenseApprovalRoles: ["TEAM_MANAGER", "ADMIN"],
                managersEditTeamTime: false,
                everyoneSeesAssignments: false,
                weekStart: "MONDAY",
            });
            expect(access?.expenseApprovalEnabled).toBeUndefined();
            expect(entryLacks(access!.requiredFields, { projectId: "selected" })).toEqual(["task"]);
        } finally {
            await mock.close();
        }
    });

    it("distinguishes missing settings, an unreported task switch and an explicit false", () => {
        expect(readWorkspaceAccess(null)).toBeUndefined();
        expect(readWorkspaceAccess({ workspaceSettings: "hidden" })).toBeUndefined();
        const partial = readWorkspaceAccess({ workspaceSettings: { onlyAdminsCreateTask: "false" } });
        expect(partial?.onlyAdminsCreateTaskKnown).toBe(false);
        expect(partial?.approvalEnabled).toBeUndefined();
        expect(partial?.approvalRoles).toBeUndefined();
        expect(partial?.managersEditTeamTime).toBeUndefined();
        expect(partial?.everyoneSeesAssignments).toBeUndefined();
        const known = readWorkspaceAccess({ workspaceSettings: { onlyAdminsCreateTask: false } });
        expect(known).toMatchObject({ onlyAdminsCreateTaskKnown: true, onlyAdminsCreateTask: false });
    });

    it("keeps explicit denials and discards stale approval periods and non-string page or role names", () => {
        const settings = {
            adminOnlyPages: ["TEAM", false, "REPORTS"],
            onlyAdminsCreateProject: true,
            onlyAdminsCreateTag: true,
            onlyAdminsCreateTask: true,
            onlyAdminsSeeAllTimeEntries: true,
            onlyAdminsSeeBillableRates: true,
            forceDescription: "true",
            forceTags: true,
            canManagerEditUsersTime: true,
            schedulingSettings: { everyoneCanSeeAllAssignments: true },
            approvalSettings: { approvalEnabled: false, approvalPeriod: "WEEKLY", approvalRoles: ["ADMIN", null] },
            expenseApprovalSettings: { approvalEnabled: false, approvalPeriod: "MONTHLY", approvalRoles: [] },
        };
        const access = readWorkspaceAccess({ workspaceSettings: settings });
        expect(access?.approvalPeriod).toBeUndefined();
        expect(access).toMatchObject({
            expenseApprovalPeriod: "MONTHLY",
            adminOnlyPages: ["TEAM", "REPORTS"],
            requiredFields: ["tag"],
            onlyAdminsCreateProject: true,
            onlyAdminsCreateTag: true,
            onlyAdminsCreateTask: true,
            onlyAdminsSeeAllTimeEntries: true,
            onlyAdminsSeeBillableRates: true,
            managersEditTeamTime: true,
            everyoneSeesAssignments: true,
            approvalEnabled: false,
            approvalRoles: ["ADMIN"],
            expenseApprovalEnabled: false,
            expenseApprovalRoles: [],
        });
    });
});
