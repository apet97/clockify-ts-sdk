import { describe, expect, it } from "vitest";

import { twinCli } from "./twin-cli.js";

// 41 clients gave a file with 25 rows, exit 0 and no word about the rest.

const FILTER = { dateRangeStart: "2026-11-01T00:00:00Z", dateRangeEnd: "2026-11-30T23:59:59Z", exportType: "JSON" };

async function world() {
    const { twin, client, cli } = twinCli();
    const { workspaceId, userId, fixtures } = twin;
    const projectId = fixtures.projects.joined.id;
    await client.projects.create({ workspaceId, body: { name: "Website" } });
    await client.clients.create({ workspaceId, body: { name: "Acme" } });
    await client.clients.create({ workspaceId, body: { name: "Borealis" } });
    await client.tags.create({ workspaceId, body: { name: "focus" } });
    for (const name of ["Design", "Build"]) await client.tasks.create({ workspaceId, projectId, body: { name } });
    for (const day of ["02", "03", "04"]) {
        await client.timeEntries.create({ workspaceId, body: { start: `2026-11-${day}T09:00:00Z`, end: `2026-11-${day}T10:00:00Z` } });
    }
    return { twin, client, cli, workspaceId, userId, projectId };
}

describe("a list that has more rows than it prints", () => {
    it.each([
        ["projects", () => ["projects", "list", "--limit", "1"]],
        ["clients", () => ["clients", "list", "--limit", "1"]],
        ["tags", () => ["tags", "list", "--limit", "1"]],
        ["tasks", (projectId: string) => ["tasks", "list", projectId, "--limit", "1"]],
        ["users", () => ["users", "list", "--limit", "1"]],
        ["entries", () => ["entries", "list", "--limit", "1"]],
        ["entries", () => ["reports", "detailed", "--from", "2026-11-01", "--to", "2026-11-30", "--page-size", "1"]],
        ["rows", () => ["reports", "attendance", "--from", "2026-11-01", "--to", "2026-11-30", "--page-size", "1"]],
    ])("says so and names the next page: %s", async (noun, command) => {
        const { cli, projectId } = await world();
        const args = [...command(projectId), "--json"];

        const first = await cli(...args);
        expect(first).toMatchObject({ code: 0, err: `WARN Page 1 is full (1 ${noun}). Read on with --page 2.` });
        const second = await cli(...args, "--page", "2");
        expect(second.code).toBe(0);
        expect(second.out).not.toBe(first.out);
    });

    it("is silent about a page with room", async () => {
        const { cli } = await world();
        expect(await cli("clients", "list", "--json")).toMatchObject({ code: 0, err: "" });
    });

    it("lists the shared reports page by page", async () => {
        const { client, cli, workspaceId } = await world();
        for (const name of ["Client A", "Client B", "Yearly"]) {
            await client.sharedReports.create({ workspaceId, body: { name, type: "SUMMARY", isPublic: false, filter: { ...FILTER, summaryFilter: { groups: ["PROJECT"] } } } } as never);
        }
        const names = ({ out }: { out: string }) => (JSON.parse(out) as { name: string }[]).map(({ name }) => name);

        const first = await cli("shared-reports", "list", "--limit", "2", "--json");
        expect(names(first)).toEqual(["Client A", "Client B"]);
        expect(first.err).toBe("WARN Page 1 is full (2 shared reports). Read on with --page 2.");
        const second = await cli("shared-reports", "list", "--limit", "2", "--page", "2", "--json");
        expect(names(second)).toEqual(["Yearly"]);
        expect(second.err).toBe("");
        expect(names(await cli("shared-reports", "list", "--json"))).toHaveLength(3);
    });

    it("reads a detailed shared report on where its stored page ends", async () => {
        const { client, cli, workspaceId } = await world();
        const { id = "" } = await client.sharedReports.create({
            workspaceId, body: { name: "November", type: "DETAILED", isPublic: false, filter: { ...FILTER, detailedFilter: { page: 1, pageSize: 2 } } },
        } as never);
        const starts = ({ out }: { out: string }) =>
            (JSON.parse(out) as { timeentries: { timeInterval: { start: string } }[] }).timeentries.map(({ timeInterval }) => timeInterval.start);

        const first = await cli("shared-reports", "view", id, "--json");
        expect(starts(first)).toHaveLength(2);
        expect(first.err).toBe("WARN Page 1 is full (2 entries). Read on with --page 2 --page-size 2.");
        const second = await cli("shared-reports", "view", id, "--page", "2", "--page-size", "2", "--json");
        expect(second.err).toBe("");
        expect(new Set([...starts(first), ...starts(second)]).size).toBe(3);
    });

    it("asks for more than Clockify's own 50 rows of an attendance report", async () => {
        const { cli } = await world();
        const all = await cli("reports", "attendance", "--from", "2026-10-01", "--to", "2026-10-31", "--page-size", "200", "--json");

        expect((JSON.parse(all.out) as { entities: unknown[] }).entities).toHaveLength(62);
        expect(all.err).toBe("");
    });
});
