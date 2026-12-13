import { clientUpdate } from "@apet97/clockify115-sdk/updates";

export const period = { from: "2026-11-29", through: "2026-12-05", timeZone: "UTC" };
export const rates = { USD: 12000, EUR: 8000 };
const shifts = [
    ["USD", "2026-12-01T10:00:00Z", 3600, true],
    ["EUR", "2026-12-01T11:10:00Z", 1800, true],
    ["USD", "2026-12-02T00:30:00Z", 2700, true],
    ["EUR", "2026-12-03T07:00:00Z", 5400, true],
    ["USD", "2026-12-04T15:00:00Z", 1200, false],
];

export async function withReportData({ clients, workspaceId, workspace, prefix, mark, last }, run) {
    const ws = clients.owner.workspace(workspaceId);
    const currencies = new Map(workspace.currencies.map((currency) => [currency.code, currency.id]));
    if (!currencies.get("USD") || !currencies.get("EUR")) throw new Error("currencies_not_configured");
    const entries = [];
    const customers = [];
    const projects = new Map();
    let tag;
    try {
        mark("seed-currencies");
        for (const [code, amount] of Object.entries(rates)) {
            const created = await ws.clients.create({ name: prefix + "client-" + code });
            customers.push(created);
            const ref = { workspaceId, clientId: created.id };
            const currencyId = currencies.get(code);
            await clientUpdate.apply(clients.owner, ref, { currencyId });
            const customer = await ws.clients.get({ clientId: created.id });
            if (customer.currencyId !== currencyId && customer.currencyCode !== code) throw new Error("wrong_client_currency");
            const project = await ws.projects.create({
                name: prefix + "project-" + code, clientId: created.id, billable: true, isPublic: true,
                hourlyRate: { amount, since: "2026-01-01T00:00:00Z" },
            });
            projects.set(code, project);
            const read = await ws.projects.get({ projectId: project.id, hydrated: true });
            const actual = read.currency?.code ?? read.hourlyRate?.currency;
            if (actual && actual !== code) throw new Error("wrong_project_currency");
            last().observed = actual === code ? "project-" + code : "project-currency-not-returned";
        }
        mark("seed-entries");
        tag = await ws.tags.create({ name: prefix + "report" });
        for (const [code, start, seconds, billable] of shifts) {
            const entry = await ws.timeEntries.create({
                start, end: new Date(Date.parse(start) + 1000 * seconds).toISOString(),
                projectId: projects.get(code).id, description: prefix + "shift-" + entries.length,
                tagIds: [tag.id], billable,
            });
            if (!entry.id) throw new Error("missing_entry_id");
            entries.push(entry);
        }
        const userId = entries[0].userId;
        if (!userId || entries.some((row) => row.userId !== userId)) throw new Error("unexpected_user");
        return await run({
            ws, entries, userId, projects, customers, tag, prefix, mark, last,
            expectedSeconds: shifts.reduce((total, row) => total + row[2], 0),
            expectedBillable: shifts.reduce((total, row) => total + (row[3] ? row[2] : 0), 0),
        });
    } finally {
        mark("cleanup");
        const errors = [];
        async function clean(remove) {
            try { await remove(); } catch (error) { errors.push(error); }
        }
        for (const row of entries) await clean(() => ws.timeEntries.delete({ timeEntryId: row.id }));
        if (tag?.id) await clean(() => ws.tags.delete({ tagId: tag.id }));
        for (const project of projects.values()) {
            await clean(() => ws.projects.update({ projectId: project.id, name: project.name, archived: true }));
            await clean(() => ws.projects.delete({ projectId: project.id }));
        }
        for (const customer of customers) {
            await clean(() => ws.clients.update({ clientId: customer.id, name: customer.name, archived: true }));
            await clean(() => ws.clients.delete({ clientId: customer.id }));
        }
        if (errors.length) throw new Error("report_cleanup_failed");
    }
}
