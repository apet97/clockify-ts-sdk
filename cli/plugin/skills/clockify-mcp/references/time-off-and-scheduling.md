# Time off and scheduling

## Request time off

- Ask which policy when the user did not name one. `clockify_time_off_policies_list` lists them.
- `clockify_request_time_off` takes the period by the policy's unit. A policy in days takes a date-only `start` and
  `days`. A policy in hours takes `start` and `end` as full date-times. `half_day` with `half_day_period`
  takes half a day.
- `clockify_time_off_requests_create_for_user` requests for another user. It is for a Team manager, for the users
  they manage, and for admins.
- `clockify_time_off_requests_delete` deletes a request only while it is `PENDING`.

## Approve or reject

`clockify_time_off_requests_update_status` takes `policyId`, `requestId` and `statusType` `APPROVED` or
`REJECTED`. A Team manager decides for the users they manage. A Member and a Project manager are refused.

The request list filters by `PENDING`, `APPROVED`, `REJECTED` and `ALL`. `WITHDRAWN` answers 400.

## Balances and policies

Only admins change policies and balances. A balance assignment adds to the balance: a create adds, an update applies
a difference, and a delete needs a note. `clockify_time_off_balances_update` replaces the balance. Ask the user which
of the two they mean.

## Scheduling

- `clockify_schedule_work` creates an assignment from user and project names or IDs, `start`, `end` and
  `hours_per_day`. The assignment is a draft, so nobody is notified.
- `clockify_scheduling_publish` publishes every draft in its date window. Narrow the window to the user with
  `extra.userFilter`. Ask before you set `notifyUsers`: it sends notifications.
- Owners, admins and the Project manager of a project create, change and publish its assignments. A Member and a Team
  manager are refused. They see the assignments of others only with View everyone’s assignments.
