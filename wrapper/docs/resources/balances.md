# balances

`client.balances`: 3 methods. [Full types](https://apet97.github.io/clockify-ts-sdk/).

A request type with body fields also accepts them nested: the path and query fields, then `body: { ... }`.

## `listForPolicy`

Get balances for a policy

`ListForPolicyBalancesRequest`:

- `workspaceId` (`string`, required)
- `policyId` (`string`, required)
- `page` (`number`, optional)
- `page-size` (`number`, optional)
- `sort` (`ClockifyApi.BalanceSortColumn`, optional) — If provided, the result is sorted by this column.
- `sort-order` (`ClockifyApi.BalanceSortOrder`, optional) — Sort results in ascending or descending order.

## `update`

Update a balance

`UpdateBalancesRequest`:

- `workspaceId` (`string`, required)
- `policyId` (`string`, required)
- `note` (`string`, required) — Represents a new balance note value.
- `userIds` (`string[]`, required) — Represents the list of users' identifiers whose balance is to be updated.
- `value` (`number`, optional) — Represents the change in balance value.

## `getForUser`

Get balance for a user

`GetForUserBalancesRequest`:

- `workspaceId` (`string`, required)
- `userId` (`string`, required)
- `page` (`number`, optional)
- `page-size` (`number`, optional)
- `sort` (`ClockifyApi.BalanceSortColumn`, optional) — Sort result based on given criteria.
- `sort-order` (`ClockifyApi.BalanceSortOrder`, optional) — Sort result by providing sort order.
