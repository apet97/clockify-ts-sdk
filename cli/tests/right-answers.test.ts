import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { ClockifyApiError, ClockifyConnectionError } from "@apet97/clockify115-sdk";
import { describe, expect, it, vi } from "vitest";

import { twinCli } from "./twin-cli.js";

// Commands that gave a person the wrong rows or a false sentence with exit 0, each run as that person ran it.

const json = ({ out }: { out: string }) => JSON.parse(out) as Record<string, unknown>[];

describe("expenses", () => {
    it("lists the expenses of one person, and says whose it lists without a name", async () => {
        const { twin, client, cli } = twinCli();
        const asked: unknown[] = [];
        client.expenses.list = ((request: unknown) => {
            asked.push(request);
            return Promise.resolve({ expenses: { expenses: [], count: 0 } });
        }) as unknown as typeof client.expenses.list;

        await cli("expenses", "list", "--user", "0000000000000000000000a1", "--json");
        await cli("expenses", "list", "--json");

        expect(asked).toMatchObject([{ workspaceId: twin.workspaceId, "user-id": "0000000000000000000000a1" }, { workspaceId: twin.workspaceId }]);
        expect(asked[1]).not.toHaveProperty("user-id");
    });

    it.each([
        ["another person", false, ["USER", "AMOUNT", "CATEGORY", "DATE"]],
        ["the same person", true, ["AMOUNT", "CATEGORY", "DATE"]],
    ])("update gives the expense to %s, and names the user as a change only for a move", async (_, same, fields) => {
        const { twin, client, cli } = twinCli();
        const { workspaceId } = twin;
        const people = await client.users.list({ workspaceId, "include-roles": false });
        const user = people.find(({ id }) => (id === twin.userId) === same)?.id ?? "";
        const { categories } = await client.expenseCategories.list({ workspaceId }) as { categories: { id: string }[] };
        const values = ["--amount", "10", "--category", categories[0]?.id ?? "", "--date", "2026-06-01"];
        const { id } = JSON.parse((await cli("expenses", "create", ...values, "--json")).out) as { id: string };
        const update = vi.spyOn(client.expenses, "update");

        expect(await cli("expenses", "update", id, ...values, "--user", user)).toMatchObject({ code: 0 });

        const sent = update.mock.calls[0]?.[0] as { changeFields?: string[] };
        expect([...(sent.changeFields ?? [])].sort()).toEqual([...fields].sort());
        expect((await client.expenses.get({ workspaceId, expenseId: id })).userId).toBe(user);
    });
});

describe("users list", () => {
    it("finds a person by the email address", async () => {
        const { client, cli, twin } = twinCli();
        const [person] = (await client.users.list({ workspaceId: twin.workspaceId, "include-roles": false })).filter(({ id }) => id === twin.userId);
        const email = person?.email ?? "";
        expect(json(await cli("users", "list", "--email", email, "--json"))).toMatchObject([{ email }]);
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

describe("what the help and the errors promise", () => {
    it("start says that it ends the running timer", async () => {
        const { buildProgram } = await import("../src/index.js");
        const help = (...path: string[]) => path.reduce((at, name) => at.commands.find((next) => next.name() === name) ?? at, buildProgram()).helpInformation().replace(/\s+/g, " ");
        expect(help("start")).toContain("ends the timer that runs");
        expect(help("reports", "weekly")).toContain("that day is not in the report");
        expect(help("reports", "weekly")).not.toContain("a date includes that day");
        expect(help("users", "update-profile")).toContain("limited users only");
    });

    it("the refusal of a credential header names only what the CLI reads", async () => {
        const { code, err } = await twinCli().cli("api", "GET", "/user", "-H", "X-Addon-Token: abc");
        expect(code).toBe(2);
        expect(err).toContain("CLOCKIFY_API_KEY");
        expect(err).not.toContain("CLOCKIFY_ADDON_TOKEN");
    });
});

describe("the next step after a write that Clockify answered with an error", () => {
    const READ_BACK = "Read back the affected records before repeating the command. The write may already have applied.";
    const ROW_READ_BACK = "Read the record back. The write may have applied. Do not send this row again.";
    const holder = "look for an archived holder";
    const recovery = (text: string) => (JSON.parse(text) as { recovery: string }).recovery;

    it("is the read-back and then the advice for a name that exists, in a table, in JSON and in a batch", async () => {
        const { cli } = twinCli();
        await cli("tags", "create", "urgent");

        const table = await cli("tags", "create", "urgent");
        expect(table.code).toBe(1);
        expect(table.err).toContain(`→ ${READ_BACK} List the entity type and ${holder}`);

        const { code, recovery: next, stage, replaySafe, retryable } = JSON.parse((await cli("tags", "create", "urgent", "--json")).err) as Record<string, unknown>;
        expect({ code, stage, replaySafe, retryable }).toEqual({ code: "name_reserved_after_delete", stage: "dispatched_unknown", replaySafe: false, retryable: false });
        expect(next).toMatch(new RegExp(`^${READ_BACK} .*${holder}`));

        const dir = mkdtempSync(path.join(tmpdir(), "clk115-"));
        try {
            writeFileSync(path.join(dir, "rows"), JSON.stringify({ operation: "tags.create", body: { name: "urgent" } }));
            const lines: string[] = [];
            const write = vi.spyOn(process.stdout, "write").mockImplementation(((line: string, done?: () => void) => (lines.push(line), done?.(), true)) as typeof process.stdout.write);
            await cli("batch", `@${path.join(dir, "rows")}`);
            write.mockRestore();
            const row = JSON.parse(lines[0] ?? "") as { outcome: string; recovery: string };
            expect(row.outcome).toBe("unknown");
            expect(row.recovery).toMatch(new RegExp(`^${ROW_READ_BACK} .*${holder}`));
        } finally {
            rmSync(dir, { recursive: true });
        }
    });

    it.each([
        ["a 503", new ClockifyApiError({ statusCode: 503, body: { message: "Down" } })],
        ["a 429 that is not Clockify's own", new ClockifyApiError({ statusCode: 429, body: { message: "Rate exceeded" } })],
        ["a lost connection", new ClockifyConnectionError({ message: "socket closed", cause: new Error("EPIPE") })],
    ])("is only the read-back after %s", async (_, failure) => {
        const { client, cli } = twinCli();
        vi.spyOn(client.tags, "create").mockRejectedValue(failure);
        expect(recovery((await cli("tags", "create", "urgent", "--json")).err)).toBe(READ_BACK);
    });
});
