# expenses

`client.expenses`: 6 methods. [Full types](https://apet97.github.io/clockify-ts-sdk/).

A request type with body fields also accepts them nested: the path and query fields, then `body: { ... }`.

## `list`

`ListExpensesRequest`:

- `workspaceId` (`string`, required)
- `page` (`number`, optional)
- `page-size` (`number`, optional)
- `user-id` (`string`, optional) — Filters expenses by the user ID linked to the expense.

## `create`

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

`GetExpensesRequest`:

- `workspaceId` (`string`, required)
- `expenseId` (`string`, required)

## `update`

`UpdateExpensesRequest`:

- `workspaceId` (`string`, required)
- `expenseId` (`string`, required)
- `amount` (`number`, required) — In major currency units: 12.5 is 12.50, and the reply has `total: 1250` in minor units. In a category with a unit price, the number of units.
- `billable` (`boolean`, optional) — Indicates whether expense is billable or not.
- `categoryId` (`string`, required)
- `changeFields` (`("USER" | "DATE" | "PROJECT" | "TASK" | "CATEGORY" | "NOTES" | "AMOUNT" | "BILLABLE" | "FILE")[]`, optional) — Represents a list of expense change fields.
- `date` (`string`, required) — Provides a valid yyyy-MM-ddThh:mm:ssZ format date.
- `file` (`Blob | File | Buffer | Uint8Array | string`, optional)
- `notes` (`string`, optional) — Represents notes for an expense.
- `projectId` (`string`, optional)
- `taskId` (`string`, optional)
- `userId` (`string`, required)

## `delete`

`DeleteExpensesRequest`:

- `workspaceId` (`string`, required)
- `expenseId` (`string`, required)

## `downloadReceipt`

`DownloadReceiptExpensesRequest`:

- `workspaceId` (`string`, required)
- `expenseId` (`string`, required)
- `fileId` (`string`, required)
