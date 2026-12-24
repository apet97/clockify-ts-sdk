# Admin

- Check `access` of `clockify_status` first. Most tools here are for owners and admins.
- Only admins grant or revoke roles. A Project manager cannot give manager rights through the API.
- If Access team information is off, the people and group lists are closed. Ask for the user's ID.
- `clockify_projects_memberships_update` replaces the whole list. Read `clockify_projects_memberships_list`, change one person, send the full list.
- `clockify_users_set_member_rate`, `clockify_projects_set_member_rate` and `clockify_tasks_set_rate` take major units (`75` is 75.00 an hour). Rates read back are integer minor units. `clockify_projects_memberships_update` sets no rate and keeps the stored ones: add the person first, then set the rate. Ask the user for `since`, the date the rate applies from. A Project manager sets project and task rates only with View hourly rates and amounts.
- Every role can create tags, clients and tasks, unless a Create switch is off. Only admins change or delete tags and clients, create expense categories, and change groups and time-off policies.
- Only an owner, an admin or the project's manager deletes a task. Others mark it `DONE` with `clockify_tasks_update`.
- `clockify_demo_seed` and `clockify_demo_cleanup` are for a test workspace only.
