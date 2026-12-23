import { describe, expect, it } from "vitest";

import { twinCli } from "./twin-cli.js";

// Commands that gave a person the wrong rows or a false sentence with exit 0, each run as that person ran it.

describe("expenses", () => {
    it("lists the expenses of one person, and says whose it lists without a name", async () => {
        const { twin, client, cli } = twinCli();
        const asked: unknown[] = [];
        client.expenses.list = ((request: unknown) => {
            asked.push(request);
            return Promise.resolve({ expenses: { expenses: [], count: 0 } });
        }) as unknown as typeof client.expenses.list;

        await cli("expenses", "list", "--user", "u-2", "--json");
        await cli("expenses", "list", "--json");

        expect(asked).toMatchObject([{ workspaceId: twin.workspaceId, "user-id": "u-2" }, { workspaceId: twin.workspaceId }]);
        expect(asked[1]).not.toHaveProperty("user-id");
    });

    it.each([
        ["another person", "u-2", ["USER", "AMOUNT", "CATEGORY", "DATE"]],
        ["the same person", "u-1", ["AMOUNT", "CATEGORY", "DATE"]],
    ])("names the user as a change only for %s", async (_, user, fields) => {
        const { client, cli } = twinCli();
        const sent: { changeFields?: string[] }[] = [];
        client.expenses.get = (() => Promise.resolve({ id: "e-1", userId: "u-1" })) as unknown as typeof client.expenses.get;
        client.expenses.update = ((request: { changeFields?: string[] }) => {
            sent.push(request);
            return Promise.resolve({ id: "e-1" });
        }) as unknown as typeof client.expenses.update;

        const { code } = await cli("expenses", "update", "e-1", "--amount", "10", "--category", "cat-1", "--date", "2026-06-01", "--user", user);

        expect(code).toBe(0);
        expect([...(sent[0]?.changeFields ?? [])].sort()).toEqual([...fields].sort());
    });
});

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
