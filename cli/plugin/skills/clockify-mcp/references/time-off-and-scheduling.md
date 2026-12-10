# Time off and scheduling

- Ask which policy when the user named none. `clockify_time_off_policies_list` lists them.
- A Team manager, for the users they manage, and admins approve, reject and request for others. Members and Project managers are refused.
- The request list filters by `PENDING`, `APPROVED`, `REJECTED` and `ALL`. `WITHDRAWN` answers 400.
- Only admins change policies and balances. A balance assignment adds a difference. `clockify_time_off_balances_update` replaces the balance. Ask which the user means.
- Owners, admins and a project's Project manager create, change and publish its assignments. Members and Team managers are refused, and see others' assignments only with View everyone’s assignments.
- `clockify_scheduling_publish` publishes every draft in its window. Narrow it to the user with `extra.userFilter`, and ask before `notifyUsers`.
