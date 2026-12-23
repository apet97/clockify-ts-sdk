import { describe, expect, it } from "vitest";

import { session } from "./twin-session.js";

describe("a workspace that changes while the MCP server runs", () => {
    it.each(["clockify_projects_update", "clockify_api_projects_update"])("%s keeps a private project private after the upgrade from Free", async (tool) => {
        const { twin, client, workspaceId, call, write, sent } = await session({ plan: "FREE" });
        await call("clockify_status", {});
        twin.configure({ plan: "PRO" });
        const { id: projectId } = await write("clockify_projects_create", { name: "Layoffs", isPublic: false }) as { id: string };

        await write(tool, tool === "clockify_projects_update" ? { projectId, color: "#FF0000" } : { path: { projectId }, body: { color: "#FF0000" } });

        expect(sent.at(-1)?.body).toMatchObject({ color: "#FF0000", isPublic: false });
        expect(await client.projects.get({ workspaceId, projectId })).toMatchObject({ public: false });
    });

    it("clockify_projects_update makes a project private after the upgrade from Free", async () => {
        const { twin, call, write } = await session({ plan: "FREE" });
        await call("clockify_status", {});
        twin.configure({ plan: "PRO" });
        const { id: projectId } = await write("clockify_projects_create", { name: "Layoffs" }) as { id: string };

        expect(await write("clockify_projects_update", { projectId, isPublic: false })).toMatchObject({ public: false });
    });

    it("clockify_projects_update renames a private project after the downgrade to Free, and says that it is public now", async () => {
        const { twin, call, write, warnings } = await session({ plan: "PRO" });
        await call("clockify_status", {});
        const { id: projectId } = await write("clockify_projects_create", { name: "Layoffs", isPublic: false }) as { id: string };
        twin.configure({ plan: "FREE" });

        expect(await write("clockify_projects_update", { projectId, name: "Restructuring" })).toMatchObject({ name: "Restructuring", public: true });
        expect(warnings).toEqual(["project_made_public"]);

        await write("clockify_projects_update", { projectId, name: "Reorganization" });
        expect(warnings).toHaveLength(1);
    });

    it("clockify_approvals_submit takes the approval period that an admin has just set", async () => {
        const every = (approvalPeriod: string) => {
            const approval = { approvalEnabled: true, approvalPeriod, approvalRoles: ["ADMIN"] };
            return { approvalSettings: approval, expenseApprovalSettings: approval };
        };
        const { twin, call, sent, write } = await session({ plan: "PRO", decisions: "model", settings: every("WEEKLY") });
        await call("clockify_status", {});
        twin.configure({ settings: every("MONTHLY") });

        await write("clockify_approvals_submit", { date: "2026-12-14" });

        expect(JSON.stringify(sent.at(-1)?.body)).toContain('"period":"MONTHLY"');
        expect(JSON.stringify(sent.at(-1)?.body)).toContain('"periodStart":"2026-12-01');
    });
});
