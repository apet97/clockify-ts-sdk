# SDK Helper Cookbook

These examples cover the hand-written SDK helper layer: small utilities that
turn common Clockify footguns into repeatable calls. Each snippet names its source in `wrapper/examples/`. The wrapper type-check covers the helper cookbook, the client archive adapter and the invoice example.

## Ensure Or Reuse

Use `ensureTag`, `ensureProject`, or `ensureClient` when re-running a script
should reuse an exact name instead of creating duplicates.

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

Use a typed adapter to translate the generic current-state → archive → delete
workflow into the exact request shapes of the resource you are calling. The
adapter keeps current state typed through the archive callback and makes the
ordering explicit.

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

Clients use a replacement-body envelope. Preserve every editable value from
`getCurrent`—including empty strings—while changing only `archived`; omitting
those values can erase client state:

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

Use `resolveEntityRef` when user input can be either an id or an exact name.
A miss or ambiguous match returns a grounded clarification instead of guessing.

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

Use the helper subpaths for wire-safe values before calling generated resource
methods: money scaling, report filters, date ranges, and bounded bulk work (`mapBounded`,
or `mapBoundedStream` for an iterable or async iterable, read only when there is room).

The money helpers (`toMinor`, `toMajor`, `invoiceItemToWire`,
`invoiceItemFromWire`) enforce one exact-integer envelope on every
minor-unit amount they scale: `Number.isSafeInteger`'s ±2^53−1 range. A value
outside it has already lost precision, so the helper throws `RangeError`
instead of returning a silently wrong amount. `invoiceItemToWire` takes an
item's quantity in units or hours (1.5 is an hour and a half) and its unit price
in minor units, and sends the quantity ×100, as Clockify stores it. A wire
quantity must stay within ±2^46 × 100, where every whole number of hundredths
comes back unchanged from units; past it both helpers throw `RangeError`.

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

`client.expenses.list` returns a doubly-nested wire shape,
`{ expenses: { expenses: [...], count } }`. Use `listExpensesFiltered` to
flatten it into a plain `items[]` array — it also drives Clockify's
`Last-Page` pagination header and applies the `start`/`end` date bounds
client-side, since the server ignores those query params for this endpoint
(see [Expense date filtering](../wrapper/README.md#expense-date-filtering)).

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

Use `runComposition` for multi-step writes where a required later step should
roll back earlier creates, while optional steps can warn and continue.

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

Clockify's invoice `PUT` is replace semantics — a field you omit is wiped, not
left unchanged — and the GET response reports tax/discount as ×100 integers
while the PUT body wants `*Percent` floats. `invoiceUpdate` of
`@apet97/clockify115-sdk/updates` carries every editable field forward from the
GET response and converts the percent scale, so a small patch cannot silently
zero out tax or discount. It refuses, with `UnsafeUpdateError`, a record it
cannot carry forward whole: a missing `clientId`, an invalid field, or items a
replacement would re-tax (unless the patch sets `taxPercent`). A kept tax stays
visible: TAX is added to `visibleZeroFields`. `invoiceUpdate.body` only builds
the body; `invoiceUpdate.apply` reads, builds and sends:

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

// Builds the replacement without sending it; invoiceUpdate.apply reads, builds and sends.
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
