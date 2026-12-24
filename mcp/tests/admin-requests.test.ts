import { describe, expect, it } from "vitest";

import { session, type Json } from "./twin-session.js";

// What an owner or admin asks for, checked against the records that the twin holds afterwards.

describe("the status of an invoice with payments", () => {
    async function paidInvoice() {
        const run = await session();
        const client = await run.client.clients.create({ workspaceId: run.workspaceId, name: "Acme" });
        const invoice = await run.write("clockify_invoices_create", { clientId: client.id, number: "INV-1", currency: "USD", issuedDate: "2026-12-23", dueDate: "2027-01-23" });
        const invoiceId = String(invoice.id);
        await run.write("clockify_invoices_items_add", { invoiceId, description: "Work", itemType: "Service", quantity: 10, unitPrice: 10_000 });
        const pay = (amount: number) => run.write("clockify_invoices_payments_create", { invoiceId, amount, paymentDate: "2026-12-23" });
        const first = await pay(40_000), second = await pay(10_000);
        const payments = async () => (await run.call("clockify_invoices_payments_list", { invoiceId })).data as unknown as Json[];
        return { ...run, invoiceId, pay, payments, paid: [first.paymentId, second.paymentId] };
    }

    // money-owners.json rows 3 to 5, money-states.json rows 4 to 59
    it.each(["SENT", "UNSENT", "OVERDUE", "VOID"])("%s names the payments that it deletes, before and after", async (status) => {
        const { call, invoiceId, payments, paid } = await paidInvoice();

        const preview = await call("clockify_invoices_update_status", { invoiceId, status, dry_run: true });
        expect(preview.data.preview).toMatchObject({
            deletedPayments: paid.map((id) => ({ id })),
            warning: expect.stringMatching(/deletes.*2 payments.*500\.00/),
        });

        const done = await call("clockify_invoices_update_status", { invoiceId, status, confirm_token: preview.data.confirm_token });
        expect(JSON.parse(done.text)).toMatchObject({
            changed: { updated: [{ id: invoiceId }], deleted: paid.map((id) => ({ type: "invoice_payment", id })) },
            warnings: [{ code: "payments_deleted" }],
        });
        expect(await payments()).toEqual([]);
    });

    it("sends nothing when a payment was recorded after the preview", async () => {
        const { call, invoiceId, pay, payments } = await paidInvoice();
        const preview = await call("clockify_invoices_update_status", { invoiceId, status: "SENT", dry_run: true });
        await pay(5_000);

        const refused = await call("clockify_invoices_update_status", { invoiceId, status: "SENT", confirm_token: preview.data.confirm_token });

        expect(refused.text).toContain("changed after the preview");
        expect(await payments()).toHaveLength(3);
    });

    it("has no warning without a payment", async () => {
        const { write, warnings, invoiceId, call } = await paidInvoice();
        await write("clockify_invoices_update_status", { invoiceId, status: "SENT" });
        warnings.length = 0;
        const preview = await call("clockify_invoices_update_status", { invoiceId, status: "OVERDUE", dry_run: true });
        expect(preview.data.preview).not.toHaveProperty("warning");
        await write("clockify_invoices_update_status", { invoiceId, status: "OVERDUE" });
        expect(warnings).toEqual([]);
    });
});

describe("the members of a project and their rates", () => {
    it("keep the stored rates, and a new member gets a rate from the set-rate tool", async () => {
        const { twin, client, workspaceId, write } = await session({ decisions: "model" });
        const tom = twin.state.users.find(({ id }) => id !== twin.userId)!.id;
        const projectId = String((await client.projects.create({ workspaceId, name: "Website", isPublic: false })).id);
        const rates = async () => (await client.projects.get({ workspaceId, projectId })).memberships!.map(({ userId, hourlyRate }) => [userId, hourlyRate?.amount]);
        await write("clockify_projects_set_member_rate", { projectId, userId: twin.userId, rateKind: "HOURLY", amount: 90 });
        await write("clockify_projects_memberships_update", { projectId, memberships: [{ userId: twin.userId }, { userId: tom }] });
        expect(await rates()).toEqual([[twin.userId, 9000], [tom, undefined]]);
        await write("clockify_projects_set_member_rate", { projectId, userId: tom, rateKind: "HOURLY", amount: 75 });
        expect(await rates()).toEqual([[twin.userId, 9000], [tom, 7500]]);
    });
});

