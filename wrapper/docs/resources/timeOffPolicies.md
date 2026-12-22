# timeOffPolicies

`client.timeOffPolicies`: 6 methods. [Full types](https://apet97.github.io/clockify-ts-sdk/).

A request type with body fields also accepts them nested: the path and query fields, then `body: { ... }`.

## `list`

`ListTimeOffPoliciesRequest`:

- `workspaceId` (`string`, required)
- `page` (`number`, optional)
- `page-size` (`number`, optional)
- `name` (`string`, optional) — Filters policies to names that contain the provided string.
- `status` (`"ACTIVE" | "ARCHIVED" | "ALL"`, optional) — Filters policies by status.
- `sort-column` (`string`, optional) — Column to use for sorting policies.
- `sort-order` (`"ASCENDING" | "DESCENDING"`, optional) — Sort order.

## `create`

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

`GetTimeOffPoliciesRequest`:

- `workspaceId` (`string`, required)
- `policyId` (`string`, required)

## `update`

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

`UpdateStatusTimeOffPoliciesRequest`:

- `workspaceId` (`string`, required)
- `policyId` (`string`, required)
- `status` (`"ACTIVE" | "ARCHIVED"`, required) — Status to use for changing the policy.

## `delete`

`DeleteTimeOffPoliciesRequest`:

- `workspaceId` (`string`, required)
- `policyId` (`string`, required)
