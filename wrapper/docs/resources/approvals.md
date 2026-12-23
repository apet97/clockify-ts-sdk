# approvals

`client.approvals`: 8 methods. [Full types](https://apet97.github.io/clockify-ts-sdk/).

A request type with body fields also accepts them nested: the path and query fields, then `body: { ... }`.

## `list`

Get approval requests

`ListApprovalsRequest`:

- `workspaceId` (`string`, required)
- `status` (`ClockifyApi.ApprovalRequestFilterState`, optional) — Filters results based on the provided approval state.
- `sort-column` (`ClockifyApi.ApprovalRequestSortColumn`, optional) — Column name to use as sorting criteria.
- `types` (`ClockifyApi.ApprovalRequestType[]`, optional) — Filters results to the listed approval-request types.
- `sort-order` (`ClockifyApi.SortOrder`, optional) — Represents the sorting order.
- `page` (`number`, optional)
- `page-size` (`number`, optional)

## `submit`

Submit approval request

`SubmitApprovalsRequest`:

- `workspaceId` (`string`, required)
- `timeViewMode` (`ClockifyApi.TimeViewMode`, optional) — see [Common fields](#common-fields)
- `period` (`ClockifyApi.ApprovalPeriod`, required)
- `periodStart` (`string`, required) — see [Common fields](#common-fields)

## `submitWithType`

Submit approval request with type

`SubmitWithTypeApprovalsRequest`:

- `workspaceId` (`string`, required)
- `approvalRequestId` (`"TIMESHEET" | "EXPENSE"`, required) — Represents approval request type. Named approvalRequestId (not type) because this path position collides, at the HTTP routing level, with PATCH .../approval-requests/{approvalRequestId} (updateApprovalStatus) -- Clockify's own server cannot distinguish the two by name, only by position.
- `timeViewMode` (`ClockifyApi.TimeViewMode`, optional) — see [Common fields](#common-fields)
- `period` (`"WEEKLY" | "SEMI_MONTHLY" | "MONTHLY"`, optional) — Specifies the approval period. It has to match the workspace approval period setting.
- `periodStart` (`string`, required) — see [Common fields](#common-fields)

## `updateStatus`

Update an approval request

`UpdateStatusApprovalsRequest`:

- `workspaceId` (`string`, required)
- `approvalRequestId` (`string`, required)
- `note` (`string`, optional) — Additional notes for the approval request.
- `state` (`ClockifyApi.ApprovalRequestState`, required)

## `resubmit`

Submit non pending/approved entries/expenses for approval to an existing approval request

`ResubmitApprovalsRequest`:

- `workspaceId` (`string`, required)
- `timeViewMode` (`ClockifyApi.TimeViewMode`, optional) — see [Common fields](#common-fields)
- `period` (`ClockifyApi.ApprovalPeriod`, required)
- `periodStart` (`string`, required) — see [Common fields](#common-fields)
- `type` (`"TIMESHEET" | "EXPENSE"`, required) — Type of the pending approval request to add to.

## `submitForUser`

Submit an approval request for a user

`SubmitForUserApprovalsRequest`:

- `workspaceId` (`string`, required)
- `userId` (`string`, required)
- `timeViewMode` (`ClockifyApi.TimeViewMode`, optional) — see [Common fields](#common-fields)
- `period` (`ClockifyApi.ApprovalPeriod`, required)
- `periodStart` (`string`, required) — see [Common fields](#common-fields)

## `submitForUserWithType`

Submit approval request for user with type

`SubmitForUserWithTypeApprovalsRequest`:

- `workspaceId` (`string`, required)
- `userId` (`string`, required)
- `type` (`"TIMESHEET" | "EXPENSE" | "TIMESHEET_AND_EXPENSE"`, required) — Represents approval request type.
- `timeViewMode` (`ClockifyApi.TimeViewMode`, optional) — see [Common fields](#common-fields)
- `period` (`"WEEKLY" | "SEMI_MONTHLY" | "MONTHLY"`, optional) — Specifies the approval period. It has to match the workspace approval period setting.
- `periodStart` (`string`, required) — see [Common fields](#common-fields)

## `resubmitForUser`

Re-submit rejected/withdrawn entries/expenses for an approval of a user

`ResubmitForUserApprovalsRequest`:

- `workspaceId` (`string`, required)
- `userId` (`string`, required)
- `timeViewMode` (`ClockifyApi.TimeViewMode`, optional) — see [Common fields](#common-fields)
- `period` (`ClockifyApi.ApprovalPeriod`, required)
- `periodStart` (`string`, required) — see [Common fields](#common-fields)
- `type` (`"TIMESHEET" | "EXPENSE"`, required) — Type of the pending approval request to add to.

## Common fields

- `timeViewMode`: Time view mode used to compute and display time entries and dates: TIME_SENSITIVE_VIEW (the server default when omitted) or AGGREGATED_TIME_VIEW. AGGREGATED_TIME_VIEW returns 400 code 501 "Action cannot be performed because Original time view is disabled on workspace." unless the workspace enables Original time view; any other value returns 400.
- `periodStart`: First day of the period at 00:00 UTC, in yyyy-MM-ddThh:mm:ssZ format. Clockify reads only its UTC date. A week begins on the person's own week start, and a later day of a week can name the next week.