describe("a project that a user group can access", () => {
    async function groupProject() {
        const run = await session({ decisions: "model" });
        const ws = { workspaceId: run.workspaceId };
        const group = await run.client.userGroups.create({ ...ws, name: "Design" });
        const project = await run.client.projects.create({ ...ws, name: "Relaunch", isPublic: false });
        const args = { projectId: project.id!, memberships: [{ userId: run.twin.userId }] };
        const userGroups = { contains: "CONTAINS", ids: [group.id!], status: "ALL" };
        await run.write("clockify_projects_memberships_update", { ...args, userGroups });
        const members = async () => (await run.client.projects.get({ ...ws, projectId: project.id! })).memberships!.map(({ userId }) => userId);
        const preview = async (more: Json) => (await run.call("clockify_projects_memberships_update", { ...args, ...more, dry_run: true }));
        return { ...run, args, userGroups, groupId: group.id!, members, preview };
    }

    // live-project-writes.json rows 79 and 80: Clockify lists the group among the people.
    it("lists the group as a group, not as a person", async () => {
        const { call, args, groupId, twin, members } = await groupProject();
        expect(await members()).toContain(groupId);

        const listed = await call("clockify_projects_memberships_list", { projectId: args.projectId });

        expect(listed.data).toMatchObject({ memberships: [{ userId: twin.userId }], userGroups: [{ id: groupId, name: "Design" }] });
        expect(listed.data.memberships).toHaveLength(1);
    });

    it("says before the write that the group loses the project, and only when it does", async () => {
        const { preview, groupId, userGroups } = await groupProject();
        expect((await preview({})).data.preview).toMatchObject({
            removed: [{ groupId, name: "Design" }],
            warning: expect.stringContaining("the user group Design will lose it"),
        });
        expect((await preview({ userGroups })).data.preview).not.toHaveProperty("warning");
    });

    it("tells who gives the ID of a group as a person where it belongs", async () => {
        const { preview, args, groupId } = await groupProject();
        const refused = await preview({ memberships: [...args.memberships, { userId: groupId }] });
        expect(refused.isError).toBe(true);
        expect(refused.text).toMatch(/is the user group Design.*userGroups\.ids/);
    });
});

describe("the holidays", () => {
    const day = (date: string) => ({ startDate: date, endDate: date });

    // live-holidays.json rows 45 and 46: each page is the whole list.
    it("come whole when there are more than a page of them", async () => {
        const { client, workspaceId, twin, call } = await session({ decisions: "model" });
        const { id } = await client.holidays.create({ workspaceId, name: "New Year", datePeriod: day("2027-01-01"), everyoneIncludingNew: true });
        const holiday = twin.state.holidays.find((one) => one.id === id)!;
        for (let number = 1; number < 230; number++) twin.state.holidays.push({ ...structuredClone(holiday), id: (0xa00000 + number).toString(16).padStart(24, "0") });

        const listed = await call("clockify_holidays_list", {});

        expect(listed.isError, listed.text.slice(0, 300)).toBe(false);
        expect(listed.data).toHaveLength(230);
    });

    // live-holidays.json rows 91 and 100: Clockify stores a holiday that ends before it starts.
    it.each([{ startDate: "2027-12-28" }, { endDate: "2027-12-10" }])("do not end before they start after a move with only %o", async (move) => {
        const { client, workspaceId, call, sent } = await session();
        const { id } = await client.holidays.create({ workspaceId, name: "Winter party", datePeriod: day("2027-12-20"), everyoneIncludingNew: true });
        const before = sent.length;

        const refused = await call("clockify_holidays_update", { holidayId: id!, ...move, dry_run: true });
        expect(refused.isError).toBe(true);
        expect(refused.text).toMatch(/startDate and endDate/);

        const moved = await call("clockify_holidays_update", { holidayId: id!, startDate: "2027-12-28", endDate: "2027-12-28", dry_run: true });
        expect(moved.isError, moved.text).toBe(false);
        expect(sent.length).toBe(before);
    });
});

describe("the expenses of a workspace", () => {
    // money-expense-lists.json rows 13 to 20: without user-id the list has the caller's own expenses only.
    it("are listed for the person that the caller names", async () => {
        const { client, workspaceId, twin, write, call } = await session({ decisions: "model" });
        const project = await client.projects.create({ workspaceId, name: "Trip" });
        const category = await client.expenseCategories.create({ workspaceId, name: "Travel" });
        const other = twin.state.users.find(({ id }) => id !== twin.userId)!;
        await write("clockify_expenses_create", { userId: other.id, projectId: project.id, categoryId: category.id, amount: 20, date: "2026-12-14" });

        expect((await call("clockify_expenses_list", {})).data).toEqual([]);
        expect((await call("clockify_expenses_list", { userId: other.id })).data).toMatchObject([{ userId: other.id }]);
        expect((await call("clockify_expenses_list", { userId: other.name })).data).toMatchObject([{ userId: other.id }]);
    });
});

describe("a receipt", () => {
    it.each(["clockify_expenses_create", "clockify_expenses_update"])("is not taken as text by %s, which names the tool that attaches it", async (name) => {
        const { call, listTools } = await session();
        const refused = await call(name, { file: "/tmp/receipt.png" });
        expect(refused.text).toMatch(/Unrecognized key: \\"file\\"/);
        const { tools } = await listTools();
        const exact = name.replace("clockify_", "clockify_api_");
        expect(tools.find((tool) => tool.name === name)!.description).toContain(exact);
        expect(tools.map((tool) => tool.name)).toContain(exact);
    });
});
