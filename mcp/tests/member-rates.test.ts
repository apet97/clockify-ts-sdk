import { describe, expect, it } from "vitest";

import { riskForTool } from "../src/tool-risk.js";

import { session, type Json } from "./twin-session.js";

// Clockify answers these calls with a whole workspace or project, and with the rates of every member in it
// (live-open-person-rate.json). The answer of a tool goes to a chat and to a model provider.

const RATE = 98_765;

async function team() {
    const run = await session({ decisions: "model" });
    const { client, workspaceId, twin } = run;
    const other = twin.userId, one = twin.state.users.map(({ id }) => String(id)).find((id) => id !== other)!;
    const projectId = (await client.projects.create({ workspaceId, name: "Website" })).id!;
    await client.projects.updateMemberships({ workspaceId, projectId, memberships: [{ userId: one }, { userId: other }] });
    for (const userId of [one, other]) await client.projects.updateUserHourlyRate({ workspaceId, projectId, userId, amount: RATE });
    await client.workspaces.updateUserHourlyRate({ workspaceId, userId: other, amount: RATE });
    return { ...run, one, other, projectId };
}

describe("a change of one person", () => {
    it.each([
        ["clockify_users_set_member_rate", { rateKind: "HOURLY", amount: 80 }, { hourlyRate: { amount: 8000 } }],
        ["clockify_users_set_status", { status: "INACTIVE" }, { status: "INACTIVE" }],
        ["clockify_projects_set_member_rate", { rateKind: "HOURLY", amount: 80 }, { hourlyRate: { amount: 8000 } }],
    ])("answers %s with that person and nobody else", async (tool, args, stored) => {
        const { confirmed, one, other, projectId } = await team();
        const done = await confirmed(tool, { ...args, userId: one, ...(tool.includes("projects") && { projectId }) });
        expect(done.isError, done.text).toBe(false);
        expect(done.data).toMatchObject({ userId: one, ...stored });
        expect(done.text).not.toContain(other);
        expect(done.text).not.toContain(String(RATE));
    });
});

describe("a call that is not about the members", () => {
    it.each([
        ["clockify_workspace_settings", {}, "clockify_api_workspaces_get"],
        ["clockify_projects_list", {}, "clockify_projects_memberships_list"],
        ["clockify_projects_get", {}, "clockify_projects_memberships_list"],
        ["clockify_projects_update", { note: "New" }, "clockify_projects_memberships_list"],
        ["clockify_projects_estimates_update", { timeEstimate: "PT40H" }, "clockify_projects_memberships_list"],
        ["clockify_projects_templates_mark", { isTemplate: true }, "clockify_projects_memberships_list"],
        ["clockify_create_work_package", { project: "Website" }, undefined],
    ] as const)("answers %s without their rates and says where they are", async (tool, args, where) => {
        const { call, confirmed, projectId } = await team();
        const names = /_get$|_update$|_mark$/.test(tool);
        const done = await (riskForTool(tool) === "read" ? call : confirmed)(tool, { ...args, ...(names && { projectId }) });
        expect(done.isError, done.text).toBe(false);
        expect(done.text).not.toContain(String(RATE));
        if (where) expect((JSON.parse(done.text) as { meta: Json }).meta.leftOut).toContain(where);
    });

    it("still gives the rates to a call that asks for the members", async () => {
        const { call, one, other, projectId } = await team();
        const { text, data } = await call("clockify_projects_memberships_list", { projectId });
        expect(data.memberships).toHaveLength(2);
        for (const userId of [one, other]) expect(data.memberships).toContainEqual(expect.objectContaining({ userId, hourlyRate: { amount: RATE, currency: "USD" } }));
        expect((await call("clockify_api_workspaces_get", {})).text).toContain(String(RATE));
        expect(text).not.toContain("leftOut");
    });
});
