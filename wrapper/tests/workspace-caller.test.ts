import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { canPerform } from "../capabilities.js";
import { createClockifyClient } from "../create-client.js";
import { loadWorkspaceCaller, measuredRole, measuredRoles, readWorkspaceRoles } from "../workspace-access.js";

const recording = new URL("../../spec/evidence/cassettes/elevation/capabilities-sweep-full-baseline-20261214001756817.json", import.meta.url);
const data = JSON.parse(readFileSync(recording, "utf8")) as {
    rows: Array<{ role: string; operationId: string; response?: { id: string; workspaceSettings?: Record<string, unknown> } }>;
};
const workspace = data.rows.find(row => row.role === "member" && row.operationId === "getWorkspaceInfo")!.response!;
const user = { id: "me", email: "me@example.org" };
const active = { status: "ACTIVE", id: user.id, roles: [] };
const assignment = { membershipType: "WORKSPACE", targetId: workspace.id, membershipStatus: "ACTIVE" };
function local(...responses: unknown[]) {
    const queries: URL[] = [];
    const client = createClockifyClient({ apiKey: "mock", maxRetries: 0, fetch: async request => {
        const url = new URL(request instanceof Request ? request.url : String(request));
        queries.push(url);
        if (!responses.length) throw new Error("unexpected read");
        const body = responses.shift();
        return body instanceof Response ? body : Response.json(body);
    } });
    return { client, queries };
}

