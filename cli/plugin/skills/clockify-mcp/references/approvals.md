# Approvals

## Submit the user's own timesheet

1. Call `clockify_review_week` for the week. It offers `clockify_approvals_submit` in `next`.
2. Call `clockify_approvals_submit` with `dry_run: true`. It takes any `date` of the period and works out the period.
3. Confirm with the `confirm_token`. Keep the request ID from `changed.created` of the receipt: a Member, and a
   Project manager without Approve timesheets, cannot list approval requests, not even their own.

More time logged in a period that is already submitted goes in with `clockify_approvals_resubmit`. It sends the
`type` that Clockify needs: `TIMESHEET`, or `EXPENSE` when you pass it.

To withdraw the user's own submission, call `clockify_approvals_update_state` with that ID as `approvalRequestId` and
`state: "WITHDRAWN_SUBMISSION"`.

## Approve or reject for others

- Approve timesheets belongs to the Project manager role or to the Team manager role, one of the two, and to admins.
  `access` of `clockify_status` says whether this user approves. If the user does not, say who does. Do not try.
- Find the request with `clockify_approvals_list` and `status: "PENDING"`. The list takes `PENDING`, `APPROVED` and
  `WITHDRAWN_APPROVAL`, so a rejected request cannot be listed.
- Decide with `clockify_approvals_update_state`, `state` `APPROVED` or `REJECTED`, and a `note` for a rejection.
- An admin cannot withdraw a pending request that was submitted for another user. It can be rejected.
- `clockify_approvals_submit_for_user_with_type` submits for another user. It is open to the approver and to admins.

## Entries in an approved period

In the measured workspace, Clockify refused an update of an entry in an approved week to the owner and to a Member,
and a delete to a Member. A new entry in that week was accepted. Send it with `clockify_approvals_resubmit`. An
approver can undo the approval with `state: "WITHDRAWN_APPROVAL"`. Ask the user before you do that: it reopens the
whole period.
