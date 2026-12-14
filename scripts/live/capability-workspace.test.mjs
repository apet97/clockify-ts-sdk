import assert from "node:assert/strict";
import test from "node:test";

import { workspaceProjection } from "./capability-workspace.mjs";
import { confirmSettings, projectEvidence } from "./elevation.mjs";

const { clean } = projectEvidence("000000000000000000000001");
const project = (raw) => workspaceProjection(raw, clean);

test("a settings receipt keeps typed controls and discards private workspace data", () => {
    const data = {
        forceDescription: false, activeBillableHours: true, workCapacity: "PT7H30M",
        workingDays: ["MONDAY", "FRIDAY"], companyAddress: "private", taskLabel: "internal",
        breakSettings: { breaksEnabled: true, defaultBreakEntities: { projectId: "private" } },
        timeOff: { active: true, regularUserCanSeeOtherUsersTimeOff: false, showDefaultPoliciesMessageToUsers: ["private"] },
        schedulingSettings: { enabled: true, everyoneCanSeeAllAssignments: false, whoCanCreateAssignments: "ADMINS" },
        auditLogSettings: { projectStartedRecording: "private", projectAuditing: false },
        expenseApprovalSettings: { approvalPeriod: "WEEKLY", approvalRoles: ["TEAM_MANAGER", "ADMIN"] },
        round: { round: "Round to nearest", minutes: "15" },
    };
    assert.deepEqual(project(data), {
        forceDescription: false, activeBillableHours: true, workCapacity: "PT7H30M", workingDays: ["FRIDAY", "MONDAY"],
        breakSettings: { breaksEnabled: true }, timeOff: { active: true, regularUserCanSeeOtherUsersTimeOff: false },
        schedulingSettings: { enabled: true, everyoneCanSeeAllAssignments: false, whoCanCreateAssignments: "ADMINS" },
        auditLogSettings: { projectAuditing: false }, round: { round: "Round to nearest", minutes: "15" },
        expenseApprovalSettings: { approvalPeriod: "WEEKLY", approvalRoles: ["ADMIN", "TEAM_MANAGER"] },
    });
    assert.deepEqual(data.workingDays, ["MONDAY", "FRIDAY"]);
    assert.deepEqual(data.expenseApprovalSettings.approvalRoles, ["TEAM_MANAGER", "ADMIN"]);
});

test("unexpected setting shapes and hidden strings cannot pass the experiment's redaction check", () => {
    const untrusted = ["private", { value: "private" }];
    const result = project({
        activeBillableHours: untrusted, numberFormat: untrusted, workCapacity: untrusted,
        round: { minutes: untrusted, round: "private" }, schedulingSettings: untrusted,
        workingDays: untrusted, expenseApprovalSettings: { approvalRoles: untrusted },
        timeOff: { active: untrusted }, kioskAuthType: null,
    });
    assert.doesNotMatch(JSON.stringify(result), /private/);
    assert.equal(result.kioskAuthType, null);
    assert.equal(result.expenseApprovalSettings.approvalRoles, "redacted");
    assert.equal(result.timeOff.active, "redacted");
    assert.equal(result.workCapacity, "redacted");
    assert.equal(result.workingDays, "redacted");
    assert.equal(result.schedulingSettings, "redacted");
    assert.deepEqual(result.round, { round: "redacted", minutes: "redacted" });
});

test("a reordered set is stable but an approval role or a dashboard change stops the run", () => {
    const settings = {
        onlyAdminsSeeDashboard: false, workingDays: ["MONDAY", "FRIDAY"],
        expenseApprovalSettings: { approvalRoles: ["TEAM_MANAGER", "ADMIN"] },
    };
    const workspace = { id: "test", featureSubscriptionType: "TRIAL", workspaceSettings: settings };
    const after = structuredClone(workspace);
    after.workspaceSettings.workingDays.reverse();
    after.workspaceSettings.expenseApprovalSettings.approvalRoles.reverse();
    confirmSettings({ workspace, project }, after);
    after.workspaceSettings.onlyAdminsSeeDashboard = true;
    assert.throws(() => confirmSettings({ workspace, project }, after), /settings_changed/);
    after.workspaceSettings.onlyAdminsSeeDashboard = false;
    after.workspaceSettings.expenseApprovalSettings.approvalRoles.pop();
    assert.throws(() => confirmSettings({ workspace, project }, after), /settings_changed/);
});
