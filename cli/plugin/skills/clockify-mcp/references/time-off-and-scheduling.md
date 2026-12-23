# Time off and scheduling

- If the user named no policy, ask which one. `clockify_time_off_policies_list` lists them.
- Admins, and a Team manager for the users they manage, approve, reject and request for others. A person that the policy names in `approve.userIds` approves and rejects too, also a Member. Clockify refuses other Members and Project managers.
- The request list filters by `PENDING`, `APPROVED`, `REJECTED` and `ALL`. `WITHDRAWN` answers 400.
- Only admins change policies and balances. `clockify_time_off_balances_update` and a balance assignment add an amount; neither sets the balance. Only the update takes a negative amount, which lowers the balance. For a target balance, read the current one and send the difference.
- Owners, admins and a project's Project manager create, change and publish its assignments. Clockify refuses Members and Team managers, unless Create and manage assignments is set to Anyone: then they plan their own work. They see the assignments of others only with View everyone’s assignments.
- `clockify_scheduling_publish` publishes every draft in its window. Limit it to the user with `extra.userFilter`. Ask before you set `notifyUsers`.
