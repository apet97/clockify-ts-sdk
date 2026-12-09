# What each role can do

An API key acts as the user it belongs to. Clockify describes the API as following the permissions of the web app
([API overview](https://clockify.me/help/getting-started/clockify-api-overview)), and a key cannot be narrowed or made read-only
([restricting a key](https://clockify.me/help/troubleshooting/general-api-troubleshooting/can-i-restrict-api-key-access)). This page
lists what the public API answered to a Member, a Project manager and a Team manager, and which workspace settings
change the answer.

Everything here was measured on a workspace on a trial of the top plan. Clockify can change any of it without notice.

- [The roles](#the-roles)
- [Where the permissions are set](#where-the-permissions-are-set)
- [Answers per role](#answers-per-role)
- [What the switches change](#what-the-switches-change)
- [Refusals with another cause](#refusals-with-another-cause)
- [Where the API and the web app differ](#where-the-api-and-the-web-app-differ)
- [What the MCP server does](#what-the-mcp-server-does)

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

The settings hold one value for the workspace, and the web app holds one switch for each role. `PROJECT` was read
with the switch off for the Member, the other values with the switch off for all three roles. A value does not say
for which role the switch is off: with `PROJECT` in the list, a Project manager gets the same answers as without it.
The last two values were read with Edit time and expenses for others on for the Team manager and View everyone’s
assignments on for the Member and the Team manager.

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
owner got a success on every request in these tables, except the two that ask for an unknown ID.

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
| Update a project, `PUT /projects/{projectId}` | 403 | 200 | 403 |
| Set its estimate, `PATCH /projects/{projectId}/estimate` | 403 | 200 | 403 |
| Add a member to it, `POST /projects/{projectId}/memberships` | 403 | 200 | 403 |
| Set the hourly rate of a member on a project, `PUT /projects/{projectId}/users/{userId}/hourly-rate` | 403 | 403 | 403 |

- The list holds the projects that the user can see and leaves out the private projects of others. With
  `hydrated=true` each project comes with its tasks.
- The update, the estimate and the added member are about a private project with the user as a member. The Project
  manager manages it; the Member and the Team manager do not.
- The rate was set on a public project that the Project manager had created and manages. The Project manager's 403
  has the message `Action not allowed. Enable rates in your workspace settings.` With
  [View hourly rates and amounts on](#view-hourly-rates-and-amounts-on) for the role the answer is 200.
- Creating a project makes its creator that project's manager
  ([Creating projects](https://clockify.me/help/projects/creating-projects)).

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

The single expense was on a public project; the Member read its own expense, and the two manager roles read the
Member's. The assignment was for the Project manager's own account, on a public project that the account manages.

The time-off policy named Team managers as its approvers. A policy can also name admins or specific members
([Approve time off](https://clockify.me/help/track-time-and-expenses/approve-time-off)).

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
| List the webhooks, `GET /webhooks` | 403 | 403 | 403 |
| Read one invoice, `GET /invoices/{invoiceId}` | 403 | 403 | 403 |
| Read one webhook, `GET /webhooks/{webhookId}` | 403 | 403 | 403 |

In the web app, invoices belong to admins and to the Financial manager role ([Invoicing](https://clockify.me/help/projects/invoicing)),
and webhooks to owners and admins ([API and webhook settings](https://clockify.me/help/administration/api-webhook-settings)).

The single invoice and the single webhook were asked for with an ID that names none. The owner got 400 with
`Invoice doesn't belong to Workspace` and `Webhook doesn't belong to Workspace`; the three roles got 403, so they are
refused before the ID is looked up.

Not measured for the three roles: the payments of an invoice, the deliveries of a webhook, a shared report that
another user made, the balance of one user under one policy, the cost rate of a member on a project, the expense of
a user other than the Member, and every write on invoices and webhooks. The audit log was not measured either: its
host answered the owner's key with 401 on this workspace.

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

| Request | Member | Team manager |
|---|---|---|
| List the scheduled assignments, `GET /scheduling/assignments/all` | 200 | 200 |
| Add an entry for another user, `POST /user/{userId}/time-entries` | 403 | 201 |
| Update that entry, `PUT /time-entries/{timeEntryId}` | – | 200 |
| Delete that entry, `DELETE /time-entries/{timeEntryId}` | – | 204 |

The Team manager added the entry for a user they manage, changed it and deleted it. The scheduling totals of a
public project stayed 403 for both roles: View everyone’s assignments opens the list of assignments and not the
totals of a project. The Project manager lists the assignments and reads the totals without the switch, as the first
tables show.

### View hourly rates and amounts on

On for the Project manager, off for the Member and the Team manager.

| Request | Project manager |
|---|---|
| Set the hourly rate of a member on a project, `PUT /projects/{projectId}/users/{userId}/hourly-rate` | 200 |

The project was the public one that the Project manager manages. No other request was sent in this state, and the
`workspaceSettings` were not read in it.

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
- **Their own only and the Project manager.** The help center says that the setting does not affect Project managers,
  who see all time on the projects they manage ([Hide time and pages](https://clockify.me/help/administration/hide-time)). The detailed
  report agreed. The list of another user's entries answered the Project manager with 403.

## What the MCP server does

`@apet97/clockify115-mcp` acts for one user, so it meets the same answers. Where another public route gives the same
result, it takes that route. Where none does, the error names the web-app setting and who can change it.

| Situation | What the server does |
|---|---|
| The role and its limits are unknown | `clockify_status` returns `access`: the role, the fields every time entry needs, and one line per switch that limits the role, with the place of the switch in the web app. `clockify_doctor` has the same as a check. |
| A task is named and the task list is closed (Access projects information off) | The workflow tools and `clockify_tasks_list` read the tasks from the project instead. `clockify_log_work`, `clockify_start_work`, `clockify_switch_work`, `clockify_stop_work`, `clockify_fix_entry` and `clockify_create_work_package` take the task by name as before. |
| No route can look the name up | The error code is [`role_access_restricted`](./error-codes.md). The recovery names the switch, where it is, who can change it, what was tried, and says to pass the ID. |
| A required field is missing from a finished entry | `clockify_log_work` and `clockify_fix_entry` stop before the write with `invalid_request` and name the field and the setting, Time entry required fields. |
| A timer is started without a required field | Clockify starts it and refuses to stop it. `clockify_start_work` warns with `required_field_missing`; `clockify_stop_work` takes `project`, `task`, `tag` and `description`, sets them and stops the timer in one call. |
| A task name is not on the project | The `not_found` recovery offers `clockify_tasks_create` with its arguments, and names Create tasks on projects. |
| A project name is not found | The recovery says that a private project is visible only to the people on its Access tab. |
| A report asks for amounts the role may not see | `clockify_reports_summary`, `clockify_reports_detailed` and `clockify_reports_weekly` run the report again without amounts and warn with `amounts_hidden`. |
| The week is to be submitted | `clockify_review_week` offers `clockify_approvals_submit`, which takes any `date` of the period and works out the period and its first day. |
| Clockify answers 403 | The recovery names the switch or the role the action needs, for tasks, projects, clients, tags, people, other users' time, approvals, time off, invoices, webhooks, scheduling and the creation of a shared report. For any other tool it says that the role is the cause and the key is fine. |
| A tool is for owners and admins only | The descriptions of the invoice tools, the webhook tools, `clockify_entity_changes_list` and `clockify_shared_reports_create` start with `Admins only.` |
| A shared report is to be created | The API refuses it to the three roles. The recovery of `clockify_shared_reports_create` says so and names the step in the web app: open the report under Reports and click the share icon. `clockify_status` lists it under `cannot`. |
| Other people's assignments or another user's time are refused | The recovery says whether View everyone’s assignments or Edit time and expenses for others is on, as the workspace settings show it. `clockify_status` lists the two switches while they are off. |
| The scheduling totals of a project are refused | The recovery of `clockify_scheduling_assignments_list_per_project` names Create and manage assignments, and says that View everyone’s assignments opens the list of assignments and not these totals. |
| A rate on a project is refused | The recovery of `clockify_projects_set_member_rate` names View hourly rates and amounts for the Project manager role and who can turn it on. It does so for both messages of Clockify, `Access Denied` and `Enable rates in your workspace settings`. |

What stays closed, because no public route gives it to the role:

- the timers that are running for other people, and the entries of another user where Their own only is set;
- the list of people and groups while Access team information is off; a user or a group is then taken by ID only;
- the scheduled assignments of other people, for a Member and a Team manager, while View everyone’s assignments is off,
  and the scheduling totals of a project for the two roles in either state;
- creating, changing and deleting an assignment, for a Member and a Team manager;
- a rate on a project, for a Project manager while View hourly rates and amounts is off, and for the other two roles;
- adding or changing time for another user: a Team manager can do it for the users they manage while Edit time and
  expenses for others is on, no other role below admin can;
- the own approval requests, which the API lists for approvers only;
- creating a shared report, which the API gives to owners and admins.

The `clk115` command line looks a task up through the project in the same way when the task list is closed.
