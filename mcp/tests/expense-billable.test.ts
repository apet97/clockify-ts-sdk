import { describe, expect, it } from "vitest";

import { emulatorSettings } from "../../testkit/emulator.mjs";

import { session, type Json } from "./twin-session.js";

// Clockify saves an expense without the flag as not billable, on a billable project too, and an invoice import takes billable expenses only.

const date = "2026-12-16";

async function office(world: Parameters<typeof session>[0] = {}) {
    const run = await session(world);
    const { client, workspaceId } = run;
    const id = async (record: PromiseLike<{ id?: string | null }>) => String((await record).id);
    const category = await id(client.expenseCategories.create({ workspaceId, name: "Travel" }));
    const project = (name: string, billable: boolean) => id(client.projects.create({ workspaceId, name, billable }));
    const paid = await project("Website", true), free = await project("Internal", false);
    const flag = () => run.twin.state.expenses.at(-1)?.billable;
    return { ...run, id, category, paid, free, flag };
}

type Office = Awaited<ReturnType<typeof office>>;
type Work = { project?: string; task?: string; billable?: boolean };
const tools: [string, (run: Office, work: Work) => Json][] = [
    ["clockify_record_expense", ({ category }, { project, task, billable }) =>
        ({ amount: 12.5, date, category_id: category, ...(project && { project_id: project }), ...(task && { task_id: task }), ...(billable !== undefined && { billable }) })],
    ["clockify_expenses_create", ({ category }, { project, task, billable }) =>
        ({ amount: 12.5, date, categoryId: category, projectId: project, ...(task && { taskId: task }), ...(billable !== undefined && { billable }) })],
];

describe.each(tools)("an expense from %s", (tool, args) => {
    it("is billable on a billable project, and the preview says so", async () => {
        const run = await office();
        expect(JSON.stringify((await run.call(tool, { ...args(run, { project: run.paid }), dry_run: true })).data.preview)).toContain('"billable":true');
        await run.write(tool, args(run, { project: run.paid }));
        expect(run.flag()).toBe(true);
        expect(run.warnings).toEqual([]);
    });

    it("is not billable when the caller says so, or on a project or a task that is not billable", async () => {
        const run = await office();
        const { client, workspaceId, paid, free } = run;
        const task = await run.id(client.tasks.create({ workspaceId, projectId: paid, name: "Gift" }));
        Object.assign(run.twin.state.tasks.find(({ id }) => id === task)!, { billable: false });
        for (const work of [{ project: paid, billable: false }, { project: free }, { project: paid, task }]) {
            await run.write(tool, args(run, work));
            expect(run.flag(), JSON.stringify(work)).toBe(false);
        }
        expect(run.warnings).toEqual([]);
    });

    it("says that the flag is not known when the project could not be read", async () => {
        const run = await office(), answer = run.twin.fetch;
        Object.assign(run.twin, { fetch: async (request: Request) => request.method === "GET" && new URL(request.url).pathname.endsWith(`/projects/${run.paid}`)
            ? Response.json({ message: "Not here", code: 501 }, { status: 404 }) : answer(request) });
        const preview = await run.call(tool, { ...args(run, { project: run.paid }), dry_run: true });
        expect(preview.data.preview).toMatchObject({ warnings: [{ code: "billable_unknown" }] });
        await run.write(tool, args(run, { project: run.paid }));
        expect(run.flag()).toBe(false);
    });

    it("comes with the import of the project's work into an invoice", async () => {
        const run = await office();
        const { client, workspaceId } = run;
        const clientId = await run.id(client.clients.create({ workspaceId, name: "Acme" }));
        const project = await run.id(client.projects.create({ workspaceId, name: "Relaunch", clientId, billable: true }));
        await run.write(tool, args(run, { project }));
        const invoiceId = await run.id(client.invoices.create({ workspaceId, clientId, number: "2026-7", currency: "USD", issuedDate: "2026-12-20T00:00:00Z", dueDate: "2027-01-03T00:00:00Z" }));
        await run.write("clockify_invoices_import_time", {
            invoiceId, from: "2026-12-01", to: "2026-12-31", importExpenses: true, expensesGroupType: "GROUPED", expensesGroupBy: "CATEGORY",
        });
        expect((await client.invoices.get({ workspaceId, invoiceId })).items).toMatchObject([{ amount: 1250 }]);
    });
});

it("an expense without a project is not billable", async () => {
    const run = await office();
    await run.write("clockify_record_expense", { amount: 12.5, date, category_id: run.category });
    expect(run.flag()).toBe(false);
});

// Clockify gives the expense of a member the flag of its project there (live-settings-billable-expense.json rows 14 and 18).
it("clockify_expenses_create compares the flag with the project that was given by its name", async () => {
    const run = await session({ role: "member", settings: { ...emulatorSettings(), onlyAdminsCanChangeBillableStatus: true } });
    const project = run.twin.state.projects.find(({ id }) => id === run.twin.fixtures.projects.joined.id)!;
    Object.assign(project, { name: "Website", billable: true });
    await run.write("clockify_expenses_create", { amount: 12.5, date, categoryId: run.twin.state.expenseCategories[0]?.id, projectId: "Website", billable: true });
    expect(run.warnings).toEqual([]);
});
