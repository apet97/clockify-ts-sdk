import { describe, expect, it } from "vitest";

import { checkRole } from "../index.js";

// The developer workspace's recorded role settings (spec/evidence/role-rows/settings-baseline.json).
const dev = {
    onlyAdminsCreateProject: true, onlyAdminsCreateTag: false, onlyAdminsCreateTask: false,
    onlyAdminsSeeBillableRates: true, timeTrackingMode: "DEFAULT", lockTimeEntries: null,
};

describe("checkRole", () => {
    it("blocks project managers creating projects when onlyAdminsCreateProject holds, whatever the UI switch says", () => {
        const result = checkRole("createNewProject", "project_manager",
            { ...dev, entityCreationPermissions: { whoCanCreateProjectsAndClients: "ADMINS_AND_PROJECT_MANAGERS" } });
        expect(result.ok).toBe(false);
        expect(result.denial).toMatchObject({ status: 403, code: 501 });
        expect(result.source).toMatch(/^spec\/evidence\/role-rows\/settings-one\.json#\/rows\/\d+$/);
    });

    it("passes admin and owner in a locked period and refuses a member with code 1003", () => {
        const locked = { ...dev, lockTimeEntries: "2026-12-20T00:00:00Z" };
        expect(checkRole("createTimeEntry", "owner", locked).ok).toBe(true);
        expect(checkRole("createTimeEntry", "admin", locked).ok).toBe(true);
        expect(checkRole("createTimeEntry", "member", locked).denial?.code).toBe(1003);
    });

    it("refuses the owner too under force timer", () => {
        expect(checkRole("createTimeEntry", "owner", { ...dev, timeTrackingMode: "STOPWATCH_ONLY" }).denial)
            .toMatchObject({ status: 403, code: 4030 });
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
