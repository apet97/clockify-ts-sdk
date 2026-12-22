# balanceAssignment

`client.balanceAssignment`: 4 methods. [Full types](https://apet97.github.io/clockify-ts-sdk/).

A request type with body fields also accepts them nested: the path and query fields, then `body: { ... }`.

## `createBalanceAssignment`

`CreateBalanceAssignmentBalanceAssignmentRequest`:

- `workspaceId` (`string`, required)
- `balance` (`number`, required) — Represents the amount of balance to be created
- `dateRange` (`ClockifyApi.DateRangeV1Request | null`, optional)
- `note` (`string | null`, optional) — Represents note attached to updating balance.
- `policyId` (`string`, required) — Represents the identifier of the policy where the balance assignment will be created
- `userIds` (`string[]`, required) — Represents list of users' identifiers whose balance is to be updated.

## `updateBalanceAssignment`

`UpdateBalanceAssignmentBalanceAssignmentRequest`:

- `workspaceId` (`string`, required)
- `userId` (`string`, required)
- `policyId` (`string`, required)
- `balanceAssignmentId` (`string`, required)
- `balanceChange` (`number`, optional) — Represents the change in balance of the balance assignment
- `dateRange` (`ClockifyApi.DateRangeV1Request`, optional)
- `note` (`string`, optional) — Represents note attached to updating balance.

## `deleteBalanceAssignment`

`DeleteBalanceAssignmentBalanceAssignmentRequest`:

- `workspaceId` (`string`, required)
- `userId` (`string`, required)
- `policyId` (`string`, required)
- `balanceAssignmentId` (`string`, required)
- `note` (`string`, required) — Represents a note explaining balance deletion

## `getBalanceAssignmentsForUserAndPolicy`

`GetBalanceAssignmentsForUserAndPolicyBalanceAssignmentRequest`:

- `workspaceId` (`string`, required)
- `userId` (`string`, required)
- `policyId` (`string`, required)
