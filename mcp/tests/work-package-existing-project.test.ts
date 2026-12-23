import { expect, it } from "vitest";

import { session } from "./twin-session.js";

const start = async () => {
    const { client, workspaceId, call } = await session();
    const { id: clientId } = await client.clients.create({ workspaceId, name: "Acme" }) as { id: string };
    const { id: projectId } = await client.projects.create({ workspaceId, name: "Website", billable: false, isPublic: true, color: "#009688", clientId }) as { id: string };
    const create = async (args: Record<string, unknown>) => {
        const receipt = await call("clockify_create_work_package", args);
        expect(receipt.isError, receipt.text).toBe(false);
        const { warnings = [], ids } = JSON.parse(receipt.text) as { warnings?: { code: string; message: string }[]; ids: Record<string, string> };
        return { warnings: warnings.filter(({ code }) => code === "project_not_changed").map(({ message }) => message), ids };
    };
    const clients = async () => (await client.clients.list({ workspaceId })).map(({ name }) => name);
    return { clientId, projectId, create, clients };
};
const other = { billable: true, is_public: false, color: "#FF0000" };

it.each(["project", "project_id"])("says what a project given by %s keeps", async (by) => {
    const { projectId, create } = await start();
    const { warnings } = await create({ ...(by === "project" ? { project: "Website" } : { project_id: projectId }), ...other });
    expect(warnings).toEqual([expect.stringContaining("keeps billable: false, is_public: true, color: #009688.")]);
});

it("says nothing when the project is as asked", async () => {
    const { clientId, projectId, create } = await start();
    const same = { billable: false, is_public: true, color: "#009688" };
    expect((await create({ project: "Website", client: "Acme", ...same })).warnings).toEqual([]);
    expect(await create({ project_id: projectId, client: "acme", ...same })).toMatchObject({ warnings: [], ids: { clientId } });
});

it("creates no client beside a project_id, and names the client that the project has", async () => {
    const { clientId, projectId, create, clients } = await start();
    const { warnings, ids } = await create({ project_id: projectId, client: "Zeta" });
    expect(warnings).toEqual([expect.stringContaining("keeps client: Acme.")]);
    expect(ids.clientId).toBe(clientId);
    expect(await clients()).not.toContain("Zeta");
});