describe("workspace callers", () => {
    it("uses the signed-in member's complete settings for the same SDK decision", async () => {
        const { client, queries } = local(user, workspace, [{ id: "somebody" }, active]);
        const caller = await loadWorkspaceCaller(client, workspace.id);
        expect(caller.context).toEqual({ userId: user.id, role: "member", settings: workspace.workspaceSettings, plan: "TRIAL" });
        expect(queries.map(q => q.pathname)).toEqual(["/api/v1/user", "/api/v1/workspaces/" + workspace.id,
            "/api/v1/workspaces/" + workspace.id + "/users"]);
        expect(queries.at(-1)!.searchParams.get("include-roles")).toBe("true");
        expect(queries.at(-1)!.searchParams.get("email")).toBe(user.email);
        expect(client.workspace(workspace.id).withContext(caller.context).can("projects.create"))
            .toMatchObject({ evidence: "observed", status: "supported" });
    });

    it("retains plan exclusions with a hidden roster and makes no role claims", async () => {
        const { client, queries } = local({ id: user.id }, { ...workspace, featureSubscriptionType: "BASIC" },
            Response.json({ code: 501 }, { status: 403 }));
        const { context, roles } = await loadWorkspaceCaller(client, workspace.id);
        expect(roles).toBe("hidden");
        expect(context.role).toBeUndefined();
        expect(queries.at(-1)!.searchParams.has("email")).toBe(false);
        expect(canPerform("projects.create", context).status).toEqual("unknown");
        expect(canPerform("invoices.create", context)).toMatchObject({ status: "restricted", requiredPlan: "STANDARD" });
    });

    it("does not bind a partial identity, workspace or role assignment", async () => {
        const partial = (value: unknown) => Response.json(value, { status: 206 });
        await expect(loadWorkspaceCaller(local(partial(user), workspace, [active]).client, workspace.id)).rejects.toThrow("identify");
        await expect(loadWorkspaceCaller(local(user, partial(workspace), [active]).client, workspace.id)).rejects.toThrow("confirmed");
        const { client } = local(user, workspace, partial([active]));
        const caller = await loadWorkspaceCaller(client, workspace.id);
        expect(caller.roles).toBe("unknown");
        const ws = client.workspace(workspace.id).withContext(caller.context);
        expect(ws.can("projects.create").status).toBe("unknown");
        expect(ws.can("auditLogReport.search")).toMatchObject({ status: "restricted", evidence: "documented" });
    });

    it("keeps a role unknown when a filtered roster has another page", async () => {
        const page = Response.json([active], { headers: { "Last-Page": "false" } });
        const { client } = local(user, workspace, page);
        const { context } = await loadWorkspaceCaller(client, workspace.id);
        expect(context.role).toBeUndefined();
        expect(canPerform("projects.create", context).status).toBe("unknown");
    });

    it("does not bind another workspace, a missing caller or a failed roster call", async () => {
        await expect(loadWorkspaceCaller(local().client, " ")).rejects.toThrow("workspace ID");
        await expect(loadWorkspaceCaller(local({}).client, workspace.id)).rejects.toThrow("identify");
        for (const item of [{ ...workspace, id: "elsewhere" }, { ...workspace, workspaceSettings: [] },
            { ...workspace, featureSubscriptionType: null }]) {
            await expect(loadWorkspaceCaller(local(user, item).client, workspace.id)).rejects.toThrow("confirmed");
        }
        await expect(loadWorkspaceCaller(local(user, workspace, Response.json({}, { status: 503 })).client, workspace.id))
            .rejects.toMatchObject({ statusCode: 503 });
    });

    it("distinguishes a sole role from combined or additional grants on the matching user", () => {
        for (const [codes, expected] of [
            [[], "member"], [["WORKSPACE_OWN", "WORKSPACE_ADMIN"], "owner"], [["OWNER"], "owner"],
            [["TEAM_MANAGER"], "team_manager"], [["PROJECT_MANAGER"], "project_manager"],
            [["WORKSPACE_ADMIN"], "admin"], [["FINANCE_MANAGER"], undefined],
            [["TEAM_MANAGER", "PROJECT_MANAGER"], undefined], [["WORKSPACE_OWN", "TEAM_MANAGER"], undefined],
        ] as const) {
            const roles = readWorkspaceRoles([{ ...active, workspaceId: workspace.id, memberships: [assignment],
                roles: codes.map(role => ({ role, workspaceId: workspace.id, userId: user.id })) }], workspace.id, user.id);
            expect(roles).toEqual(codes);
            expect(measuredRole(roles)).toBe(expected);
        }
    });

    it("resolves every role of a user and rejects the list when one code is unrecognized", () => {
        for (const [codes, expected] of [
            [[], ["member"]], [["TEAM_MANAGER"], ["team_manager"]], [["PROJECT_MANAGER"], ["project_manager"]],
            [["WORKSPACE_ADMIN"], ["admin"]], [["WORKSPACE_OWN"], ["owner"]], [["OWNER", "WORKSPACE_ADMIN"], ["owner"]],
            [["TEAM_MANAGER", "PROJECT_MANAGER"], ["team_manager", "project_manager"]],
            [["WORKSPACE_ADMIN", "TEAM_MANAGER"], ["admin", "team_manager"]],
            [["WORKSPACE_OWN", "TEAM_MANAGER"], ["owner", "team_manager"]],
            [["TEAM_MANAGER", "TEAM_MANAGER"], undefined], [["WORKSPACE_OWN", "OWNER"], undefined],
            [["FINANCE_MANAGER"], undefined], [["TEAM_MANAGER", "FINANCE_MANAGER"], undefined], [["constructor"], undefined],
        ] as const) {
            expect(measuredRoles(codes)).toEqual(expected);
            const sole = measuredRole(codes);
            if (sole) expect(measuredRoles(codes)).toEqual([sole]);
        }
        expect(measuredRoles({ length: 0 } as string[])).toBeUndefined();
        expect(measuredRoles("hidden")).toBeUndefined();
        expect(measuredRoles("unknown")).toBeUndefined();
    });

    it.each([
        ["an admin", ["WORKSPACE_ADMIN"], { role: "admin" }],
        ["a team manager", ["TEAM_MANAGER"], { role: "team_manager" }],
        ["a team and project manager", ["TEAM_MANAGER", "PROJECT_MANAGER"], { roles: ["team_manager", "project_manager"] }],
        ["a manager with an unrecognized grant", ["TEAM_MANAGER", "FINANCE_MANAGER"], {}],
    ])("binds %s to either role or roles", async (_label, codes, held) => {
        const { client } = local(user, workspace, [{ ...active, roles: codes.map(role => ({ role })) }]);
        const caller = await loadWorkspaceCaller(client, workspace.id);
        expect(caller.roles).toEqual(codes);
        expect(caller.context).toEqual({ userId: user.id, settings: workspace.workspaceSettings, plan: "TRIAL", ...held });
    });

    it("answers a combined caller from both roles instead of rejecting the lookup", async () => {
        const { client } = local(user, workspace, [{ ...active, roles: [{ role: "TEAM_MANAGER" }, { role: "PROJECT_MANAGER" }] }]);
        const { context } = await loadWorkspaceCaller(client, workspace.id);
        const answer = client.workspace(workspace.id).withContext(context).can("projects.create");
        expect(answer.status).toBe("supported");
        expect(answer).toEqual(canPerform("projects.create", { ...context, tokenType: "apiKey" }));
    });

    it("keeps incomplete, inconsistent and out-of-scope assignments unknown", () => {
        const role = { role: "TEAM_MANAGER" };
        for (const row of [
            { roles: undefined }, { workspaceId: "elsewhere" }, { id: "other" }, { status: "INACTIVE" }, { memberships: "ACTIVE" }, { memberships: [null] },
            { memberships: [assignment, assignment] }, { memberships: [{ ...assignment, membershipStatus: "INACTIVE" }] },
            { memberships: [{ ...assignment, targetId: "elsewhere" }] }, { memberships: [{ ...assignment, userId: "other" }] },
            { roles: [{ ...role, userId: "other" }] }, { roles: [{ ...role, workspaceId: "elsewhere" }] },
            { roles: [{}] }, { roles: [{ role: " " }] }, { roles: [role, role] }, { roles: [null] },
        ]) expect(readWorkspaceRoles([{ ...active, ...row }], workspace.id, user.id)).toBe("unknown");
        for (const roster of [[active, active], null, [null], []]) {
            expect(readWorkspaceRoles(roster, workspace.id, user.id)).toBe("unknown");
        }
        expect(readWorkspaceRoles([active], "", user.id)).toBe("unknown");
        expect(readWorkspaceRoles([active], workspace.id, "")).toBe("unknown");
    });
});
