# Workspace plan requirements

Generated from the [reviewed evidence](./capability-plans.json) and the [operation catalog](../surface/operation-parity.json). Run `node scripts/generate-capabilities.mjs` after editing the evidence.

Each row gives the lowest documented tier needed for an action. FREE means no paid requirement has been established. A tier never grants permission. Quotas and optional request fields outside the capability context are excluded.

Plans inherit all features introduced by lower tiers. An explicit matching entity condition adds a requirement. If several apply, the highest tier is required. Missing conditions add nothing. Unknown plans have no documented denial.

The [free trial](https://clockify.me/learn/resources/discovering-clockifys-extra-features/) includes Pro features. [Plan tiers](https://clockify.me/learn/resources/paid-features-explained/) are cumulative. [Data regions](https://clockify.me/help/getting-started/data-regions) determine hosting. Use the [feature list](#features-by-plan) to check the source for each requirement.

## Actions

| SDK action | Minimum | Features | Additional requirements | Scope |
| --- | --- | --- | --- | --- |
| `approvals.list` | STANDARD | `approvals` | — | — |
| `approvals.resubmit` | STANDARD | `approvals` | `approvalType = EXPENSE` → PRO (`expenses`) | — |
| `approvals.resubmitForUser` | STANDARD | `approvals` | `approvalType = EXPENSE` → PRO (`expenses`) | — |
| `approvals.submit` | STANDARD | `approvals` | — | — |
| `approvals.submitForUser` | STANDARD | `approvals` | — | — |
| `approvals.submitForUserWithType` | STANDARD | `approvals` | `approvalType = EXPENSE` → PRO (`expenses`)<br>`approvalType = TIMESHEET_AND_EXPENSE` → PRO (`expenses`) | — |
| `approvals.submitWithType` | STANDARD | `approvals` | `approvalType = EXPENSE` → PRO (`expenses`) | — |
| `approvals.updateStatus` | STANDARD | `approvals` | — | — |
| `auditLogReport.search` | ENTERPRISE | `audit-log` | — | — |
| `balanceAssignment.createBalanceAssignment` | STANDARD | `time-off` | — | — |
| `balanceAssignment.deleteBalanceAssignment` | STANDARD | `time-off` | — | — |
| `balanceAssignment.getBalanceAssignmentsForUserAndPolicy` | STANDARD | `time-off` | — | — |
| `balanceAssignment.updateBalanceAssignment` | STANDARD | `time-off` | — | — |
| `balances.getForUser` | STANDARD | `time-off` | — | — |
| `balances.listForPolicy` | STANDARD | `time-off` | — | — |
| `balances.update` | STANDARD | `time-off` | — | — |
| `clients.create` | FREE | `projects` | — | — |
| `clients.delete` | FREE | `projects` | — | — |
| `clients.get` | FREE | `projects` | — | — |
| `clients.list` | FREE | `projects` | — | — |
| `clients.update` | FREE | `projects` | `clientCurrency = true` → PRO (`client-currency`) | — |
| `customFields.createForWorkspace` | PRO | `custom-fields` | — | — |
| `customFields.deleteForWorkspace` | PRO | `custom-fields` | — | — |
| `customFields.listForProject` | PRO | `custom-fields` | — | — |
| `customFields.listForWorkspace` | PRO | `custom-fields` | — | — |
| `customFields.removeFromProject` | PRO | `custom-fields` | — | — |
| `customFields.updateForProject` | PRO | `custom-fields` | — | — |
| `customFields.updateForWorkspace` | PRO | `custom-fields` | — | — |
| `entityChangesExperimental.listCreated` | FREE | `api` | — | An experimental entity feed. The Enterprise audit-log rule applies to a separate service. |
| `entityChangesExperimental.listDeleted` | FREE | `api` | — | An experimental entity feed. The Enterprise audit-log rule applies to a separate service. |
| `entityChangesExperimental.listUpdated` | FREE | `api` | — | An experimental entity feed. The Enterprise audit-log rule applies to a separate service. |
| `expenseCategories.archive` | PRO | `expenses` | — | — |
| `expenseCategories.create` | PRO | `expenses` | — | — |
| `expenseCategories.delete` | PRO | `expenses` | — | — |
| `expenseCategories.list` | PRO | `expenses` | — | — |
| `expenseCategories.update` | PRO | `expenses` | — | — |
| `expenseReport.generateDetailedReportV1` | PRO | `expenses`, `expense-reports` | — | The expense report guide specifies Pro. The OpenAPI date range note for Free describes a limit without establishing access. |
| `expenses.create` | PRO | `expenses` | — | — |
| `expenses.delete` | PRO | `expenses` | — | — |
| `expenses.downloadReceipt` | PRO | `expenses` | — | — |
| `expenses.get` | PRO | `expenses` | — | — |
| `expenses.list` | PRO | `expenses` | — | — |
| `expenses.update` | PRO | `expenses` | — | — |
| `files.uploadImage` | FREE | `api` | — | — |
| `holidays.create` | STANDARD | `time-off` | — | — |
| `holidays.delete` | STANDARD | `time-off` | — | — |
| `holidays.list` | STANDARD | `time-off` | — | — |
| `holidays.listInPeriod` | STANDARD | `time-off` | — | — |
| `holidays.update` | STANDARD | `time-off` | — | — |
| `invoiceItems.create` | STANDARD | `invoicing` | — | — |
| `invoiceItems.delete` | STANDARD | `invoicing` | — | — |
| `invoiceItems.import` | STANDARD | `invoicing` | `importExpenses = true` → PRO (`expenses`) | An import of tracked time alone uses Standard. Set importExpenses for a request that imports expenses. |
| `invoicePayments.create` | STANDARD | `invoicing` | — | — |
| `invoicePayments.delete` | STANDARD | `invoicing` | — | — |
| `invoicePayments.list` | STANDARD | `invoicing` | — | — |
| `invoiceSettings.get` | STANDARD | `invoicing` | — | — |
| `invoiceSettings.update` | STANDARD | `invoicing` | — | — |
| `invoices.create` | STANDARD | `invoicing` | — | — |
| `invoices.delete` | STANDARD | `invoicing` | — | — |
| `invoices.duplicate` | STANDARD | `invoicing` | — | — |
| `invoices.export` | STANDARD | `invoicing` | — | — |
| `invoices.filter` | STANDARD | `invoicing` | — | — |
| `invoices.get` | STANDARD | `invoicing` | — | — |
| `invoices.list` | STANDARD | `invoicing` | — | — |
| `invoices.update` | STANDARD | `invoicing` | — | — |
| `invoices.updateStatus` | STANDARD | `invoicing` | — | — |
| `memberProfiles.get` | FREE | `team` | — | — |
| `memberProfiles.update` | FREE | `team` | `fieldTarget = USER` → PRO (`user-fields`) | Week start and capacity can be updated without writing a custom field. |
| `projects.create` | FREE | `projects` | `visibility = private` → BASIC (`private-projects`)<br>`costRate = true` → PRO (`labor-cost`)<br>`hourlyRate = true` → BASIC (`billable-rates`)<br>`billable = true` → BASIC (`billable-rates`)<br>`projectAccess = true` → BASIC (`project-access`)<br>`taskRate = true` → STANDARD (`task-rates`)<br>`timeEstimate = true` → BASIC (`time-estimates`)<br>`budget = true` → PRO (`project-budgets`)<br>`userGroups = true` → BASIC (`user-groups`) | Use visibility for an explicit private request. Include features requested by nested tasks or memberships. taskRate covers an embedded task’s own billability or rate. A task cost rate also uses costRate. |
| `projects.createFromTemplate` | BASIC | `project-templates` | — | — |
| `projects.delete` | FREE | `projects` | — | — |
| `projects.get` | FREE | `projects` | — | — |
| `projects.list` | FREE | `projects` | `userGroups = true` → BASIC (`user-groups`) | An explicit filter by group IDs uses groups. An omitted or empty filter has no such minimum. |
| `projects.setMembers` | BASIC | `project-access` | — | — |
| `projects.update` | FREE | `projects` | `requestedVisibility = private` → BASIC (`private-projects`)<br>`costRate = true` → PRO (`labor-cost`)<br>`hourlyRate = true` → BASIC (`billable-rates`)<br>`changesBillable = true` → BASIC (`billable-rates`) | Visibility describes the existing target. Only requestedVisibility specifies a change to private. |
| `projects.updateEstimate` | BASIC | `time-estimates` | `budget = true` → PRO (`project-budgets`) | Set budget to true for a monetary budget. A time estimate alone requires Basic. |
| `projects.updateMemberships` | BASIC | `project-access` | `costRate = true` → PRO (`labor-cost`) | — |
| `projects.updateTemplate` | BASIC | `project-templates` | — | — |
| `projects.updateUserCostRate` | PRO | `labor-cost` | — | — |
| `projects.updateUserHourlyRate` | BASIC | `billable-rates` | — | — |
| `reports.attendance` | STANDARD | `attendance` | `fieldTarget = TIMEENTRY` → PRO (`custom-fields`)<br>`measure = COST` → PRO (`labor-cost`)<br>`measure = PROFIT` → PRO (`labor-cost`) | — |
| `reports.detailed` | FREE | `reports` | `filterByApproval = true` → STANDARD (`approvals`)<br>`filterByInvoice = true` → STANDARD (`invoicing`)<br>`measure = EARNED` → BASIC (`billable-rates`)<br>`measure = COST` → PRO (`labor-cost`)<br>`measure = PROFIT` → PRO (`labor-cost`)<br>`exportType = CSV` → BASIC (`report-exports`)<br>`exportType = XLSX` → BASIC (`report-exports`)<br>`over31Days = true` → BASIC (`extended-report-range`)<br>`timeAudit = true` → BASIC (`time-audit`)<br>`rounding = true` → STANDARD (`rounding`)<br>`userGroups = true` → BASIC (`user-groups`)<br>`fieldTarget = TIMEENTRY` → PRO (`custom-fields`)<br>`fieldTarget = USER` → PRO (`user-fields`) | — |
| `reports.summary` | FREE | `reports` | `filterByApproval = true` → STANDARD (`approvals`)<br>`filterByInvoice = true` → STANDARD (`invoicing`)<br>`measure = EARNED` → BASIC (`billable-rates`)<br>`measure = COST` → PRO (`labor-cost`)<br>`measure = PROFIT` → PRO (`labor-cost`)<br>`exportType = CSV` → BASIC (`report-exports`)<br>`exportType = XLSX` → BASIC (`report-exports`)<br>`over31Days = true` → BASIC (`extended-report-range`)<br>`rounding = true` → STANDARD (`rounding`)<br>`userGroups = true` → BASIC (`user-groups`)<br>`fieldTarget = TIMEENTRY` → PRO (`custom-fields`)<br>`fieldTarget = USER` → PRO (`user-fields`) | — |
| `reports.weekly` | FREE | `reports` | `filterByApproval = true` → STANDARD (`approvals`)<br>`filterByInvoice = true` → STANDARD (`invoicing`)<br>`measure = EARNED` → BASIC (`billable-rates`)<br>`measure = COST` → PRO (`labor-cost`)<br>`measure = PROFIT` → PRO (`labor-cost`)<br>`exportType = CSV` → BASIC (`report-exports`)<br>`exportType = XLSX` → BASIC (`report-exports`)<br>`rounding = true` → STANDARD (`rounding`)<br>`userGroups = true` → BASIC (`user-groups`)<br>`fieldTarget = TIMEENTRY` → PRO (`custom-fields`)<br>`fieldTarget = USER` → PRO (`user-fields`) | — |
| `scheduling.changeRecurringPeriod` | PRO | `scheduling` | — | — |
| `scheduling.copy` | PRO | `scheduling` | — | — |
| `scheduling.createRecurring` | PRO | `scheduling` | — | — |
| `scheduling.deleteRecurring` | PRO | `scheduling` | — | — |
| `scheduling.getUserCapacity` | PRO | `scheduling` | — | — |
| `scheduling.getUsersCapacityFiltered` | PRO | `scheduling` | — | — |
| `scheduling.list` | PRO | `scheduling` | — | — |
| `scheduling.listOnProject` | PRO | `scheduling` | — | — |
| `scheduling.listPerProject` | PRO | `scheduling` | — | — |
| `scheduling.publish` | PRO | `scheduling` | — | — |
| `scheduling.updateRecurring` | PRO | `scheduling` | — | — |
| `schedulingDeprecated.getProjectTotals` | PRO | `scheduling` | — | — |
| `sharedReports.create` | BASIC | `shared-reports` | `reportType = INVOICE_TIME` → STANDARD (`invoicing`)<br>`reportType = INVOICE_AMOUNT_LIST` → STANDARD (`invoicing`)<br>`reportType = INVOICE_DETAILED` → STANDARD (`invoicing`)<br>`reportType = BALANCE_LIST` → STANDARD (`time-off`)<br>`reportType = TIMEOFF_DETAILED` → STANDARD (`time-off`)<br>`reportType = TIMEOFF_HOLIDAY` → STANDARD (`time-off`)<br>`reportType = TIMEOFF_BALANCE` → STANDARD (`time-off`)<br>`reportType = APPROVAL_DETAILED` → STANDARD (`approvals`)<br>`reportType = APPROVAL_SUMMARY` → STANDARD (`approvals`)<br>`reportType = ATTENDANCE_DETAILED` → STANDARD (`attendance`)<br>`reportType = ATTENDANCE_SUMMARY` → STANDARD (`attendance`)<br>`reportType = EXPENSE_DETAILED` → PRO (`expense-reports`)<br>`reportType = EXPENSE_SUMMARY` → PRO (`expense-reports`)<br>`reportType = ASSIGNMENT_LIST` → PRO (`assignment-reports`)<br>`reportType = ASSIGNMENT_SCHEDULE` → PRO (`assignment-reports`) | — |
| `sharedReports.delete` | BASIC | `shared-reports` | — | — |
| `sharedReports.list` | BASIC | `shared-reports` | — | — |
| `sharedReports.update` | BASIC | `shared-reports` | `reportType = INVOICE_TIME` → STANDARD (`invoicing`)<br>`reportType = INVOICE_AMOUNT_LIST` → STANDARD (`invoicing`)<br>`reportType = INVOICE_DETAILED` → STANDARD (`invoicing`)<br>`reportType = BALANCE_LIST` → STANDARD (`time-off`)<br>`reportType = TIMEOFF_DETAILED` → STANDARD (`time-off`)<br>`reportType = TIMEOFF_HOLIDAY` → STANDARD (`time-off`)<br>`reportType = TIMEOFF_BALANCE` → STANDARD (`time-off`)<br>`reportType = APPROVAL_DETAILED` → STANDARD (`approvals`)<br>`reportType = APPROVAL_SUMMARY` → STANDARD (`approvals`)<br>`reportType = ATTENDANCE_DETAILED` → STANDARD (`attendance`)<br>`reportType = ATTENDANCE_SUMMARY` → STANDARD (`attendance`)<br>`reportType = EXPENSE_DETAILED` → PRO (`expense-reports`)<br>`reportType = EXPENSE_SUMMARY` → PRO (`expense-reports`)<br>`reportType = ASSIGNMENT_LIST` → PRO (`assignment-reports`)<br>`reportType = ASSIGNMENT_SCHEDULE` → PRO (`assignment-reports`) | — |
| `sharedReports.view` | FREE | `api` | — | The bare URL can be used by a recipient outside the sharing workspace. |
| `tags.create` | FREE | `projects` | — | — |
| `tags.delete` | FREE | `projects` | — | — |
| `tags.get` | FREE | `projects` | — | — |
| `tags.list` | FREE | `projects` | — | — |
| `tags.update` | FREE | `projects` | — | — |
| `tasks.create` | FREE | `projects` | `timeEstimate = true` → BASIC (`time-estimates`)<br>`budget = true` → PRO (`project-budgets`)<br>`userGroups = true` → BASIC (`user-groups`)<br>`billable = true` → STANDARD (`task-rates`) | — |
| `tasks.delete` | FREE | `projects` | — | — |
| `tasks.get` | FREE | `projects` | — | — |
| `tasks.list` | FREE | `projects` | — | — |
| `tasks.update` | FREE | `projects` | `timeEstimate = true` → BASIC (`time-estimates`)<br>`budget = true` → PRO (`project-budgets`)<br>`userGroups = true` → BASIC (`user-groups`)<br>`changesBillable = true` → STANDARD (`task-rates`) | — |
| `tasks.updateBillableRate` | STANDARD | `task-rates` | — | — |
| `tasks.updateCostRate` | PRO | `task-rates`, `labor-cost` | — | — |
| `templateDeprecated.createMany` | FREE | `timesheets` | — | These are timesheet templates. Project templates use the projects API. |
| `templateDeprecated.delete1` | FREE | `timesheets` | — | These are timesheet templates. Project templates use the projects API. |
| `templateDeprecated.getTemplate` | FREE | `timesheets` | — | These are timesheet templates. Project templates use the projects API. |
| `templateDeprecated.getTemplates` | FREE | `timesheets` | — | These are timesheet templates. Project templates use the projects API. |
| `templateDeprecated.update` | FREE | `timesheets` | — | These are timesheet templates. Project templates use the projects API. |
| `timeEntries.create` | FREE | `time-tracking` | `billable = true` → BASIC (`billable-rates`)<br>`entryType = BREAK` → BASIC (`breaks`) | — |
| `timeEntries.createForUser` | FREE | `time-tracking` | `billable = true` → BASIC (`billable-rates`)<br>`subject = other` → BASIC (`add-time-for-others`)<br>`customFieldSupplied = true` → PRO (`custom-fields`)<br>`entryType = BREAK` → BASIC (`breaks`) | The path can also target the caller. A supplied custom field needs Pro. |
| `timeEntries.delete` | FREE | `time-tracking` | — | — |
| `timeEntries.deleteMany` | BASIC | `bulk-delete` | — | — |
| `timeEntries.duplicate` | FREE | `time-tracking` | — | — |
| `timeEntries.get` | FREE | `time-tracking` | — | — |
| `timeEntries.getMultipleTimeEntries` | FREE | `time-tracking` | — | — |
| `timeEntries.listForUser` | FREE | `time-tracking` | — | — |
| `timeEntries.listInProgress` | FREE | `time-tracking` | — | — |
| `timeEntries.markInvoiced` | STANDARD | `invoicing` | — | — |
| `timeEntries.startTimer` | FREE | `time-tracking` | `changesBillable = true` → BASIC (`billable-rates`)<br>`subject = other` → BASIC (`edit-time-for-others`) | This bulk replacement PUT does not identify the paid Detailed report workflow. Same-day edits in the tracker are available on Free. Actual timer starts use timeEntries.create. |
| `timeEntries.update` | FREE | `time-tracking` | `changesBillable = true` → BASIC (`billable-rates`)<br>`subject = other` → BASIC (`edit-time-for-others`)<br>`entryType = BREAK` → BASIC (`breaks`)<br>`customFieldSupplied = true` → PRO (`custom-fields`) | — |
| `timeEntries.updateForUser` | FREE | `time-tracking` | — | — |
| `timeOff.changeTimeOffRequestStatus` | STANDARD | `time-off` | — | — |
| `timeOff.list` | STANDARD | `time-off` | — | — |
| `timeOff.submit` | STANDARD | `time-off` | — | — |
| `timeOff.submitForUser` | STANDARD | `time-off` | — | — |
| `timeOff.withdraw` | STANDARD | `time-off` | — | — |
| `timeOffPolicies.create` | STANDARD | `time-off` | — | — |
| `timeOffPolicies.delete` | STANDARD | `time-off` | — | — |
| `timeOffPolicies.get` | STANDARD | `time-off` | — | — |
| `timeOffPolicies.list` | STANDARD | `time-off` | — | — |
| `timeOffPolicies.update` | STANDARD | `time-off` | — | — |
| `timeOffPolicies.updateStatus` | STANDARD | `time-off` | — | — |
| `userGroups.addMembers` | BASIC | `user-groups` | — | — |
| `userGroups.create` | BASIC | `user-groups` | — | — |
| `userGroups.delete` | BASIC | `user-groups` | — | — |
| `userGroups.list` | BASIC | `user-groups` | — | — |
| `userGroups.removeMember` | BASIC | `user-groups` | — | — |
| `userGroups.update` | BASIC | `user-groups` | — | — |
| `users.filterWorkspaceUsers` | FREE | `team` | `userGroups = true` → BASIC (`user-groups`) | — |
| `users.findUserTeamManagers` | STANDARD | `team-managers` | — | — |
| `users.getCurrentUser` | FREE | `team` | — | — |
| `users.giveRole` | FREE | `team` | `assignedRole = PROJECT_MANAGER` → BASIC (`project-managers`)<br>`assignedRole = TEAM_MANAGER` → STANDARD (`team-managers`) | The assigned role is independent of the caller. WORKSPACE_ADMIN is available on Free. |
| `users.list` | FREE | `team` | — | — |
| `users.removeRole` | FREE | `team` | — | The rules for granting paid roles do not establish a minimum for revoking one. |
| `users.updateUserCustomFieldValue` | PRO | `user-fields` | — | — |
| `webhooks.create` | FREE | `webhooks` | — | — |
| `webhooks.delete` | FREE | `webhooks` | — | — |
| `webhooks.get` | FREE | `webhooks` | — | — |
| `webhooks.getWebhookEventStatusesWithLatestLog` | FREE | `webhooks` | — | — |
| `webhooks.list` | FREE | `webhooks` | — | — |
| `webhooks.listForAddon` | FREE | `webhooks` | — | — |
| `webhooks.searchLogs` | FREE | `webhooks` | — | — |
| `webhooks.update` | FREE | `webhooks` | — | — |
| `webhooks.updateToken` | FREE | `webhooks` | — | — |
| `workspaceDeprecated.removeMember` | FREE | `team` | — | — |
| `workspaces.addLimitedUsersWithInfo` | BASIC | `limited-members` | `costRate = true` → PRO (`labor-cost`)<br>`fieldTarget = USER` → PRO (`user-fields`) | — |
| `workspaces.addUser` | BASIC | `add-users-via-api` | — | The API has a paid-plan condition in addition to seat limits. |
| `workspaces.create` | FREE | `api` | — | — |
| `workspaces.get` | FREE | `api` | — | — |
| `workspaces.list` | FREE | `api` | — | — |
| `workspaces.updateBillableRate` | BASIC | `billable-rates` | — | — |
| `workspaces.updateCostRate` | PRO | `labor-cost` | — | — |
| `workspaces.updateUserCostRate` | PRO | `labor-cost` | — | — |
| `workspaces.updateUserHourlyRate` | BASIC | `billable-rates` | — | — |
| `workspaces.updateUserStatus` | FREE | `team` | — | — |

## Roles by plan

The lowest documented tier on which each role exists, as a feature of the introduced table. A role answers the same on every tier that has it: the API follows the web app permissions, and the role pages name no tier-specific permission. A tier changes which features exist (actions) and which role switches an admin can edit (rolePermissions).

| Role | First tier | Clockify sources |
| --- | --- | --- |
| `owner` | FREE | [users](https://clockify.me/help/administration/inviting-users), [roles](https://clockify.me/help/administration/user-roles-and-permissions/who-can-do-what) |
| `admin` | FREE | [users](https://clockify.me/help/administration/inviting-users), [roles](https://clockify.me/help/administration/user-roles-and-permissions/who-can-do-what) |
| `member` | FREE | [users](https://clockify.me/help/administration/inviting-users), [roles](https://clockify.me/help/administration/user-roles-and-permissions/who-can-do-what) |
| `project_manager` | BASIC | [roles](https://clockify.me/help/administration/user-roles-and-permissions/who-can-do-what), [manager role](https://clockify.me/help/administration/user-roles-and-permissions/manager-role) |
| `team_manager` | STANDARD | [roles](https://clockify.me/help/administration/user-roles-and-permissions/who-can-do-what), [manager role](https://clockify.me/help/administration/user-roles-and-permissions/manager-role), [users](https://clockify.me/help/administration/inviting-users) |

## Features by plan

| First tier | Feature | Clockify sources |
| --- | --- | --- |
| FREE | `api` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [api](https://docs.clockify.me/) |
| FREE | `projects` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [free](https://clockify.me/help/administration/updates-to-clockify-free-plan) |
| FREE | `reports` | [pricing](https://clockify.me/pricing), [free](https://clockify.me/help/administration/updates-to-clockify-free-plan) |
| FREE | `team` | [users](https://clockify.me/help/administration/inviting-users), [roles](https://clockify.me/help/administration/user-roles-and-permissions/who-can-do-what) |
| FREE | `time-tracking` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [pricing](https://clockify.me/pricing) |
| FREE | `timesheets` | [pricing](https://clockify.me/pricing) |
| FREE | `webhooks` | [api](https://docs.clockify.me/), [free](https://clockify.me/help/administration/updates-to-clockify-free-plan), [pricing](https://clockify.me/pricing) |
| BASIC | `add-time-for-others` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [others](https://clockify.me/help/track-time-and-expenses/add-time-for-others) |
| BASIC | `add-users-via-api` | [schema](https://docs.clockify.me/openapi.json) |
| BASIC | `billable-rates` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [free](https://clockify.me/help/administration/updates-to-clockify-free-plan), [hourly rates](https://clockify.me/help/reports/hourly-rates) |
| BASIC | `breaks` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [breaks](https://clockify.me/help/track-time-and-expenses/breaks-web) |
| BASIC | `bulk-delete` | [deletion](https://clockify.me/help/troubleshooting/account-workspace-issues/delete-all-data) |
| BASIC | `bulk-edit` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [editing](https://clockify.me/help/track-time-and-expenses/editing-time-entries) |
| BASIC | `decimal-format` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| BASIC | `edit-time-for-others` | [free](https://clockify.me/help/administration/updates-to-clockify-free-plan), [editing](https://clockify.me/help/track-time-and-expenses/editing-time-entries) |
| BASIC | `extended-report-range` | [free](https://clockify.me/help/administration/updates-to-clockify-free-plan) |
| BASIC | `favorite-entries` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| BASIC | `hide-time-and-pages` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| BASIC | `historical-rates` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| BASIC | `import-data` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| BASIC | `kiosk` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| BASIC | `kiosk-pin` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| BASIC | `limited-members` | [limited](https://clockify.me/help/track-time-and-expenses/limited-users), [pricing](https://clockify.me/pricing) |
| BASIC | `private-projects` | [free](https://clockify.me/help/administration/updates-to-clockify-free-plan), [schema](https://docs.clockify.me/openapi.json) |
| BASIC | `project-access` | [projects](https://clockify.me/help/projects/managing-people-on-projects) |
| BASIC | `project-managers` | [roles](https://clockify.me/help/administration/user-roles-and-permissions/who-can-do-what), [manager role](https://clockify.me/help/administration/user-roles-and-permissions/manager-role) |
| BASIC | `project-templates` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [pricing](https://clockify.me/pricing) |
| BASIC | `report-customization` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| BASIC | `report-exports` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [free](https://clockify.me/help/administration/updates-to-clockify-free-plan), [reports](https://clockify.me/help/getting-started/understand-use-your-reports) |
| BASIC | `required-fields` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| BASIC | `shared-reports` | [sharing](https://clockify.me/help/reports/sharing-reports), [free](https://clockify.me/help/administration/updates-to-clockify-free-plan) |
| BASIC | `split-time` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| BASIC | `time-audit` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [time audit](https://clockify.me/help/track-time-and-expenses/time-audit) |
| BASIC | `time-estimates` | [estimates](https://clockify.me/help/projects/tracking-project-progress), [pricing](https://clockify.me/pricing) |
| BASIC | `user-groups` | [groups](https://clockify.me/help/administration/user-groups) |
| STANDARD | `approvals` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [pricing](https://clockify.me/pricing), [expense approval](https://clockify.me/help/track-time-and-expenses/submit-time-expenses-for-approval), [report status](https://clockify.me/help/reports/filtering-reports), [reports](https://clockify.me/help/getting-started/understand-use-your-reports) |
| STANDARD | `attendance` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [pricing](https://clockify.me/pricing) |
| STANDARD | `custom-kiosk` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| STANDARD | `invoicing` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [invoicing](https://clockify.me/help/projects/invoicing), [report status](https://clockify.me/help/reports/filtering-reports), [reports](https://clockify.me/help/getting-started/understand-use-your-reports) |
| STANDARD | `lock-time` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [locks](https://clockify.me/help/track-time-and-expenses/lock-timesheets) |
| STANDARD | `quickbooks` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| STANDARD | `recurring-invoices` | [pricing](https://clockify.me/pricing) |
| STANDARD | `rounding` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [rounding](https://clockify.me/help/track-time-and-expenses/time-rounding) |
| STANDARD | `targets-and-reminders` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| STANDARD | `task-rates` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [task rates](https://clockify.me/help/reports/task-rates), [tasks](https://clockify.me/help/projects/working-with-tasks) |
| STANDARD | `team-managers` | [roles](https://clockify.me/help/administration/user-roles-and-permissions/who-can-do-what), [manager role](https://clockify.me/help/administration/user-roles-and-permissions/manager-role), [users](https://clockify.me/help/administration/inviting-users) |
| STANDARD | `time-off` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [pricing](https://clockify.me/pricing) |
| PRO | `activity-monitoring` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| PRO | `alerts` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| PRO | `assignment-reports` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| PRO | `client-currency` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [currency](https://clockify.me/help/track-time-and-expenses/multiple-currencies) |
| PRO | `custom-fields` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [pricing](https://clockify.me/pricing), [entry fields](https://clockify.me/help/track-time-and-expenses/custom-fields), [reports](https://clockify.me/help/getting-started/understand-use-your-reports) |
| PRO | `data-regions` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [region](https://clockify.me/help/getting-started/data-regions) |
| PRO | `email-reports` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| PRO | `expense-reports` | [expense reports](https://clockify.me/help/reports/expense-report) |
| PRO | `expenses` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [pricing](https://clockify.me/pricing), [expense approval](https://clockify.me/help/track-time-and-expenses/submit-time-expenses-for-approval), [invoicing](https://clockify.me/help/projects/invoicing) |
| PRO | `force-timer` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [force timer](https://clockify.me/help/track-time-and-expenses/force-timer) |
| PRO | `forecasting` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| PRO | `gps` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| PRO | `labor-cost` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [cost rates](https://clockify.me/help/reports/labor-cost) |
| PRO | `project-budgets` | [budgets](https://clockify.me/help/projects/project-budget), [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| PRO | `scheduling` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [pricing](https://clockify.me/pricing) |
| PRO | `screenshots` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| PRO | `user-fields` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [user fields](https://clockify.me/help/track-time-and-expenses/user-fields) |
| ENTERPRISE | `audit-log` | [audit](https://clockify.me/help/administration/audit-log), [subscriptions](https://clockify.me/help/administration/subscription-plans), [pricing](https://clockify.me/pricing) |
| ENTERPRISE | `control-accounts` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| ENTERPRISE | `custom-subdomain` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| ENTERPRISE | `scim` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| ENTERPRISE | `sso` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
