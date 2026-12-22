// The request lists of scripts/live/money-probe.mjs, one function per topic. Each step names its row (`case`).
const DATES = { issuedDate: "2031-03-01T00:00:00Z", dueDate: "2031-03-31T00:00:00Z" };
const PAST = { issuedDate: "2023-03-01T00:00:00Z", dueDate: "2023-03-31T00:00:00Z" };
const NOBODY = "0123456789abcdef01234567";
const PNG = { name: "zz-money.png", type: "image/png",
    base64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==" };

/** Creates records and registers their removal. Each helper returns the new record. */
function maker({ send, form, get, later, tag }) {
    let count = 0;
    const next = (kind) => tag + "-" + kind + ++count;
    const good = ({ status, data }, what) => {
        if (status >= 300) throw new Error("fixture " + what + " " + status + " " + data?.message);
        return data;
    };
    return {
        next,
        async client(fields = {}) {
            const row = good(await send("fixture.client", "POST", "/clients", { name: next("client"), ...fields }), "client");
            later(async () => {
                await send("cleanup.client-archive", "PUT", "/clients/" + row.id, { name: row.name, archived: true });
                await send("cleanup.client", "DELETE", "/clients/" + row.id);
            });
            return row;
        },
        async project(fields = {}) {
            const row = good(await send("fixture.project", "POST", "/projects", { name: next("project"), isPublic: true, ...fields }), "project");
            later(async () => {
                await send("cleanup.project-archive", "PUT", "/projects/" + row.id, { archived: true });
                await send("cleanup.project", "DELETE", "/projects/" + row.id);
            });
            return row;
        },
        async category(fields = {}, name = "fixture.category") {
            const row = good(await send(name, "POST", "/expenses/categories", { name: next("category"), ...fields }), "category");
            later(async () => {
                await send("cleanup.category-archive", "PATCH", "/expenses/categories/" + row.id + "/status", { archived: true });
                await send("cleanup.category", "DELETE", "/expenses/categories/" + row.id);
            });
            return row;
        },
        async invoice(fields, name = "fixture.invoice", actor = { send }) {
            const { status, data } = await actor.send(name, "POST", "/invoices", { currency: "USD", number: next("inv"), ...DATES, ...fields });
            if (status < 300) later(() => send("cleanup.invoice", "DELETE", "/invoices/" + data.id));
            return data;
        },
        async expense(fields, name = "fixture.expense", actor = { form }) {
            const { status, data } = await actor.form(name, "POST", "/expenses", { amount: 10, date: "2031-03-05T00:00:00Z", notes: next("note"), ...fields });
            if (status < 300) later(() => send("cleanup.expense", "DELETE", "/expenses/" + data.id));
            return data;
        },
        async entry(projectId, start, end, fields = {}) {
            const row = good(await send("fixture.entry", "POST", "/time-entries", { start, end, projectId, billable: true, description: next("entry"), ...fields }), "entry");
            later(() => send("cleanup.entry", "DELETE", "/time-entries/" + row.id));
            return row;
        },
        get,
    };
}

const line = (quantity, unitPrice, applyTaxes = "NONE", description = "zz-money-line") =>
    ({ description, itemType: "Service", quantity, unitPrice, applyTaxes });

async function invoices(ctx) {
    const { send, get } = ctx, make = maker(ctx);
    const client = await make.client({ address: "zz-money-address" }), other = await make.client(), old = await make.client();
    await send("fixture.client-archive", "PUT", "/clients/" + old.id, { name: old.name, archived: true });
    const base = { clientId: client.id };
    const first = await make.invoice(base, "create");
    await get("create.read", "/invoices/" + first.id);
    await make.invoice({ ...base, number: first.number }, "create.same-number");
    await make.invoice({ ...base, currency: "EUR" }, "create.other-currency");
    await make.invoice({ ...base, currency: "usd" }, "create.lower-case-currency");
    await make.invoice({ ...base, currency: "zz-money-coin" }, "create.unknown-currency");
    await make.invoice({ clientId: NOBODY }, "create.unknown-client");
    await make.invoice({ clientId: "not-an-id" }, "create.malformed-client");
    await make.invoice({ clientId: old.id }, "create.archived-client");
    await make.invoice({ ...base, dueDate: DATES.issuedDate }, "create.due-equals-issued");
    await make.invoice({ ...base, issuedDate: "2031-03-01T10:15:30+02:00", dueDate: "2031-03-31T23:59:59.999Z" }, "create.offset-and-milliseconds");
    await make.invoice({ ...base, note: "zz-money-note", subject: "zz-money-subject", taxPercent: 5 }, "create.extra-fields");
    const put = (name, id, body) => send(name, "PUT", "/invoices/" + id, body);
    const full = { ...base, currency: "USD", number: first.number, ...DATES };
    await put("update.minimal", first.id, full);
    await put("update.all", first.id, { ...full, clientId: other.id, currency: "EUR", number: make.next("renamed"), ...PAST, note: "zz-money-note",
        subject: "zz-money-subject", discountPercent: 5, taxPercent: 10, tax2Percent: 3, taxType: "COMPOUND", visibleZeroFields: ["TAX", "DISCOUNT"],
        billFrom: "zz-money-from", clientAddress: "zz-money-bill-to" });
    await get("update.all.read", "/invoices/" + first.id);
    await put("update.tax-type-none", first.id, { ...full, taxType: "NONE", taxPercent: 10 });
    await put("update.unknown-client", first.id, { ...full, clientId: NOBODY });
    await put("update.archived-client", first.id, { ...full, clientId: old.id });
    await put("update.unknown-company", first.id, { ...full, companyId: NOBODY });
    await put("update.unknown-invoice", NOBODY, full);
    await get("read.unknown-invoice", "/invoices/" + NOBODY);
    await get("read.malformed-invoice", "/invoices/not-an-id");
    for (const [name, fields] of Object.entries({ "discount-101": { discountPercent: 101 }, "discount-negative": { discountPercent: -5 }, "discount-100": { discountPercent: 100 },
        "tax-negative-100": { taxPercent: -100 }, "tax2-101": { tax2Percent: 101 }, "tax-text": { taxPercent: "abc" }, "tax-type-unknown": { taxType: "FLAT" },
        "visible-zero-text": { visibleZeroFields: "TAX" }, "visible-zero-unknown": { visibleZeroFields: ["FEE"] } })) {
        await put("update." + name, first.id, { ...full, ...fields });
    }
    await get("export", "/invoices/" + first.id + "/export", { userLocale: "en-US" });
    await get("export.no-locale", "/invoices/" + first.id + "/export");
    await get("export.unknown-locale", "/invoices/" + first.id + "/export", { userLocale: "zz" });
    await get("export.unknown-invoice", "/invoices/" + NOBODY + "/export", { userLocale: "en-US" });
    await send("delete", "DELETE", "/invoices/" + first.id);
    await get("delete.read", "/invoices/" + first.id);
    await send("delete.again", "DELETE", "/invoices/" + first.id);
}
invoices.description = "Invoice creation, update, export and deletion with one owner key: whole answers, references, limits and money fields.";

async function items(ctx) {
    const { send, get } = ctx, make = maker(ctx);
    const client = await make.client(), base = { clientId: client.id };
    const add = (id, name, body) => send(name, "POST", "/invoices/" + id + "/items", body);
    // Half cents show how a line rounds; several lines show whether the total rounds again.
    const lines = await make.invoice(base);
    for (const [quantity, unitPrice] of [[150, 333], [50, 1], [50, 3], [50, 5], [33, 333], [-50, 1], [-50, 3], [1.5, 100], [150, 99.5]]) {
        await add(lines.id, "line." + quantity + "x" + unitPrice, line(quantity, unitPrice));
    }
    await get("lines.read", "/invoices/" + lines.id);
    await send("line.delete.2", "DELETE", "/invoices/" + lines.id + "/items/2");
    await add(lines.id, "line.after-delete", line(100, 700, "TAX1", "zz-money-after"));
    for (const order of ["99", "0", "-1", "first"]) await send("line.delete." + order, "DELETE", "/invoices/" + lines.id + "/items/" + order);
    await send("line.delete.1", "DELETE", "/invoices/" + lines.id + "/items/1");
    for (const [name, fields] of Object.entries({ "type-unknown": { itemType: "zz-money-type" }, "type-empty": { itemType: "" }, "description-empty": { description: "" },
        "quantity-text": { quantity: "100" }, "quantity-word": { quantity: "abc" }, "price-text": { unitPrice: "100" }, "taxes-unknown": { applyTaxes: "TAX3" },
        "extra-field": { amount: 5 } })) await add(lines.id, "line." + name, { ...line(100, 100), ...fields });
    await add(NOBODY, "line.unknown-invoice", line(100, 100));
    // Tax and discount amounts, by tax type and by the taxes that a line takes.
    const taxed = await make.invoice(base);
    const full = { ...base, currency: "USD", number: taxed.number, ...DATES };
    for (const [price, taxes] of [[10001, "TAX1"], [20003, "TAX2"], [30005, "TAX1TAX2"], [777, "NONE"]]) await add(taxed.id, "taxed.line." + taxes, line(100, price, taxes));
    for (const [name, fields] of Object.entries({
        "simple": { taxPercent: 10, tax2Percent: 3, taxType: "SIMPLE" }, "compound": { taxPercent: 10, tax2Percent: 3, taxType: "COMPOUND" },
        "none": { taxPercent: 10, tax2Percent: 3, taxType: "NONE" }, "no-type": { taxPercent: 10, tax2Percent: 3 },
        "discount": { discountPercent: 5 }, "simple-discount": { taxPercent: 10, tax2Percent: 3, taxType: "SIMPLE", discountPercent: 5 },
        "compound-discount": { taxPercent: 10, tax2Percent: 3, taxType: "COMPOUND", discountPercent: 5 },
        "decimals": { taxPercent: 7.25, tax2Percent: 2.125, taxType: "SIMPLE", discountPercent: 12.345 }, "negative": { taxPercent: -5, tax2Percent: 0, taxType: "SIMPLE" },
        "discount-100": { taxPercent: 10, taxType: "SIMPLE", discountPercent: 100 },
    })) {
        await send("tax." + name, "PUT", "/invoices/" + taxed.id, { ...full, ...fields });
        await get("tax." + name + ".read", "/invoices/" + taxed.id);
    }
    await send("tax.again", "PUT", "/invoices/" + taxed.id, { ...full, taxPercent: 10, tax2Percent: 3, taxType: "SIMPLE", discountPercent: 5, note: "zz-money-note", subject: "zz-money-subject" });
    await add(taxed.id, "taxed.line.more", line(100, 1000, "TAX1TAX2"));
    // A duplicate copies the lines and the money fields.
    for (const name of ["duplicate", "duplicate.again"]) {
        const { data } = await send(name, "POST", "/invoices/" + taxed.id + "/duplicate");
        ctx.later(() => send("cleanup.invoice", "DELETE", "/invoices/" + data.id));
        await get(name + ".read", "/invoices/" + data.id);
        if (name === "duplicate") {
            const copy = await send("duplicate.of-duplicate", "POST", "/invoices/" + data.id + "/duplicate");
            ctx.later(() => send("cleanup.invoice", "DELETE", "/invoices/" + copy.data.id));
        }
    }
}
items.description = "Invoice lines with one owner key: rounding of a line and of the total, taxes and discounts, the order numbers after a deletion, and what a duplicate copies.";

async function payments(ctx) {
    const { send, get } = ctx, make = maker(ctx);
    const client = await make.client(), base = { clientId: client.id };
    const pay = (id, name, amount, fields = {}) => send(name, "POST", "/invoices/" + id + "/payments", { amount, paymentDate: "2026-12-01T00:00:00Z", note: "zz-money-pay", ...fields });
    const drop = async (id, name, index) => {
        const { data } = await get(name + ".list", "/invoices/" + id + "/payments");
        if (data[index]) await send(name, "DELETE", "/invoices/" + id + "/payments/" + data[index].id);
    };
    const open = async (fields = {}) => {
        const row = await make.invoice({ ...base, ...fields });
        await send("fixture.line", "POST", "/invoices/" + row.id + "/items", line(100, 1000));
        return row;
    };
    const draft = await open();
    await pay(draft.id, "pay.part", 400);
    await pay(draft.id, "pay.rest", 600, { note: undefined });
    await pay(draft.id, "pay.over", 1);
    await get("pay.over.read", "/invoices/" + draft.id);
    await get("payments.list", "/invoices/" + draft.id + "/payments");
    await get("payments.page", "/invoices/" + draft.id + "/payments", { page: 2, "page-size": 2 });
    await drop(draft.id, "payment.delete.over", 2);
    await send("paid.add-line", "POST", "/invoices/" + draft.id + "/items", line(100, 500));
    await send("paid.update", "PUT", "/invoices/" + draft.id, { ...base, currency: "USD", number: draft.number, ...DATES, discountPercent: 50 });
    await send("paid.delete-line", "DELETE", "/invoices/" + draft.id + "/items/2");
    await drop(draft.id, "payment.delete.part", 0);
    await drop(draft.id, "payment.delete.last", 0);
    for (const [name, amount, fields] of [["decimal", 1.5], ["text", "100"], ["word", "abc"], ["zero", 0], ["missing", undefined], ["no-date", 100, { paymentDate: undefined }],
        ["date-only", 100, { paymentDate: "2026-12-01" }], ["offset", 100, { paymentDate: "2026-12-01T01:00:00+02:00" }], ["future", 100, { paymentDate: "2032-01-01T00:00:00Z" }],
        ["empty-note", 100, { note: "" }]]) await pay(draft.id, "pay." + name, amount, fields);
    await get("payments.list.more", "/invoices/" + draft.id + "/payments");
    await pay(NOBODY, "pay.unknown-invoice", 100);
    await get("payments.unknown-invoice", "/invoices/" + NOBODY + "/payments");
    await send("payment.delete.unknown", "DELETE", "/invoices/" + draft.id + "/payments/" + NOBODY);
    // A payment by the status that the invoice has, with a due date ahead and behind.
    for (const [when, dates] of [["ahead", DATES], ["behind", PAST]]) {
        for (const status of ["SENT", "VOID", "OVERDUE"]) {
            const row = await open(dates);
            await send("status." + when, "PATCH", "/invoices/" + row.id + "/status", { invoiceStatus: status });
            await get("status." + when + ".read", "/invoices/" + row.id);
            await pay(row.id, "pay." + status + "." + when, 400);
            await drop(row.id, "payment.delete." + status + "." + when, 0);
            await pay(row.id, "pay-all." + status + "." + when, 1000);
            await drop(row.id, "payment.delete-all." + status + "." + when, 0);
        }
    }
    const empty = await make.invoice(base);
    await pay(empty.id, "pay.empty-invoice", 100);
}
payments.description = "Invoice payments with one owner key: part, whole and over payments, their list, their deletion, and the status that each one leaves.";

async function statuses(ctx) {
    const { send, get } = ctx, make = maker(ctx);
    const client = await make.client();
    const names = ["UNSENT", "SENT", "PAID", "PARTIALLY_PAID", "VOID", "OVERDUE"];
    for (const [when, dates] of [["ahead", DATES], ["behind", PAST]]) {
        const row = await make.invoice({ clientId: client.id, ...dates });
        await send("fixture.line", "POST", "/invoices/" + row.id + "/items", line(100, 1001));
        await get("start." + when, "/invoices/" + row.id);
        // Behind the due date only the first pass from the draft, which shows the answers that the date changes.
        for (const from of when === "ahead" ? names : ["UNSENT"]) for (const to of names) {
            if (when === "ahead") await send("from." + from, "PATCH", "/invoices/" + row.id + "/status", { invoiceStatus: from });
            await send("to." + from + "." + to + "." + when, "PATCH", "/invoices/" + row.id + "/status", { invoiceStatus: to });
            await get("read." + from + "." + to + "." + when, "/invoices/" + row.id);
        }
        await get("payments." + when, "/invoices/" + row.id + "/payments");
    }
    const row = await make.invoice({ clientId: client.id });
    await send("lower-case", "PATCH", "/invoices/" + row.id + "/status", { invoiceStatus: "sent" });
    await send("unknown-invoice", "PATCH", "/invoices/" + NOBODY + "/status", { invoiceStatus: "SENT" });
    await send("empty.paid", "PATCH", "/invoices/" + row.id + "/status", { invoiceStatus: "PAID" });
    await get("empty.paid.read", "/invoices/" + row.id);
}
statuses.description = "Every change of an invoice status to every other one with one owner key, with the status, the paid amount and the balance that a read shows after it.";

const statusTools = ({ send }, make, base) => ({
    pay: (id, amount) => send("fixture.payment", "POST", "/invoices/" + id + "/payments", { amount, paymentDate: "2026-12-01T00:00:00Z" }),
    status: (name, id, invoiceStatus) => send(name, "PATCH", "/invoices/" + id + "/status", { invoiceStatus }),
    async open(dates, price = 1000) {
        const row = await make.invoice({ ...base, ...dates });
        if (price) await send("fixture.line", "POST", "/invoices/" + row.id + "/items", line(100, price));
        return row;
    },
});

async function states(ctx) {
    const { get } = ctx, make = maker(ctx);
    const client = await make.client(), base = { clientId: client.id };
    const { pay, status, open } = statusTools(ctx, make, base);
    const names = ["UNSENT", "SENT", "PAID", "PARTIALLY_PAID", "VOID", "OVERDUE"];
    // The status change of an invoice that has payments, or that asks for no money.
    for (const [when, dates] of [["ahead", DATES], ["behind", PAST]]) for (const [kind, price, amount] of [["part-paid", 1000, 400], ["paid", 1000, 1000], ["zero", 0, 0]]) {
        for (const to of names) {
            const row = await open(dates, price);
            if (amount) await pay(row.id, amount);
            await status("status." + kind + "." + to + "." + when, row.id, to);
            await get("status." + kind + "." + to + "." + when + ".read", "/invoices/" + row.id);
        }
    }
}
states.description = "The change of an invoice status with one owner key when the invoice is part paid, paid or asks for no money, and what a read shows after it.";

async function statusWrites(ctx) {
    const { send, get } = ctx, make = maker(ctx);
    const client = await make.client(), base = { clientId: client.id };
    const { pay, status, open } = statusTools(ctx, make, base);
    // Which statuses still take an update, a line, a line deletion, an import and a duplicate.
    for (const kind of ["SENT", "OVERDUE", "VOID", "PARTIALLY_PAID", "PAID"]) {
        const row = await open(kind === "OVERDUE" ? PAST : DATES);
        if (kind.endsWith("PAID")) await pay(row.id, kind === "PAID" ? 1000 : 400);
        else await status("fixture.status", row.id, kind);
        const full = { ...base, currency: "USD", number: row.number, ...(kind === "OVERDUE" ? PAST : DATES) };
        await send("write." + kind + ".update", "PUT", "/invoices/" + row.id, { ...full, note: "zz-money-note" });
        await send("write." + kind + ".line", "POST", "/invoices/" + row.id + "/items", line(100, 300));
        await send("write." + kind + ".line.delete", "DELETE", "/invoices/" + row.id + "/items/2");
        await send("write." + kind + ".import", "POST", "/invoices/" + row.id + "/items/import", { from: "2023-10-11T00:00:00Z", to: "2023-10-10T00:00:00Z", importExpenses: false,
            roundTimeEntryDuration: false, timeEntryGroupType: "SINGLE_ITEM", projectFilter: { contains: "CONTAINS", ids: [NOBODY], status: "ALL" } });
        const copy = await send("write." + kind + ".duplicate", "POST", "/invoices/" + row.id + "/duplicate");
        ctx.later(() => send("cleanup.invoice", "DELETE", "/invoices/" + copy.data.id));
        if (kind === "PARTIALLY_PAID") await send("write." + kind + ".line.delete-all", "DELETE", "/invoices/" + row.id + "/items/1");
        await send("write." + kind + ".delete", "DELETE", "/invoices/" + row.id);
        await get("write." + kind + ".delete.read", "/invoices/" + row.id);
    }
    // Half cents of a discount, up and down.
    const half = await open(DATES, 30), full = { ...base, currency: "USD", number: half.number, ...DATES };
    for (const discountPercent of [5, 15, -5, -15]) await send("discount." + discountPercent, "PUT", "/invoices/" + half.id, { ...full, discountPercent });
    // The order numbers that a deletion leaves, after an update and after a duplicate.
    for (const price of [40, 50]) await send("fixture.line", "POST", "/invoices/" + half.id + "/items", line(100, price));
    await send("order.delete-1", "DELETE", "/invoices/" + half.id + "/items/1");
    const copy = await send("order.duplicate", "POST", "/invoices/" + half.id + "/duplicate");
    ctx.later(() => send("cleanup.invoice", "DELETE", "/invoices/" + copy.data.id));
    await send("order.update", "PUT", "/invoices/" + half.id, full);
    await send("order.delete-1-again", "DELETE", "/invoices/" + half.id + "/items/1");
    const { data: settingsBody } = await get("company.settings", "/invoices/settings");
    await send("company.own", "PUT", "/invoices/" + half.id, { ...full, companyId: settingsBody.defaults.companyId });
}
statusWrites.description = "What an invoice of each status allows with one owner key: updates, lines, imports, duplicates and deletion; the half cents of a discount and the order numbers of the lines.";

/** Four invoices of two clients, whose dates, amounts, balances and statuses each sort another way. */
async function listed(ctx, make) {
    const { send } = ctx;
    const alpha = await make.client({ name: ctx.tag + "-alpha" }), beta = await make.client({ name: ctx.tag + "-beta" });
    const made = [];
    for (const [clientId, issued, due, price, status] of [[alpha.id, "2031-01-03", "2031-02-10", 3000, "SENT"], [beta.id, "2031-01-01", "2031-02-20", 1000, "UNSENT"],
        [alpha.id, "2023-01-02", "2023-02-15", 2000, "SENT"], [beta.id, "2023-01-04", "2023-02-05", 4000, "VOID"]]) {
        const row = await make.invoice({ clientId, issuedDate: issued + "T00:00:00Z", dueDate: due + "T00:00:00Z" });
        await send("fixture.line", "POST", "/invoices/" + row.id + "/items", line(100, price));
        if (status !== "UNSENT") await send("fixture.status", "PATCH", "/invoices/" + row.id + "/status", { invoiceStatus: status });
        made.push(row);
    }
    await send("fixture.payment", "POST", "/invoices/" + made[0].id + "/payments", { amount: 1000, paymentDate: "2026-12-01T00:00:00Z" });
    return { alpha, beta, made };
}

async function owners(ctx) {
    const { send, get, as, users } = ctx, make = maker(ctx), admin = as("admin");
    const client = await make.client(), base = { clientId: client.id };
    const { pay, status, open } = statusTools(ctx, make, base);
    const row = await open(DATES), path = "/invoices/" + row.id;
    await pay(row.id, 400);
    await status("status-drops-payments", row.id, "SENT");
    await get("status-drops-payments.payments", path + "/payments");
    await pay(row.id, 1000);
    await get("status-drops-payments.paid-again", path);
    await status("fixture.status", row.id, "UNSENT");
    // Whose name an invoice carries after another administrator writes it.
    await admin.send("admin.update", "PUT", path, { ...base, currency: "USD", number: row.number, ...DATES });
    const copy = await admin.send("admin.duplicate", "POST", path + "/duplicate");
    ctx.later(() => send("cleanup.invoice", "DELETE", "/invoices/" + copy.data.id));
    await make.invoice(base, "admin.create", admin).then((made) => get("admin.create.read", "/invoices/" + made.id));
    // The number of a copy: digits at the end count up. Padding, a taken number, a gap, no digits, and other letters after them.
    for (const [name, suffix, others = []] of [["padded", "-p009"], ["carry", "-c99"], ["gap", "-g5", ["-g6", "-g9"]], ["no-digits", "-x"], ["dash-one", "-y-1"], ["inner-digits", "-z7a"],
        ["long-digits", "-l99999999999999999999"]]) {
        for (const other of others) await make.invoice({ ...base, number: ctx.tag + other });
        const source = await make.invoice({ ...base, number: ctx.tag + suffix });
        for (const step of name === "no-digits" ? ["", ".again", ".third"] : [""]) {
            const again = await send("duplicate." + name + step, "POST", "/invoices/" + source.id + "/duplicate");
            if (again.status < 300) ctx.later(() => send("cleanup.invoice", "DELETE", "/invoices/" + again.data.id));
        }
    }
    await send("client.delete-active", "DELETE", "/clients/" + client.id);
    const category = await make.category(), mine = await make.expense({ userId: users.owner, categoryId: category.id });
    await get("expense.with-query", "/expenses/" + mine.id, { page: 1 });
}
owners.description = "What a status change does to the payments of an invoice, whose name an invoice carries after an administrator writes it, and the numbers of its copies.";

async function lists(ctx) {
    const { as } = ctx, { alpha, beta, made } = await listed(ctx, maker(ctx));
    const clients = { contains: "CONTAINS", ids: [alpha.id, beta.id], status: "ACTIVE" };
    const info = (name, body, actor = ctx) => actor.send("info." + name, "POST", "/invoices/info", body);
    const mine = { page: 1, pageSize: 50, clients };
    await info("clients", mine);
    for (const sortColumn of ["ID", "CLIENT", "DUE_ON", "ISSUE_DATE", "AMOUNT", "BALANCE"]) for (const sortOrder of ["ASCENDING", "DESCENDING"]) {
        await info("sort." + sortColumn + "." + sortOrder, { ...mine, sortColumn, sortOrder });
    }
    await info("sort.no-order", { ...mine, sortColumn: "AMOUNT" });
    for (const [name, fields] of Object.entries({
        "page-1": { pageSize: 3 }, "page-2": { page: 2, pageSize: 3 }, "page-3": { page: 3, pageSize: 3 }, "page-0": { page: 0 }, "no-page": { page: undefined, pageSize: undefined },
        "one-client": { clients: { ...clients, ids: [alpha.id] } }, "not-client": { clients: { ...clients, contains: "DOES_NOT_CONTAIN", ids: [alpha.id] } },
        "clients-archived": { clients: { ...clients, status: "ARCHIVED" } }, "clients-all": { clients: { ...clients, status: "ALL" } }, "clients-no-status": { clients: { contains: "CONTAINS", ids: [alpha.id] } },
        "status-sent": { statuses: ["SENT"] }, "status-overdue": { statuses: ["OVERDUE"] }, "status-part": { statuses: ["PARTIALLY_PAID"] }, "status-two": { statuses: ["UNSENT", "VOID"] }, "status-none": { statuses: [] },
        "status-unknown": { statuses: ["LATE"] },
        "exact-amount": { exactAmount: 2000 }, "greater-amount": { greaterThanAmount: 2000 }, "less-amount": { lessThanAmount: 2000 }, "exact-balance": { exactBalance: 2000 },
        "greater-balance": { greaterThanBalance: 2000 }, "less-balance": { lessThanBalance: 2000 }, "between-amount": { greaterThanAmount: 1000, lessThanAmount: 4000 },
        "issue-date": { issueDate: { "issue-date-start": "2023-01-01T00:00:00Z", "issue-date-end": "2023-01-02T00:00:00Z" } },
        "issue-date-start": { issueDate: { "issue-date-start": "2031-01-01T00:00:00Z" } }, "issue-date-only": { issueDate: { "issue-date-start": "2023-01-01", "issue-date-end": "2023-12-31" } },
        "number": { invoiceNumber: made[0].number }, "number-part": { invoiceNumber: ctx.tag.slice(3) }, "number-upper": { invoiceNumber: made[0].number.toUpperCase() },
        "number-strict": { invoiceNumber: made[0].number, strictSearch: true }, "number-part-strict": { invoiceNumber: ctx.tag, strictSearch: true },
    })) await info(name, { ...mine, ...fields });
    await info("unknown-client", { page: 1, pageSize: 5, clients: { ...clients, ids: [NOBODY] } });
    await info("page-size-5001", { page: 1, pageSize: 5001 });
    const list = (name, query, actor = ctx) => actor.get("list." + name, "/invoices", query);
    await list("default", {});
    for (const sort of ["ID", "CLIENT", "DUE_ON", "ISSUE_DATE", "AMOUNT", "BALANCE"]) await list("sort." + sort, { "sort-column": sort, "sort-order": "DESCENDING", "page-size": 200 });
    await list("sort.lower-case", { "sort-column": "amount" });
    await list("status-overdue", { statuses: "OVERDUE", "page-size": 200 });
    await list("status-two", { statuses: ["OVERDUE", "UNSENT"], "page-size": 200 });
    await list("status-comma", { statuses: "OVERDUE,UNSENT", "page-size": 200 });
    await list("status-unknown", { statuses: "LATE" });
    await list("page-0", { page: 0 });
    await list("page-size-0", { "page-size": 0 });
    await list("page-size-5001", { "page-size": 5001 });
    for (const role of ["admin", "member"]) {
        await info("role", mine, as(role));
        await list("role", { "page-size": 5 }, as(role));
    }
}
lists.description = "The two invoice lists with one owner key: the filters, the sort orders, the pages, and the answers to an administrator and a member.";

async function listSorts(ctx) {
    const { get, send } = ctx, { alpha, beta, made } = await listed(ctx, maker(ctx));
    const list = (name, query) => get("list." + name, "/invoices", { "page-size": 200, ...query });
    for (const sort of ["ID", "CLIENT", "DUE_ON", "ISSUE_DATE", "AMOUNT", "BALANCE"]) {
        await list("sort." + sort + ".ASCENDING", { "sort-column": sort, "sort-order": "ASCENDING" });
        await list("sort." + sort + ".no-order", { "sort-column": sort });
    }
    await list("sort.BALANCE.DESCENDING", { "sort-column": "BALANCE", "sort-order": "DESCENDING" });
    await list("sort.order-only", { "sort-order": "DESCENDING" });
    await list("sort.unknown", { "sort-column": "NUMBER" });
    await list("sort.order-unknown", { "sort-column": "ID", "sort-order": "DOWN" });
    await list("page-past-the-end", { page: 50 });
    const clients = { contains: "CONTAINS", ids: [alpha.id, beta.id], status: "ACTIVE" };
    const info = (name, body) => send("info." + name, "POST", "/invoices/info", { page: 1, pageSize: 50, clients, ...body });
    await info("number-upper-strict", { invoiceNumber: made[0].number.toUpperCase(), strictSearch: true });
    await info("sort.unknown", { sortColumn: "NUMBER" });
    await info("sort.order-unknown", { sortColumn: "ID", sortOrder: "DOWN" });
    await info("page-size-0", { pageSize: 0 });
    await info("contains-unknown", { clients: { ...clients, contains: "MAYBE" } });
    // When a sent invoice turns overdue: due dates around the time of the run.
    const make = maker(ctx), now = Date.now(), day = 86_400_000, midnight = now - now % day;
    for (const [name, due] of Object.entries({ "due-an-hour-ahead": now + day / 24, "due-an-hour-ago": now - day / 24, "due-today": midnight, "due-yesterday": midnight - day,
        "due-end-of-yesterday": midnight - 1000 })) {
        const row = await make.invoice({ clientId: alpha.id, issuedDate: PAST.issuedDate, dueDate: new Date(due).toISOString() });
        await send("fixture.status", "PATCH", "/invoices/" + row.id + "/status", { invoiceStatus: "SENT" });
        await get(name, "/invoices/" + row.id);
    }
    await info("due-dates", { clients: { ...clients, ids: [alpha.id] } });
}
listSorts.description = "The sort orders and the refusals of the two invoice lists with one owner key, and when a sent invoice turns overdue (recordedAt gives the time of the run).";

async function listOrders(ctx) {
    const { get, send } = ctx, make = maker(ctx), client = await make.client();
    // The order of the creation is not the order of the numbers, and the numbers order differently as text, as values and by case.
    for (const suffix of ["-c", "-10", "-a", "-B", "-9", "-a"]) await make.invoice({ clientId: client.id, number: ctx.tag + suffix });
    const clients = { contains: "CONTAINS", ids: [client.id], status: "ACTIVE" };
    for (const [name, column, order] of [["default"], ["order-only", undefined, "DESCENDING"], ["ID.ASCENDING", "ID", "ASCENDING"], ["ID.DESCENDING", "ID", "DESCENDING"]]) {
        await get("list." + name, "/invoices", { "page-size": 200, ...(column && { "sort-column": column }), ...(order && { "sort-order": order }) });
        await send("info." + name, "POST", "/invoices/info", { page: 1, pageSize: 50, clients, ...(column && { sortColumn: column }), ...(order && { sortOrder: order }) });
    }
}
listOrders.description = "The order of the two invoice lists without a sort column and by ID, for invoices whose numbers are not in the order of their creation.";

async function imports(ctx) {
    const { send, get, users } = ctx, make = maker(ctx);
    const client = await make.client(), stranger = await make.client();
    // Names, creation and rates each give another order, so the order of the lines shows what sorts them.
    const project = (suffix, amount) => make.project({ name: ctx.tag + suffix, clientId: client.id, billable: true, hourlyRate: { amount } });
    const billable = await project("-m", 5000), second = await project("-z", 3300), third = await project("-a", 4100);
    const task = (await send("fixture.task", "POST", "/projects/" + billable.id + "/tasks", { name: ctx.tag + "-task" })).data;
    const day = (date, from, to) => [date + "T" + from + ":00Z", date + "T" + to + ":00Z"];
    const entries = [await make.entry(billable.id, ...day("2023-10-11", "10:00", "11:30")), await make.entry(billable.id, ...day("2023-10-11", "12:00", "12:20"), { taskId: task.id }),
        await make.entry(billable.id, ...day("2023-10-12", "09:00", "10:00"), { billable: false }), await make.entry(second.id, ...day("2023-10-12", "09:00", "09:50")),
        await make.entry(third.id, ...day("2023-10-12", "11:00", "11:40"))];
    const category = await make.category(), priced = await make.category({ hasUnitPrice: true, unit: "km", priceInCents: 73 });
    const spent = [await make.expense({ projectId: billable.id, userId: users.owner, categoryId: category.id, billable: true, amount: 12.5, date: "2023-10-11T00:00:00Z" }),
        await make.expense({ projectId: billable.id, userId: users.owner, categoryId: priced.id, billable: true, amount: 3, date: "2023-10-12T00:00:00Z" }),
        await make.expense({ projectId: billable.id, userId: users.owner, categoryId: category.id, billable: false, amount: 99, date: "2023-10-12T00:00:00Z" })];
    const range = { from: "2023-10-11T00:00:00Z", to: "2023-10-12T23:59:59Z", importExpenses: false, roundTimeEntryDuration: false,
        projectFilter: { contains: "CONTAINS", ids: [billable.id, second.id, third.id], status: "ALL" } };
    const run = async (name, body, again = false, clientId = client.id) => {
        const row = await make.invoice({ clientId });
        await send("import." + name, "POST", "/invoices/" + row.id + "/items/import", { ...range, ...body });
        if (again) await again(row);
        // Deleting the invoice releases what it imported.
        await send("import." + name + ".delete", "DELETE", "/invoices/" + row.id);
    };
    const DETAILED = { timeEntryGroupType: "DETAILED", timeEntryFieldsForDetailedGroup: ["DESCRIPTION"] };
    await run("detailed", DETAILED, async (row) => {
        await get("import.detailed.read", "/invoices/" + row.id);
        await get("import.detailed.entry", "/time-entries/" + entries[0].id);
        await send("import.detailed.again", "POST", "/invoices/" + row.id + "/items/import", { ...range, ...DETAILED });
        const taken = await make.invoice({ clientId: client.id });
        await send("import.taken-by-another", "POST", "/invoices/" + taken.id + "/items/import", { ...range, ...DETAILED });
        await send("import.detailed.delete-line", "DELETE", "/invoices/" + row.id + "/items/1");
        await send("import.after-delete-line", "POST", "/invoices/" + taken.id + "/items/import", { ...range, ...DETAILED });
        await send("import.taken.duplicate", "POST", "/invoices/" + taken.id + "/duplicate").then(({ data }) =>
            ctx.later(() => send("cleanup.invoice", "DELETE", "/invoices/" + data.id)));
        await send("import.taken.delete", "DELETE", "/invoices/" + taken.id);
    });
    await run("detailed-all-fields", { timeEntryGroupType: "DETAILED", timeEntryFieldsForDetailedGroup: ["PROJECT", "TASK", "TAGS", "DESCRIPTION", "DATE", "USER"] });
    await run("detailed-no-fields", { timeEntryGroupType: "DETAILED" });
    await run("single", { timeEntryGroupType: "SINGLE_ITEM" });
    for (const [first, then] of [["PROJECT", "NONE"], ["PROJECT", "TASK"], ["PROJECT", "USER"], ["PROJECT", "DATE"], ["PROJECT", "DESCRIPTION"], ["DATE", "PROJECT"], ["USER", "DESCRIPTION"], ["PROJECT", undefined]]) {
        await run("grouped." + first + "." + (then ?? "unset"), { timeEntryGroupType: "GROUPED", timeEntryPrimaryGroupBy: first, timeEntrySecondaryGroupBy: then });
    }
    await run("grouped.unset", { timeEntryGroupType: "GROUPED" });
    await run("round", { ...DETAILED, roundTimeEntryDuration: true });
    await run("expenses", { ...DETAILED, importExpenses: true }, (row) => get("import.expenses.read-expense", "/expenses/" + spent[0].id));
    await run("expenses-detailed", { timeEntryGroupType: "SINGLE_ITEM", importExpenses: true, expensesGroupType: "DETAILED", expenseFieldsForDetailedGroup: ["PROJECT", "TASK", "CATEGORY", "NOTE", "DATE", "USER"] });
    for (const by of ["CATEGORY", "PROJECT", "USER"]) await run("expenses-grouped." + by, { timeEntryGroupType: "SINGLE_ITEM", importExpenses: true, expensesGroupType: "GROUPED", expensesGroupBy: by });
    await run("other-projects", { ...DETAILED, projectFilter: { contains: "DOES_NOT_CONTAIN", ids: [billable.id, second.id, third.id], status: "ALL" }, from: "2023-10-11T09:59:00Z", to: "2023-10-11T09:59:30Z" });
    await run("unknown-project", { ...DETAILED, projectFilter: { contains: "CONTAINS", ids: [NOBODY], status: "ALL" } });
    await run("narrow", { ...DETAILED, from: "2023-10-11T11:00:00Z", to: "2023-10-11T11:10:00Z" });
    for (const [name, from, to] of [["start-inside", "09:59", "10:30"], ["end-inside", "11:00", "11:40"], ["exact", "10:00", "11:30"], ["start-exact", "10:00", "10:30"], ["end-at-start", "09:00", "10:00"]]) {
        await run("range." + name, { ...DETAILED, from: "2023-10-11T" + from + ":00Z", to: "2023-10-11T" + to + ":00Z" });
    }
    await run("other-client", { timeEntryGroupType: "SINGLE_ITEM" }, false, stranger.id);
    await run("entry-start-edge", { ...DETAILED, from: "2023-10-11T10:00:00Z", to: "2023-10-11T10:00:00Z" });
    await send("import.unknown-invoice", "POST", "/invoices/" + NOBODY + "/items/import", { ...range, ...DETAILED });
}
imports.description = "Imports of time and expenses into an invoice with one owner key: the lines of each grouping, what a second import does, and what a deletion releases.";

async function importRanges(ctx) {
    const { send, get, as } = ctx, make = maker(ctx), admin = as("admin"), theirs = maker({ ...ctx, ...admin });
    const client = await make.client();
    // The descriptions sort the other way from the project names, and the creation another way again.
    const project = (suffix, amount) => make.project({ name: ctx.tag + suffix, clientId: client.id, billable: true, hourlyRate: { amount } });
    const m = await project("-m", 5000), z = await project("-z", 3300), a = await project("-a", 4100);
    const tags = [];
    for (const name of ["-tag-z", "-tag-a"]) {
        const tag = (await send("fixture.tag", "POST", "/tags", { name: ctx.tag + name })).data;
        tags.push(tag.id);
        ctx.later(async () => {
            await send("cleanup.tag-archive", "PUT", "/tags/" + tag.id, { name: tag.name, archived: true });
            await send("cleanup.tag", "DELETE", "/tags/" + tag.id);
        });
    }
    const at = (day, from, to) => ["2023-10-" + day + "T" + from + ":00Z", "2023-10-" + day + "T" + to + ":00Z"];
    await make.entry(z.id, ...at(11, "10:00", "11:00"), { description: "zz-money-b", tagIds: tags });
    await make.entry(a.id, ...at(11, "21:30", "22:30"), { description: "zz-money-d" });
    await make.entry(m.id, ...at(11, "22:30", "23:00"), { description: "zz-money-a" });
    await make.entry(m.id, ...at(12, "09:00", "10:00"), { description: "zz-money-C" });
    await theirs.entry(m.id, ...at(12, "12:00", "13:00"), { description: "zz-money-a" });
    const ids = [m.id, z.id, a.id], all = { contains: "CONTAINS", ids, status: "ALL" };
    const base = { from: "2023-10-10T00:00:00Z", to: "2023-10-14T00:00:00Z", importExpenses: false, roundTimeEntryDuration: false, projectFilter: all,
        timeEntryGroupType: "DETAILED", timeEntryFieldsForDetailedGroup: ["DESCRIPTION"] };
    const run = async (name, body, actor = ctx) => {
        const row = await make.invoice({ clientId: client.id });
        await actor.send(name, "POST", "/invoices/" + row.id + "/items/import", { ...base, ...body });
        await send("import.release", "DELETE", "/invoices/" + row.id);
    };
    await run("wide", {});
    for (const [who, actor] of [["owner", ctx], ["admin", admin]]) {
        // The owner's calendar is two hours ahead of UTC on these days, the admin's is UTC.
        for (const [from, to] of [["11T00:00:00", "11T21:59:59"], ["11T00:00:00", "11T22:00:00"], ["11T00:00:00", "11T23:59:59"], ["11T00:00:00", "12T00:00:00"], ["11T10:30:00", "12T00:00:00"],
            ["10T21:59:59", "12T00:00:00"], ["11T22:00:00", "13T00:00:00"], ["12T00:00:00", "13T00:00:00"], ["11T21:59:59", "13T00:00:00"], ["12T00:00:00", "12T23:59:59"], ["13T00:00:00", "11T00:00:00"]]) {
            await run("range." + who + "." + from + "." + to, { from: "2023-10-" + from + "Z", to: "2023-10-" + to + "Z" }, actor);
        }
    }
    await run("not-contains", { projectFilter: { ...all, contains: "DOES_NOT_CONTAIN", ids: [m.id] } });
    await run("active", { projectFilter: { ...all, status: "ACTIVE" } });
    await run("archived", { projectFilter: { ...all, status: "ARCHIVED" } });
    await run("no-ids", { projectFilter: { contains: "CONTAINS", ids: [], status: "ALL" } });
    await run("no-fields", { timeEntryFieldsForDetailedGroup: undefined });
    await run("tags", { timeEntryFieldsForDetailedGroup: ["TAGS"] });
    await run("tags-and-project", { timeEntryFieldsForDetailedGroup: ["PROJECT", "TAGS"] });
    await run("grouped.PROJECT.DESCRIPTION", { timeEntryGroupType: "GROUPED", timeEntryPrimaryGroupBy: "PROJECT", timeEntrySecondaryGroupBy: "DESCRIPTION" });
    await run("grouped.USER.PROJECT", { timeEntryGroupType: "GROUPED", timeEntryPrimaryGroupBy: "USER", timeEntrySecondaryGroupBy: "PROJECT" });
    await run("grouped.DATE.NONE", { timeEntryGroupType: "GROUPED", timeEntryPrimaryGroupBy: "DATE", timeEntrySecondaryGroupBy: "NONE" });
    await send("project.archive", "PUT", "/projects/" + z.id, { archived: true });
    await run("archived-project.ALL", {});
    await run("archived-project.ACTIVE", { projectFilter: { ...all, status: "ACTIVE" } });
    const taxed = await make.invoice({ clientId: client.id });
    await send("own-line", "POST", "/invoices/" + taxed.id + "/items", line(100, 1000));
    await send("own-line.import", "POST", "/invoices/" + taxed.id + "/items/import", base);
    await get("own-line.read", "/invoices/" + taxed.id);
}
importRanges.description = "Which entries an import takes: the range against the calendar of the caller, the project filter, and the order and text of the lines. The owner's calendar is Europe/Belgrade, the admin's is UTC.";

async function expenses(ctx) {
    const { send, form, get, users } = ctx, make = maker(ctx);
    const client = await make.client(), project = await make.project({ clientId: client.id, billable: true }), other = await make.project();
    const task = (await send("fixture.task", "POST", "/projects/" + project.id + "/tasks", { name: ctx.tag + "-task" })).data;
    const flat = await make.category({}, "category.create"), priced = await make.category({ hasUnitPrice: true, unit: "km", priceInCents: 73 }, "category.create.priced");
    const half = await make.category({ hasUnitPrice: true, unit: "zz-money-unit", priceInCents: 25 }, "category.create.half");
    const base = { userId: users.owner, categoryId: flat.id };
    const whole = await make.expense({ ...base, projectId: project.id, taskId: task.id, billable: true, amount: 12.5, date: "2031-03-05T13:14:15Z" }, "create.all");
    await get("create.all.read", "/expenses/" + whole.id);
    await make.expense({ ...base, notes: undefined }, "create.minimal");
    for (const amount of ["12.345", "12.355", "0.005", "0.015", "1.005", "-0.005", "-12.345", "abc", ""]) await make.expense({ ...base, amount }, "create.amount." + amount);
    for (const amount of ["3", "2.5", "0.5", "1.499", "-2"]) await make.expense({ ...base, categoryId: priced.id, amount }, "create.priced." + amount);
    for (const amount of ["0.5", "0.1", "0.02", "1.5"]) await make.expense({ ...base, categoryId: half.id, amount }, "create.half." + amount);
    await make.expense({ ...base, taskId: task.id }, "create.task-without-project");
    await make.expense({ ...base, taskId: task.id, projectId: other.id }, "create.task-of-other-project");
    await make.expense({ ...base, taskId: NOBODY, projectId: project.id }, "create.unknown-task");
    await make.expense({ ...base, date: "2031-03-05T13:14:15.678Z" }, "create.milliseconds");
    await make.expense({ ...base, billable: "maybe" }, "create.billable-word");
    await make.expense({ ...base, notes: "" }, "create.empty-notes");
    const receipt = await make.expense({ ...base, file: PNG }, "create.receipt");
    await get("receipt.read", "/expenses/" + receipt.id);
    await get("receipt.download", "/expenses/" + receipt.id + "/files/" + receipt.fileId);
    await get("receipt.unknown-file", "/expenses/" + receipt.id + "/files/" + NOBODY);
    // The name, the declared type and the content of a receipt, each changed alone.
    const words = Buffer.from("zz-money").toString("base64");
    for (const [name, fields] of Object.entries({ "text": { name: "zz-money.txt", type: "text/plain", base64: words }, "png-as-txt": { name: "zz-money.txt" },
        "png-as-text-type": { type: "text/plain" }, "text-as-png": { base64: words }, "pdf": { name: "zz-money.pdf", type: "application/pdf", base64: Buffer.from("%PDF-1.4\n%%EOF\n").toString("base64") } })) {
        await make.expense({ ...base, file: { ...PNG, ...fields } }, "create.file." + name);
    }
    const put = (name, id, body) => form(name, "PUT", "/expenses/" + id, body);
    const now = { ...base, amount: 12.5, date: "2031-03-05T13:14:15Z", projectId: project.id, taskId: task.id, billable: true, notes: "zz-money-note" };
    const changed = { userId: users.admin, categoryId: priced.id, amount: 7, date: "2031-04-01T00:00:00Z", projectId: other.id, billable: false, notes: "zz-money-changed" };
    // Every field differs, and changeFields names one: the answer shows which fields a change takes.
    for (const field of ["NOTES", "AMOUNT", "DATE", "BILLABLE", "USER", "TASK", "PROJECT", "CATEGORY", "FILE"]) {
        await put("update." + field, whole.id, { ...changed, changeFields: [field] });
        await put("update.restore", whole.id, { ...now, changeFields: ["USER", "DATE", "PROJECT", "TASK", "CATEGORY", "NOTES", "AMOUNT", "BILLABLE"] });
    }
    await put("update.two-fields", whole.id, { ...changed, changeFields: ["NOTES", "BILLABLE"] });
    await put("update.no-change-fields", whole.id, changed);
    await put("update.unknown-field", whole.id, { ...now, changeFields: ["COLOR"] });
    await put("update.lower-case-field", whole.id, { ...now, changeFields: ["notes"] });
    await put("update.no-project", whole.id, { ...now, projectId: undefined, taskId: undefined, changeFields: ["NOTES"] });
    await put("update.clear-project", whole.id, { ...now, projectId: undefined, taskId: undefined, changeFields: ["PROJECT"] });
    await get("update.read", "/expenses/" + whole.id);
    for (const [name, fields] of Object.entries({ "no-amount": { amount: undefined }, "no-date": { date: undefined }, "no-category": { categoryId: undefined }, "no-user": { userId: undefined },
        "unknown-category": { categoryId: NOBODY }, "unknown-user": { userId: NOBODY }, "unknown-task": { taskId: NOBODY }, "unknown-project": { projectId: NOBODY } })) {
        await put("update." + name + ".notes", whole.id, { ...now, ...fields, changeFields: ["NOTES"] });
    }
    await put("update.receipt-notes", receipt.id, { ...base, amount: 10, date: "2031-03-05T00:00:00Z", notes: "zz-money-changed", changeFields: ["NOTES"] });
    await put("update.receipt-replace", receipt.id, { ...base, amount: 10, date: "2031-03-05T00:00:00Z", file: PNG, changeFields: ["FILE"] });
    await put("update.unknown", NOBODY, now);
    await get("read.unknown", "/expenses/" + NOBODY);
    await get("read.malformed", "/expenses/not-an-id");
    await send("delete.receipt", "DELETE", "/expenses/" + receipt.id);
    await get("receipt.after-delete", "/expenses/" + receipt.id + "/files/" + receipt.fileId);
}
expenses.description = "Expenses with one owner key: whole answers, amounts and their rounding with and without a unit price, receipts, and which fields each value of changeFields takes.";

async function expenseLists(ctx) {
    const { send, get, users, as } = ctx, make = maker(ctx);
    const client = await make.client(), project = await make.project({ clientId: client.id });
    const flat = await make.category(), priced = await make.category({ hasUnitPrice: true, unit: "km", priceInCents: 73 });
    // Dates far ahead put the run's expenses on the first page, which is ordered by date.
    const add = (role, date, fields) => make.expense({ userId: users[role], categoryId: flat.id, date: date.includes("T") ? date : date + "T00:00:00Z", ...fields }, "create." + role, as(role));
    await add("owner", "2098-03-05", { amount: 1.11, projectId: project.id });
    await add("owner", "2098-03-07", { amount: 2.22, categoryId: priced.id });
    await add("owner", "2098-03-05", { amount: 3.33, billable: true });
    for (const role of ["admin", "team_manager", "second_member", "member"]) await add(role, "2098-03-06", { amount: 4.44, projectId: project.id });
    await add("owner", "2098-03-16", { amount: 5.55 });
    await add("owner", "2098-03-18T23:30:00Z", { amount: 6.66, file: PNG });
    for (const role of Object.keys(users)) {
        await as(role).get("list." + role, "/expenses");
        await as(role).get("list.page." + role, "/expenses", { page: 1, "page-size": 3 });
        for (const target of ["owner", "member"]) await as(role).get("list.user-" + target + "." + role, "/expenses", { "user-id": users[target], "page-size": 20 });
    }
    await get("list.page-2", "/expenses", { page: 2, "page-size": 3 });
    await get("list.page-0", "/expenses", { page: 0 });
    await get("list.page-size-0", "/expenses", { "page-size": 0 });
    await get("list.unknown-user", "/expenses", { "user-id": NOBODY });
    // The category list: name filter, archived records, order.
    const name = ctx.tag.toUpperCase();
    const extra = [];
    for (const suffix of ["-b", "-A", "-c"]) extra.push(await make.category({ name: ctx.tag + suffix }));
    const categories = (step, query) => get("categories." + step, "/expenses/categories", { "page-size": 200, ...query });
    await categories("default", { "page-size": 50 });
    await categories("name", { name: ctx.tag });
    await categories("name-upper", { name });
    await categories("name-inside", { name: ctx.tag.slice(4) });
    for (const order of ["ASCENDING", "DESCENDING"]) await categories("sort." + order, { name: ctx.tag, "sort-column": "NAME", "sort-order": order });
    await categories("page-2", { name: ctx.tag, page: 2, "page-size": 2 });
    await categories("page-0", { page: 0 });
    await send("category.archive", "PATCH", "/expenses/categories/" + extra[0].id + "/status", { archived: true });
    await categories("archived", { name: ctx.tag, archived: true });
    await categories("active", { name: ctx.tag, archived: false });
    await categories("not-archived-word", { name: ctx.tag, archived: "maybe" });
    // Category writes that meet money: unit price limits, a category in use, an archived category.
    const put = (step, body) => send("category.update." + step, "PUT", "/expenses/categories/" + extra[1].id, body);
    await put("price", { name: extra[1].name, hasUnitPrice: true, unit: "km", priceInCents: 150 });
    await put("price-off", { name: extra[1].name, hasUnitPrice: false, unit: "km", priceInCents: 150 });
    await put("price-decimal", { name: extra[1].name, hasUnitPrice: true, unit: "km", priceInCents: 1.5 });
    await put("price-negative", { name: extra[1].name, hasUnitPrice: true, unit: "km", priceInCents: -1 });
    await put("price-without-unit", { name: extra[1].name, hasUnitPrice: true, priceInCents: 150 });
    await put("same-name", { name: extra[2].name });
    await make.category({ hasUnitPrice: true, priceInCents: 150 }, "category.create.price-without-unit").catch(() => {});
    await make.category({ hasUnitPrice: true, unit: "km" }, "category.create.unit-without-price").catch(() => {});
    await send("category.update.archived", "PUT", "/expenses/categories/" + extra[0].id, { name: extra[0].name + "-2" });
    await send("category.create.same-as-archived", "POST", "/expenses/categories", { name: extra[0].name + "-2" });
    await send("category.delete.active", "DELETE", "/expenses/categories/" + flat.id);
    await send("category.archive.used", "PATCH", "/expenses/categories/" + flat.id + "/status", { archived: true });
    await get("list.archived-category", "/expenses", { "page-size": 3 });
    await send("category.delete.used", "DELETE", "/expenses/categories/" + flat.id);
    await get("list.deleted-category", "/expenses", { "page-size": 3 });
}
expenseLists.description = "The expense list and the category list with each key: whose expenses each caller sees, the pages, the day and week totals, the filters, and category writes that carry a price. A second member key made the rows with a `user`.";

async function settings(ctx) {
    const { send, get, as } = ctx, make = maker(ctx);
    const { data: before } = await get("read", "/invoices/settings");
    const { labels: { totalAmount, ...labels }, exportFields, defaults } = before;
    const { taxPercent, tax2Percent, subject, notes, taxType, dueDays, companyId, itemTypeId } = defaults;
    const original = { labels: { totalAmountDue: totalAmount, ...labels }, exportFields, defaults: { taxPercent, tax2Percent, subject, notes, taxType, dueDays, companyId, itemTypeId } };
    ctx.later(async () => {
        await send("restore", "PUT", "/invoices/settings", original);
        const { data } = await get("restore.read", "/invoices/settings");
        if (JSON.stringify(data) !== JSON.stringify(before)) throw new Error("the invoice settings differ after the restore");
    });
    const put = (name, body, actor = ctx) => actor.send(name, "PUT", "/invoices/settings", body);
    const client = await make.client();
    await put("update.all", { labels: { ...original.labels, amount: "zz-money-AMOUNT", totalAmountDue: "zz-money-DUE" }, exportFields: { ...exportFields, rtl: true, tax: false },
        defaults: { ...original.defaults, taxPercent: 7.5, tax2Percent: 2, subject: "zz-money-subject", notes: "zz-money-notes", taxType: "COMPOUND", dueDays: 21 } });
    await get("update.all.read", "/invoices/settings");
    const draft = await make.invoice({ clientId: client.id }, "invoice.create");
    await get("invoice.read", "/invoices/" + draft.id);
    await send("invoice.duplicate", "POST", "/invoices/" + draft.id + "/duplicate").then(({ data }) => ctx.later(() => send("cleanup.invoice", "DELETE", "/invoices/" + data.id)));
    await put("update.one-tax", { ...original, defaults: { ...original.defaults, tax2Percent: 2 } });
    const single = await make.invoice({ clientId: client.id }, "invoice.create.one-tax");
    await get("invoice.read.one-tax", "/invoices/" + single.id);
    await put("update.labels-only", { labels: original.labels });
    await get("update.labels-only.read", "/invoices/settings");
    await put("update.no-labels", { exportFields, defaults: original.defaults });
    await put("update.label-missing", { ...original, labels: { ...original.labels, amount: undefined } });
    await put("update.label-21", { ...original, labels: { ...original.labels, amount: "x".repeat(21) } });
    await put("update.label-empty", { ...original, labels: { ...original.labels, amount: "" } });
    await put("update.tax-101", { ...original, defaults: { ...original.defaults, taxPercent: 101 } });
    await put("update.days-negative", { ...original, defaults: { ...original.defaults, dueDays: -1 } });
    await put("update.no-notes", { ...original, defaults: { ...original.defaults, notes: undefined } });
    await put("update.empty", {});
    await get("read.after", "/invoices/settings");
    for (const role of ["admin", "member"]) await as(role).get("read." + role, "/invoices/settings");
}
settings.description = "The invoice settings with one owner key under the settings lock: what an update keeps, what a new invoice takes from them, and the refusals. The settings were restored and read back.";

async function roles(ctx) {
    const { users, as } = ctx, make = maker(ctx);
    const client = await make.client(), project = await make.project(), category = await make.category(), owner = users.owner;
    const secret = await make.project({ isPublic: false });
    const invoice = await make.invoice({ clientId: client.id });
    await ctx.send("fixture.line", "POST", "/invoices/" + invoice.id + "/items", line(100, 1000));
    await ctx.send("fixture.payment", "POST", "/invoices/" + invoice.id + "/payments", { amount: 100, paymentDate: "2026-12-01T00:00:00Z" });
    const [payment] = (await ctx.get("fixture.payments", "/invoices/" + invoice.id + "/payments")).data;
    const theirs = await make.expense({ userId: owner, categoryId: category.id, file: PNG });
    const full = { clientId: client.id, currency: "USD", number: invoice.number, ...DATES };
    for (const role of ["admin", "team_manager", "second_member", "member"]) {
        const actor = as(role), me = users[role], base = { userId: me, categoryId: category.id };
        const mine = await make.expense({ ...base, projectId: project.id, billable: true, file: PNG }, "expense.create.own", actor);
        await actor.get("expense.read.own", "/expenses/" + mine.id);
        await actor.get("expense.file.own", "/expenses/" + mine.id + "/files/" + mine.fileId);
        const body = { ...base, amount: 11, date: "2031-03-05T00:00:00Z", notes: "zz-money-changed", projectId: project.id };
        await actor.form("expense.update.own", "PUT", "/expenses/" + mine.id, { ...body, changeFields: ["NOTES", "AMOUNT"] });
        await actor.form("expense.update.give-away", "PUT", "/expenses/" + mine.id, { ...body, userId: owner, changeFields: ["USER"] });
        await actor.send("expense.delete.own", "DELETE", "/expenses/" + mine.id);
        await make.expense(base, "expense.create.no-project", actor);
        await make.expense({ ...base, projectId: secret.id }, "expense.create.private-project", actor);
        await make.expense(base, "expense.create.no-project.by-owner");
        await make.expense({ ...base, projectId: secret.id }, "expense.create.private-project.by-owner");
        await actor.get("expense.read.other", "/expenses/" + theirs.id);
        await actor.get("expense.file.other", "/expenses/" + theirs.id + "/files/" + theirs.fileId);
        await make.expense({ userId: owner, categoryId: category.id }, "expense.create.other", actor);
        await actor.form("expense.update.other", "PUT", "/expenses/" + theirs.id, { userId: owner, categoryId: category.id, amount: 10, date: "2031-03-05T00:00:00Z", notes: "zz-money-changed", changeFields: ["NOTES"] });
        if (role === "admin") continue;
        await actor.send("expense.delete.other", "DELETE", "/expenses/" + theirs.id);
        await actor.get("invoice.read", "/invoices/" + invoice.id);
        await actor.get("invoice.read.unknown", "/invoices/" + NOBODY);
        await make.invoice({ clientId: client.id }, "invoice.create", actor);
        await make.invoice({ clientId: NOBODY }, "invoice.create.unknown-client", actor);
        await actor.send("invoice.update", "PUT", "/invoices/" + invoice.id, full);
        await actor.send("invoice.status", "PATCH", "/invoices/" + invoice.id + "/status", { invoiceStatus: "SENT" });
        await actor.send("invoice.line", "POST", "/invoices/" + invoice.id + "/items", line(100, 1000));
        await actor.send("invoice.line.delete", "DELETE", "/invoices/" + invoice.id + "/items/1");
        await actor.send("invoice.payment", "POST", "/invoices/" + invoice.id + "/payments", { amount: 100, paymentDate: "2026-12-01T00:00:00Z" });
        await actor.send("invoice.payment.zero", "POST", "/invoices/" + invoice.id + "/payments", { amount: 0, paymentDate: "2026-12-01T00:00:00Z" });
        await actor.send("invoice.payment.delete", "DELETE", "/invoices/" + invoice.id + "/payments/" + payment.id);
        await actor.get("invoice.payments", "/invoices/" + invoice.id + "/payments");
        await actor.get("invoice.export", "/invoices/" + invoice.id + "/export", { userLocale: "en-US" });
        await actor.send("invoice.duplicate", "POST", "/invoices/" + invoice.id + "/duplicate");
        await actor.send("invoice.delete", "DELETE", "/invoices/" + invoice.id);
        await actor.get("categories", "/expenses/categories", { name: ctx.tag });
    }
}
roles.description = "What an administrator, a team manager and two members may do with their own and the owner's expenses, and with an invoice. A second member key made the rows with a `user`.";

export const topics = { invoices, items, payments, statuses, states, "status-writes": statusWrites, owners, lists, "list-sorts": listSorts, "list-orders": listOrders, imports, "import-ranges": importRanges, expenses, "expense-lists": expenseLists, settings, roles };
