import { describe, expect, it, vi } from "vitest";

import { twinCli } from "./twin-cli.js";

// Clockify saves an expense without the flag as not billable, on a billable project too, and an invoice imports billable expenses only.

async function office() {
    const world = twinCli();
    const { client, twin, cli } = world;
    const { workspaceId } = twin;
    const id = async (record: PromiseLike<{ id?: string | null }>) => String((await record).id);
    await client.expenseCategories.create({ workspaceId, name: "Travel" });
    const customer = await id(client.clients.create({ workspaceId, name: "Acme" }));
    const project = await id(client.projects.create({ workspaceId, name: "Website", clientId: customer, billable: true }));
    await client.projects.create({ workspaceId, name: "Internal", billable: false });
    const task = await id(client.tasks.create({ workspaceId, projectId: project, name: "Gift" }));
    Object.assign(twin.state.tasks.find((row) => row.id === task)!, { billable: false });
    const create = (...flags: string[]) =>
        cli("expenses", "create", "--amount", "12.5", "--category", "Travel", "--date", "2026-12-16", "--json", ...flags);
    const flag = () => twin.state.expenses.at(-1)?.billable;
    return { ...world, workspaceId, customer, project, id, create, flag };
}

describe("expenses create", () => {
    it.each([
        ["on a billable project", ["--project", "Website"], true],
        ["with --no-billable", ["--project", "Website", "--no-billable"], false],
        ["on a project that is not billable", ["--project", "Internal"], false],
        ["on a task that is not billable", ["--project", "Website", "--task", "Gift"], false],
        ["without a project", [], false],
        ["with --billable and no project", ["--billable"], true],
    ])("%s stores the flag", async (_name, flags, billable) => {
        const { create, flag } = await office();
        const { code, out, err } = await create(...flags);
        expect({ code, err }).toEqual({ code: 0, err: "" });
        expect(flag()).toBe(billable);
        expect((JSON.parse(out) as { warnings: string[] }).warnings).toEqual([]);
    });

    it("says that the flag is not known when the project cannot be read", async () => {
        const { client, project, create, flag } = await office();
        vi.spyOn(client.projects, "get").mockRejectedValue(new Error("no answer"));
        const { code, out } = await create("--project", project);
        expect(code).toBe(0);
        expect(flag()).toBe(false);
        expect((JSON.parse(out) as { warnings: string[] }).warnings).toEqual([expect.stringContaining("not known whether this expense is billable")]);
    });

    it("makes an expense that the import into an invoice takes", async () => {
        const { client, workspaceId, customer, id, create } = await office();
        await create("--project", "Website");
        const invoiceId = await id(client.invoices.create({ workspaceId, clientId: customer, number: "2026-7", currency: "USD", issuedDate: "2026-12-20T00:00:00Z", dueDate: "2027-01-03T00:00:00Z" }));
        await client.invoiceItems.import({ workspaceId, invoiceId, body: {
            from: "2026-12-01T00:00:00Z", to: "2026-12-31T00:00:00Z", projectFilter: { contains: "CONTAINS", ids: [] }, timeEntryGroupType: "GROUPED", timeEntryPrimaryGroupBy: "PROJECT",
            importExpenses: true, expensesGroupType: "GROUPED", expensesGroupBy: "CATEGORY",
        } });
        expect((await client.invoices.get({ workspaceId, invoiceId })).items).toMatchObject([{ amount: 1250 }]);
    });
});
