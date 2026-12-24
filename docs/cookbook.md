# SDK Helper Cookbook

Small helpers for common Clockify mistakes. Each snippet is a slice of a source in `wrapper/examples/`.

## Ensure Or Reuse

When you run a script again, `ensureTag`, `ensureProject` and `ensureClient`
reuse an active record with that name, in any letter case, and create no duplicate.

```ts sdk-include=sdk-helper-cookbook.ts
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
```

## Archive Then Delete

A typed adapter maps the steps current state, archive and delete to the request
shapes of one resource.

```ts sdk-include=sdk-helper-cookbook.ts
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
```

A client update replaces the record. Send every editable value of `getCurrent`,
empty strings included, and change only `archived`: an omitted value can erase
client data.

```ts sdk-include=archive-then-delete-client-adapter.ts
import type { createClockifyClient } from "@apet97/clockify115-sdk";
import {
    archiveThenDeleteClient,
    type ArchiveThenDeleteAdapter,
} from "@apet97/clockify115-sdk/ensure";
import type { ClockifyApi, ClockifyRequestBody } from "@apet97/clockify115-sdk/requests";

type ClockifyClient = ReturnType<typeof createClockifyClient>;

export function clientArchiveReplacementBody(
    current: ClockifyApi.Client,
): ClockifyRequestBody<ClockifyApi.UpdateClientsRequest> {
    const body: ClockifyRequestBody<ClockifyApi.UpdateClientsRequest> = {
        name: current.name,
        archived: true,
    };
    for (const key of ["address", "email", "note"] as const) {
        const value = current[key];
        if (typeof value === "string") body[key] = value;
    }
    if (current.ccEmails != null) body.ccEmails = current.ccEmails;
    return body;
}

export function clientArchiveThenDeleteAdapter(
    client: ClockifyClient,
): ArchiveThenDeleteAdapter<ClockifyApi.Client> {
    return {
        getCurrent: ({ workspaceId, id }) =>
            client.clients.get({ workspaceId, clientId: id }),
        archive: async ({ workspaceId, id, current }) => {
            await client.clients.update({
                workspaceId,
                clientId: id,
                body: clientArchiveReplacementBody(current),
            });
        },
        delete: async ({ workspaceId, id }) => {
            await client.clients.delete({ workspaceId, clientId: id });
        },
    };
}
```

## Resolve Names

`resolveEntityRef` takes user input that is an ID or an exact name. For no match
or more than one match, it returns a clarification and does not guess.

```ts sdk-include=sdk-helper-cookbook.ts
const resolvedProject = await resolveEntityRef(
    { name: "Website refresh" },
    {
        noun: "project",
        verb: "log work against",
        list: async () => [{ id: PROJECT_ID, name: "Website refresh" }],
    },
);
if (!resolvedProject.ok) throw new Error(resolvedProject.clarify.clarify);
```

## Build Values

The helper subpaths make safe values for the generated methods: money scaling,
report filters, date ranges and bounded bulk work (`mapBounded`, or
`mapBoundedStream` for an iterable that is read only when there is room).

The money helpers `toMinor`, `toMajor`, `invoiceItemToWire` and
`invoiceItemFromWire` throw `RangeError` for a minor-unit amount outside the
`Number.isSafeInteger` range (±2^53−1). `invoiceItemToWire` takes a quantity in units or hours (1.5 is an hour
and a half) and a unit price in minor units. It sends the quantity ×100, as
Clockify stores it. A wire quantity must be within ±2^46 × 100, where each whole
number of hundredths comes back unchanged; past it both helpers throw
`RangeError`.

```ts sdk-include=sdk-helper-cookbook.ts
const cents = toMinor(129.5, "major");
const invoiceLine = invoiceItemToWire({ quantity: 1.5, unitPrice: cents });
const lastWeek = resolvePeriod(new Date("2026-06-19T12:00:00.000Z"), "last_week");

const reportFilter = detailedFilter({ page: 1, pageSize: 50 });
const archivedProjects = await mapBounded(
    [PROJECT_ID],
    async (projectId) => ({ projectId, archived: true }),
    { concurrency: 2 },
);
```

## Envelope Flattening

`client.expenses.list` returns `{ expenses: { expenses: [...], count } }`.
`listExpensesFiltered` returns a flat `items[]` array, follows the `Last-Page`
header and applies the `start`/`end` date bounds itself, because the server
ignores those query parameters here. Without `limit` it returns at most 50
expenses; when `meta.hasMore` is true, more may match
([Expense date filtering](../wrapper/README.md#expense-date-filtering)).

```ts sdk-include=sdk-helper-cookbook.ts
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
```

## Compose Writes

`runComposition` runs writes in steps. A failed required step rolls back the
earlier creates; a failed optional step gives a warning. A create stays when a
later record that stays, or may exist, can use it, and `rollbackWarnings` names it.

```ts sdk-include=sdk-helper-cookbook.ts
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
```

## Build Invoice Update Bodies

Clockify's invoice `PUT` replaces the record: an omitted field is erased. The
GET response gives tax and discount as ×100 integers, and the PUT body takes
`*Percent` numbers. `invoiceUpdate` of `@apet97/clockify115-sdk/updates` carries
each editable field from the GET response and converts the scale, so a small
patch does not set tax or discount to zero. It throws `UnsafeUpdateError` for a
record that it cannot carry whole: no `clientId` or an invalid field. It keeps
`visibleZeroFields`, which decides whether Clockify charges a tax, and adds a tax
there only when the patch changes its percentage. `invoiceUpdate.body` builds
the body; `invoiceUpdate.apply` reads, builds and sends.

```ts sdk-include=invoice-client.ts
import { type ClockifyApi } from "@apet97/clockify115-sdk";
import { invoiceUpdate } from "@apet97/clockify115-sdk/updates";

const existingInvoice: ClockifyApi.InvoiceDtoFull = {
    id: "invoice_123",
    clientId: "client_123",
    number: "INV-2026-001",
    note: "Thanks for your business",
    tax: 2000,
    tax2: 0,
    discount: 1000,
    currency: "USD",
    issuedDate: "2026-08-01T00:00:00Z",
    dueDate: "2026-08-31T00:00:00Z",
};

const body = invoiceUpdate.body(existingInvoice, {
    note: "Updated note — net 30",
});

console.log("PUT body preserves tax/discount:", body);
if (body.taxPercent !== 20 || body.discountPercent !== 10) {
    console.error("tax/discount were not preserved — this would over/under-bill the client");
    process.exit(1);
}
```

See [`examples/invoice-client.ts`](../wrapper/examples/invoice-client.ts) for
the runnable, self-checking version.
