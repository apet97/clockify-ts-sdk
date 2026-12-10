# Admin: people, access, rates and workspace data

Most tools here are for owners and admins. `access` of `clockify_status` lists what the role cannot do. Report a
refusal with the switch that `recovery.hint` names. Do not route around it.

## People

- `clockify_users_invite` emails the invitation unless `sendEmail` is false. Ask the user first.
- `clockify_users_grant_role` and `clockify_users_revoke_role` are for admins. A Project manager cannot give manager
  rights through the API.
- `clockify_users_set_status` with the status the user already has reports the user as unchanged.
- While Access team information is off, the people and group lists are closed to the role. Ask for the user's ID.

## Project access

`clockify_projects_memberships_update` replaces the whole member list. A member or group left out loses access.
Read the list with `clockify_projects_memberships_list`, add or remove the one person, and send the full list.

## Rates

- Rates are integer minor units. `since` sets the date from which a rate applies. Ask the user for it.
- A Project manager sets a rate on a project or task only with View hourly rates and amounts. The other roles cannot.
- Clockify can refuse a rate write to a role with "Enable rates in your workspace settings". Follow
  `recovery.hint`, which names the switch when the role is the cause.

## Tags, clients, tasks and categories

- Every role may create tags, clients and tasks unless the Create tags, Create projects and clients or Create tasks on
  projects switch is off for it.
- Only admins change or delete a tag or a client, create an expense category, and change groups, time-off policies
  and time-off balances.
- The project's manager deletes a task. Anyone else marks it done with `clockify_tasks_update` and `status: "DONE"`.

## Deletes

A delete that archives first can stop between the two steps. `changed.updated` then shows the archive. Read the
record back before you try again.

## Webhooks

- `clockify_setup_webhook` subscribes one HTTPS URL to one workspace event. For a trigger on a user or a project, use
  `clockify_webhooks_create`.
- `clockify_webhooks_delivery_diagnose` shows the latest delivery status and retries of a webhook.

## Demo data

`clockify_demo_seed` and `clockify_demo_cleanup` are for a test workspace only. Never run them on a customer's
workspace.
