# expenses

`client.expenses`: 6 methods. [Full types](https://apet97.github.io/clockify-ts-sdk/).

A request type with body fields also accepts them nested: the path and query fields, then `body: { ... }`.

## `list`

Get all expenses on a workspace

`ListExpensesRequest`:

- `workspaceId` (`string`, required)
- `page` (`number`, optional)
- `page-size` (`number`, optional)
- `user-id` (`string`, optional) — Filters expenses by the user ID linked to the expense.

## `create`

Create an expense

`ExpenseCreateRequest`:

- `workspaceId` (`string`, required)
- `amount` (`number`, required) — In major currency units: 12.5 is 12.50, and the reply has `total: 1250` in minor units. In a category with a unit price, the number of units.
- `billable` (`boolean`, optional) — Indicates whether expense is billable or not.
- `categoryId` (`string`, required)
- `date` (`string`, required) — Provides a valid yyyy-MM-ddThh:mm:ssZ format date.
- `file` (`Blob | File | Buffer | Uint8Array | string`, optional) — Live Clockify accepts create-expense multipart requests without a file.
- `notes` (`string`, optional) — Represents notes for an expense.
- `projectId` (`string`, optional) — Represents a project identifier across the system. Live Clockify accepts create-expense multipart requests without a projectId.
- `taskId` (`string`, optional)
- `userId` (`string`, required)

## `get`

Get an expense by ID

`GetExpensesRequest`:

- `workspaceId` (`string`, required)
- `expenseId` (`string`, required)

## `update`

Update an expense

Clockify can clear or reset what the request leaves out. `expenseUpdate` from `@apet97/clockify115-sdk/updates` keeps it.

`UpdateExpensesRequest`:

- `workspaceId` (`string`, required)
- `expenseId` (`string`, required)
- `amount` (`number`, required) — In major currency units: 12.5 is 12.50, and the reply has `total: 1250` in minor units. In a category with a unit price, the number of units.
- `billable` (`boolean`, optional) — Indicates whether expense is billable or not.
- `categoryId` (`string`, required)
- `changeFields` (`("USER" | "DATE" | "PROJECT" | "TASK" | "CATEGORY" | "NOTES" | "AMOUNT" | "BILLABLE" | "FILE")[]`, optional) — Only the fields named here change. Without it, Clockify answers 200 and changes nothing. `expenseChangeFields` from `@apet97/clockify115-sdk/updates` derives it from the fields that you change.
- `date` (`string`, required) — Provides a valid yyyy-MM-ddThh:mm:ssZ format date.
- `file` (`Blob | File | Buffer | Uint8Array | string`, optional)
- `notes` (`string`, optional) — Represents notes for an expense.
- `projectId` (`string`, optional)
- `taskId` (`string`, optional)
- `userId` (`string`, required)

## `delete`

Delete an expense

`DeleteExpensesRequest`:

- `workspaceId` (`string`, required)
- `expenseId` (`string`, required)

## `downloadReceipt`

Download a receipt

`DownloadReceiptExpensesRequest`:

- `workspaceId` (`string`, required)
- `expenseId` (`string`, required)
- `fileId` (`string`, required)
