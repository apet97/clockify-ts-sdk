# Workspace plan requirements

Generated from the [reviewed evidence](./plans.json) and the [operation catalog](../surface/operation-parity.json). Run `node scripts/generate-capabilities.mjs` after editing the evidence.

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
| `expenseReport.generateDetailedReportV1` | FREE | `reports` | — | The expense report guide specifies Pro, but a FREE workspace answers 200 (spec/evidence/plan-free-20261222.json). |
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
| `projects.create` | FREE | `projects` | `visibility = private` → BASIC (`private-projects`)<br>`costRate = true` → PRO (`labor-cost`)<br>`hourlyRate = true` → BASIC (`billable-rates`)<br>`billable = true` → BASIC (`billable-rates`)<br>`taskRate = true` → STANDARD (`task-rates`)<br>`timeEstimate = true` → BASIC (`time-estimates`)<br>`budget = true` → PRO (`project-budgets`)<br>`userGroups = true` → BASIC (`user-groups`) | Use visibility for an explicit private request. Include features requested by nested tasks or memberships. taskRate covers an embedded task’s own billability or rate. A task cost rate also uses costRate. |
| `projects.createFromTemplate` | BASIC | `project-templates` | — | — |
| `projects.delete` | FREE | `projects` | — | — |
| `projects.get` | FREE | `projects` | — | — |
| `projects.list` | FREE | `projects` | `userGroups = true` → BASIC (`user-groups`) | An explicit filter by group IDs uses groups. An omitted or empty filter has no such minimum. |
| `projects.setMembers` | FREE | `projects` | — | — |
| `projects.update` | FREE | `projects` | `requestedVisibility = private` → BASIC (`private-projects`)<br>`costRate = true` → PRO (`labor-cost`)<br>`hourlyRate = true` → BASIC (`billable-rates`)<br>`changesBillable = true` → BASIC (`billable-rates`) | Visibility describes the existing target. Only requestedVisibility specifies a change to private. |
| `projects.updateEstimate` | BASIC | `time-estimates` | `budget = true` → PRO (`project-budgets`) | Set budget to true for a monetary budget. A time estimate alone requires Basic. |
| `projects.updateMemberships` | FREE | `projects` | `costRate = true` → PRO (`labor-cost`) | — |
| `projects.updateTemplate` | BASIC | `project-templates` | — | — |
| `projects.updateUserCostRate` | PRO | `labor-cost` | — | — |
| `projects.updateUserHourlyRate` | BASIC | `billable-rates` | — | — |
| `reports.attendance` | STANDARD | `attendance` | `fieldTarget = TIMEENTRY` → PRO (`custom-fields`)<br>`measure = COST` → PRO (`labor-cost`)<br>`measure = PROFIT` → PRO (`labor-cost`) | — |
| `reports.detailed` | FREE | `reports` | `filterByApproval = true` → STANDARD (`approvals`)<br>`filterByInvoice = true` → STANDARD (`invoicing`)<br>`measure = COST` → PRO (`labor-cost`)<br>`measure = PROFIT` → PRO (`labor-cost`)<br>`exportType = CSV` → BASIC (`report-exports`)<br>`exportType = XLSX` → BASIC (`report-exports`)<br>`over31Days = true` → BASIC (`extended-report-range`)<br>`timeAudit = true` → BASIC (`time-audit`)<br>`rounding = true` → STANDARD (`rounding`)<br>`userGroups = true` → BASIC (`user-groups`)<br>`fieldTarget = TIMEENTRY` → PRO (`custom-fields`)<br>`fieldTarget = USER` → PRO (`user-fields`) | — |
| `reports.summary` | FREE | `reports` | `filterByApproval = true` → STANDARD (`approvals`)<br>`filterByInvoice = true` → STANDARD (`invoicing`)<br>`measure = COST` → PRO (`labor-cost`)<br>`measure = PROFIT` → PRO (`labor-cost`)<br>`exportType = CSV` → BASIC (`report-exports`)<br>`exportType = XLSX` → BASIC (`report-exports`)<br>`over31Days = true` → BASIC (`extended-report-range`)<br>`rounding = true` → STANDARD (`rounding`)<br>`userGroups = true` → BASIC (`user-groups`)<br>`fieldTarget = TIMEENTRY` → PRO (`custom-fields`)<br>`fieldTarget = USER` → PRO (`user-fields`) | — |
| `reports.weekly` | FREE | `reports` | `filterByApproval = true` → STANDARD (`approvals`)<br>`filterByInvoice = true` → STANDARD (`invoicing`)<br>`measure = COST` → PRO (`labor-cost`)<br>`measure = PROFIT` → PRO (`labor-cost`)<br>`exportType = CSV` → BASIC (`report-exports`)<br>`exportType = XLSX` → BASIC (`report-exports`)<br>`rounding = true` → STANDARD (`rounding`)<br>`userGroups = true` → BASIC (`user-groups`)<br>`fieldTarget = TIMEENTRY` → PRO (`custom-fields`)<br>`fieldTarget = USER` → PRO (`user-fields`) | — |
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
| `tasks.create` | FREE | `projects` | `budget = true` → PRO (`project-budgets`)<br>`userGroups = true` → BASIC (`user-groups`) | — |
| `tasks.delete` | FREE | `projects` | — | — |
| `tasks.get` | FREE | `projects` | — | — |
| `tasks.list` | FREE | `projects` | — | — |
| `tasks.update` | FREE | `projects` | `budget = true` → PRO (`project-budgets`)<br>`userGroups = true` → BASIC (`user-groups`) | — |
| `tasks.updateBillableRate` | STANDARD | `task-rates` | — | — |
| `tasks.updateCostRate` | PRO | `task-rates`, `labor-cost` | — | — |
| `templateDeprecated.createMany` | FREE | `timesheets` | — | These are timesheet templates. Project templates use the projects API. |
| `templateDeprecated.delete1` | FREE | `timesheets` | — | These are timesheet templates. Project templates use the projects API. |
| `templateDeprecated.getTemplate` | FREE | `timesheets` | — | These are timesheet templates. Project templates use the projects API. |
| `templateDeprecated.getTemplates` | FREE | `timesheets` | — | These are timesheet templates. Project templates use the projects API. |
| `templateDeprecated.update` | FREE | `timesheets` | — | These are timesheet templates. Project templates use the projects API. |
| `timeEntries.create` | FREE | `time-tracking` | `billable = true` → BASIC (`billable-rates`)<br>`customFieldSupplied = true` → PRO (`custom-fields`)<br>`entryType = BREAK` → BASIC (`breaks`) | A supplied custom field needs Pro, as documented for custom fields on time entries. No recording shows this create with a custom field on a lower plan. |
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
| `userGroups.addMembers` | FREE | `team` | — | — |
| `userGroups.create` | FREE | `team` | — | — |
| `userGroups.delete` | FREE | `team` | — | — |
| `userGroups.list` | FREE | `team` | — | — |
| `userGroups.removeMember` | FREE | `team` | — | — |
| `userGroups.update` | FREE | `team` | — | — |
| `users.filterWorkspaceUsers` | FREE | `team` | `userGroups = true` → BASIC (`user-groups`) | — |
| `users.findUserTeamManagers` | FREE | `team` | — | — |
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
| FREE | `currencies` | [currency](https://clockify.me/help/track-time-and-expenses/multiple-currencies) |
| FREE | `general-settings` | [workspace settings](https://clockify.me/help/administration/workspace-settings), [pricing](https://clockify.me/pricing) |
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
| BASIC | `role-permissions` | [role permissions](https://clockify.me/help/administration/user-roles-and-permissions/edit-role-permissions) |
| BASIC | `shared-reports` | [sharing](https://clockify.me/help/reports/sharing-reports), [free](https://clockify.me/help/administration/updates-to-clockify-free-plan) |
| BASIC | `split-time` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| BASIC | `time-audit` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [time audit](https://clockify.me/help/track-time-and-expenses/time-audit) |
| BASIC | `time-estimates` | [estimates](https://clockify.me/help/projects/tracking-project-progress), [pricing](https://clockify.me/pricing) |
| BASIC | `unlimited-users` | [pricing](https://clockify.me/pricing) |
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
| PRO | `kiosk-photo` | [pricing](https://clockify.me/pricing) |
| PRO | `labor-cost` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [cost rates](https://clockify.me/help/reports/labor-cost) |
| PRO | `project-budgets` | [budgets](https://clockify.me/help/projects/project-budget), [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| PRO | `scheduling` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [pricing](https://clockify.me/pricing) |
| PRO | `screenshots` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| PRO | `user-fields` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [user fields](https://clockify.me/help/track-time-and-expenses/user-fields) |
| ENTERPRISE | `audit-log` | [audit](https://clockify.me/help/administration/audit-log), [subscriptions](https://clockify.me/help/administration/subscription-plans), [pricing](https://clockify.me/pricing) |
| ENTERPRISE | `control-accounts` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| ENTERPRISE | `custom-roles` | [pricing](https://clockify.me/pricing), [roles](https://clockify.me/help/administration/user-roles-and-permissions/who-can-do-what) |
| ENTERPRISE | `custom-subdomain` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| ENTERPRISE | `scim` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| ENTERPRISE | `sso` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |

## Feature flags by plan

Each official Feature flag (WorkspaceDtoV1.features) and the reviewed feature that introduces it. null: no official page names the flag as a feature of a plan (ONE_MONTH_RANGE_REPORTS marks the Free 31-day report limit, which an Enterprise workspace does not carry), so neither the SDK nor the twin refuses on it. recorded: the evidence with the whole list that a workspace on the plan carried. That list comes before the table, for example with TOIL on ENTERPRISE, which no page names.

| Feature flag | First tier | Feature | Clockify sources |
| --- | --- | --- | --- |
| `ACTIVITY_MONITORING` | PRO | `activity-monitoring` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| `ADD_TIME_FOR_OTHERS` | BASIC | `add-time-for-others` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [others](https://clockify.me/help/track-time-and-expenses/add-time-for-others) |
| `ADMIN_PANEL` | not documented | — | [Feature enum](https://docs.clockify.me/openapi.json) |
| `ALERTS` | PRO | `alerts` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| `APPROVAL` | STANDARD | `approvals` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [pricing](https://clockify.me/pricing), [expense approval](https://clockify.me/help/track-time-and-expenses/submit-time-expenses-for-approval), [report status](https://clockify.me/help/reports/filtering-reports), [reports](https://clockify.me/help/getting-started/understand-use-your-reports) |
| `ATTENDANCE_REPORT` | STANDARD | `attendance` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [pricing](https://clockify.me/pricing) |
| `AUDIT_LOG` | ENTERPRISE | `audit-log` | [audit](https://clockify.me/help/administration/audit-log), [subscriptions](https://clockify.me/help/administration/subscription-plans), [pricing](https://clockify.me/pricing) |
| `AUTOMATIC_LOCK` | STANDARD | `lock-time` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [locks](https://clockify.me/help/track-time-and-expenses/lock-timesheets) |
| `BILLABLE_HOURS` | BASIC | `billable-rates` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [free](https://clockify.me/help/administration/updates-to-clockify-free-plan), [hourly rates](https://clockify.me/help/reports/hourly-rates) |
| `BRANDED_REPORTS` | not documented | — | [Feature enum](https://docs.clockify.me/openapi.json) |
| `BREAKS` | BASIC | `breaks` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [breaks](https://clockify.me/help/track-time-and-expenses/breaks-web) |
| `BULK_EDIT` | BASIC | `bulk-edit` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [editing](https://clockify.me/help/track-time-and-expenses/editing-time-entries) |
| `CLIENT_CURRENCY` | PRO | `client-currency` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [currency](https://clockify.me/help/track-time-and-expenses/multiple-currencies) |
| `CREATION_PERMISSIONS` | BASIC | `role-permissions` | [role permissions](https://clockify.me/help/administration/user-roles-and-permissions/edit-role-permissions) |
| `CSV_EXPORT` | BASIC | `report-exports` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [free](https://clockify.me/help/administration/updates-to-clockify-free-plan), [reports](https://clockify.me/help/getting-started/understand-use-your-reports) |
| `CUSTOM_FIELDS` | PRO | `custom-fields` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [pricing](https://clockify.me/pricing), [entry fields](https://clockify.me/help/track-time-and-expenses/custom-fields), [reports](https://clockify.me/help/getting-started/understand-use-your-reports) |
| `CUSTOM_REPORTING` | BASIC | `report-customization` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| `CUSTOM_ROLES` | ENTERPRISE | `custom-roles` | [pricing](https://clockify.me/pricing), [roles](https://clockify.me/help/administration/user-roles-and-permissions/who-can-do-what) |
| `CUSTOM_SUBDOMAIN` | ENTERPRISE | `custom-subdomain` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| `DECIMAL_FORMAT` | BASIC | `decimal-format` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| `DEFAULT_BILLABLE_PROJECT` | BASIC | `billable-rates` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [free](https://clockify.me/help/administration/updates-to-clockify-free-plan), [hourly rates](https://clockify.me/help/reports/hourly-rates) |
| `DISABLE_MANUAL_MODE` | PRO | `force-timer` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [force timer](https://clockify.me/help/track-time-and-expenses/force-timer) |
| `EDIT_MEMBER_PROFILE` | not documented | — | [Feature enum](https://docs.clockify.me/openapi.json) |
| `EXCLUDE_NON_BILLABLE_FROM_ESTIMATE` | not documented | — | [Feature enum](https://docs.clockify.me/openapi.json) |
| `EXPENSES` | PRO | `expenses` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [pricing](https://clockify.me/pricing), [expense approval](https://clockify.me/help/track-time-and-expenses/submit-time-expenses-for-approval), [invoicing](https://clockify.me/help/projects/invoicing) |
| `FAVORITE_ENTRIES` | BASIC | `favorite-entries` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| `FILE_IMPORT` | BASIC | `import-data` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| `FORECASTING` | PRO | `forecasting` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| `GRANT_PROJECT_MANAGER_ROLE` | BASIC | `project-managers` | [roles](https://clockify.me/help/administration/user-roles-and-permissions/who-can-do-what), [manager role](https://clockify.me/help/administration/user-roles-and-permissions/manager-role) |
| `HIDE_PAGES` | BASIC | `hide-time-and-pages` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| `HISTORIC_RATES` | BASIC | `historical-rates` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| `INVOICE_EMAILS` | not documented | — | [Feature enum](https://docs.clockify.me/openapi.json) |
| `INVOICE_REMINDERS` | not documented | — | [Feature enum](https://docs.clockify.me/openapi.json) |
| `INVOICING` | STANDARD | `invoicing` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [invoicing](https://clockify.me/help/projects/invoicing), [report status](https://clockify.me/help/reports/filtering-reports), [reports](https://clockify.me/help/getting-started/understand-use-your-reports) |
| `KIOSK` | BASIC | `kiosk` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| `KIOSK_PHOTO_CAPTURE` | PRO | `kiosk-photo` | [pricing](https://clockify.me/pricing) |
| `KIOSK_PIN_REQUIRED` | BASIC | `kiosk-pin` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| `KIOSK_QR_CODE` | STANDARD | `custom-kiosk` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| `KIOSK_SESSION_DURATION` | STANDARD | `custom-kiosk` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| `KIOSK_SIX_DIGIT_PIN` | BASIC | `kiosk-pin` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| `LABOR_COST` | PRO | `labor-cost` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [cost rates](https://clockify.me/help/reports/labor-cost) |
| `LIMITED_USERS` | BASIC | `limited-members` | [limited](https://clockify.me/help/track-time-and-expenses/limited-users), [pricing](https://clockify.me/pricing) |
| `LOCATIONS` | PRO | `gps` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| `MANAGER_ROLE` | STANDARD | `team-managers` | [roles](https://clockify.me/help/administration/user-roles-and-permissions/who-can-do-what), [manager role](https://clockify.me/help/administration/user-roles-and-permissions/manager-role), [users](https://clockify.me/help/administration/inviting-users) |
| `MONTHLY_OVERTIME_CALCULATION_PERIOD` | STANDARD | `attendance` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [pricing](https://clockify.me/pricing) |
| `MULTI_FACTOR_AUTHENTICATION` | not documented | — | [Feature enum](https://docs.clockify.me/openapi.json) |
| `ONE_MONTH_RANGE_REPORTS` | not documented | — | [Feature enum](https://docs.clockify.me/openapi.json) |
| `ONE_YEAR_RANGE_REPORTS` | BASIC | `extended-report-range` | [free](https://clockify.me/help/administration/updates-to-clockify-free-plan) |
| `PRIVATE_PROJECT_ACCESS` | BASIC | `private-projects` | [free](https://clockify.me/help/administration/updates-to-clockify-free-plan), [schema](https://docs.clockify.me/openapi.json) |
| `PROJECT_BUDGET` | PRO | `project-budgets` | [budgets](https://clockify.me/help/projects/project-budget), [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| `PROJECT_ESTIMATE` | BASIC | `time-estimates` | [estimates](https://clockify.me/help/projects/tracking-project-progress), [pricing](https://clockify.me/pricing) |
| `PROJECT_TEMPLATES` | BASIC | `project-templates` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [pricing](https://clockify.me/pricing) |
| `QUICKBOOKS_INTEGRATION` | STANDARD | `quickbooks` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| `RECURRING_ESTIMATES` | not documented | — | [Feature enum](https://docs.clockify.me/openapi.json) |
| `RECURRING_INVOICES` | STANDARD | `recurring-invoices` | [pricing](https://clockify.me/pricing) |
| `REQUIRED_FIELDS` | BASIC | `required-fields` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| `SCHEDULED_REPORTS` | PRO | `email-reports` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| `SCHEDULING` | PRO | `scheduling` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [pricing](https://clockify.me/pricing) |
| `SCHEDULING_BILLABLE_AND_COST_AMOUNT` | PRO | `scheduling` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [pricing](https://clockify.me/pricing) |
| `SCHEDULING_FORECASTING` | PRO | `forecasting` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| `SCIM` | ENTERPRISE | `scim` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| `SCREENSHOTS` | PRO | `screenshots` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| `SHARED_REPORTS` | BASIC | `shared-reports` | [sharing](https://clockify.me/help/reports/sharing-reports), [free](https://clockify.me/help/administration/updates-to-clockify-free-plan) |
| `SPLIT_TIME_ENTRY` | BASIC | `split-time` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| `SSO` | ENTERPRISE | `sso` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| `SUMMARY_ESTIMATE` | not documented | — | [Feature enum](https://docs.clockify.me/openapi.json) |
| `TARGETS_AND_REMINDERS` | STANDARD | `targets-and-reminders` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| `TASK_COST_RATES` | PRO | `labor-cost` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [cost rates](https://clockify.me/help/reports/labor-cost) |
| `TASK_HOURLY_RATES` | STANDARD | `task-rates` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [task rates](https://clockify.me/help/reports/task-rates), [tasks](https://clockify.me/help/projects/working-with-tasks) |
| `TASK_RATES` | STANDARD | `task-rates` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [task rates](https://clockify.me/help/reports/task-rates), [tasks](https://clockify.me/help/projects/working-with-tasks) |
| `TIMESHEET_IMPORT` | BASIC | `import-data` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| `TIME_ENTRY_ROUNDING` | STANDARD | `rounding` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [rounding](https://clockify.me/help/track-time-and-expenses/time-rounding) |
| `TIME_OFF` | STANDARD | `time-off` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [pricing](https://clockify.me/pricing) |
| `TIME_TRACKING` | FREE | `time-tracking` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [pricing](https://clockify.me/pricing) |
| `TOIL` | not documented | — | [Feature enum](https://docs.clockify.me/openapi.json) |
| `UNLIMITED_REPORTS` | BASIC | `extended-report-range` | [free](https://clockify.me/help/administration/updates-to-clockify-free-plan) |
| `UNLIMITED_USER_SEATS` | BASIC | `unlimited-users` | [pricing](https://clockify.me/pricing) |
| `USER_CUSTOM_FIELDS` | PRO | `user-fields` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [user fields](https://clockify.me/help/track-time-and-expenses/user-fields) |
| `USER_IMPORT` | BASIC | `add-users-via-api` | [schema](https://docs.clockify.me/openapi.json) |
| `WEEKLY_OVERTIME_CALCULATION_PERIOD` | STANDARD | `attendance` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [pricing](https://clockify.me/pricing) |
| `WHO_CAN_CHANGE_TIMEENTRY_BILLABILITY` | BASIC | `role-permissions` | [role permissions](https://clockify.me/help/administration/user-roles-and-permissions/edit-role-permissions) |
| `WHO_CAN_SEE_ALL_TIME_ENTRIES` | BASIC | `role-permissions` | [role permissions](https://clockify.me/help/administration/user-roles-and-permissions/edit-role-permissions) |
| `WHO_CAN_SEE_PROJECT_STATUS` | BASIC | `role-permissions` | [role permissions](https://clockify.me/help/administration/user-roles-and-permissions/edit-role-permissions) |
| `WHO_CAN_SEE_PUBLIC_PROJECTS_ENTRIES` | BASIC | `role-permissions` | [role permissions](https://clockify.me/help/administration/user-roles-and-permissions/edit-role-permissions) |
| `WHO_CAN_SEE_TEAMS_DASHBOARD` | BASIC | `role-permissions` | [role permissions](https://clockify.me/help/administration/user-roles-and-permissions/edit-role-permissions) |
| `WORKSPACE_LOCK_TIMEENTRIES` | STANDARD | `lock-time` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [locks](https://clockify.me/help/track-time-and-expenses/lock-timesheets) |
| `WORKSPACE_TIME_AUDIT` | BASIC | `time-audit` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [time audit](https://clockify.me/help/track-time-and-expenses/time-audit) |
| `WORKSPACE_TIME_ROUNDING` | STANDARD | `rounding` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [rounding](https://clockify.me/help/track-time-and-expenses/time-rounding) |
| `WORKSPACE_TRANSFER` | not documented | — | [Feature enum](https://docs.clockify.me/openapi.json) |
| `XLSX_EXPORT` | BASIC | `report-exports` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [free](https://clockify.me/help/administration/updates-to-clockify-free-plan), [reports](https://clockify.me/help/getting-started/understand-use-your-reports) |

## Workspace settings by plan

Every WorkspaceSettingsDtoV1 property and the feature it belongs to. feature null: the setting exists on every plan. "unknown": no official page names its plan. on: the values that use the feature (notIn lists the values that leave it off, path selects a key of an object value); a plan without the feature cannot hold such a value.

| Setting | First tier | Feature | Values that use it | Clockify sources |
| --- | --- | --- | --- | --- |
| `activeBillableHours` | BASIC | `billable-rates` | not `false` or `null` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [free](https://clockify.me/help/administration/updates-to-clockify-free-plan), [hourly rates](https://clockify.me/help/reports/hourly-rates) |
| `adminOnlyPages` | BASIC | `hide-time-and-pages` | not `[]` or `null` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| `approvalSettings` | STANDARD | `approvals` | `approvalEnabled` not `false` or `null` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [pricing](https://clockify.me/pricing), [expense approval](https://clockify.me/help/track-time-and-expenses/submit-time-expenses-for-approval), [report status](https://clockify.me/help/reports/filtering-reports), [reports](https://clockify.me/help/getting-started/understand-use-your-reports) |
| `auditLogSettings` | ENTERPRISE | `audit-log` | `auditEnabled` not `false` or `null` | [audit](https://clockify.me/help/administration/audit-log), [subscriptions](https://clockify.me/help/administration/subscription-plans), [pricing](https://clockify.me/pricing) |
| `automaticLock` | STANDARD | `lock-time` | not `null` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [locks](https://clockify.me/help/track-time-and-expenses/lock-timesheets) |
| `breakSettings` | BASIC | `breaks` | `breaksEnabled` not `false` or `null` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [breaks](https://clockify.me/help/track-time-and-expenses/breaks-web) |
| `canManagerEditUsersTime` | STANDARD | `team-managers` | not `false` or `null` | [roles](https://clockify.me/help/administration/user-roles-and-permissions/who-can-do-what), [manager role](https://clockify.me/help/administration/user-roles-and-permissions/manager-role), [users](https://clockify.me/help/administration/inviting-users) |
| `canManagerLaunchKiosk` | BASIC | `kiosk` | not `false` or `null` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| `canSeeTimeSheet` | BASIC | `hide-time-and-pages` | not `true` or `null` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| `canSeeTracker` | BASIC | `hide-time-and-pages` | not `true` or `null` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| `companyAddress` | STANDARD | `invoicing` | not `""` or `null` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [invoicing](https://clockify.me/help/projects/invoicing), [report status](https://clockify.me/help/reports/filtering-reports), [reports](https://clockify.me/help/getting-started/understand-use-your-reports) |
| `currencyFormat` | FREE | — | any | [workspace settings](https://clockify.me/help/administration/workspace-settings) |
| `customLabels` | not documented | — | — | [workspace settings](https://clockify.me/help/administration/workspace-settings) |
| `decimalFormat` | BASIC | `decimal-format` | not `false` or `null` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| `defaultBillableProjects` | BASIC | `billable-rates` | not `false` or `null` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [free](https://clockify.me/help/administration/updates-to-clockify-free-plan), [hourly rates](https://clockify.me/help/reports/hourly-rates) |
| `durationFormat` | not documented | — | — | [workspace settings](https://clockify.me/help/administration/workspace-settings) |
| `entityCreationPermissions` | BASIC | `role-permissions` | `whoCanCreateTasks` not `"EVERYONE"` or `null`; `whoCanCreateTags` not `"EVERYONE"` or `null`; `whoCanCreateProjectsAndClients` not `"EVERYONE"` or `null` | [role permissions](https://clockify.me/help/administration/user-roles-and-permissions/edit-role-permissions) |
| `expenseApprovalSettings` | PRO | `expenses` | `approvalEnabled` not `false` or `null` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [pricing](https://clockify.me/pricing), [expense approval](https://clockify.me/help/track-time-and-expenses/submit-time-expenses-for-approval), [invoicing](https://clockify.me/help/projects/invoicing) |
| `expensesEnabled` | PRO | `expenses` | not `false` or `null` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [pricing](https://clockify.me/pricing), [expense approval](https://clockify.me/help/track-time-and-expenses/submit-time-expenses-for-approval), [invoicing](https://clockify.me/help/projects/invoicing) |
| `favoriteEntriesEnabled` | BASIC | `favorite-entries` | not `false` or `null` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| `forceDescription` | BASIC | `required-fields` | not `false` or `null` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| `forceProjects` | BASIC | `required-fields` | not `false` or `null` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| `forceTags` | BASIC | `required-fields` | not `false` or `null` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| `forceTasks` | BASIC | `required-fields` | not `false` or `null` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| `highResolutionScreenshots` | PRO | `screenshots` | not `false` or `null` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| `invoicingEnabled` | STANDARD | `invoicing` | not `false` or `null` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [invoicing](https://clockify.me/help/projects/invoicing), [report status](https://clockify.me/help/reports/filtering-reports), [reports](https://clockify.me/help/getting-started/understand-use-your-reports) |
| `isCostRateActive` | PRO | `labor-cost` | not `false` or `null` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [cost rates](https://clockify.me/help/reports/labor-cost) |
| `isProjectPublicByDefault` | BASIC | `private-projects` | not `true` or `null` | [free](https://clockify.me/help/administration/updates-to-clockify-free-plan), [schema](https://docs.clockify.me/openapi.json) Free has public projects only; owner-stated: a Free project PUT needs isPublic true. |
| `kioskAuthType` | BASIC | `kiosk-pin` | not `null` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| `kioskAutologinEnabled` | BASIC | `kiosk` | not `false` or `null` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| `kioskEnabled` | BASIC | `kiosk` | not `false` or `null` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| `kioskPhotoCaptureEnabled` | PRO | `kiosk-photo` | not `false` or `null` | [pricing](https://clockify.me/pricing) |
| `kioskProjectsAndTasksEnabled` | STANDARD | `custom-kiosk` | not `false` or `null` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| `locationsEnabled` | PRO | `gps` | not `false` or `null` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| `lockTimeEntries` | STANDARD | `lock-time` | not `null` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [locks](https://clockify.me/help/track-time-and-expenses/lock-timesheets) |
| `lockTimeZone` | FREE | — | any | [workspace settings](https://clockify.me/help/administration/workspace-settings) |
| `multiFactorEnabled` | not documented | — | — | [workspace settings](https://clockify.me/help/administration/workspace-settings) |
| `numberFormat` | FREE | — | any | [workspace settings](https://clockify.me/help/administration/workspace-settings) |
| `onlyAdminsCanChangeBillableStatus` | BASIC | `role-permissions` | not `false` or `null` | [role permissions](https://clockify.me/help/administration/user-roles-and-permissions/edit-role-permissions) |
| `onlyAdminsCreateProject` | BASIC | `role-permissions` | not `false` or `null` | [role permissions](https://clockify.me/help/administration/user-roles-and-permissions/edit-role-permissions) |
| `onlyAdminsCreateTag` | BASIC | `role-permissions` | not `false` or `null` | [role permissions](https://clockify.me/help/administration/user-roles-and-permissions/edit-role-permissions) |
| `onlyAdminsCreateTask` | BASIC | `role-permissions` | not `false` or `null` | [role permissions](https://clockify.me/help/administration/user-roles-and-permissions/edit-role-permissions) |
| `onlyAdminsSeeAllTimeEntries` | BASIC | `role-permissions` | not `false` or `null` | [role permissions](https://clockify.me/help/administration/user-roles-and-permissions/edit-role-permissions) |
| `onlyAdminsSeeBillableRates` | BASIC | `role-permissions` | not `false` or `null` | [role permissions](https://clockify.me/help/administration/user-roles-and-permissions/edit-role-permissions) |
| `onlyAdminsSeeDashboard` | BASIC | `role-permissions` | not `false` or `null` | [role permissions](https://clockify.me/help/administration/user-roles-and-permissions/edit-role-permissions) |
| `onlyAdminsSeeProjectStatus` | BASIC | `role-permissions` | not `false` or `null` | [role permissions](https://clockify.me/help/administration/user-roles-and-permissions/edit-role-permissions) |
| `onlyAdminsSeePublicProjectsEntries` | BASIC | `role-permissions` | not `false` or `null` | [role permissions](https://clockify.me/help/administration/user-roles-and-permissions/edit-role-permissions) |
| `overtimeCalculationPeriod` | STANDARD | `attendance` | not `"DAILY"` or `null` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [pricing](https://clockify.me/pricing) |
| `projectFavorites` | FREE | — | any | [workspace settings](https://clockify.me/help/administration/workspace-settings) |
| `projectGroupingLabel` | FREE | — | any | [workspace settings](https://clockify.me/help/administration/workspace-settings) |
| `projectLabel` | not documented | — | — | [workspace settings](https://clockify.me/help/administration/workspace-settings) |
| `projectPickerSpecialFilter` | FREE | — | any | [workspace settings](https://clockify.me/help/administration/workspace-settings) |
| `round` | STANDARD | `rounding` | `round` not `"Round to nearest"` or `null`; `minutes` not `"15"` or `null` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [rounding](https://clockify.me/help/track-time-and-expenses/time-rounding) |
| `schedulingEnabled` | PRO | `scheduling` | not `false` or `null` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [pricing](https://clockify.me/pricing) |
| `schedulingSettings` | PRO | `scheduling` | `enabled` not `false` or `null` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [pricing](https://clockify.me/pricing) |
| `screenshotsEnabled` | PRO | `screenshots` | not `false` or `null` | [subscriptions](https://clockify.me/help/administration/subscription-plans) |
| `taskBillableEnabled` | STANDARD | `task-rates` | not `false` or `null` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [task rates](https://clockify.me/help/reports/task-rates), [tasks](https://clockify.me/help/projects/working-with-tasks) |
| `taskLabel` | not documented | — | — | [workspace settings](https://clockify.me/help/administration/workspace-settings) |
| `taskRateEnabled` | STANDARD | `task-rates` | not `false` or `null` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [task rates](https://clockify.me/help/reports/task-rates), [tasks](https://clockify.me/help/projects/working-with-tasks) |
| `timeApprovalEnabled` | STANDARD | `approvals` | not `false` or `null` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [pricing](https://clockify.me/pricing), [expense approval](https://clockify.me/help/track-time-and-expenses/submit-time-expenses-for-approval), [report status](https://clockify.me/help/reports/filtering-reports), [reports](https://clockify.me/help/getting-started/understand-use-your-reports) |
| `timeOff` | STANDARD | `time-off` | `active` not `false` or `null` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [pricing](https://clockify.me/pricing) |
| `timeRoundingInReports` | STANDARD | `rounding` | not `false` or `null` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [rounding](https://clockify.me/help/track-time-and-expenses/time-rounding) |
| `timeTrackingMode` | PRO | `force-timer` | not `"DEFAULT"` or `null` | [subscriptions](https://clockify.me/help/administration/subscription-plans), [force timer](https://clockify.me/help/track-time-and-expenses/force-timer) |
| `timeViewMode` | FREE | — | any | [workspace settings](https://clockify.me/help/administration/workspace-settings) |
| `trackTimeDownToSecond` | FREE | — | any | [workspace settings](https://clockify.me/help/administration/workspace-settings) |
| `weekStart` | FREE | — | any | [workspace settings](https://clockify.me/help/administration/workspace-settings) |
| `whitelistedForAggregateView` | not documented | — | — | [workspace settings](https://clockify.me/help/administration/workspace-settings) |
| `workCapacity` | FREE | — | any | [workspace settings](https://clockify.me/help/administration/workspace-settings) |
| `workingDays` | FREE | — | any | [workspace settings](https://clockify.me/help/administration/workspace-settings) |

## Answers when a feature is unavailable

What Clockify answers when a feature is unavailable. onPlan: recorded on the FREE plan, one request for each case; a refusal has its own status, code and sentence for each group of operations. An operation without a recording takes the answer that every recorded request of the feature got, labelled inferred; it has no answer when the feature has no recording or when its recorded requests got different answers (billable-rates). Most of these refusals are 403 "Access Denied" or 403 "You don't have permission to perform this action.". Both name no plan and a role gets them too, so the SDK classifies them as auth_or_permission; planGuard reads the workspace's plan and features and tells a plan from a role. featureOff: recorded on Enterprise with the feature's switch off; every role gets 403 code 501 Access Denied, but request validation (400) runs before that gate (spec/evidence/plan-unavailable-20261220.json#/rows/9). settingOn: recorded with a restricting setting on.

| Feature | Switch | Recorded answer with the switch off or the setting on | Evidence |
| --- | --- | --- | --- |
| `approvals` | `timeApprovalEnabled` | 403 `{"code":501,"message":"Access Denied"}` (`approvals.list`) | spec/evidence/plan-unavailable-20261220.json#/rows/0 |
| `expenses` | `expensesEnabled` | 403 `{"code":501,"message":"Access Denied"}` (`expenses.list`) | spec/evidence/plan-unavailable-20261220.json#/rows/3 |
| `invoicing` | `invoicingEnabled` | 403 `{"code":501,"message":"Access Denied"}` (`invoices.list`) | spec/evidence/plan-unavailable-20261220.json#/rows/4 |
| `scheduling` | `schedulingEnabled` | 403 `{"code":501,"message":"Access Denied"}` (`scheduling.list`) | spec/evidence/plan-unavailable-20261220.json#/rows/6 |
| `task-rates` | `taskRateEnabled` | 403 `{"code":501}` (`tasks.updateBillableRate`) | spec/evidence/cassettes/elevation/capabilities-sweep-task-rates-off-20261214010011932.json#rows/756 |
| `labor-cost` | `isCostRateActive` | 403 `{"code":501}` (`projects.updateUserCostRate`) | spec/evidence/cassettes/elevation/capabilities-sweep-cost-rates-off-20261214011217437.json#rows/762 |
| `force-timer` | `timeTrackingMode` | 403 `{"code":4030,"message":"Manual time tracking disabled on '<workspace>' workspace. Creating time entry with 'end' value is not allowed"}` (`timeEntries.create`) | spec/evidence/plan-unavailable-20261220.json#/rows/1 |
| `lock-time` | `lockTimeEntries` | 403 `{"code":1003,"message":"Can't edit locked time entry."}` (`timeEntries.update`) | spec/evidence/plan-unavailable-20261220.json#/rows/2 |
| `time-off` | `timeOff.active` | 403 `{"code":501,"message":"Access Denied"}` (`timeOffPolicies.list`) | spec/evidence/plan-unavailable-20261220.json#/rows/5 |
| `required-fields` | `forceTags` | 400 `{"code":501,"message":"Time entry couldn't be created. Tags are either required or one of the given tags is archived. Please change your input or update your workspace settings."}` (`timeEntries.updateForUser`) | spec/evidence/plan-unavailable-20261220.json#/rows/7 |
| `role-permissions` | `entityCreationPermissions` | 403 `{"code":501,"message":"Access Denied"}` (`projects.create`) | spec/evidence/plan-unavailable-20261220.json#/rows/8 |

### Recorded on the FREE plan

| SDK action | Request | Feature | Answer | Evidence |
| --- | --- | --- | --- | --- |
| `projects.create` | `billable = true` | `billable-rates` | 400 `{"code":400,"message":"This feature (BILLABLE_HOURS) is not available on your current plan. Please upgrade to continue."}` | spec/evidence/plan-free-20261222.json#/rows/0 |
| `reports.summary` | `exportType = CSV` | `report-exports` | 400 `{"code":501,"message":"Export type: CSV is not supported on current plan. Please upgrade your subscription plan."}` | spec/evidence/plan-free-20261222.json#/rows/2 |
| `sharedReports.list` | — | `shared-reports` | 400 `{"code":402,"message":"You don't have access to shared reports. To access shared reports upgrade to Basic plan"}` | spec/evidence/plan-free-20261222.json#/rows/3 |
| `sharedReports.create` | — | `shared-reports` | 400 `{"code":402,"message":"You don't have access to shared reports. To access shared reports upgrade to Basic plan"}` | spec/evidence/plan-free-20261222.json#/rows/4 |
| `reports.attendance` | — | `attendance` | 400 `{"code":501,"message":"You don't have a permission for attendance reports."}` | spec/evidence/plan-free-20261222.json#/rows/5 |
| `projects.update` | — | `private-projects` | 403 `{"code":403,"message":"You don't have permission to perform this action."}` | spec/evidence/plan-free-20261222.json#/rows/7 |
| `projects.update` | `changesBillable = true` | `billable-rates` | 403 `{"code":403,"message":"You don't have permission to update project with id {id}."}` | spec/evidence/plan-free-20261222.json#/rows/8 |
| `projects.update` | `requestedVisibility = private` | `private-projects` | 403 `{"code":403,"message":"You don't have permission to perform this action."}` | spec/evidence/plan-free-20261222.json#/rows/9 |
| `timeEntries.update` | `changesBillable = true` | `billable-rates` | 400 `{"code":501,"message":"You don't have permission to update time entry billability."}` | spec/evidence/plan-free-20261222.json#/rows/10 |
| `projects.updateUserHourlyRate` | — | `billable-rates` | 403 `{"code":501,"message":"Action not allowed. Enable rates in your workspace settings."}` | spec/evidence/plan-free-20261222.json#/rows/14 |
| `projects.updateUserCostRate` | — | `labor-cost` | 403 `{"code":501,"message":"Access Denied"}` | spec/evidence/plan-free-20261222.json#/rows/15 |
| `tasks.updateBillableRate` | — | `task-rates` | 403 `{"code":501,"message":"Access Denied"}` | spec/evidence/plan-free-20261222.json#/rows/16 |
| `tasks.updateCostRate` | — | `task-rates` | 403 `{"code":501,"message":"Access Denied"}` | spec/evidence/plan-free-20261222.json#/rows/17 |
| `projects.updateEstimate` | — | `time-estimates` | 403 `{"code":403,"message":"You don't have permission to perform this action."}` | spec/evidence/plan-free-20261222.json#/rows/18 |
| `projects.updateTemplate` | — | `project-templates` | 403 `{"code":501,"message":"Access Denied"}` | spec/evidence/plan-free-20261222.json#/rows/21 |
| `invoices.create` | — | `invoicing` | 403 `{"code":501,"message":"Access Denied"}` | spec/evidence/plan-free-20261222.json#/rows/25 |
| `invoices.get` | — | `invoicing` | 403 `{"code":501,"message":"Access Denied"}` | spec/evidence/plan-free-20261222.json#/rows/26 |
| `invoiceSettings.get` | — | `invoicing` | 403 `{"code":501,"message":"Access Denied"}` | spec/evidence/plan-free-20261222.json#/rows/27 |
| `timeEntries.markInvoiced` | — | `invoicing` | 403 `{"code":501,"message":"Access Denied"}` | spec/evidence/plan-free-20261222.json#/rows/28 |
| `timeOffPolicies.create` | — | `time-off` | 403 `{"code":501,"message":"Access Denied"}` | spec/evidence/plan-free-20261222.json#/rows/29 |
| `timeOff.list` | — | `time-off` | 403 `{"code":501,"message":"Access Denied"}` | spec/evidence/plan-free-20261222.json#/rows/30 |
| `balances.getForUser` | — | `time-off` | 403 `{"code":501,"message":"Access Denied"}` | spec/evidence/plan-free-20261222.json#/rows/31 |
| `holidays.create` | — | `time-off` | 403 `{"code":501,"message":"Access Denied"}` | spec/evidence/plan-free-20261222.json#/rows/32 |
| `expenses.create` | — | `expenses` | 403 `{"code":501,"message":"Access Denied"}` | spec/evidence/plan-free-20261222.json#/rows/34 |
| `expenseCategories.create` | — | `expenses` | 403 `{"code":501,"message":"Access Denied"}` | spec/evidence/plan-free-20261222.json#/rows/35 |
| `customFields.createForWorkspace` | — | `custom-fields` | 403 `{"code":501,"message":"Access Denied"}` | spec/evidence/plan-free-20261222.json#/rows/36 |
| `customFields.listForProject` | — | `custom-fields` | 403 `{"code":501,"message":"Access Denied"}` | spec/evidence/plan-free-20261222.json#/rows/37 |
| `scheduling.createRecurring` | — | `scheduling` | 403 `{"code":501,"message":"Access Denied"}` | spec/evidence/plan-free-20261222.json#/rows/38 |
| `reports.detailed` | `over31Days = true` | `extended-report-range` | 400 `{"code":501,"message":"Your workspace's subscription plan doesn't support the selected date range."}` | spec/evidence/plan-free-20261222.json#/rows/39 |
| `reports.summary` | `over31Days = true` | `extended-report-range` | 400 `{"code":501,"message":"Your workspace's subscription plan doesn't support the selected date range."}` | spec/evidence/plan-free-20261222.json#/rows/40 |

## Owner-stated facts

- FREE, `projects.update`: On Free a project PUT must send isPublic true: Free has public projects only. Recorded: a PUT without it answers 403.
