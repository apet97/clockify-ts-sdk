import { describe, expect, it } from "vitest";

import { twinCli } from "./twin-cli.js";

// Commands that gave a person the wrong rows or a false sentence with exit 0, each run as that person ran it.

describe("a name of an archived record", () => {
    it.each([["project", "projects"], ["client", "clients"]] as const)("%s: says so and gives the ID", async (noun, resource) => {
        const { twin, client, cli } = twinCli();
        const { workspaceId } = twin;
        const { id } = await client[resource].create({ workspaceId, body: { name: "Old Website" } });
        if (resource === "projects") await client.projects.update({ workspaceId, projectId: id, body: { name: "Old Website", archived: true } } as never);
        else await client.clients.update({ workspaceId, clientId: id, body: { name: "Old Website" }, archived: true } as never);

        const { code, err } = await cli("reports", "summary", "--from", "2026-01-01", "--to", "2026-12-31", `--${noun}`, "Old Website", "--json");

        expect(code).toBe(1);
        expect(JSON.parse(err)).toMatchObject({ code: "not_found", error: expect.stringMatching(/is archived/) as string, recovery: expect.stringContaining(String(id)) as string });
    });
});
