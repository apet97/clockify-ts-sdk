import { mapBounded } from "@apet97/clockify115-sdk/bulk";
import { runComposition } from "@apet97/clockify115-sdk/compose";
import { resolvePeriod } from "@apet97/clockify115-sdk/dates";
import { archiveThenDeleteProject, ensureTag } from "@apet97/clockify115-sdk/ensure";
import { listExpensesFiltered, type ExpenseListFetcher } from "@apet97/clockify115-sdk/expense-list";
import { toMinor, invoiceItemToWire } from "@apet97/clockify115-sdk/money";
import { detailedFilter } from "@apet97/clockify115-sdk/reports";
import { resolveEntityRef } from "@apet97/clockify115-sdk/resolve";

const TAG_ID = "000000000000000000000101";
const PROJECT_ID = "000000000000000000000201";
const tags = [{ id: TAG_ID, name: "Billable" }];

const billableTag = await ensureTag({
    name: "billable",
    list: async () => tags,
    create: async (name) => {
        const tag = { id: "000000000000000000000102", name };
        tags.push(tag);
        return tag;
    },
});

const projectState = { id: PROJECT_ID, name: "Website refresh", archived: false };
const archiveOrder: string[] = [];
const deleteResult = await archiveThenDeleteProject({
    workspaceId: "000000000000000000000001",
    id: PROJECT_ID,
    adapter: {
        getCurrent: async () => {
            archiveOrder.push("getCurrent");
            return projectState;
        },
        archive: async ({ current }) => {
            archiveOrder.push("archive");
            projectState.name = current.name;
            projectState.archived = true;
        },
        delete: async () => {
            archiveOrder.push("delete");
        },
    },
});

const resolvedProject = await resolveEntityRef(
    { name: "Website refresh" },
    {
        noun: "project",
        verb: "log work against",
        list: async () => [{ id: PROJECT_ID, name: "Website refresh" }],
    },
);
if (!resolvedProject.ok) throw new Error(resolvedProject.clarify.clarify);

const cents = toMinor(129.5, "major");
const invoiceLine = invoiceItemToWire({ quantity: 1.5, unitPrice: cents });
const lastWeek = resolvePeriod(new Date("2026-06-19T12:00:00.000Z"), "last_week");

const reportFilter = detailedFilter({ page: 1, pageSize: 50 });
const archivedProjects = await mapBounded(
    [PROJECT_ID],
    async (projectId) => ({ projectId, archived: true }),
    { concurrency: 2 },
);

type Expense = { id: string; date?: string };
const expenseFetcher: ExpenseListFetcher<Expense> = () =>
    Promise.resolve({
        expenses: {
            expenses: [{ id: "exp-1", date: "2026-06-05" }],
            count: 1,
        },
    });
const flattenedExpenses = await listExpensesFiltered(expenseFetcher, {
    workspaceId: "000000000000000000000001",
});

const createdIds: string[] = [];
const composition = await runComposition([
    {
        label: "project",
        required: true,
        run: async () => {
            createdIds.push(PROJECT_ID);
            return {
                kind: "done",
                created: [{ type: "project", id: PROJECT_ID, name: "Website refresh" }],
                undo: async () => {
                    createdIds.pop();
                },
            };
        },
    },
]);

console.log({
    tagId: billableTag.id,
    deleteResult,
    archiveOrder,
    projectId: resolvedProject.id,
    invoiceLine,
    lastWeek,
    reportPage: reportFilter.page,
    archivedCount: archivedProjects.ok.length,
    flattenedExpenseIds: flattenedExpenses.items.map((item) => item.id),
    compositionStatus: composition.status.kind,
    createdIds,
});
