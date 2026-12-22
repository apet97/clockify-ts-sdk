# Time off and scheduling

- If the user named no policy, ask which one. `clockify_time_off_policies_list` lists them.
- Admins, and a Team manager for the users they manage, approve, reject and request for others. Clockify refuses Members and Project managers.
- The request list filters by `PENDING`, `APPROVED`, `REJECTED` and `ALL`. `WITHDRAWN` answers 400.
- Only admins change policies and balances. A balance assignment adds a difference. `clockify_time_off_balances_update` replaces the balance. Ask which the user means.
- Owners, admins and a project's Project manager create, change and publish its assignments. Clockify refuses Members and Team managers. They see the assignments of others only with View everyone’s assignments.
- `clockify_scheduling_publish` publishes every draft in its window. Limit it to the user with `extra.userFilter`. Ask before you set `notifyUsers`.
