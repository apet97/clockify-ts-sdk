# balanceAssignment

`client.balanceAssignment`: 4 methods. [Full types](https://apet97.github.io/clockify-ts-sdk/).

A request type with body fields also accepts them nested: the path and query fields, then `body: { ... }`.

## `createBalanceAssignment`

Creates a new balance assignment for a user in policy

`CreateBalanceAssignmentBalanceAssignmentRequest`:

- `workspaceId` (`string`, required)
- `balance` (`number`, required) — Represents the amount of balance to be created
- `dateRange` (`ClockifyApi.DateRangeV1Request | null`, optional)
- `note` (`string | null`, optional) — Represents note attached to updating balance.
- `policyId` (`string`, required) — Represents the identifier of the policy where the balance assignment will be created
- `userIds` (`string[]`, required) — Represents list of users' identifiers whose balance is to be updated.

## `updateBalanceAssignment`

Updates a specific balance assignment

`UpdateBalanceAssignmentBalanceAssignmentRequest`:

- `workspaceId` (`string`, required)
- `userId` (`string`, required)
- `policyId` (`string`, required)
- `balanceAssignmentId` (`string`, required)
- `balanceChange` (`number`, optional) — Represents the change in balance of the balance assignment
- `dateRange` (`ClockifyApi.DateRangeV1Request`, optional)
- `note` (`string`, optional) — Represents note attached to updating balance.

## `deleteBalanceAssignment`

Deletes a specific balance assignment

`DeleteBalanceAssignmentBalanceAssignmentRequest`:

- `workspaceId` (`string`, required)
- `userId` (`string`, required)
- `policyId` (`string`, required)
- `balanceAssignmentId` (`string`, required)
- `note` (`string`, required) — Represents a note explaining balance deletion

## `getBalanceAssignmentsForUserAndPolicy`

Get all balance assignments of a user in policy

`GetBalanceAssignmentsForUserAndPolicyBalanceAssignmentRequest`:

- `workspaceId` (`string`, required)
- `userId` (`string`, required)
- `policyId` (`string`, required)

## Types

### `DateRangeV1Request`

- `end` (`string`, optional) — Provide end date in YYYY-MM-DD format.
- `start` (`string`, optional) — Provide start date in YYYY-MM-DD format.
