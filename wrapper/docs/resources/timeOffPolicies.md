# timeOffPolicies

`client.timeOffPolicies`: 6 methods. [Full types](https://apet97.github.io/clockify-ts-sdk/).

A request type with body fields also accepts them nested: the path and query fields, then `body: { ... }`.

## `list`

Get policies on a workspace

`ListTimeOffPoliciesRequest`:

- `workspaceId` (`string`, required)
- `page` (`number`, optional)
- `page-size` (`number`, optional)
- `name` (`string`, optional) — Filters policies to names that contain the provided string.
- `status` (`"ACTIVE" | "ARCHIVED" | "ALL"`, optional) — Filters policies by status.
- `sort-column` (`string`, optional) — Column to use for sorting policies.
- `sort-order` (`"ASCENDING" | "DESCENDING"`, optional) — Sort order.

## `create`

Create a time off policy

`CreateTimeOffPolicyRequest`:

- `workspaceId` (`string`, required)
- `allowHalfDay` (`boolean | null`, optional) — Indicates whether policy allows half days.
- `allowNegativeBalance` (`boolean | null`, optional) — Indicates whether policy allows negative balances.
- `approve` (`ClockifyApi.PolicyApprovalDto`, required)
- `archived` (`boolean | null`, optional) — Indicates whether policy is archived.
- `automaticAccrual` (`ClockifyApi.AutomaticAccrualRequest | null`, optional)
- `automaticTimeEntryCreation` (`ClockifyApi.AutomaticTimeEntryCreationRequest | null`, optional)
- `color` (`string | null`, optional) — Policy color as a hex RGB value.
- `everyoneIncludingNew` (`boolean | null`, optional) — Indicates whether policy is applied to future new users.
- `hasExpiration` (`boolean | null`, optional) — Indicates whether the policy balance should have expiration.
- `icon` (`"UMBRELLA" | "SNOWFLAKE" | "FAMILY" | "PLANE" | "STETHOSCOPE" | "HEALTH_METRICS" | "CHILDCARE" | "LUGGAGE" | "MONETIZATION" | "CALENDAR" | null`, optional) — Policy icon.
- `name` (`string`, required) — Represents a name of the new policy.
- `negativeBalance` (`ClockifyApi.NegativeBalanceRequest | null`, optional)
- `timeUnit` (`"DAYS" | "HOURS"`, required) — Time unit of the policy. Clockify requires it and has no default: it refuses a create without it with 400 code 501, "You entered invalid value for field : 'timeUnit'. Value must be from the following set: [DAYS, HOURS]". An update does not change it.
- `userGroups` (`ClockifyApi.PoliciesUserGroupIdsSchema | null`, optional)
- `users` (`ClockifyApi.PoliciesUserIdsSchema`, optional)

## `get`

Get a time off policy

`GetTimeOffPoliciesRequest`:

- `workspaceId` (`string`, required)
- `policyId` (`string`, required)

## `update`

Update a policy

Clockify can clear or reset what the request leaves out. `timeOffPolicyUpdate` from `@apet97/clockify115-sdk/updates` keeps it.

`UpdateTimeOffPoliciesRequest`:

- `workspaceId` (`string`, required)
- `policyId` (`string`, required)
- `allowHalfDay` (`boolean`, required) — Indicates whether policy allows half day.
- `allowNegativeBalance` (`boolean`, required) — Indicates whether policy allows negative balance.
- `approve` (`ClockifyApi.PolicyApprovalDto`, required)
- `archived` (`boolean`, optional) — Indicates whether policy is archived.
- `automaticAccrual` (`ClockifyApi.AutomaticAccrualRequest | null`, optional)
- `automaticTimeEntryCreation` (`ClockifyApi.AutomaticTimeEntryCreationRequest | null`, optional)
- `color` (`string | null`, optional) — Policy color as a hex RGB value.
- `everyoneIncludingNew` (`boolean`, required) — Indicates whether the policy is shown to new users.
- `hasExpiration` (`boolean`, optional) — Indicates whether the policy has expiration.
- `icon` (`"UMBRELLA" | "SNOWFLAKE" | "FAMILY" | "PLANE" | "STETHOSCOPE" | "HEALTH_METRICS" | "CHILDCARE" | "LUGGAGE" | "MONETIZATION" | "CALENDAR" | null`, optional) — Policy icon.
- `name` (`string`, required) — Name to use for updating the policy.
- `negativeBalance` (`ClockifyApi.NegativeBalanceRequest | null`, optional)
- `toilSyncMethod` (`"ADD_NEW_USERS" | "IGNORE_NEW_USERS" | "REMOVE_USERS"`, optional) — How user and user-group changes propagate to related TOIL policies. The server applies ADD_NEW_USERS when omitted.
- `userGroups` (`ClockifyApi.PoliciesUserGroupIdsSchema`, optional)
- `users` (`ClockifyApi.PoliciesUserIdsSchema`, optional)

## `updateStatus`

Change a policy status

`UpdateStatusTimeOffPoliciesRequest`:

- `workspaceId` (`string`, required)
- `policyId` (`string`, required)
- `status` (`"ACTIVE" | "ARCHIVED"`, required) — Status to use for changing the policy.

## `delete`

Delete a policy

`DeleteTimeOffPoliciesRequest`:

- `workspaceId` (`string`, required)
- `policyId` (`string`, required)

## Types

### `PolicyApprovalDto`

- `requiresApproval` (`boolean`, optional) — Indicates whether approval is required.
- `specificMembers` (`boolean`, optional) — Indicates whether specific members are required to approve.
- `teamManagers` (`boolean`, optional) — Indicates whether team manager's approval is required.
- `userIds` (`string[]`, optional) — Set of user identifiers across the system.

### `AutomaticAccrualRequest`

- `amount` (`number`, required) — Represents amount of automatic accrual.
- `period` (`"MONTH" | "YEAR"`, optional) — Represents automatic accrual period.
- `timeUnit` (`"DAYS" | "HOURS"`, optional) — Represents automatic accrual time unit.

### `AutomaticTimeEntryCreationRequest`

- `defaultEntities` (`ClockifyApi.PoliciesDefaultEntitiesRequest`, required)
- `enabled` (`boolean`, optional) — Indicates that automatic time entry creation is enabled.

### `PoliciesDefaultEntitiesRequest`

- `projectId` (`string | null`, optional) — Default project for automatically created time entries.
- `taskId` (`string | null`, optional) — Default task for automatically created time entries.

### `NegativeBalanceRequest`

- `amount` (`number`, optional) — Represents negative balance amount.
- `amountValidForTimeUnit` (`boolean`, optional)
- `period` (`"MONTH" | "YEAR"`, optional) — Represents negative balance period.
- `shouldReset` (`boolean`, optional) — Indicates whether negative balance should reset at the end of the period.
- `timeUnit` (`"DAYS" | "HOURS"`, optional) — Represents negative balance time unit.

### `PoliciesUserGroupIdsSchema`

- `contains` (`"CONTAINS" | "DOES_NOT_CONTAIN"`, optional)
- `ids` (`string[]`, optional) — Identifiers used for filtering.
- `status` (`"ALL" | "ACTIVE" | "INACTIVE"`, optional) — Represents user status.

### `PoliciesUserIdsSchema`

- `contains` (`"CONTAINS" | "DOES_NOT_CONTAIN"`, optional)
- `ids` (`string[]`, optional) — Identifiers used for filtering.
- `status` (`"ALL" | "ACTIVE" | "INACTIVE"`, optional) — Represents user status.
