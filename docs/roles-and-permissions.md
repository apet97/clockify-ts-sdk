# What each role can do

An API key acts as the user it belongs to. Clockify describes the API as following the permissions of the web app
([API overview](https://clockify.me/help/getting-started/clockify-api-overview)), and a key cannot be narrowed or made read-only
([restricting a key](https://clockify.me/help/troubleshooting/general-api-troubleshooting/can-i-restrict-api-key-access)). This page
lists what the public API answered to a Member, a Project manager and a Team manager, and which workspace settings
change the answer.

The measurements here used a [trial with Pro features](https://clockify.me/learn/resources/discovering-clockifys-extra-features/).
The same probe was run again on Enterprise, with an Admin as a fifth role: see [Measured on Enterprise](#measured-on-enterprise).
Enterprise-only services such as the audit log need a separate plan check. [Plans below Pro](#plans-below-pro) says how the
answers carry over to Free, Basic and Standard. See [workspace capabilities](./capabilities.md)
for the evidence and settings behind each SDK decision.

- [The roles](#the-roles)
- [Where the permissions are set](#where-the-permissions-are-set)
- [Answers per role](#answers-per-role)
- [Measured on Enterprise](#measured-on-enterprise)
- [What the switches change](#what-the-switches-change)
- [Refusals with another cause](#refusals-with-another-cause)
- [Where the API and the web app differ](#where-the-api-and-the-web-app-differ)
- [What the MCP server does](#what-the-mcp-server-does)
- [Plans below Pro](#plans-below-pro)

## The roles

| Role | Who holds it | What it reaches |
|---|---|---|
| Member | A regular user of the workspace. | The user's own time, expenses and requests. |
| Project manager | A user with manager rights on a project. Creating a project makes its creator that project's manager. | The projects that the user manages. |
| Team manager | A user who has users or groups to manage. | The users that the user manages. |

A user with several roles has the permissions of all of them. An admin's permissions are always on.
The help center describes the roles in [Who can do what](https://clockify.me/help/administration/user-roles-and-permissions/who-can-do-what),
[Manager role](https://clockify.me/help/administration/user-roles-and-permissions/manager-role) and
[Regular users](https://clockify.me/help/administration/user-roles-and-permissions/regular-users).

## Where the permissions are set

An admin sets them for each role in the web app: **Workspace settings** > **Roles & permissions** > the role >
**Edit permissions** ([Edit role permissions](https://clockify.me/help/administration/user-roles-and-permissions/edit-role-permissions)).
This page uses these switches:

| Switch | Can be changed for |
|---|---|
| Access projects information | Member, Team manager |
| View project status | Member, Team manager |
| Create projects and clients | Member, Project manager, Team manager |
| Create tasks on projects | Member, Project manager, Team manager |
| Create tags | Member, Project manager, Team manager |
| Whose time and expenses can this role see: All users, Public projects only or Their own only | Member, Project manager, Team manager |
| Access reports | Member, Project manager, Team manager |
| Access team information | Member, Project manager, Team manager |
| Approve timesheets | Project manager or Team manager, one of the two |
| Edit time and expenses for others | Team manager |
| View everyone’s assignments | Member, Project manager, Team manager |
| Create and manage assignments | Member, Project manager |
| View hourly rates and amounts | Member, Project manager, Team manager |

One more setting applies to every role: **Workspace settings** > **Time tracking** > **Time entry required fields**,
with Project, Task, Tag and Description ([Required fields](https://clockify.me/help/track-time-and-expenses/required-fields)).

A change of a role's permissions takes up to about five minutes to reach every API server. Until then the same
request can get the old answer and the changed one in turn.

### The switches in the API

`GET /workspaces` and `GET /workspaces/{workspaceId}` answer every role with the `workspaceSettings`, so a client
can read the settings before it calls.

| In the web app | In `workspaceSettings` |
|---|---|
| Access projects information off | `adminOnlyPages` contains `PROJECT` |
| Access reports off | `adminOnlyPages` contains `REPORTS` |
| Access team information off | `adminOnlyPages` contains `TEAM` |
| Create projects and clients off | `onlyAdminsCreateProject` is true |
| Create tasks on projects off | `onlyAdminsCreateTask` is true |
| Create tags off | `onlyAdminsCreateTag` is true |
| All three creation switches off | each value in `entityCreationPermissions` is `ADMINS` |
| Whose time and expenses can this role see: Their own only | `onlyAdminsSeeAllTimeEntries` and `onlyAdminsSeePublicProjectsEntries` are true |
| Time entry required fields: Project | `forceProjects` is true |
| Time entry required fields: Task | `forceTasks` is true |
| Time entry required fields: Tag | `forceTags` is true |
| Time entry required fields: Description | `forceDescription` is true |
| Edit time and expenses for others on | `canManagerEditUsersTime` is true |
| View everyone’s assignments on | `schedulingSettings.everyoneCanSeeAllAssignments` is true |
| Approve timesheets given to the Project manager | `approvalSettings.approvalRoles` holds `PROJECT_MANAGER` in place of `TEAM_MANAGER` |

Read the settings with the same key as the intended action. The returned values can depend on the caller.
In the [creation comparisons](./capabilities.md#creation-switches), the owner saw
`ADMINS_AND_PROJECT_MANAGERS` for project and client creation, both managers saw `EVERYONE` and the member saw
`ADMINS`. A single response cannot reconstruct all the checkboxes in the role editor.

In the earlier measurements, `PROJECT` was read with the switch off for the Member, the other values with
the switch off for all three roles. With `PROJECT` in the list, a Project manager got the same answers as without it.
`canManagerEditUsersTime` and `everyoneCanSeeAllAssignments` were read with Edit time and expenses for others on for
the Team manager and View everyone’s assignments on for the Member and the Team manager. The approval roles were read
with the owner's key.

## Answers per role

The tables in this part hold for one state of the workspace:

- every switch of the list above is on, except Edit time and expenses for others, View everyone’s assignments and
  View hourly rates and amounts,
- Create and manage assignments is on for the Project manager and off for the Member,
- the three roles see the time and expenses of All users,
- Approve timesheets is given to the Team manager,
- Project is a required field; Task, Tag and Description are not.

A number is the HTTP status of the answer, and a dash stands for a request that was not sent. A 403 on this page has
the code 501 and the message `Access Denied`, unless the text under its table gives another message. The workspace
owner got a success on every request in these tables, except where the text under a table says so: the requests that
ask for an unknown ID, the rename of a group to its own name, an addition to a submitted period without its `type`,
and the status that a user already has.

Paths are shortened: except for `/user` and `/workspaces`, each one starts with `/workspaces/{workspaceId}`.
The reports and the shared reports are on the reports host. [`openapi-operations.md`](./openapi-operations.md) names
the SDK method of each path.

Two kinds of project appear. A project that the user can see is a public project, or a private project with the user
as a member. A private project of others is one without the user as a member.

### Account, workspace and people

| Request | Member | Project manager | Team manager |
|---|---|---|---|
| Read the own user, `GET /user` | 200 | 200 | 200 |
| Read the workspaces and their settings, `GET /workspaces` | 200 | 200 | 200 |
| Read the workspace, `GET /workspaces/{workspaceId}` | 200 | 200 | 200 |
| List the users with their roles, `GET /users` | 200 | 200 | 200 |
| List the groups, `GET /user-groups` | 200 | 200 | 200 |
| Search the users, `POST /users/info` | 200 | 200 | 200 |
| List the own managers, `GET /users/{userId}/managers` | 403 | 403 | 403 |
| Read the own member profile, `GET /member-profile/{userId}` | 403 | 200 | 403 |

The member profile is not a way to read the own account: a Member and a Team manager got 403 in every state that was
measured. `GET /user` answered every role in every state.

### Projects

| Request | Member | Project manager | Team manager |
|---|---|---|---|
| List the projects, `GET /projects` | 200 | 200 | 200 |
| Read a project that the user can see, `GET /projects/{projectId}` | 200 | 200 | 200 |
| Read a private project of others | 403 | 403 | 403 |
| Create a project, `POST /projects` | 201 | 201 | 201 |
| Create a project from a template, `POST /projects/from-template` | 200 | 200 | 200 |
| Update a project, `PUT /projects/{projectId}` | 403 | 200 | 403 |
| Set its estimate, `PATCH /projects/{projectId}/estimate` | 403 | 200 | 403 |
| Add a member to it, `POST /projects/{projectId}/memberships` | 403 | 200 | 403 |
| Set the hourly rate of a member on a project, `PUT /projects/{projectId}/users/{userId}/hourly-rate` | 403 | 403 | 403 |

On the Free plan a project update, an archive included, must send `"isPublic": true`, because Free has no private projects. This is owner-stated (owner, 2026-12-20), not measured; the status and text of Clockify's refusal are unknown (`updateProject.free-plan-public`). `projectUpdate.body` and `projectUpdate.apply` with `{ plan: "FREE" }` fill in `isPublic: true` when the caller did not set it, and refuse an explicit `isPublic: false` with `FreePlanProjectError` before sending. The twin refuses such a PUT on FREE with a synthetic 400 whose text starts with `unknown:`.

A project update replaces the whole record: measured on the developer workspace with all five role keys (`spec/evidence/recordings/omit-defaults.json`, `spec/evidence/recordings/omit-defaults-roles.json`), a PUT of `{"archived": true}` alone resets `billable` to `false` and keeps the other fields, for the owner, an admin and the project's manager; a team manager and a member get 403.

- The list holds the projects that the user can see and leaves out the private projects of others. With
  `hydrated=true` each project comes with its tasks.
- The update, the estimate and the added member are about a private project with the user as a member. The Project
  manager manages it; the Member and the Team manager do not.
- The rate was set on a public project that the Project manager had created and manages. The Project manager's 403
  has the message `Action not allowed. Enable rates in your workspace settings.` With
  [View hourly rates and amounts on](#view-hourly-rates-and-amounts-on) for the role the answer is 200.
- Creating a project makes its creator that project's manager
  ([Creating projects](https://clockify.me/help/projects/creating-projects)).
- The template was a public project that the owner had marked as a template for the request; for the Project manager
  it was a project that the role manages. The new project was a private one.

### Tasks, tags and clients

| Request | Member | Project manager | Team manager |
|---|---|---|---|
| List the tasks of a project that the user can see, `GET /projects/{projectId}/tasks` | 200 | 200 | 200 |
| List the tasks of a private project of others | 403 | 403 | 403 |
| Read one task, `GET /projects/{projectId}/tasks/{taskId}` | 200 | 200 | 200 |
| Create a task on a project that the user can see, `POST /projects/{projectId}/tasks` | 201 | 201 | 201 |
| Create a task on a private project of others | 403 | 403 | 403 |
| Update a task, `PUT /projects/{projectId}/tasks/{taskId}` | 200 | 200 | 200 |
| List the tags, `GET /tags` | 200 | 200 | 200 |
| Create a tag, `POST /tags` | 201 | 201 | 201 |
| List the clients, `GET /clients` | 200 | 200 | 200 |
| Create a client, `POST /clients` | 201 | 201 | 201 |
| Read one client, `GET /clients/{clientId}` | 200 | 200 | 200 |

The updated task was on a private project with the user as a member.

### Time entries

| Request | Member | Project manager | Team manager |
|---|---|---|---|
| Start the timer, `POST /time-entries` without `end` | 201 | 201 | 201 |
| Stop the timer, `PATCH /user/{userId}/time-entries` | 200 | 200 | 200 |
| Add a finished entry on a project that the user can see, `POST /time-entries` | 201 | 201 | 201 |
| Add an entry on a private project of others | 400 | 400 | 400 |
| Read an own entry, `GET /time-entries/{timeEntryId}` | 200 | 200 | 200 |
| Read several own entries, `POST /time-entries/batch` | 200 | 200 | 200 |
| Update an own entry, `PUT /time-entries/{timeEntryId}` | 200 | 200 | 200 |
| Delete an own entry, `DELETE /time-entries/{timeEntryId}` | 204 | 204 | 204 |
| Update several own entries in one request, `PUT /user/{userId}/time-entries` | 200 | 200 | 200 |
| Duplicate an own entry, `POST /user/{userId}/time-entries/{timeEntryId}/duplicate` | 201 | 201 | 201 |
| List the own entries, `GET /user/{userId}/time-entries` | 200 | 200 | 200 |
| List the entries of another user, `GET /user/{userId}/time-entries` | 200 | 200 | 200 |
| List the running timers of the workspace, `GET /time-entries/status/in-progress` | 200 | 200 | 200 |
| Update an entry of another user, `PUT /time-entries/{timeEntryId}` | 403 | 403 | 403 |
| Add an entry for another user, `POST /user/{userId}/time-entries` | 403 | 403 | 403 |
| Delete own entries in one request, `DELETE /user/{userId}/time-entries` | 200 | 200 | 200 |
| Delete entries of another user in one request, the same route | 403 | 403 | 403 |

- The 400 has the code 501 and the message `You dont have a permission for that project.`
- With `hydrated=true` the own entries name their project and task.
- The help center gives the editing of other users' time to the Team manager with the switch Edit time and expenses
  for others ([Add time for others](https://clockify.me/help/track-time-and-expenses/add-time-for-others)). It is off
  in this state; [the two switches on](#view-everyones-assignments-and-edit-time-and-expenses-for-others-on) shows
  the answers with it on.

### Reports

| Request | Member | Project manager | Team manager |
|---|---|---|---|
| Detailed report of the own time, `POST /reports/detailed` | 200 | 200 | 200 |
| Summary report of the own time, `POST /reports/summary` | 200 | 200 | 200 |
| Detailed report without a user filter, `POST /reports/detailed` | 200 | 200 | 200 |
| Weekly report of the own time, `POST /reports/weekly` | 200 | 200 | 200 |
| Attendance report, `POST /reports/attendance` | 200 | 200 | 200 |
| Detailed expense report, `POST /reports/expenses/detailed` | 200 | 200 | 200 |
| List the shared reports, `GET /shared-reports` | 200 | 200 | 200 |
| Create a shared report, `POST /shared-reports` | 403 | 403 | 403 |

The detailed report of the own time names project and task. The one without a user filter held rows of other users
for each role.

Creating a shared report answered the three roles with 403 and `You don't have a permission for that action`. A
Member got the same answer for a public report grouped by project. The Team manager was measured while the account
was Project manager as well. The owner created a shared report (200), read it by its ID with
`GET /shared-reports/{id}` (200) and deleted it (204).

Those results describe the earlier setup. The [private report with no recipients](../spec/evidence/cassettes/elevation/capabilities-sweep-member-rates-on-20261214044552030.json)
succeeded for a Member with hourly rates and amounts visible. That check says nothing about publishing a public link.

These answers are for a report that hides amounts, `amountShown: "HIDE_AMOUNT"`. A report asks for amounts unless it
says so. While View hourly rates and amounts is off for a role, a summary report that asks for them answered a Member
and a Team manager with 403 and `You don't have a permission for that action`.

### Approvals

| Request | Member | Project manager | Team manager |
|---|---|---|---|
| Submit the own timesheet, `POST /approval-requests` | 201 | 201 | 201 |
| Withdraw the own submission, `PATCH /approval-requests/{approvalRequestId}` | 200 | 200 | 200 |
| List the pending requests, `GET /approval-requests` | 403 | 403 | 200 |
| Approve the timesheet of another user, `PATCH /approval-requests/{approvalRequestId}` | 403 | 403 | 200 |
| Withdraw the approval of another user's timesheet, `PATCH /approval-requests/{approvalRequestId}` | – | 403 | 200 |

- Approve timesheets can be given to the Project manager or to the Team manager, not to both
  ([Edit role permissions](https://clockify.me/help/administration/user-roles-and-permissions/edit-role-permissions)). Here the Team
  manager had it.
- A pending request that was submitted on behalf of another user cannot be withdrawn by an admin: the answer is 403.
  It can be rejected.
- The period of a request is aligned to the account's time zone.

### Time off, expenses and scheduling

| Request | Member | Project manager | Team manager |
|---|---|---|---|
| List the time-off policies, `GET /time-off/policies` | 200 | 200 | 200 |
| Request time off, `POST /time-off/policies/{policyId}/requests` | 200 | 200 | 200 |
| Search the time-off requests, `POST /time-off/requests` | 200 | 200 | 200 |
| Delete the own pending request, `DELETE /time-off/policies/{policyId}/requests/{requestId}` | 200 | 200 | 200 |
| Read one time-off policy, `GET /time-off/policies/{policyId}` | 200 | 200 | 200 |
| Read the own balance, `GET /time-off/balance/user/{userId}` | 200 | 200 | 200 |
| Read the balances of a policy, `GET /time-off/balance/policy/{policyId}` | 200 | 200 | 200 |
| Approve the request of another user, `PATCH /time-off/policies/{policyId}/requests/{requestId}` | 403 | 403 | 200 |
| List the expenses, `GET /expenses` | 200 | 200 | 200 |
| List the expense categories, `GET /expenses/categories` | 200 | 200 | 200 |
| Add an own expense, `POST /expenses` | 201 | 201 | 201 |
| Delete an own expense, `DELETE /expenses/{expenseId}` | 200 | 200 | 200 |
| Read one expense of the Member, `GET /expenses/{expenseId}` | 200 | 200 | 200 |
| List the scheduled assignments, `GET /scheduling/assignments/all` | 403 | 200 | 403 |
| Read the own scheduling totals, `GET /scheduling/assignments/users/{userId}/totals` | 200 | 200 | 200 |
| Read the scheduling totals of the users, `POST /scheduling/assignments/user-filter/totals` | 200 | 200 | 200 |
| Read the scheduling totals of a project that the user can see, `GET /scheduling/assignments/projects/totals/{projectId}` | 403 | 200 | 403 |
| Create an assignment, `POST /scheduling/assignments/recurring` | 403 | 201 | 403 |
| Change that assignment, `PATCH /scheduling/assignments/recurring/{assignmentId}` | – | 200 | – |
| Delete that assignment, `DELETE /scheduling/assignments/recurring/{assignmentId}` | – | 200 | – |
| Read the scheduling totals of all projects, `GET /scheduling/assignments/projects/totals` | 403 | 200 | 403 |
| Search the scheduling totals of the projects, `POST /scheduling/assignments/projects/totals` | 403 | 200 | 403 |
| Copy an assignment to another user, `POST /scheduling/assignments/{assignmentId}/copy` | 403 | 200 | 403 |
| Change the repetition of an assignment, `PUT /scheduling/assignments/series/{assignmentId}` | 403 | 200 | 403 |
| Publish the assignments of a period, `PUT /scheduling/assignments/publish` | 403 | 200 | 403 |

The single expense was on a public project; the Member read its own expense, and the two manager roles read the
Member's. The assignment was for the Project manager's own account, on a public project that the account manages.
The copied assignment was one that the owner had made for that account on the same project, far in the future and
not published. Its repetition was set to none, and the period was published with `notifyUsers` false.

The time-off policy named Team managers as its approvers. A policy can also name admins or specific members
([Approve time off](https://clockify.me/help/track-time-and-expenses/approve-time-off)).

### Writes of a manager or an admin

These requests change what a project's manager, a user's manager or an admin looks after.

| Request | Member | Project manager | Team manager |
|---|---|---|---|
| Delete a task, `DELETE /projects/{projectId}/tasks/{taskId}` | 403 | 200 | 403 |
| Set the hourly rate of a task, `PUT /projects/{projectId}/tasks/{taskId}/hourly-rate` | 403 | 403 | 403 |
| Set the cost rate of a task, `PUT /projects/{projectId}/tasks/{taskId}/cost-rate` | 403 | 403 | 403 |
| Set the cost rate of a member on a project, `PUT /projects/{projectId}/users/{userId}/cost-rate` | 403 | 403 | 403 |
| Mark a project as a template, `PATCH /projects/{projectId}/template` | 200 | 200 | 200 |
| Replace the members of a project, `PATCH /projects/{projectId}/memberships` | 403 | 200 | 403 |
| Delete an archived project that the user manages, `DELETE /projects/{projectId}` | – | 200 | – |
| Delete an archived project of others | 403 | 403 | 403 |
| Update a project of others, `PUT /projects/{projectId}` | 403 | 403 | 403 |
| Change the rate of a project, `PUT /projects/{projectId}` with `hourlyRate` | 403 | 403 | 403 |
| Update a tag, `PUT /tags/{tagId}` | 403 | 403 | 403 |
| Delete a tag, `DELETE /tags/{tagId}` | 403 | 403 | 403 |
| Update a client, `PUT /clients/{clientId}` | 403 | 403 | 403 |
| Delete a client, `DELETE /clients/{clientId}` | 403 | 403 | 403 |
| Create an expense category, `POST /expenses/categories` | 403 | 403 | 403 |

- The task, the rates, the template mark and the member list were about one public project. The Project manager
  manages it; the Member and the Team manager do not.
- The three rate requests answered the Project manager with `Action not allowed. Enable rates in your workspace
  settings.` With [View hourly rates and amounts on](#view-hourly-rates-and-amounts-on) for the role the answer is 200.
- After the Member's request the project had `template` set to true.
- `PATCH /projects/{projectId}/memberships` replaces the whole member list of the project.
- The two projects of others were public ones that the owner had created.
- The rate of a project is a field of the project update. The Project manager, who manages the project, got 403 with
  the code 403 and `You don't have permission to perform this action.` for an update that changes the rate, and 200
  for an update that sends the rate the project already has.
- The tag and the client were ones that the role itself had created. A role that creates a tag or a client cannot
  change or delete it afterwards.

A Project manager on a public project that the owner had created, and that the Project manager does not manage:

| Request | Project manager |
|---|---|
| Set the estimate, `PATCH /projects/{projectId}/estimate` | 403 |
| Add a member, `POST /projects/{projectId}/memberships` | 403 |
| Replace the members, `PATCH /projects/{projectId}/memberships` | 403 |
| Mark the project as a template, `PATCH /projects/{projectId}/template` | 200 |
| Set the hourly rate of a member, `PUT /projects/{projectId}/users/{userId}/hourly-rate` | 403 |
| Set the cost rate of a member, `PUT /projects/{projectId}/users/{userId}/cost-rate` | 403 |
| Set the hourly rate of a task, `PUT /projects/{projectId}/tasks/{taskId}/hourly-rate` | 403 |
| Set the cost rate of a task, `PUT /projects/{projectId}/tasks/{taskId}/cost-rate` | 403 |
| Update a task, `PUT /projects/{projectId}/tasks/{taskId}` | 200 |
| Delete a task, `DELETE /projects/{projectId}/tasks/{taskId}` | 403 |

- The refusals carry `Access Denied`, the rates too: on a project of others the answer does not name the rates
  switch.
- The task update passes like the creation of a task: Create tasks on projects was on for the role. The template mark
  passes as it does for the Member and the Team manager.
- The Member and the Team manager manage no project, so the rows above this table are their answers on a project of
  others.

| Request | Member | Project manager | Team manager |
|---|---|---|---|
| Submit the timesheet of another user, `POST /approval-requests/users/{userId}` | 403 | 403 | 201 |
| Request time off for another user, `POST /time-off/policies/{policyId}/users/{userId}/requests` | 403 | 403 | 200 |
| Add an expense for another user, `POST /expenses` | 403 | 403 | 403 |
| Change the time-off balance of a user, `PATCH /time-off/balance/policy/{policyId}` | 403 | 403 | 403 |
| Create a time-off policy, `POST /time-off/policies` | 403 | 403 | 403 |
| Create a group, `POST /user-groups` | 403 | 403 | 403 |
| Rename a group, `PUT /user-groups/{groupId}` | 403 | 403 | 403 |
| Add a user to a group, `POST /user-groups/{groupId}/users` | 403 | 403 | 403 |
| Delete a group, `DELETE /user-groups/{groupId}` | 403 | 403 | 403 |
| Set the hourly rate of a user, `PUT /users/{userId}/hourly-rate` | 403 | 403 | 403 |
| Update a time-off policy, `PUT /time-off/policies/{policyId}` | 403 | 403 | 403 |
| Archive a time-off policy, `PATCH /time-off/policies/{policyId}` | 403 | 403 | 403 |
| Delete a time-off policy, `DELETE /time-off/policies/{policyId}` | 403 | 403 | 403 |
| Grant a balance to a user, `POST /time-off/balance/assignment` | 403 | 403 | 403 |
| List the balance grants of a user, `GET /time-off/balance/assignment/user/{userId}/policy/{policyId}` | 403 | 403 | 200 |
| Update an expense category, `PUT /expenses/categories/{categoryId}` | 403 | 403 | 403 |
| Archive an expense category, `PATCH /expenses/categories/{categoryId}/status` | 403 | 403 | 403 |
| Delete an expense category, `DELETE /expenses/categories/{categoryId}` | 403 | 403 | 403 |
| Add later entries to the pending timesheet of another user, `POST /approval-requests/users/{userId}/resubmit-entries-for-approval` | 403 | 403 | 200 |
| Submit the expenses of another user, `POST /approval-requests/users/{userId}/{type}` with `EXPENSE` | 403 | 403 | 201 |
| Remove a user from a group, `DELETE /user-groups/{groupId}/users/{userId}` | 403 | 403 | 403 |
| Give manager rights on a project, `POST /users/{userId}/roles` | 403 | 403 | 403 |
| Revoke manager rights on a project, `DELETE /users/{userId}/roles` | 403 | 403 | 403 |
| Change the own member profile, `PATCH /member-profile/{userId}` | 403 | 403 | 403 |
| Change the member profile of another user, the same route | 403 | 403 | 403 |
| Set the status of a user, `PUT /users/{userId}` | 403 | 403 | 403 |
| Set the cost rate of a user, `PUT /users/{userId}/cost-rate` | 403 | 403 | 403 |
| Set the hourly rate of the workspace, `PUT /hourly-rate` | 403 | 403 | 403 |
| Set the cost rate of the workspace, `PUT /cost-rate` | 403 | 403 | 403 |
| Edit a shared report of the owner, `PUT /shared-reports/{sharedReportId}` | 403 | 403 | 403 |

- The Team manager manages the other user. With
  [Edit time and expenses for others on](#view-everyones-assignments-and-edit-time-and-expenses-for-others-on) the
  Team manager's expense for that user is answered with 201.
- The hourly rate was asked for twice: for a user that exists, and with an ID that names no user. The three roles got
  403 both times. The owner got 400 with `User doesn't belong to Workspace` for the unknown ID and was not sent the
  request for a user that exists, because no route sets a rate back to empty.
- The policy and the category were ones that the owner had created for the request. The owner updates, archives and
  deletes both, grants the balance (201) and lists the grants.
- The Team manager lists the balance grants of a user it manages and is refused every write on them.
- The group was renamed to the name it already had. The owner got 400 with
  `User group with name '<name>' already exists`, so the three roles are refused before the name is checked.
- The addition to another user's timesheet names its `type`, like the addition to the own one. Without it every role
  got 400, the Member and the Project manager too: the body is checked before the role.
- The manager rights were for a user who was no manager of the project. The Project manager asked on a public project
  that it manages; the Member and the Team manager asked on a public project that the owner had created. The owner
  gives the rights (201) and revokes them (204) on a project that the user can see. On a private project without the
  user the owner got 403 with `You are not allowed to see the project with ID <id>.`
- The member profile was sent the daily working time that it already had, and the user the status that it already
  had. The owner changes the profile (200) and got 400 with `Membership status already ACTIVE` for the status.
- The workspace was sent the rates that it already had, and the cost rate was for a user that exists. The owner was
  not sent these three requests, because no route sets a rate back to empty.
- The shared report was one that the owner had made. The 403 has the code 403 and the message
  `You don't have a permission for that action`. The owner edits it (200).

| Request | Member | Project manager | Team manager |
|---|---|---|---|
| Submit the own expenses, `POST /approval-requests/{type}` with `EXPENSE` | 201 | 201 | 201 |
| Add later entries to the own pending timesheet, `POST /approval-requests/resubmit-entries-for-approval` | 200 | 200 | 200 |
| Add later expenses to the own pending expense request, the same route | 200 | 200 | 200 |
| Approve the expenses of another user, `PATCH /approval-requests/{approvalRequestId}` | 403 | 403 | 200 |

- The body of the two additions names the kind of request: `type` is `TIMESHEET` or `EXPENSE`. Without it the answer
  is 400; see [Refusals with another cause](#refusals-with-another-cause).
- Approve expenses was given to the Team manager, like Approve timesheets. `expenseApprovalSettings.approvalRoles` in
  the `workspaceSettings` held `ADMIN` and `TEAM_MANAGER`.

### Everything else

| Request | Member | Project manager | Team manager |
|---|---|---|---|
| List the custom fields, `GET /custom-fields` | 200 | 200 | 200 |
| List the custom fields of a project that the user can see, `GET /projects/{projectId}/custom-fields` | 200 | 200 | 200 |
| Read one tag, `GET /tags/{tagId}` | 200 | 200 | 200 |
| List the holidays, `GET /holidays` | 200 | 200 | 200 |
| List the own holidays in a period, `GET /holidays/in-period` | 200 | 200 | 200 |
| List the projects that changed, `GET /entities/updated` | 403 | 403 | 403 |
| Search the invoices, `POST /invoices/info` | 403 | 403 | 403 |
| List the invoices, `GET /invoices` | 403 | 403 | 403 |
| Create an invoice, `POST /invoices` | 403 | 403 | 403 |
| List the webhooks, `GET /webhooks` | 403 | 403 | 403 |
| Read one invoice, `GET /invoices/{invoiceId}` | 403 | 403 | 403 |
| Read one webhook, `GET /webhooks/{webhookId}` | 403 | 403 | 403 |

In the web app, invoices belong to admins and to the Financial manager role ([Invoicing](https://clockify.me/help/projects/invoicing)),
and webhooks to owners and admins ([API and webhook settings](https://clockify.me/help/administration/api-webhook-settings)).

The single invoice and the single webhook were asked for with an ID that names none. The owner got 400 with
`Invoice doesn't belong to Workspace` and `Webhook doesn't belong to Workspace`; the three roles got 403, so they are
refused before the ID is looked up.

The invoice was for a client that exists; the owner creates it (201).
Clockify also documents [financial management access](https://clockify.me/help/projects/invoicing).
A caller with that additional grant falls outside these role comparisons.

The original role matrix left gaps for invoice payments and edits, webhooks, shared reports,
balances and other users' expenses. The [newer workspace comparisons](./workspace-evidence.md)
cover additional targets. Use `node scripts/capability-evidence.mjs` with an action and a role
to see the specific requests recorded for that pair.

All four roles received HTTP 401 from the [Enterprise audit service](https://clockify.me/help/administration/audit-log)
on the trial. The SDK checks the plan first. Those responses cannot establish which roles have
access on Enterprise.

## Measured on Enterprise

On 2026-12-20 the probe ran every request of the tables above once more, in the developer workspace on an Enterprise
plan, with all five role keys: the Owner, an Admin, a Member, a Project manager and a Team manager
([matrix](../spec/evidence/role-access-matrix-developer.json), 875 rows, settings profile `a`). The workspace settings
were read before setup and after teardown and did not change; each role's run was kept only when no settings change
ran during it (three runs were repeated). The behaviour model reads these rows as `observed` claims for
`plan: "ENTERPRISE"` and `environment: "developer"`. Before, the model had the trial's answers alone and only inferred
them for Enterprise.

- Of the 500 requests sent in both workspaces to the same role, 487 got the same status.
- The Admin got the Owner's answer on every request sent to both (122). The four rate changes that the probe does not
  send to the Owner (`PUT /users/{userId}/hourly-rate` and `/cost-rate`, and the workspace rates set to their own
  value) answered the Admin 200.
- 44 to 52 requests per role were not measured (`status: null`, label `unknown` in the model). Most need the second
  set of fixtures, which the probe creates as the Project manager; here that project creation answered 403.

The 13 answers that differ are listed below. The setting column gives the developer workspace's own setting where one
explains the answer; no answer pointed at the plan.

| Request | Role | Trial | Enterprise | Setting behind it |
|---|---|---|---|---|
| Create a project, `POST /projects` | Member, Project manager, Team manager | 201 | 403 | Who can create projects and clients: Admins |
| Create a project from a template, `POST /projects/from-template` | Member, Team manager | 200 | 403 | Who can create projects and clients: Admins |
| Create a client, `POST /clients` | Member, Project manager, Team manager | 201 | 403 | Who can create projects and clients: Admins |
| Mark a project that the user does not manage as a template, `PATCH /projects/{projectId}/template` | Project manager | 200 | 403 | Not established (`Access Denied`) |
| Publish assignments, `PUT /scheduling/assignments/publish` | Project manager | 200 | 403 | Not established (`Access Denied`) |
| Approve another user's timesheet, `PATCH /approval-requests/{approvalRequestId}` | Team manager | 200 | 403 | The other user is not one of the Team manager's users |
| Approve another user's time off, `PATCH /time-off/policies/{policyId}/requests/{requestId}` | Team manager | 200 | 403 | The same |
| Read another user's balance assignment, `GET /time-off/balance/assignment/user/{userId}/policy/{policyId}` | Team manager | 200 | 403 | The same |

## What the switches change

Each table shows only the requests whose answer differs from [Answers per role](#answers-per-role). A request that is
not in a table was either answered the same or not measured in that state.

### Access projects information off

Off for the Member and the Team manager. The Project manager always has it.

| Request | Member | Project manager | Team manager |
|---|---|---|---|
| List the tasks of a project that the user can see | 403 | 200 | 403 |

Answered the same:

- the project list, which with `hydrated=true` comes with the tasks of each project,
- a single project and a single task,
- creating and updating a task,
- the own time entries with `hydrated=true` and the detailed report of the own time, which name project and task,
- the user list and the group list.

### Task as a required field

The setting is one for the workspace. `forceTasks` is true.

| Request | Member | Project manager | Team manager |
|---|---|---|---|
| Start the timer without a task | 201 | 201 | 201 |
| Stop that timer | 400 | 400 | 400 |
| Add a finished entry without a task | 400 | 400 | 400 |

Both 400 answers have the code 501 and a message that starts with `Time entry couldn't be created. Task is either
required field or given task is completed`. With a task, the timer starts and stops and the entry is added. The web
app does the same: a timer starts without a required field and cannot be stopped until the field is set
([Required fields](https://clockify.me/help/track-time-and-expenses/required-fields)). Send `taskId` when the timer starts.

### Tag and Description as required fields

The setting is one for the workspace. `forceTags` and `forceDescription` are true. The web app keeps the two boxes
locked while Kiosk is on; they were set with Kiosk off.

| Request | Member | Project manager | Team manager |
|---|---|---|---|
| Add a finished entry with a description and no tag | 400 | 400 | 400 |
| Add a finished entry with a tag and no description | 400 | 400 | 400 |
| Add a finished entry with both | 201 | 201 | 201 |
| Start the timer with neither | 201 | 201 | 201 |
| Stop that timer | 400 | 400 | 400 |

Each 400 has the code 501. Without a tag the message starts with `Time entry couldn't be created. Tags are either
required or one of the given tags is archived`. Without a description it starts with `Time entry couldn't be created.
Description is required field`, and the stop of a timer that lacks both gives this one.

### View everyone’s assignments and Edit time and expenses for others on

View everyone’s assignments on for the Member and the Team manager, Edit time and expenses for others on for the
Team manager. `schedulingSettings.everyoneCanSeeAllAssignments` and `canManagerEditUsersTime` are true.

| Request | Member | Project manager | Team manager |
|---|---|---|---|
| List the scheduled assignments, `GET /scheduling/assignments/all` | 200 | 200 | 200 |
| Add an entry for another user, `POST /user/{userId}/time-entries` | 403 | 403 | 201 |
| Update that entry, `PUT /time-entries/{timeEntryId}` | – | – | 200 |
| Delete that entry, `DELETE /time-entries/{timeEntryId}` | – | – | 204 |
| Add an expense for another user, `POST /expenses` | 403 | 403 | 201 |
| Update that expense, `PUT /expenses/{expenseId}` | – | – | 200 |
| Delete that expense, `DELETE /expenses/{expenseId}` | – | – | 200 |

The Team manager added the entry and the expense for a user they manage, changed them and deleted them. The scheduling totals of a
public project stayed 403 for the Member and the Team manager: View everyone’s assignments opens the list of
assignments and not the totals of a project. The Project manager lists the assignments and reads the totals with and
without the switch, and is refused an entry and an expense for another user in both states.

### View hourly rates and amounts on

On for the Project manager, off for the Member and the Team manager.

| Request | Member | Project manager | Team manager |
|---|---|---|---|
| Set the hourly rate of a member on a project, `PUT /projects/{projectId}/users/{userId}/hourly-rate` | 403 | 200 | 403 |
| Set the cost rate of a member on a project, `PUT /projects/{projectId}/users/{userId}/cost-rate` | 403 | 200 | 403 |
| Set the hourly rate of a task, `PUT /projects/{projectId}/tasks/{taskId}/hourly-rate` | 403 | 200 | 403 |
| Set the cost rate of a task, `PUT /projects/{projectId}/tasks/{taskId}/cost-rate` | 403 | 200 | 403 |
| Change the rate of a project, `PUT /projects/{projectId}` with `hourlyRate` | 403 | 200 | 403 |

The project was a public one that the Project manager manages; the Member and the Team manager do not manage it and
stay refused. The answer to the Project manager's project update showed the new rate. No other request was sent in
this state. The `workspaceSettings` that were read in it do not show the
switch: `onlyAdminsSeeBillableRates` stayed true.

### Approve timesheets given to the Project manager

On for the Project manager, off for the Team manager. `approvalSettings.approvalRoles` holds `PROJECT_MANAGER` and
`ADMIN`.

| Request | Member | Project manager | Team manager |
|---|---|---|---|
| List the pending requests, `GET /approval-requests` | 403 | 200 | 403 |
| Approve the timesheet of another user, `PATCH /approval-requests/{approvalRequestId}` | 403 | 200 | 403 |
| Withdraw the approval of that timesheet, `PATCH /approval-requests/{approvalRequestId}` | – | 200 | – |

The timesheet held time that the other user had on a project that the Project manager manages, and the list showed
it. The Team manager, who approves in the start state, is refused in this one, for a user it manages.

### Creation switches off

Create projects and clients, Create tasks on projects and Create tags, all three off for all three roles.

| Request | Member | Project manager | Team manager |
|---|---|---|---|
| Create a project | 403 | 403 | 403 |
| Create a client | 403 | 403 | 403 |
| Create a tag | 403 | 403 | 403 |
| Create a task on a project that the user can see | 403 | 403 | 403 |
| Update a task | 403 | 403 | 403 |

The Project manager got 403 for a task on the managed project as well. Updating that project, its estimate and its
members was answered the same, and so was every list.

### Their own only

Whose time and expenses can this role see, set to Their own only for all three roles.

| Request | Member | Project manager | Team manager |
|---|---|---|---|
| List the entries of another user | 403 | 403 | 200 |
| List the running timers of the workspace | 403 | 403 | 403 |
| Detailed report without a user filter | 200, own rows only | 200, with rows of other users | 200, with rows of other users |

Answered the same: everything about the own entries, expenses and timesheet, the user list and the group list, and
for the Team manager the list of pending approvals and the approval of another user's timesheet.

### Access reports, Access team information and View project status off

Access reports and Access team information off for all three roles, View project status off for the Member and the
Team manager.

| Request | Member | Project manager | Team manager |
|---|---|---|---|
| List the users | 403 | 403 | 403 |
| List the groups | 403 | 403 | 403 |

Answered the same: the detailed and the summary report, the project and task requests, the scheduled assignments and
the own scheduling totals.

## Refusals with another cause

These answers do not depend on the role.

- A finished entry without a required field answers 400 with the code 501. For Project the message starts with
  `Time entry couldn't be created. Project is either required field or given project is archived`.
- A task with a name that another task of the project has answers 400 with the code 501 and
  `Task with name '<name>' already exists`.
- The `start` of a time-off request is a date, `YYYY-MM-DD`, when the policy counts in days.
- `POST /approval-requests/resubmit-entries-for-approval` with `period` and `periodStart` alone answers 400 with the
  code 501 and `type is null but nullable is false`. With `type` set to `TIMESHEET` or `EXPENSE` in the body, a
  pending period answers 200. `POST /approval-requests/users/{userId}/resubmit-entries-for-approval` behaves the same
  way. In an unrecorded live run on 2026-12-18, both routes with `type` answered 400 with code 501 and
  `Cannot resubmit entries for user <userId>, workspace <workspaceId>, period <start> - <end>` for APPROVED, REJECTED
  and WITHDRAWN_APPROVAL periods. The
  API reference lists `period` and `periodStart` only. The corrected spec, the request types of
  `approvals.resubmit` and `approvals.resubmitForUser`, the exact tools and `clk115 operations call` require `type`.
- A group that is renamed to a name that a group already has, its own included, answers 400 with the code 501 and
  `User group with name '<name>' already exists`.
- The edit or delete of an entry in an approved period answers 403 with the code 4005 and
  `Can't edit approved time entry.`, for every role, the owner included; `classifyClockifyError` says
  [`entry_approved`](./troubleshooting.md#entry_approved).
- The shared reports are served by the reports host. The API host does not have the route.
- 403 with the code 501 is also the answer when rates are switched off; see
  [Errors and limits](./api-behavior.md#errors-and-limits). For a refused permission, `classifyClockifyError` says
  [`auth_or_permission`](./troubleshooting.md#auth_or_permission).

## Where the API and the web app differ

- **Access projects information.** The help center describes it as hiding the Projects page
  ([Hide time and pages](https://clockify.me/help/administration/hide-time)). The API closes the task list of a project and nothing else
  that was measured: projects, single tasks and the names in time entries and reports stay readable.
- **Access reports.** The help center describes it as hiding the Reports page
  ([Hide time and pages](https://clockify.me/help/administration/hide-time)). The reports host answered the detailed and the summary
  report all the same.
- **Updating tasks.** The help center lists adding and editing tasks among the rights of a Project manager on the
  managed projects ([Manager role](https://clockify.me/help/administration/user-roles-and-permissions/manager-role)), and names the
  creation of tasks for the other roles ([Working with tasks](https://clockify.me/help/projects/working-with-tasks)). The API let a
  Member and a Team manager update a task while Create tasks on projects was on.
- **Clients.** The help center says that Members have no access to the Clients page and create a client while they
  create a project ([Creating projects](https://clockify.me/help/projects/creating-projects)). `POST /clients` answered a Member with
  201 while Create projects and clients was on.
- **Sharing a report.** The help center describes sharing a report with the share icon, and names no role
  ([Share reports](https://clockify.me/help/reports/sharing-reports)). `POST /shared-reports` answered a Member, a
  Project manager and a Team manager with 403.
- **Expense categories.** The help center describes creating a category in the dialog that adds an expense
  ([Expenses](https://clockify.me/help/track-time-and-expenses/expenses)). `POST /expenses/categories` answered a Member, a Project
  manager and a Team manager with 403.
- **Expenses for team members.** The help center says that Team managers can see and add expenses for their team
  members, and edit them if Edit time and expenses for others is on for the role
  ([Expenses](https://clockify.me/help/track-time-and-expenses/expenses)). The API refused the Team manager's expense for a team member
  while the switch was off, and took it while the switch was on.
- **Project templates.** The help center says that regular users cannot create project templates
  ([Regular users](https://clockify.me/help/administration/user-roles-and-permissions/regular-users)).
  `PATCH /projects/{projectId}/template` let a Member and a Team manager mark a public project as a template.
- **User groups.** The help center says that owners, admins and managers with team management permissions can create
  and modify user groups ([User groups](https://clockify.me/help/administration/user-groups)). The API refused the Team manager all four
  group requests.
- **Their own only and the Project manager.** The help center says that the setting does not affect Project managers,
  who see all time on the projects they manage ([Hide time and pages](https://clockify.me/help/administration/hide-time)). The detailed
  report agreed. The list of another user's entries answered the Project manager with 403.
- **Manager rights.** The help center describes Give manager rights on the Access tab of a project, and lists managing
  project access among the rights of a Project manager on its projects
  ([Manager role](https://clockify.me/help/administration/user-roles-and-permissions/manager-role)).
  `POST /users/{userId}/roles` and its `DELETE` answered a Project manager with 403 on a project that it manages.
- **Scheduling by a Project manager.** With Create and manage assignments on for the role, the API let a Project
  manager copy an assignment, change its repetition and publish a period
  ([Scheduling](https://clockify.me/help/projects/manage-scheduled-team-assignments)); the help center does not say
  whether the role publishes.

## What the MCP server does

`@apet97/clockify115-mcp` acts for one user, so it meets the same answers. Where another public route gives the same
result, it takes that route. Where none does, the error names the web-app setting and who can change it.

| Situation | What the server does |
|---|---|
| The role and its limits are unknown | `clockify_status` shows common examples from the SDK. `clockify_doctor` shows the full set of examples. Only decided statements enter `can` or `cannot`, with an evidence grade and source in `statements`. `clockify_can` explains a specific action, including missing settings when the result is unknown. Cached switches give context only. |
| A task is named and the task list is closed (Access projects information off) | The workflow tools and `clockify_tasks_list` read the tasks from the project instead. `clockify_log_work`, `clockify_start_work`, `clockify_switch_work`, `clockify_stop_work`, `clockify_fix_entry` and `clockify_create_work_package` take the task by name as before. |
| No route can look the name up | The error code is [`role_access_restricted`](./error-codes.md). The recovery names the switch, where it is, who can change it, what was tried, and says to pass the ID. |
| A required field is missing from a finished entry | `clockify_log_work` and `clockify_fix_entry` stop before the write with `invalid_request` and name the field and the setting, Time entry required fields. |
| A timer is started without a required field | Clockify starts it and refuses to stop it. `clockify_start_work` warns with `required_field_missing`; `clockify_stop_work` takes `project`, `task`, `tag` and `description`, sets them and stops the timer in one call. |
| A task name is not on the project | The `not_found` recovery offers `clockify_tasks_create` with its arguments, and names Create tasks on projects. |
| A project name is not found | The recovery says that a private project is visible only to the people on its Access tab. |
| A report asks for amounts the role may not see | `clockify_reports_summary`, `clockify_reports_detailed` and `clockify_reports_weekly` run the report again without amounts and warn with `amounts_hidden`. The totals cover the time entries the user is allowed to see; `meta.coverage` says so. |
| The week is to be submitted | `clockify_review_week` offers `clockify_approvals_submit`, which takes any `date` of the period and works out the period and its first day. |
| Clockify answers 403 | Recovery checks for a documented plan exclusion, then points to a relevant setting or role to check. HTTP 403 alone cannot identify the cause. |
| A tool requires a particular permission | Invoice descriptions name invoice management access. The webhook tools and `clockify_entity_changes_list` start with `Admins only.` |
| A shared report is to be created | Check rate visibility before sharing privately. Check public sharing separately. `clockify_status` scopes its decision to a private report with no recipients. |
| Other people's assignments or another user's time are refused | The recovery says whether View everyone’s assignments or Edit time and expenses for others is on, as the workspace settings show it. `clockify_status` lists the two switches while they are off. |
| The scheduling totals of a project are refused | The recovery of `clockify_scheduling_assignments_list_per_project` names Create and manage assignments, and says that View everyone’s assignments opens the list of assignments and not these totals. |
| A rate on a project or on a task is refused | The recovery of `clockify_projects_set_member_rate` and `clockify_tasks_set_rate` names View hourly rates and amounts for the Project manager role and who can turn it on. It does so for both messages of Clockify, `Access Denied` and `Enable rates in your workspace settings`. |
| More was logged in a period that is already submitted | `clockify_approvals_resubmit` sends the `type` that Clockify needs: `TIMESHEET` unless `EXPENSE` is passed. |
| An expense for another user is refused | The recovery of `clockify_expenses_create`, `clockify_expenses_update` and `clockify_expenses_delete` names Edit time and expenses for others for the Team manager role. |
| A tag, a client or a task cannot be changed or deleted | The recovery says that tags and clients are edited and deleted by owners and admins, and that a task is deleted by the project's manager; for the task it offers `clockify_tasks_update` with the status `DONE`. |
| An expense category is to be created | The API refuses it to the three roles. The recovery of `clockify_expenses_categories_create` says so and points to `clockify_expenses_categories_list`. |

These were the limits observed in the original role matrix.

- the timers that are running for other people, and the entries of another user where Their own only is set;
- the list of people and groups while Access team information is off; a user or a group is then taken by ID only;
- the scheduled assignments of other people, for a Member and a Team manager, while View everyone’s assignments is off,
  and the scheduling totals of a project for the two roles in either state;
- creating, changing and deleting an assignment, for a Member and a Team manager;
- a rate on a project or on a task, for a Project manager while View hourly rates and amounts is off, and for the
  other two roles;
- changing or deleting a tag or a client, creating an expense category, and every change to groups, time-off policies
  and time-off balances;
- an expense for another user: a Team manager can add and change it for the users they manage while Edit time and
  expenses for others is on, no other role below admin can;
- adding or changing time for another user: a Team manager can do it for the users they manage while Edit time and
  expenses for others is on, no other role below admin can;
- the own approval requests, which the API lists for approvers only;
- creating a shared report under the original rate and sharing settings.

The `clk115` command line looks a task up through the project in the same way when the task list is closed.

## Plans below Pro

These facts come from Clockify's documentation, not from measurements. The SDK and the twin label them `documented`.

| Role | First plan | Source |
|---|---|---|
| Owner, Admin, Member | Free | [Who can do what](https://clockify.me/help/administration/user-roles-and-permissions/who-can-do-what): "Workspace owners, admins, and team members are available on the Free plan." |
| Project manager | Basic (any paid plan) | [Who can do what](https://clockify.me/help/administration/user-roles-and-permissions/who-can-do-what) and [Manager role](https://clockify.me/help/administration/user-roles-and-permissions/manager-role): "The Project manager role is available on any paid plan." On Basic it is granted per project from the Projects page. |
| Team manager | Standard | [Manager role](https://clockify.me/help/administration/user-roles-and-permissions/manager-role): "The Team manager role is available on the Standard, Pro, or Enterprise plans." |

- Editing role permissions needs a paid plan, and "available permission settings depend on your subscription plan"
  ([Edit role permissions](https://clockify.me/help/administration/user-roles-and-permissions/edit-role-permissions)).
  On Free the switches keep their defaults. Pass the workspace's own `workspaceSettings`: the answer follows them on
  every plan.
- Features start at the tier on the [pricing page](https://clockify.me/pricing): for example hide time and pages,
  required fields, user groups and project templates on Basic; approval, time off, invoicing and the manager role on
  Standard; expenses, scheduling, custom fields and data regions on Pro; the audit log on Enterprise. The
  [plan table](../spec/evidence/capability-plans.md) gives the minimum for each SDK action.
- The help center names no permission that differs by plan for a role that exists, and the API follows the web app's
  permissions ([API overview](https://clockify.me/help/getting-started/clockify-api-overview)).

So on Free, Basic and Standard:

1. A request for a feature that the plan lacks gets the documented refusal: `canPerform` answers `restricted`,
   `evidence: "documented"`, `reason: "plan_feature_unavailable"` with `requiredPlan`, and the twin answers 403
   `Wrong subscription plan` with `X-Clockify-Emulator-Plan` naming that plan. Set `planGates: "abstain"` for the old
   local 501.
2. A role that the plan lacks, such as a Team manager on Basic, stays `unknown`: the reason names the plan where the
   role starts.
3. Otherwise the answer is the one measured on the Pro-feature trial in the tables above. `match.plan.inheritanceSource`
   points at the [role table](../spec/evidence/capability-plans.md#roles-by-plan).

