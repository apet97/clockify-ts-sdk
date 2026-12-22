# Approvals

- Submit the own week from the `next` of `clockify_review_week`. Keep the request ID from `changed.created`: a Member, and a Project manager without Approve timesheets, cannot list approval requests, not even their own.
- Withdraw the own submission with `clockify_approvals_update_state`, that ID, and `state: "WITHDRAWN_SUBMISSION"`.
- To add time to a submitted period, add it and then call `clockify_approvals_resubmit`.
- Approve timesheets belongs to one of the two roles, Project manager or Team manager, and to admins. Check `access` first.
- Approvers find requests with `clockify_approvals_list`. A rejected request cannot be listed.
- An admin cannot withdraw a pending request that was submitted for another user. The admin can reject it.
- In the measured workspace, an update of an entry in an approved week was refused to the owner and a Member, and a delete to a Member. A new entry was accepted and needs a resubmit. An approver can reopen the period with `state: "WITHDRAWN_APPROVAL"`. Ask the user first.
