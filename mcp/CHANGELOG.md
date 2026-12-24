# Changelog

All notable changes to `@apet97/clockify115-mcp` are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/), and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Breaking changes

- Before a delete or a privileged write (a role, an invitation, a member's status), the server asks the person through a host that supports MCP form elicitation. The write is sent only after a yes. Before, the assistant could confirm its own preview without anybody seeing it. The question shows the name of each record beside its ID, and for several entries their number, days and people. A host without elicitation keeps the `confirm_token` alone. Migration: set `CLOCKIFY_MCP_UNATTENDED=true` for a run without a person. A `ConfirmationStore` of your own needs `read`, which gives the preview behind a token and keeps the token.
- `clockify_entries_list` leaves out the empty fields of a row, and the `userId` and `workspaceId` that `meta` has. A page of 100 entries is about a quarter shorter, and the server now advises pages of about 100, not "large pages". Migration: read an absent field as empty, and take the two IDs from `meta`. `clockify_entries_get` keeps the full record.
- `clockify_review_day` and `clockify_review_week` take a plain `end` as the last day of the range, and that day counts. A review of 1 to 5 December left out the 5th, and a review of one day (`start` and `end` the same) said 0 hours and advised to log the work again. A range that does not end after its start is refused. Migration: pass the last day you want, not the day after it. A time as `end` still ends the range at that instant.
- `clockify_expenses_create` and `clockify_expenses_update` no longer take `file`. They sent the text of the input, a path or base64, and never the receipt. Migration: `clockify_api_expenses_create` and `clockify_api_expenses_update` with the file as base64 in `body.file`.
- The report tools no longer take `dateRangeType`. A relative type such as `LAST_WEEK` replaced the dates of the call without a word ([`report-surface-edges.json`](../spec/evidence/recordings/report-surface-edges.json), row 66). Migration: send the dates alone.
- `clockify_reports_attendance` refuses `projects`, `clients`, `tasks`, `tags`, `description`, `withoutDescription`, `customFields`, `userCustomFields`, `billable`, `approvalState` and `invoicingState` in `extra`. Clockify ignores them in this report and answers for everybody and every project ([`live-attendance-more.json`](../spec/evidence/recordings/live-attendance-more.json), rows 40 to 45, and [`live-open-attendance-filters.json`](../spec/evidence/recordings/live-open-attendance-filters.json), rows 21 to 33). Migration: use `clockify_reports_summary` for the time of one project or for billable time.
- `clockify_fix_entry` (`start_after`, `start_before`), `clockify_demo_cleanup` (`start`, `end`) and a `start` or `end` with a time in `clockify_review_day` and `clockify_review_week` refuse a value without `Z` or an offset before they read the entries. A time without a zone meant the zone of the server's machine. The review tools still take plain dates, as days of your Clockify time zone. Migration: `2026-06-01T09:00:00Z` or `2026-06-01T09:00:00+02:00`.
- `clockify_shared_reports_update` refuses a `type` or a `filter` that is not the stored one, before anything is sent, and names the part, such as `filter.dateRangeStart`. Clockify keeps both for the life of a shared report and answers 200 to other values ([`live-link-parts.json`](../spec/evidence/recordings/live-link-parts.json), rows 17 to 77), so the tool reported a change that had not happened. Times are compared as instants. A filter also counts as different when Clockify does not show you the stored one, as for somebody else's private report. Migration: leave out `type` and `filter`, which are optional now. For another filter, create a new shared report with `clockify_shared_reports_create`.
- `clockify_time_off_policies_create` needs `timeUnit`. Without it Clockify refused every create with 400, and it has no default. Migration: pass `DAYS` or `HOURS`.
- Write tools send a write again when Clockify refuses it for its own rate limit (a 429 whose `message` is "Too many requests!" or "Too many requests"), which Clockify answers before applying it, through the SDK's `resendRefusedWrite`; the request's cancellation ends the pause. A write refused every time needs no read-back. A write answered with any other 429 still asks for one.
- A write answered with any Clockify error reply (4xx or 429) may have been applied (AM-4). Its recovery is `retryable: false`, starts with the read-back advice and keeps the reply's own advice after it; a write tool is no longer named as the recovery `tool`. Before, a 4xx counted as a refusal and kept its specific hint and tool. Report tools repeat a failed report POST within the read budget, as a read. Migration: read back before repeating the write.
- An exact operation tool refuses an empty, blank or partly blank required ID list (`time-entry-ids`, entity-change `type`) before the preview, so no confirm token is issued and nothing is sent.
- `meta.item` of `clockify_invoices_items_add` has the stored quantity, 150 for 1.5, and `meta.quantityUnit` names its unit. In 0.2.0 it was 1.5, while the line in `data.items` had 150. Migration: divide `meta.item.quantity` by 100.
- `clockify_log_work`, `clockify_start_work`, `clockify_switch_work`, `clockify_entries_log` and `clockify_timer_start` make time on a billable project billable (with a task, when the task is billable too) when `billable` is left out. Clockify saves such an entry as not billable, so the time was on no invoice. `billable: false` still keeps it off, except for a member where only administrators may change the flag: Clockify then gives the entry the flag of its project ([`live-settings-billable.json`](../spec/evidence/recordings/live-settings-billable.json), row 30), and the tool warns with `value_not_kept`. When the project cannot be read, the warning is `billable_unknown`, also in `clockify_fix_entry` and `clockify_stop_work`. Migration: pass `billable: false` for time that stays off.
- `clockify_record_expense` and `clockify_expenses_create` make an expense on a billable project billable (with a task, when the task is billable too) when `billable` is left out. Clockify saves such an expense as not billable, so the import into an invoice left it out. The preview shows the flag, and warns (`billable_unknown`) when the project cannot be read. Migration: pass `billable: false` for a cost that stays off an invoice.
- `clockify_review_day` and `clockify_review_week` no longer return `data.suggestedActions`. `next` held the same actions. Migration: read `next`.
- `clockify_projects_memberships_update` no longer takes `hourlyRate` and `costRate`. They were in cents, so 75 was 0.75, and in `clockify_projects_set_member_rate` 75 is 75.00. The stored rates stay. Migration: add the person, then call `clockify_projects_set_member_rate`.
- The rates of other people are no longer in an answer that is not about them. Clockify answers these calls with the whole workspace or project, with the hourly and cost rate of every member, and the tools passed that on. `data` of `clockify_users_set_member_rate` and `clockify_projects_set_member_rate` is the membership of the person, of `clockify_users_set_status` the person and the new status, and of `clockify_users_invite` the invited email. `clockify_workspace_settings` leaves out `memberships`. The tools that list, read or change a project, `clockify_entity_changes_list` and `clockify_create_work_package` leave out the rates in `memberships`. `meta.leftOut` names the tool that has them. Migration: read rates with `clockify_projects_memberships_list` or `clockify_api_workspaces_get`.
- `clockify_start_work` refuses a `start` in the past while a timer runs, and names that timer. Clockify ends the running timer at the time of the request, so the hours from the new start to now were in both entries, and the answer did not say so. The descriptions of `clockify_start_work` and `clockify_timer_start` say that a start ends the running timer. Migration: call `clockify_switch_work` with the same input. It ends the running timer at the new start.

### Added

- `clockify_time_off_requests_list`, `clockify_holidays_list_in_period` and `clockify_entity_changes_list` take a plain date in `start` and `end`: a day of your Clockify time zone, and the last day counts. Clockify answered 400 to it. A time-off list with `start` alone is refused with the advice to give `end`.
- Each issue of `clockify_review_day` and `clockify_review_week` has the start of its entry (`start`, and `local_start` when Clockify sends it) and its description. It had only the ID.
- `clockify_tools_search` also returns `more`, the names of the next five tools, when a search has no `limit`. A task such as "Retire a time off policy" found the right tool in fourth place, which the three matches did not show.
- The [guide for hosts](../docs/mcp-host-compatibility.md#limit-what-the-assistant-may-do) says which tools to block so that an assistant cannot delete anything. A host rule for one tool, such as `clockify_projects_delete`, does not cover the same action through `clockify_tools_write`, and no page said so.
- `clockify_time_off_policies_list` takes `status` (`ACTIVE`, `ARCHIVED`, `ALL`). It left archived policies out without a word, so nobody found the ID to reactivate one.
- `clockify_groups_list_members`, `clockify_groups_add_member` and `clockify_groups_remove_member` take the name of the group, and the person by name or email. `clockify_groups_list_members` answered that a group given by name has no members.
- `clockify_users_list` takes `name`: a part of a name, or an email.
- `clockify_projects_list`, `clockify_projects_create`, `clockify_projects_update`, `clockify_invoices_create` and `clockify_invoices_update` take the name of the client, `clockify_tasks_list` and `clockify_tasks_create` that of the project, `clockify_tasks_create` and `clockify_tasks_update` those of the people, the two expense writes those of the project, the task and the person, and `clockify_member_profile_get` and `clockify_approvals_submit_for_user_with_type` that of the person. `clockify_projects_list` answered that a client given by name has no projects.
- `clockify_shared_reports_view` gives a report as CSV text of at most 1 MiB with `export_type: "CSV"`. For a larger one it names the command that writes the file.
- `clockify_projects_update` sets the hourly rate of a project with `hourlyRate` in major units. Its answer says which existing entries get the new rate (`entries_repriced`): those from today (UTC) on, also invoiced ones.
- `clockify_shared_reports_create` takes `projects` and `users` in `filter`. It refused both, so every shared report, also a public one for one client, showed the time of the whole workspace.
- `clockify_shared_reports_update` takes `fixed_date`, `visible_to_users` and `visible_to_user_groups`, and `name` is optional. What a call leaves out stays as it is stored.
- Every write of every tool passes the SDK's write guard before it is sent, because the server creates its clients with `writeGuard` as their write policy: all 110 exact write tools (`clockify_api_*`) and every curated write tool, including each write of a workflow tool. A write the plan lacks (`feature_unavailable`, with `Required plan: …` in the recovery hint), the settings refuse (`invalid_request`), or the measured role table denies (`role_access_restricted`) is refused, nothing is sent, and the result asks for no read-back. The guard runs when a tool sends the write: for a tool with a preview, that is the confirmed call, not the dry run. The workspace and the caller are read once and kept for 60 seconds, and a refusal is made only on facts read for that call. The guard's warnings for unmeasured role cells are no longer in a preview.
- `clockify_timer_start` returns the warning `required_field_missing` for a timer without a field that the workspace requires, as `clockify_start_work` and `clockify_switch_work` do. Clockify starts such a timer and refuses to stop it until the field is set. The warning names the missing fields, now also required custom fields, and the tool that sets them. A timer from before a lock date that binds the caller's role starts too, with the warning `timer_before_lock_date`. When the server sends a start again after Clockify refused it for its rate limit, the reply has only the warnings of the last send.
- `clockify_doctor` lists combined grants in `AccessStatement.combinedRoles`. Derived denials include `rule` and up to three recorded refusals in `derivedFrom`. Mixed decisions keep the proof for each role in `combinedEvidence`. Each truncated list includes its total in `derivedFromCount`.

### Changed

- A read-only OAuth deployment publishes only the scope `clockify:read`. It listed the write and admin scopes too, so a client asked its user for rights that the service never uses.
- `clockify_entries_list`, `clockify_reports_detailed` and `clockify_tools_read` declare `anthropic/maxResultSizeChars` 100,000. Claude Code wrote a default page of a detailed report with custom fields to a file and gave the model only its path.
- `clockify_tools_search` answers a question about the team with the tool that can answer it: "what did the team work on this week" gives `clockify_reports_detailed`, and "who is tracking time right now" gives the list of running timers first. It gave tools that read only your own time, or time off. `clockify_review_day` and `clockify_review_week` say that they review your own time, and the summary, detailed and weekly reports say that they cover everyone you may see.
- The listing of an exact tool explains a filter shape once, where a report tool had the same words up to seven times: about 1,300 tokens less for `full,group:api`. `clockify_tools_search` gives no input schema to a match behind the first one whose schema does not fit: a search for a summary report costs about a third less. `get all in progress time entries` finds the running timers.
- The container image builds on Node 24.24.0, and the OAuth service of `deploy/mcp-remote/oauth` runs PostgreSQL 17.12. Both have security fixes that Node 22.23.1 and PostgreSQL 17.11 lack. PostgreSQL 17.12 reads the data of 17.11 as it is. To get them, build and start the services again.
- An empty `confirm_token` is answered with the way to get one: run the tool with `dry_run: true`. It was a schema error.
- Some parameter texts are shorter: `timeViewMode`, the type of an invoice item, and those of the tools that update a project or archive a category or a policy. The filter of `clockify_shared_reports_update` takes any stored filter.
- An error for a name that exists has the code `name_reserved_after_delete`. In 0.2.0 it was `invalid_request`.
- The previews of `clockify_entries_delete` and `clockify_approvals_update_state` say in `about` which entry goes (person, time, duration, project and description) and whose period is decided. They had only IDs, which a person who confirms cannot judge.
- The tests of the server run on Vitest 5.1.2. The server itself is unchanged.
- The server is built with TypeScript 7.1.2 (before: 7.0.2). The compiler writes the same JavaScript.
- The hosted server verifies OIDC tokens with `jose` 6.3.1 (before: 6.2.19). It copies the inputs that it gives to a key resolver, so a resolver cannot change what is verified. Accepted algorithms and refusals stay the same.
- The refusal of an unknown input names the input that begins with it: `duration` for `clockify_log_work` answers `Unrecognized key: "duration". Did you mean duration_seconds or durationSeconds?`.
- `error.message` of a refused call is Clockify's sentence alone, such as `Can't edit locked time entry.`, without the error class and the status line. The status stays in `error.status`.
- Some parameter texts are shorter. They no longer repeat that a field is required, which the input schema says, or that the other kind of time off policy takes another field. The report tools no longer mention that a bound can have a fraction of a second; they still accept one.
- The exact tools (`clockify_api_*`) leave out a parameter text that only repeats the parameter's name, such as "Page number." for `page` or "User identifier across the system." for `userId`. With `CLOCKIFY_MCP_TOOLS=full,group:api` the tool listing is about 9 KB and 1,500 tokens shorter. Every other text is the same.
- `clockify_entity_changes_list` takes `page` and `limit` as numbers, as the other list tools do. A number sent as text still works; other text is refused before the call.
- The advice for `rate_limited` and `rate_limited_retry_after` is the same in every tool: repeat a read, send a write again that Clockify's own rate limit refused, and read any other write back first. `clockify_invoices_update_status`, `clockify_status` and `clockify_doctor` had a text of their own.
- Tool page sizes and page ceilings, body and timeout limits, the rate-limit wait budget, the forwarded `Retry-After` bounds, the audit window and the membership-status and invoice-status error matchers come from the SDK's generated behaviour policy (`@apet97/clockify115-sdk/behavior`). The values are the same.
- Require SDK 0.15. List tools report an incomplete walk when an empty page claims that another page follows. Repeated page errors identify both page numbers.

### Fixed

- When two questions are open for one `confirm_token` and the person says yes to one, the answer to a no on the other no longer says that nothing was sent to Clockify.
- `clockify_apply_plan` gives the `reason` of a change that stays open or failed, such as the field that a read cannot show. The result told a client to read the record back, also where a read decides nothing.
- Both Compose files pass `CLOCKIFY_MCP_UNATTENDED` to the server.
- The preview of `clockify_api_projects_update_estimate` names an estimate that it keeps also when Clockify lists its fields in another order.
- A tool that Clockify refuses for its rate limit shows Clockify's whole answer, which names the limit, the period and the plan: `Too many requests! You have reached limit of 30 requests per hour allowed on Free plan.` It said only `Too many requests!`. A write that an hourly limit refused is not sent again.
- A tool that gets a web page or a cut-off answer in place of JSON says so, and names the likely cause: a proxy or a login page. It used the text as the list or the record.
- `include_entries` of `clockify_review_day` and `clockify_review_week` shows the entries that have an issue before the others. It returned the first entries of the period, often without any of those.
- `clockify_log_work` and the other workflow tools say to wait when Clockify's rate limit refuses a call. They said to check names and IDs.
- The tools refuse a value that Clockify is known to refuse, such as a tag name of 101 characters or a time entry of more than 999 hours, before they send it, and say that it was not sent. They said that the write may have been applied.
- `clockify_create_work_package` keeps the new client when it does not know whether the project was saved, for example after a lost connection, a 502 or a 400. It deleted the client, so a stored project lost it and the repeated call made a second project. The repeated call now finds both records.
- The package and the desktop bundle ship `dist/apps/THIRD_PARTY_NOTICES.txt` with the licences of the code compiled into the Reports App page. The bundle's SBOM names `@modelcontextprotocol/ext-apps`, so a search for a vulnerable version finds it.
- The desktop bundle (`.mcpb`) holds the dependency versions of the repository's lockfile, with which the server is tested. The build took the newest versions of that minute, so the same commit could give another bundle, and one such bundle did not start.
- `clockify_scheduling_assignments_create` with `published: true` refuses the ID of a person who is not active before it creates anything, as `clockify_scheduling_publish` does.
- `clockify_webhooks_delivery_diagnose` warns with `webhook_stopped` and the reason when Clockify has stopped the webhook.
- The Reports App has the ID of each summary and weekly group, tag and expense. It was always null, because Clockify sends `_id`.
- The expense report in the reports app gives each expense its ID and says whether it is locked. Both were always `null`, because Clockify sends `_id` and `isLocked`.
- `clockify_tools_search` finds the right tool for questions about earnings (`how much did we earn this month`), planned work (`what is Dan planned for next week`), absence (`is Dan on holiday this week`) and roles (`make Carla a project manager`). The word `we` matched every tool with `webhook` or `week` in its text.
- `clockify_request_time_off`, `clockify_time_off_requests_submit` and `clockify_time_off_requests_create_for_user` refuse a period in the wrong unit before the preview when the policy is given by name: `end` or a start with a time for a policy in days, and a start without a time for one in hours. Clockify refused them only after the confirmation.
- `clockify_fix_entry` answers with a question and the entries (ID, start and text, at most five) when more than one matches. It asked for `entry_id` and gave no ID. The answer has `ok: true` and `clarification`, where it was an error, and nothing is written.
- `clockify_stop_work`, `clockify_switch_work` and `clockify_timer_stop` say what to do when Clockify refuses to stop a timer because its project was archived after the start: the timer still runs, and `clockify_fix_entry` sets another project. They gave only Clockify's sentence, and `clockify_switch_work` then tried to start the next timer.
- `clockify_invoices_update` changes a note or a date of an invoice with two taxes, or with an item without tax, and leaves its taxes as they are. It refused most of these, and it started to charge a tax that was set but not charged. A new `tax2Percent` is charged as a new `taxPercent` is. The warning `invoice_items_taxed` comes only when the update adds a tax to the items.
- The table of `clockify_reports_weekly` shows the hours of every day. It showed 0 for a day whose time has no amount, beside a total with the hours. The description of the tool says where Clockify's answer has that time.
- `clockify_api_projects_update_estimate` refuses to keep a budget on whose amount Clockify hides from the caller. Clockify set it to 0.
- `clockify_scheduling_assignments_update` moves an assignment to dates that do not touch its present ones. It refused that and asked for steps.
- `clockify_record_expense` takes a day in words, such as `yesterday`. Its preview showed the word and Clockify refused it after the confirmation. A weekday or a day of a month without `next`, such as `monday`, is the latest one up to today, and the preview says which day it took; it was the coming one. `clockify_review_day` and `clockify_review_week` read such a day the same way.
- `clockify_schedule_work`, `clockify_invoice_client_work` and `clockify_request_time_off` (with `days`) take a day in words too, and refuse what is no real day before anybody confirms it. The preview showed `tomorrow` or `2027-02-30`, and Clockify refused it after the confirmation. `clockify_scheduling_assignments_create`, `clockify_scheduling_publish` and `clockify_invoices_payments_create` still take no words, and refuse both in the preview too. A plan, a due date and time off look ahead: `monday` to `friday`, or `next monday` to `next friday`, is the next Monday and the Friday after it.
- The which-tool guide says that `role_access_restricted` can also mean that the role cannot make a write. It named only a failed name lookup and told the assistant to pass an ID.
- The Reports App shows a detailed, attendance or expense report also in a host that speaks protocol 2025-06-18 or 2025-11-25 over HTTP, when the call gives `page` and `pageSize: 50`. The answer had no data for it, because the hosted server does not see the capabilities that such a client sends at `initialize`.
- Both Compose files leave `CLOCKIFY_MCP_CLOCKIFY_TIMEOUT_SECONDS` unset, so a write ends after 30 seconds, as the guide says. They set 180, which holds for writes too.
- `clockify_apply_plan` says that an update or a delete that Clockify refused twice was not applied, and gives the refusal, for example of an entry in an approved period. It said that the mutation may have succeeded. The preview shows the old value of the named custom fields only.
- `clockify_apply_plan` answers within about 45 seconds when Clockify refuses a create, for example of a project whose name exists, and gives Clockify's sentence. It waited more than 60 seconds, so the client gave the call up and the assistant did not learn which steps were done. The step stays `reconcile`, and an uncertain create is still sent again only after a complete search.
- A tool refuses a time on a day that is not in the calendar, such as `2026-02-30T09:00:00Z`. Before, the time went to 2 March.
- `clockify_expenses_update` with a task name and no project asks for `projectId`. It asked for `project_id or project`, which the tool refuses.
- A tool that takes a name says that the record is archived and gives its ID, when only an archived one has the name. It said that no such project exists and sent the person to an admin for access that they had.
- `clockify_tasks_create` finds all people of `assigneeIds` with one read of the list. It read the list for each of them at the same time, so a team of 10 to 30 people met the rate limit of Clockify and the task was not created.
- A tool asks which record is meant when two records have the name that it was given, and gives their IDs, also in the project, task, expense, invoice, member profile, approval and time-off tools. They failed with "provide an id" and no ID. `field` of the question is the argument that holds the name, such as `projectId`.
- `clockify_approvals_list` lists the requests for expenses alone too, and the preview of `clockify_approvals_update_state` says whose such a request is. Clockify leaves them out unless the request names every type ([`live-approval-details.json`](../spec/evidence/recordings/live-approval-details.json), rows 23 and 85), so nobody saw them.
- The rate tools refuse a `since` such as `2026-02-30` as `invalid_request` and name the day. They showed an internal error text and said to report it.
- `clockify_time_off_requests_create_for_user` and the four tools for time-off balance assignments find a person by email, as their descriptions say. Before, they answered that the person is not a workspace member.
- `clockify_approvals_submit` reads the approval settings again for each preview. Before, a session that had read them earlier refused to submit after an admin turned approval on, and sent the old period after an admin changed it.
- When a required custom field stops `clockify_log_work` or `clockify_entries_log`, the hint names `clockify_api_time_entries_create_for_user`, which takes `customFields`. Before, it asked for `customFields` in a tool that has no such argument, and no answer led further.
- `clockify_plan_change` suggests `clockify_create_work_package` only for a goal that makes a project, task, tag or client. "Create a shared report for client Acme" or "add Alice to project X" now lead to `clockify_tools_search`, "add 2 hours to project Website" to `clockify_log_work`, and "start a new project" no longer to a timer.
- `clockify_create_work_package` warns (`project_not_changed`) when the project exists and keeps another billable state, visibility, color or client than the call gives. Before, it answered `ok: true` for a private, billable project while the existing one stayed public and not billable. With a `project_id` it creates no client any more: the new client was not connected to the project, although `ids` named both. Migration: create a client with `clockify_clients_create`, and give it to the project with `clockify_projects_update`.
- `clockify_plan_change` and `clockify_apply_plan` refuse a key that was used in the session for another change, or for a change that was undone since, and name the key. Before, the preview promised the write. After the confirmation the first case was refused without the key, and the second was reported as `complete` with the record as `reused`, although nothing was sent and the record had the old value or was gone.
- The README example for `clockify_request_time_off` works on a policy in days. Clockify refused it after the confirmation, because it gave plain dates as `start` and `end`.
- `clockify_request_time_off` with `half_day_period` and `clockify_time_off_requests_submit` with `halfDayPeriod` ask for half a day, also without the half-day flag. Before, an assistant that gave only `SECOND_HALF` requested a full day without a word. A half together with a flag of `false` is refused. Migration: leave the half out for a full day.
- `clockify_demo_cleanup` with a `run_id`, or with neither `run_id` nor `prefix`, deletes only the records of that run, and `clockify_demo_seed` offers it that way. Before, the cleanup of run `1` also deleted run `10`. A `prefix` still takes in every run whose names start with it.
- `clockify_webhooks_delivery_diagnose` says when newer deliveries follow (`newer_deliveries_follow`, `meta.hasMore` and the next call). Clockify sends the oldest first, so the first page of a busy webhook showed 50 old successes and hid the failures of today.
- `clockify_invoice_client_work` counts the default due date from `issued_date`. Before, it counted from today: a back-dated invoice got a due date long after its term, and one issued more than 14 days ahead was refused after the confirmation. A default invoice number that an invoice already has gets `-2`, `-3` and so on. Before, two drafts for one client on one day had the same number.
- `clockify_projects_update`, `clockify_api_projects_update`, `clockify_projects_delete` and the demo tools read the plan of the workspace again for each project update. Before, a server that had read the workspace on Free made a private project public with the first rename after an upgrade, and refused to make it private again. When Clockify makes a private project public, because Free has no private projects, `clockify_projects_update` says so (`project_made_public`).
- `clockify_expenses_list` says that it lists your own expenses, and takes `userId` for another person. It promised the expenses of the workspace and returned none of the others. `clockify_reports_expense` has everybody's.
- `clockify_invoices_import_time` with `DETAILED` puts the description of each entry on its line. Without `timeEntryFieldsForDetailedGroup` the lines had an empty text ([`money-imports.json`](../spec/evidence/recordings/money-imports.json), row 32).
- `clockify_holidays_update` refuses a move that would end the holiday before it starts and asks for both dates. With only a new `startDate` the tool kept the old end, and Clockify stored the reversed period with 200.
- `clockify_holidays_list` returns all holidays of a workspace with 200 or more. It read the list by pages, and Clockify sends it whole each time ([`live-holidays.json`](../spec/evidence/recordings/live-holidays.json), rows 45 and 46), so the tool always failed there.
- A list that holds one page says so: `meta.hasMore`, `page` and `pageSize` are in the answers of `clockify_scheduling_assignments_list`, `clockify_scheduling_assignments_list_per_project`, `clockify_scheduling_capacity`, `clockify_projects_templates_list`, `clockify_time_off_balances_list`, `clockify_time_off_balance_for_user`, `clockify_time_off_policies_list`, `clockify_time_off_requests_list`, `clockify_shared_reports_list`, `clockify_users_list` and `clockify_groups_list`. `clockify_time_off_balances_list` and `clockify_shared_reports_list` take `page` and `pageSize`. Before, they returned the first 50 rows and had no way to the others.
- `clockify_reports_detailed`, `_attendance` and `_expense` return `page`, `count` and `hasMore` in `meta`. Before, 50 rows of 278 looked like the whole report.
- `clockify_reports_weekly` ends the week before the eighth midnight when `dateRangeEnd` is that midnight. Clockify counts an entry that starts there ([`live-attendance-more.json`](../spec/evidence/recordings/live-attendance-more.json), rows 59 to 61), so a night shift counted in two weeks.
- `clockify_projects_memberships_list` returns the user groups of a project in `userGroups` with ID and name, apart from the people in `memberships`. The preview of `clockify_projects_memberships_update` names a group that loses the project, no longer warns about a group that stays, and a group ID given as `userId` is answered with where it belongs. Clockify lists a group among the people ([`live-project-writes.json`](../spec/evidence/recordings/live-project-writes.json), rows 79 and 80), so an assistant that followed the list took the project from the whole group.
- `clockify_invoices_update_status` says that a status change deletes every recorded payment of the invoice. The preview lists the payments in `deletedPayments` with their sum, the receipt names them in `changed.deleted` with the warning `payments_deleted`, and nothing is sent when the payments changed after the preview. The tool and `clockify_api_invoices_update_status` have `destructiveHint: true`. Before, an invoice set to `SENT` again lost its payments and no answer said so.
- The invoice tools name the unit of their numbers in `meta`: `amountUnit: "minor"`, `percentUnit` (a `tax` or `discount` of 1000 is 10 %) and, in every answer with invoice lines, `quantityUnit`. The previews of `clockify_invoices_items_add` and `_delete` name it too. Before, an assistant could report an invoice of 607.86 as 60,786 and a discount of 5 % as 500.
- A `start` or `end` on a day that is not in the calendar, such as `2026-04-31T23:59:59Z`, is refused by the entry, timer and cleanup tools, and the message names the day. `clockify_entries_list` and `clockify_demo_cleanup` read it as 1 May, so the list and the deletion took in entries of the next month.
- `clockify_invoices_get`, `_update`, `_import_time` and `_items_add` return the warning `tax_not_charged` when the invoice has a tax and Clockify's tax amount is 0. The amount then looks final and lacks the tax.
- Each answer with an hourly or cost rate (projects, members, tasks, entries, approval requests) has `amountUnit` and `rateUnit` in `meta`.
- The report app shows the total time and the overtime of the whole attendance report. Before, both were the sum of the 50 rows of the page, without a word, and changed with each page. Next is off on the last page also when that page is full.
- The report app shows when people started and stopped in an attendance report. The column was always empty, because Clockify sends these times as `zonedStart` and `zonedEnd`.
- The report app shows the day of an attendance row and of an expense as Clockify counts it, the UTC day, and without a clock time. In a report with a time zone west of UTC it showed the day before, such as `2018-10-04 20:00` for 5 October.
- A report without amounts has no amount total. A person whose role may not see amounts read `TOTAL = 0.00` in the report app, and `meta.totalAmountMajor: 0` in the result. The app now says that the amounts are hidden, and `totalAmountMajor` is left out.
- The report app shows no billable time for a report asked for with `extra.amounts` without `EARNED`, as for `amountShown`. It showed `Billable = 0:00`, which Clockify answers for `COST` and `PROFIT` whatever was tracked.
- The report app keeps the loaded report when a page turn, a refresh or a new grouping fails. It shows the message of the error above it, and every button works for the next try. Before, the report disappeared, the notice was the JSON of the error, and only the assistant could load the report again.
- The report app no longer says that data was omitted above each complete page that has a later page.
- The report app indents the subgroups of a summary. They stood at the same edge as the groups above them.
- The report app keeps the dark theme, the safe area and the full-screen button when the host reports only the fields of its context that changed.
- The report app keeps currencies apart. In a report over several currencies a project, person or day has its own currency, or one amount for each, and there is no chart of amounts. Before, USD 210.00 and EUR 160.00 of one person showed as "37,000 cents".
- The report app and `meta` of the report tools no longer call a report in one currency mixed when only the workspace has a second one. The warning is gone, and `currency` and `totalAmountMajor` are back.
- The report app shows the seconds of a time (`0:59:59`, not `0:59`), so the rows add up to the total.
- `clockify_invoices_import_time` says that each line rounds its hours to hundredths, so an invoice can differ from a report of the same time by some cents.
- The input `since` of `clockify_projects_set_member_rate` says which entries a new rate changes: with `since` all entries from then on, invoiced ones too, and without it only entries from today on. Before, a new rate for last month's work seemed to be set and the bill kept the old one.
- `clockify_review_day` and `clockify_review_week` say how much of `totals.seconds` is breaks and running timers: `breakSecondsIncluded` and `runningSecondsIncluded`.
- The HTTP server in OAuth mode checks the token before it reads the body, as in API-key mode. Before, 64 connections without a valid token that announced a body and never sent it kept everybody out with 503.
- The HTTP server closes a connection whose client reads nothing of its answer for 30 to 60 seconds, and an answer counts against the limit of its caller until it is written. Before, one client that left large answers unread held all places of the service without an end.
- Callers wait for a key check, each for at most five seconds, while the four checks of the HTTP server run. Before, most of twenty colleagues who opened their assistant at the same moment got 503.
- A stranger who sends invented keys to the HTTP server no longer keeps out the colleagues whose key is checked. All requests that wait for a key check, repeats of one key included, take at most half of `CLOCKIFY_MCP_MAX_CONCURRENT_REQUESTS`. Before, repeats did not count, and a small limit had no share for checked keys.
- The API-key Compose file gives the container 1 GiB (before: 512 MiB). With 64 answers of 1 MB at the same time the process ended for lack of memory.
- The HTTP server goes on when its log cannot be written, for example with a full disk. Before, it ended.
- The HTTP server keeps an idle connection for 125 seconds (before: 5), longer than common proxies do. A proxy that used a connection again at the moment of its close answered 502.
- The HTTP server stops at most about one second after its last running request, whatever its other connections do. A request whose body has not arrived five seconds after SIGTERM is dropped. A client that kept a connection with half a request, or that sent the rest of a refused one after SIGTERM, held the stop for 25 seconds; the process then ended with 1 and did not close its database connections.
- The HTTP server reports `pool_pressure` only when all database connections are in use, not at each start.
- The `fatal` line of the HTTP server (`operatorAction`) and the errors of `clockify115-mcp-admin` (`message`) say which setting, file or right to correct, and never show a value. Most of them said only `invalid_configuration` or `command_failed`. A name in `CLOCKIFY_MCP_BIND_HOST` that does not resolve is no longer reported as a fault of the PostgreSQL host.
- A time without a zone comes back from the work tools in the zone of the account, such as `2026-12-16T09:00+01:00`. The refusal only asked for "Z or an offset", and a caller who adds the Z books other hours than the person said.
- The three rate tools refuse a `since` in the future before the preview. Clockify refused it after the confirmation. The invoice lists, an invoice and its payments say in `meta.amountUnit` that amounts are in minor units. `clockify_schedule_work` takes plain dates, says that the assignment is a draft and names the call that publishes it.
- The preview of `clockify_projects_memberships_update` names the members that the list leaves out, because they lose the project, and its text says to send the present members too.
- `clockify_tools_search` finds the right tool first for sixteen everyday requests that led elsewhere, such as "who am I", "share a report", "add a user to a project", "approve a vacation request" and "how many hours did a team member log last week".
- A tool that takes a name answers a missing one with up to five near names and their IDs, for a part of the name ("website"), a typing mistake or another word order. It only said "not found". A missing person points to `clockify_users_list`.
- `clockify_fix_entry` warns when an entry moves to a project with another billable flag, because the entry keeps its own. Time without a project that gets one takes the flag of that project, also in `clockify_stop_work`. For a member where only administrators may change the flag, the entry keeps its own, and the warning says to ask an owner or admin. `clockify_record_expense` and `clockify_expenses_create` warn such a member in the preview when the project of the expense has another flag than `billable`, because the expense takes that of the project ([`live-settings-billable-expense.json`](../spec/evidence/recordings/live-settings-billable-expense.json), rows 14 and 18).
- `clockify_fix_entry` and `clockify_stop_work` add the tag of `tag` to the present tags. It replaced all of them. `tag_ids` still gives the whole list.
- The README's install from a checkout works in a fresh clone: `make sdk-codegen` comes before the build. Without it, the build ended with TS2307 for `./src/core/index.js`.
- The README shows how to use the server without a Clockify account: `node examples/serve.mjs` serves the testkit's local Clockify.
- `clockify_entries_log` refuses a `start` without an `end` or `durationSeconds`, and sends nothing. It booked the time from the start up to now, so a start of yesterday became an entry of a day. `clockify_log_work` refused this already. `durationSeconds` alone still ends now.
- `clockify_review_day`, `clockify_review_week`, `clockify_record_expense` and `clockify_invoice_client_work` return the warning `time_zone_unknown` when the account's time zone cannot be read and a date depends on it. They took the day in UTC without a word. The two writes also show it in the preview.
- The rate tools take a plain date in `since` for an account in UTC whose settings name no first day of the week. They said that the time zone could not be read.
- `clockify_tools_write` with `timeEntries.update` and a new project for a time entry lets go of the task of the old project. Clockify refused the update before (400).
- `clockify_approvals_submit` submits the time alone (type `TIMESHEET`) when the expenses have another approval period than the time. Before, it sent a request without a type, which Clockify refuses then with "Approval period has changed, please update your app version." ([recorded](../spec/evidence/recordings/live-approval-months.json)). The preview and the result name the type.
- `clockify_scheduling_publish` sends nothing when a filter names a person or a group that is not there, a group without an active member, or nobody. When its filters find nobody, Clockify publishes the drafts of everybody. The tool checks this in the preview and again before it sends, and the preview says whose drafts are published. Without a filter it still publishes everybody's, and the preview says so. For the call that `clockify_schedule_work` suggests, the preview names the one person ([`live-assignment-filters.json`](../spec/evidence/recordings/live-assignment-filters.json), rows 120 to 124); it said that everybody's drafts may be published.
- The text of `clockify_scheduling_publish` says whose drafts it publishes: everybody's in the date range, unless a filter finds someone. Clockify does so also for an unknown ID and for a group without members ([`live-plan-lists.json`](../spec/evidence/recordings/live-plan-lists.json) rows 69 to 82). Nothing said so.
- `clockify_time_off_policies_create` says that it needs `userIds` or `userGroupIds`. Clockify refuses a policy for nobody.
- `clockify_custom_fields_update` and its exact tool find a custom field of users. Before, they answered that the field was not found.
- `clockify_demo_seed` without a date no longer makes an entry in the future. The entry is 09:00 to 09:15 UTC, and before 09:15 UTC it now goes on the day before.
- `clockify_scheduling_assignments_create`, `clockify_scheduling_publish` and `clockify_scheduling_capacity` say that `start` and `end` need a time and a zone. Clockify refuses a plain date.
- `clockify_api_time_entries_start_timer` warns with `value_not_kept` when Clockify's answer has lost a field that the tool carried, by the ID of the entry. For a member or a team manager, Clockify drops a task that is done and answers 200. The tool also reads at most four entries at a time.
- `clockify_operation_guide` recommends the tools that `clockify_tools_search` ranks first for the task, the operation or the tool name, in `data.recommended_tools`. Before, "create an invoice" gave the webhook tools. Each note in `data.matches` has its tools under `example_tools`.
- The HTTP service no longer resets the connection of a client that still sends a refused body, such as a receipt photo over 1 MiB. The client now gets the 413 (or the 401 for a wrong key). What has not arrived after one second ends with its connection.
- On a read-only server, the explanation of a 403 names no write tool.
- A confirmed write that failed before anything was applied, for example for Clockify's rate limit, says that its `confirm_token` is used up. Its recovery is `retryable: false` and offers the same call with `dry_run: true`. Before, it said that the call could be sent again, and the repeat was always refused.
- `clockify_entries_get_many` says that one unknown or deleted ID refuses the whole call, and its error names the ID to take out. Before, the description promised that unknown IDs are left out.
- `clockify_custom_fields_list` lists the custom fields of users too, not only those of time entries.
- `clockify_project_custom_fields_update` takes a number, `true` or `false`, a list of choices and `null` as `defaultValue`. Before, it took only text, which Clockify refuses for a number, checkbox or multi-choice field.
- `clockify_entity_changes_list` has `page`, `pageSize` and `hasMore` in `meta`, as the other lists do (`pageSize` replaces `limit` there). Before, it gave the first 50 records and did not say that there were more. With `deleted` and `TIME_ENTRY` it warns with `deleted_entries_not_listed`: Clockify left deleted entries out when it was measured, so an empty list does not show that none was deleted.
- `clockify_tools_search` finds an exact operation by its route in the form of Clockify's documentation (`GET /v1/workspaces/{workspaceId}/tags`), as a whole URL and with IDs in the path. Before, `/v1` gave three report tools instead.
- `clockify_api_expenses_create` and `clockify_api_expenses_update` send a PNG, PDF or JPEG in `body.file` with its own content type. Before, each file went as `application/octet-stream`, and Clockify refused it with 400 and the code 4015.
- The preview of an exact update lists under `carried` only fields that keep the value of the record. A second warning names what the call changes besides the fields that you give: the task of an entry that moves to another project, the estimate that the other one switches off, or `isPublic` on the Free plan. Before, the preview called these carried too.
- `clockify_fix_entry`, `clockify_entries_update` and `clockify_api_time_entries_update` warn with `value_not_kept` when Clockify's answer has lost a tag or a task that the tool sent. For a member or a team manager, Clockify drops an archived tag and answers 200. Before, the tag was gone and the answer did not say so.
- `clockify_time_off_policies_update` warns with `value_not_kept` when the policy in Clockify's answer applies to other people or groups than the update names. Clockify answers 200 also when it leaves out a user that it does not know.
- `clockify_approvals_resubmit` reports the approval request in `changed.updated`. It reported it in `changed.created`, but a resubmit adds to the request that exists.
- `clockify_scheduling_assignments_create` with `published: true` returns each assignment with `published: true` after the publish. It returned the answer to the create, which still says `false`.
- `clockify_entries_update` says that an omitted `billable` is kept. It said that Clockify clears it.
- `clockify_time_off_policies_update`, `clockify_holidays_update`, `clockify_api_time_off_policies_update` and `clockify_api_holidays_update` limit a policy or a holiday that is for everyone to the users or groups that the call names. Before, they answered ok and it still applied to everyone. **Check the policies and holidays that you limited this way.** The inputs `userIds` and `userGroupIds` now say that each replaces its own list only. `clockify_holidays_update` refuses a change that leaves nobody in the preview.
- `clockify_log_work`, `clockify_entries_log`, `clockify_entries_update`, `clockify_fix_entry`, `clockify_start_work`, `clockify_stop_work` and `clockify_switch_work` refuse a `start` or `end` without a zone, such as `2026-12-15T09:00:00`, before anything is sent. Clockify answered 400, and the recovery then said that the write may already have been applied. `clockify_stop_work` had by then set the other fields it was given.
- `clockify_time_off_requests_create_for_user` needs a `note` that is not blank and refuses the call without one before anything is sent. Clockify answered every such request with 400 "Note is mandatory". A request for yourself with `clockify_request_time_off` still needs none.
- `clockify_scheduling_assignments_update` takes `includeNonWorkingDays`, and says when it cannot keep it. An update returns fields that it leaves out to their defaults, and no answer of Clockify shows this flag, so an edit of an assignment over a weekend could take the weekend out without a word. Without the argument, the preview and the result have the warning `value_not_carried`.
- `clockify_users_set_member_rate`, `clockify_projects_set_member_rate` and `clockify_tasks_set_rate` take a plain date in `since`, as their descriptions say. Clockify refused it with 400. The rate then starts with that day in the time zone of your profile. When the time zone cannot be read, the tool asks for a timestamp and sends nothing.
- `clockify_tasks_update`, `clockify_custom_fields_create` and `clockify_custom_fields_update` return the warning `value_not_kept` when Clockify answers ok and keeps its own value: `billable` of a task while the workspace setting `taskBillableEnabled` is off, and `required` of a custom field in a create or while the field is not `VISIBLE`. For `required`, `next` has the update that sets it.
- `clockify_expenses_create`, `clockify_expenses_update` and `clockify_record_expense` say what `amount` means in a category with a unit price: the number of units. They called it money in every case, so 120 km at 0.45 could be entered as 54 and be recorded as 54 km. The answer has the units in `quantity` and the total in cents.
- `clockify_invoices_payments_create` works without `paymentDate`: it records the payment as of now. The description said that Clockify does this, but Clockify refuses such a payment with 400. A plain date is taken as well.
- `clockify_invoices_import_time` works with only `invoiceId`, `from` and `to`. Clockify refused every such call with 400, because the tool grouped the time without saying by what; it now groups by project unless `timeEntryPrimaryGroupBy` says otherwise. Without `projectFilter.status` it takes the time of active and archived projects; before, it asked for active ones, and Clockify left the time of an archived project out without a word. When Clockify adds no line, the answer has the warning `no_line_added` and names no change. `from` and `to` can be plain dates, which Clockify also refused: the import covers these days to their end, in the time zone of your profile.
- `clockify_request_time_off`, `clockify_time_off_requests_submit` and `clockify_time_off_requests_create_for_user` send `halfDayPeriod` only for half a day. They sent `NOT_DEFINED` with every other request, a value that no recording shows Clockify accepting.
- `clockify_projects_estimates_update` sets the estimate that it reports. It sent the amount without turning the estimate on, or with the type `AUTO` of a new project, and Clockify answered 200 and kept the old amount. The tool now turns the estimate on and sends it as `MANUAL`. It takes one amount in a call, because Clockify keeps one estimate on: the other one is turned off and keeps its amount. `active: false` turns an estimate off when you repeat its stored amount; a new amount with it is refused before anything is sent. `clockify_api_projects_update_estimate` refuses an amount that Clockify would drop.
- `clockify_create_work_package` fails when the named client cannot be created, with Clockify's reason, and creates nothing after it. Before, it created the project without the client and answered `ok: true` with a warning, for example with `upsert: false` and a client name that exists. The description no longer says that a repeated call with `upsert: false` creates duplicates: Clockify refuses a second client, project, task or tag of the same name.
- `clockify_record_expense` without `date`, and `clockify_invoice_client_work` without `issued_date` or `due_date`, take today from the account's time zone. Before, they took the UTC day: an expense recorded at 20:00 in Los Angeles got the date of the next day. When the time zone cannot be read, it is the UTC day. The preview shows the date.
- `clockify_entries_log` with `start` and `durationSeconds` ends the entry at the start plus the duration. It dropped the duration and booked all hours from the start up to now, without a warning, so entries that it logged this way are too long. `clockify_log_work` takes `start` with `duration_seconds` too, which it refused. When a start, an end and a duration do not agree, both tools name the three values and send nothing. They dropped the duration. Beside a duration, a time needs `Z` or an offset.
- `clockify_time_off_requests_create_for_user` refuses `end` together with `days`, as the tools for one's own request do. It sent both. Migration: send `end` or `days`, not both.
- The input schema of `clockify_api_time_entries_update` says that `end: null` starts the timer of a finished entry again. It said that an update without `end` does, but the tool then keeps the stored `end`.
- The report app gives each entry of a detailed report its ID and says whether it is locked. Both were `null` for every entry, because the app read names that Clockify does not send.
- The title of `clockify_api_time_entries_start_timer` is "Bulk replace time entries, no timer". It was "Bulk edit time entries".
- Four exact tools for a `PATCH` keep the stored values that the body leaves out, as the tools for a `PUT` do: `clockify_api_projects_update_memberships`, `clockify_api_projects_update_estimate`, `clockify_api_custom_fields_update_for_project` and `clockify_api_scheduling_update_recurring`. Before, Clockify cleared or reset them: a member's project rates, the other estimate and the reset option, the project's default value, and the hours, note, task and start time of an assignment. The preview lists the kept values in `carried`, now also inside an object or a list (`timeEstimate.resetOption`). A membership list stays the whole member set, and the preview lists in `removed` who loses the project; when somebody joins after the preview, nothing is sent. The new dates of an assignment must overlap its current ones, as in `clockify_scheduling_assignments_update`, because Clockify has no read by ID. Move it further in steps.
- The container image can be built from a checkout again, as the README and the [operations guide](../docs/mcp-remote-operations.md) say. The build ran a check of generated files, and `.dockerignore` keeps the files that this check needs out of the build. Now it builds only what the image ships, from about 14 MB of the repository instead of 186 MB.
- **Lost data: check your old entries.** `clockify_api_time_entries_start_timer` removed the tags and the task of each entry whose body had no `tagIds` or `taskId`, and gave no error, because Clockify clears them. Its input did not name `tagIds`. The tool now reads each entry first and sends the tags, the project and the task that the body leaves out, as it does for the description, and the preview names them in `carried`. The input lists `tagIds`, `customFields` and `type`. An entry that has an archived tag now makes the request fail (404), because Clockify refuses that tag: take it out of the archive first, or give `tagIds` without it. For a member or a team manager, Clockify still drops a task that is done, without an error. **What to check:** every entry that this tool changed in version 0.3.0 or earlier. One that lost its tags has an empty `tagIds`, one that lost its task has `taskId: null`, and one that was sent without a description has an empty `description`. Clockify's entry does not show the old values: take them from an export or a webhook delivery from before the update, and set them with `clockify_entries_update`.
- `CLOCKIFY_MCP_CLOCKIFY_TIMEOUT_SECONDS` also holds for a write. Before, a write through the remote server ended after 30 s, also when you set more. Without the variable it still does, and a read has 180 s. A report now has the 180 s of a read instead of 30 s.
- The hints and recovery texts for `connection_error` and `clockify_upstream_error` say to repeat a read and to read a write back first. They said to retry with backoff, which could make a second record when Clockify had stored the first one and only the answer was lost. The recovery of `error` says to read the message and to report it with the request ID. The texts for a rate limit now say to read the record first before you repeat a timer start, a timer stop or an invoice line delete, because after the pause these three can act on another record.
- `clockify_scheduling_assignments_list` gives its pages in the order of the ID, so a walk through them has each assignment once; without a sort, Clockify can repeat one and leave out another. The read after an uncertain publication asks for the same order.
- The exact tools (`clockify_api_*`) accept `null` in 291 request fields in which Clockify accepts it, such as `clientId` of a project update or `clients` and `tags` of a report. Their input schema refused it. The tool list and the search show `null` only for a PUT or a PATCH, where it takes a value away. In a POST it says the same as leaving the field out. The SDK changelog describes the fields.
- `clockify_api_time_entries_create` and `clockify_api_time_entries_create_for_user` without an `end`, and `clockify_api_time_entries_update_for_user`, send their write once. Before, they sent it again after Clockify refused it for its rate limit, and the repeat could end a timer that the user started during the pause. Now the reply is `rate_limited` and not `retryable`: nothing was applied, so read the running timer again and start with a new preview.
- An error reply of a call that applied an earlier write and could not undo it says so: `error.stage` is `partially_applied`, as in the CLI, `changed` names the records, and `recovery.retryable` is `false`. Before, `clockify_create_work_package` answered `retryable: true` when the rate limit refused both the project and the cleanup, although the client that it had created stayed
- A write ends at once when the reads of the same call have used its time for Clockify's rate limit. Such a write is never sent, but before, the server tried it 11 times and held the call for another 75 seconds or more. The reply is still `rate_limited_retry_after`, and it no longer says that the write could have been applied when the 429 came from something in front of Clockify.
- A review says `scan: "partial_page"` with a warning when a page before the last one holds fewer entries than asked for. `clockify_fix_entry` refuses to pick an entry from such a list. The tools that read every page of a list, such as `clockify_holidays_list`, refuse it too. The note and the app view of a report with `COST`, `PROFIT` or no amounts do not show its billable time of 0 as measured.
- An update that waits for the rate limit no longer undoes what a colleague changes during the pause (up to about 112 seconds).
  - A confirmed update compares the record with its preview before each send, not only before the first one, and answers `conflict` when it changed. `clockify_shared_reports_update`, `clockify_scheduling_assignments_update` and the replacing `clockify_api_*` tools now do this too.
  - An update without a preview (client, project, task, tag, custom field, `clockify_fix_entry`) reads the record again and builds its body again before a resend.
  - The timer tools send a stop again only while the timer that they read still runs, and a start only when no timer runs: `clockify_timer_start`, `clockify_timer_stop`, `clockify_start_work`, `clockify_stop_work` and `clockify_switch_work` answer `conflict` and leave a timer that the user started meanwhile.
- `clockify_invoices_items_delete` and `clockify_api_invoice_items_delete` delete only the line that the preview showed (`data.preview.line`). A line has no ID: Clockify names it by its position and renumbers the lines after a delete ([`live-invoice-parts.json`](../spec/evidence/recordings/live-invoice-parts.json), rows 114 and 115). Before, when a colleague removed a line between the preview and the confirmed call, or during a rate-limit wait, the tool deleted another line.
  - Now each send first compares the whole line, and another line at that position gives `conflict`.
  - The preview counts the lines that are equal to it (`data.preview.equalLines`). When the invoice has fewer of them later, a colleague deleted one, and the reply is `conflict` too.
  - A position without a line gives `not_found`. Before, the tool said `deleted: true`, because Clockify answers 200 and deletes nothing (rows 116 and 117).
- When Clockify's rate limit refuses every stop, `clockify_timer_stop`, `clockify_stop_work` and `clockify_switch_work` say that the call can be repeated. Before, they called the stop unconfirmed, although nothing was stopped
- `clockify_entity_changes_list` counts pages from 1, refuses page 0 and says so. Its text said "Zero-based page number", but Clockify answers page 0 and page 1 with the same first page ([`live-entity-changes.json`](../spec/evidence/recordings/live-entity-changes.json), rows 19 to 30).
- `clockify_webhooks_delivery_diagnose` with `page: 2` shows the second page. It showed the first page again, and every later page one too late, because the tool counted Clockify's pages from 0 ([`live-webhooks.json`](../spec/evidence/recordings/live-webhooks.json), rows 47, 48, 58 and 59).
- The texts of `clockify_time_off_balances_update` say that `value` is added to each balance and that a negative one lowers it, at most to 0, and its preview shows the change in `effect`. They said that the value replaces the balance, but with a balance of 3, `value: 7` read back 10 ([`effects-m-gap2b.json`](../spec/evidence/recordings/effects-m-gap2b.json), row 12, and [`live-balance-changes.json`](../spec/evidence/recordings/live-balance-changes.json)). An agent that sent a target balance gave too much time off. The request itself is unchanged.
- `clockify_time_off_balance_assignments_create` says that `balance` must be more than 0, and names the two tools that lower a balance. It said that a negative amount withdraws balance, but Clockify refuses it with 400 ([`live-balances.json`](../spec/evidence/recordings/live-balances.json), rows 112 and 113).
- `clockify_project_custom_fields_list` says that Clockify answers with every field, whatever `page` and `pageSize` say ([`live-list-pages.json`](../spec/evidence/recordings/live-list-pages.json), rows 15 to 19).
- `clockify_approvals_submit` with a `date`, the submission that a review offers and the week of `clockify_review_week` follow the week start of the account. Since 0.2.0 they followed that of the workspace, but Clockify counts an approval week from the week start of the person and in their time zone ([recorded weeks](../spec/evidence/recordings/live-approval-weeks.json)), so where the two differ, the tool submitted another week. When the settings of the account cannot be read, a review takes the week start of the workspace, and a submission by date is refused and asks for `period` and `periodStart`. The tools send the first day of the period at 00:00 UTC, and the descriptions of `periodStart` ask for that instant.
- `clockify_entries_list` returns the entries that start between the `start` and `end` instants it is given. Clockify reads these two bounds as wall-clock time in the caller's time zone ([72 live lists](../spec/evidence/drift/time-entry-list-caller-zone-2026-12-21.json)), so outside UTC the tool returned a window shifted by the user's UTC offset. It now asks for a window 14 hours wider on each side and keeps the entries that start in the one given; a page with `start` or `end` can hold fewer rows than `pageSize`, and `meta.hasMore` still says whether to read the next page. A bound without `Z` or an offset is refused before the list is read.
- The exact shared-report update tool accepts `filter` and `type` again. Its schema requires both, but since the tool carries the fields a `PUT` leaves out, it refused them with "The shared report update has no field filter", so no call could pass. They are now sent as given.
- An exact write tool refuses a webhook target on a private network, and a body over the size limit, before the write guard reads anything. Before, each such refusal cost up to four `GET` requests.
- The startup notice about a host that was not checked live no longer appears for `CLOCKIFY_REGION=developer`. Most recorded answers come from that environment. For the other regions the notice names both hosts that were checked, `global` and `developer`.
- Access examples recognize workspace admins and use the caller’s complete set of measured roles. A manager grant no longer narrows an admin’s example project scope.
- A user, group or project that Clockify lists without an ID no longer matches a name. Before, `clockify_scheduling_assignments_create` could create an assignment with an empty project ID. Now it asks which project to use.
- `clockify_fix_entry` finds an entry by `exact_description` or `description_contains` also when another entry in the window has no description. Before, the search stopped with an error.

## [0.3.0] — 2026-12-14

### Added

- `clockify_can` returns the SDK's evidence for one operation and target.
- `clockify_plan_change` accepts structured SDK changes for a read-only diff. Goals still give offline suggestions. `clockify_apply_plan` checks the plan, caller, budget and underlying tool permissions at preview and confirmation, then returns completed or partial results.

### Breaking changes

- This release requires SDK 0.14.x. Install the new peer version before upgrading.
- `clockify_status` gives a shorter set of access examples. Use `clockify_doctor` for all examples. Both use SDK decisions. Unknown access stays out of `can` and `cannot`, and admin status can be null. Cached switches do not justify a grant.
- Name resolution uses SDK intents. Archived names no longer select a record. A work package with only archived matches asks for a different name or an active ID. Incomplete searches, unverified IDs and historical task names without a current match no longer select a write target. A failed client creation cannot redirect a task to a namesake project under another client.

### Fixed

- A weekly review with an approval preview no longer also suggests logging unspecified hours.

## [0.2.0] — 2026-12-11

### Added

- `clockify_status` and `clockify_doctor` report the user's role, the fields every time entry needs and the workspace
  switches that limit the role, each with its place in the web app. `clockify_status` also returns the current time
  and the user's time zone, and leads a role that is not an admin to `clockify_log_work`.
- Error code `role_access_restricted`: a name could not be looked up because the role may not list that kind of
  record. The recovery names the switch, where it is, who can change it and what was tried.
- `clockify_stop_work` takes `project`, `task`, `tag` and `description`, sets them on the running entry and stops it
  in one call.
- `clockify_approvals_submit` takes any `date` of the period and works out the period and its first day from the
  workspace settings. `clockify_review_week` offers it as the next step where timesheets are approved.
- `clockify_log_work` takes `duration_seconds` without `end` for work that has just ended.
- The time tools find a task that is named without its project when one visible project has it.
- The `clockify://guide/which-tool` resource has a section on roles.
- Repository only, not in the package: `make mcp-agent-qualification` runs 51 scripted user intents against the
  role-aware mock (`mcp/tests/agent-qualification/`) and writes a receipt with each intent's outcome class, state
  checks, tool calls, Clockify requests and result bytes. An intent that reproduces a known defect is marked, and the
  marker fails the suite once the defect is fixed. `mcp/tests/agent-qualification/after.json` and `after.md` are the
  receipt and summary that `make mcp-agent-qualification` writes to `output/agent-qualification/receipt.json` and
  `summary.md`. Each names the commit it ran at: `server.head` in the receipt, the title of the summary. The stdio
  sequence tests share one session helper.
- Repository only: the agent-qualification corpus has no known-defect markers left. Every intent checks its effect or
  its read against the mock (the approval state, the stopped timer, the expense's amount and date, the report's period
  and grouping, the invoice's client, currency and period, the listed entries), and a completed write intent fails when
  none of its writes reached Clockify. N4 and N12 review last week, so their verdict does not change at the start of a
  week. N12 follows the review's continuation until none is offered and checks that each of the 150 seeded issues
  comes back exactly once. C2 seeds entries without a project on both sides of the Sunday that starts the week and of
  the next one, and checks that the entry list read covers the week and that the review returns the two inside it and
  neither outside. F5 is a 429 during a review, with the outcome class `rate_limited`. The checks of "today" (X1, K1,
  K6), "last week" (R1) and "last month" (I1) read a model-eval trial's own clock when the run has one, and R1 accepts
  the calendar week before the current one, or the seven days before or up to today, in any time zone, so the week
  before last fails. A plan step can follow an offered action until it is no longer offered (`repeat`), and the suite
  skips probing a follow-up that `needs` input. The receipt and its summary count every offered action, read or
  write, that names the input it needs.
- Repository only, not in the package: a test calls `clockify_reports_weekly` with the weekly example of the
  `clockify-mcp` skill's reports reference, with both of its ends.

### Changed

- The README lists `role_access_restricted` and the `connection_error` of a write whose timeout fired after a 2xx,
  and shows `clockify_stop_work` setting fields.
- Requires `@apet97/clockify115-sdk` `^0.3.0`, which ships the exports these changes use (`entryListBounds`,
  `entryStartsIn`, `startOfDayIn`, `invoiceItemToWire` and `invoiceItemFromWire`).
- From the SDK's write outcomes: a write whose connection was never made (refused, a failed DNS lookup, a connect
  timeout or a refused certificate) answers `connection_error` with `retryable: true` and no read-back step, because
  nothing reached Clockify. Other transport failures of a write still ask for a read-back first. A write whose timeout
  fires after Clockify answered 2xx answers `connection_error` with that `status`, such as 200, and the read-back
  recovery (`retryable: false`). See `classifyWriteOutcome` and `ClockifyApiTimeoutError.statusCode` in the SDK
  changelog.
- `clockify_invoices_items_add` lines now print correctly on the invoice; totals are unchanged. Clockify reads an
  item's quantity ×100 and its unit price in plain minor units (measured 2026-12-10), so the tool now sends
  `quantity` ×100 and `unitPrice` unchanged: 3 at 5000 goes out as `{quantity: 300, unitPrice: 5000}` and prints
  3.00 × 50.00, where it used to go out as `{quantity: 3, unitPrice: 500000}` and print 0.03 × 5,000.00. A fractional
  quantity such as 1.5 hours works, and 0.005 is sent as 0.01; a quantity below 0.005, which would be 0 hundredths
  and a line of quantity 0.00, is refused before anything is sent. The receipt's `meta.item` shows the line in units
  and minor units.
- `clockify_invoices_update` warns with `invoice_items_taxed` when it saves a tax above 0 on an invoice with items,
  because Clockify then sets `applyTaxes` of every item to `TAX1`. Its preview says every item "would be taxed", and
  the receipt of the save says it "is now taxed".
- `clockify_invoices_update_status` answers Clockify's refusal of a manual `PAID` with a recovery that points to
  `clockify_invoices_payments_create`: record a payment of the balance. The error code stays `invalid_request`.
- The descriptions of `clockify_invoices_items_list` and `clockify_invoices_items_add`, the `taxPercent` argument of
  `clockify_invoices_update` and the `status` argument of `clockify_invoices_update_status` state these units and
  effects. The full tool lists grow by 45 tokens. The two notes sit on the arguments, where tool search does not read
  them, so `clockify_tools_search` ranks the invoice and project tasks as before them.
- The `access` report of `clockify_status` and `clockify_doctor` has `statements`: each is allowed, denied,
  conditional or unknown, keeps its scope, and names its source. Who may approve timesheets and expenses is read from
  the workspace's approval roles.
- The day argument of `clockify_review_day` and `clockify_review_week` has a shorter description, so the lean tool
  list stays within its context budget with the two new `clockify_fix_entry` flags.
- Listed input schemas, in `tools/list` and in `clockify_tools_search` matches, leave out keywords that do not change
  what a tool accepts: `$schema` (MCP assumes JSON Schema 2020-12), zod's safe-integer bounds and an empty
  `additionalProperties`. A listed integer therefore no longer states the ±9007199254740991 bound; the server still
  refuses a larger one with `invalid_request` naming the argument. `event` of `clockify_setup_webhook` says it is
  the alias of `webhook_event`, and both list the event names, so the listed schema refuses an unknown event as the
  server does. `clockify_doctor` and the time-off request dates have shorter descriptions. The default lean list
  drops from 3,893 to 3,312 o200k tokens and the full list from 33,238 to 29,714. Arguments, server-side validation and
  results are unchanged. Over the 180 tool-selection tasks every top 3 of `clockify_tools_search` stays as it was;
  four top-5 lists move `clockify_doctor` down by one place or out ("clock in", "clock out" and two holiday
  questions), where it is not the tool asked for. The context budget now also caps the p95 size of
  a `clockify_tools_search` result, and `make mcp-agent-qualification` checks the largest result of each tool over
  its corpus against `scripts/contracts/mcp-result-budget.json`.
- `clockify_fix_entry` takes `clear_task` and `clear_project`. Moving an entry to another project without naming a task
  removes the old project's task, with a `task_removed` warning, instead of a refused update.
- `clockify_invoice_client_work` calls the result a draft and returns `clockify_invoices_import_time` as its next step,
  with the invoice ID filled in and the date range it still needs named.
- The follow-ups of an operation called through `clockify_tools_read` or `clockify_tools_write` name tools that the
  server lists.
- The fields a workspace requires on a time entry, and the report run again without amounts, come from the SDK, so the
  MCP server and the CLI read them the same way.
- A task name resolves through the project when Clockify refuses the task list to the role (Access projects
  information off). `clockify_tasks_list` reads the tasks the same way.
- A finished entry that lacks a field the workspace requires is refused before the write, with the field and the
  setting named. A timer that is started without one carries the warning `required_field_missing`, and a refused stop
  says how to set the field. This holds for Project, Task, Tag and Description.
- A 403 names the switch or the role the action needs. For a tool without a rule of its own it says that the role is
  the cause and the key is fine.
- `clockify_reports_summary`, `clockify_reports_detailed` and `clockify_reports_weekly` run again without amounts when
  the role may not see them, and warn with `amounts_hidden`.
- A refused read of other people's assignments and a refused change of another user's time say whether
  `View everyone’s assignments` and `Edit time and expenses for others` are on, as the workspace settings show them.
  `clockify_status` lists the two switches while they are off, and tells a team manager when the team's time can be
  changed.
- `entry_locked`, `manual_time_tracking_disabled`, `feature_unavailable` and `active_resource_delete_blocked` keep
  their own recovery in the workflow tools.
- A project or a task that is not found says that a private project is visible only to its members, and offers
  `clockify_tasks_create` for a missing task.
- `clockify_review_day` and `clockify_review_week` flag a missing task or tag where the workspace requires it.
- The descriptions of the 24 tools that Clockify refuses to a role start with `Admins only.`: the invoice tools, the
  webhook tools, `clockify_entity_changes_list` and `clockify_shared_reports_create`. `clockify_webhooks_events` makes
  no API call and is not marked.
- A refused `clockify_shared_reports_create` says that the API creates a shared report for owners and admins only, and
  names the step in the web app: open the report under Reports and click the share icon. `clockify_status` lists it
  among what the role cannot do.
- A refused `clockify_projects_set_member_rate` names `View hourly rates and amounts` for the Project manager role and
  who can turn it on, for both messages of Clockify: `Access Denied` and `Enable rates in your workspace settings`.
- A refused `clockify_scheduling_assignments_list_per_project` names `Create and manage assignments`, and no longer
  sends the role to `View everyone’s assignments`, which opens the list of assignments and not the totals of a project.
- A refused `clockify_tasks_set_rate` names `View hourly rates and amounts` in the same way as
  `clockify_projects_set_member_rate`.
- A refused `clockify_expenses_create`, `clockify_expenses_update` or `clockify_expenses_delete` names
  `Edit time and expenses for others` for the Team manager role. A refused change of a tag or a client says that owners
  and admins make it, a refused `clockify_tasks_delete` names the project's manager and offers the status `DONE`, and a
  refused `clockify_expenses_categories_create` says that the API creates a category for owners and admins only.
- A refused approvals tool names `Approve timesheets` and `Approve expenses`, which one of the two manager roles holds.
  A refused time-off tool says that policies and balances are changed by owners and admins.

### Fixed

- `clockify_fix_entry`, `clockify_entries_update`, `clockify_entries_delete` and the other entry writes answer an entry
  in an approved period with the error `entry_approved` and the step that works: withdraw the approval first (the
  owner, an admin or the manager role with "Approve timesheets" can), then edit. They said `auth_or_permission` and
  pointed at the API key and the role, though the owner is refused too. `entry_approved` is given only for Clockify's
  403 code 4005; the same words without that code stay `auth_or_permission`.
- `clockify_review_day` and `clockify_review_week` hold exactly the entries that start in the reviewed days, counted in
  the account's time zone, whether Clockify reads the list bounds as wall-clock time (as in the seven windows measured)
  or as instants. They ask for 14 hours more on each side and drop the rows outside, so a day review reads up to 52
  hours of entries. Where daylight saving skips midnight (America/Santiago, America/Havana, America/Asuncion), the last
  hour before that midnight counts in its own day. `meta.review.start` and `end` are now those instants.
  `clockify_demo_seed` and `clockify_demo_cleanup` read their day or `start`–`end` the same way, as instants: a demo
  entry with the same prefix on the day before or after is neither reused nor a conflict, and the cleanup that a
  conflict offers finds the entries that caused it.
- `clockify_fix_entry` with `start_after` or `start_before` reads those as instants. A user outside UTC could have the
  wrong entry selected, one that started hours later.
- The preview of `clockify_time_off_balance_assignments_update` says the change adds to the current balance, and its
  receipt says how much was added.
- Repository only, not in the package: a test pins that a parallel read whose 429 arrives after the call's rate-limit
  refusal ends at once with that refusal.
- `clockify_review_week` uses the workspace's week start when the server has no calendar, so the reviewed week and the
  offered submission cover the same days, and it calls the submission the reviewed week only when the review covers
  the whole period, from midnight to midnight.
- `clockify_status` and `clockify_doctor` no longer list creating tasks or submitting a timesheet as allowed when the
  workspace settings leave out the switch that decides it; the statement is conditional. When a fresh read of the
  settings fails, a context whose settings reader has no `lastGood` keeps the settings of its last diagnostic.
- A delete whose archive step was applied and whose delete failed offers the read-back as its recovery action
  (`clockify_projects_get`, `clockify_clients_get` or `clockify_tasks_get`), also when the failed delete may have been
  applied.
- A report run again without amounts says that its totals cover the time entries the user is allowed to see, with the
  amounts left out, and its receipt has `meta.coverage` (`hidden`, `visibility`). The review receipt has
  `limited: true` when `max_rows` cut the issues or the returned entries, apart from `scan`, which says whether a page
  limit stopped the scan.
- The review and approval tools count days in the account's time zone and weeks from the workspace's week start.
  `clockify_review_week` reviews the week as the workspace counts it and offers the submission for the approval period
  of the first reviewed day. Unless that period is the reviewed week, the reason names the reviewed days in that zone,
  the last one included, and names the next period when the days run on into it. Every page of a cut-off review
  offers the same submission with the same reason: a follow-up's `start` ends with `~` and the instant the review
  started. A `~` part in another form or after the instant the page resumes from is refused, as is any on
  `clockify_review_day`. `clockify_approvals_submit` rejects an impossible `date` such as 2026-02-30, and the next
  review after a write is the entry's day in the account's time zone.
- `clockify_status` and `clockify_doctor` read the workspace settings again, so a change an admin just made shows.
  When that read fails they use the session's earlier read and say that it is cached.
- A task named without its project is searched for in at most 1,000 projects. When that search stops before it ends
  and found one project or none, the tools ask for `project` or `project_id` instead of using a partial answer.
- `clockify_approvals_resubmit` sends the `type` of the request, which Clockify needs: every call was answered with 400
  and `type is null but nullable is false`. The tool takes `type`, `TIMESHEET` by default or `EXPENSE`.
- `clockify_stop_work` with fields and an explicit `end` sets the fields first and stops the timer once. It answered
  404 after the entry had already ended. When the stop fails after the fields were set, `changed` still lists the
  entry.
- A confirmed update that replaces a whole record (invoice, webhook, holiday, time-off policy, expense category, a
  project's members or estimates, the archive step of a project, client or task delete, and the archive steps of
  `clockify_demo_cleanup`) reads the record again first. When it changed after the preview, also in a field the call
  sets, nothing is sent and the call answers `conflict`.
- When the stop after the fields were set may have been applied, `changed` no longer says the entry is running, and it
  names the entry even when Clockify answered the update with an empty body.
- A workflow called directly while its follow-up tool is not enabled (`CLOCKIFY_MCP_TOOLS=lean`) offers that follow-up
  through `clockify_tools_read` or `clockify_tools_write`, as it already did when called through them.
- A 403 on a step whose error already says what was done and what to check (a delete refused after the task was marked
  DONE, a write whose outcome needs verifying) keeps that recovery and adds the permission hint to it.
- `clockify_api_approvals_resubmit` and `clockify_api_approvals_resubmit_for_user` list `type` as a required body field
  and refuse a body without it before sending. Clockify answers 400 without it.
- `clockify_users_set_status` answers a request for the status the member already has as unchanged, with
  `data.unchanged: true` and no `changed`, instead of passing on Clockify's 400 "Membership status already ACTIVE".
  It does so only for a 400 whose whole message is "Membership status already" and the status asked for; a 400 with
  more text before or after it, such as one about another member, stays an error.
- A confirmation token that expired and was then cleared by a later preview answers `expired` with "start a fresh
  dry_run preview", instead of `unavailable` with "a previous write may have applied". A used token stays
  `unavailable`.
- An unknown tool name in `clockify_tools_read` or `clockify_tools_write` offers `clockify_tools_search` with the
  name as `query`. When search leaves schemas out, its best match without one comes with a `next` search for that
  tool's schema; the others still name themselves in `describe`.
- `{dry_run:false, confirm_token}` is still refused as conflicting, and its recovery is the same call with the token
  alone.
- A role that may not see amounts asks for a time report once with amounts: the session's later reports leave them
  out from the start, so Clockify refuses one request per session instead of one per report.
- Follow-ups that need the user's input say so in `needs`: `clockify_fix_entry` names the field to supply,
  `clockify_stop_work` names the fields the running entry lacks, and `clockify_invoices_import_time` names
  `from` and `to`.
- After a confirmed `clockify_record_expense` or `clockify_request_time_off` the verification reads the created
  record by ID; after `clockify_schedule_work` it lists the scheduled days.
- The next review after a cut-off review of `clockify_review_day` or `clockify_review_week` starts at the first issue
  left out, with `max_rows` at most 100. Its `start` is the start of that issue's entry; it also names the entry
  (`<instant>#<entry id>`) when an entry before it starts at the same instant, and the entry and the issue
  (`<instant>#<entry id>#<issue code>`) when the review was cut off inside that entry's issues. Following the offered
  reviews returns each issue of each entry once, at most 100 rows a review, however many entries share a start, and
  then stops. It offered the whole window again, with `max_rows` set to the number of issues.
- The drill-down from `clockify_reports_summary` to `clockify_reports_detailed` carries the date range and filters
  of the summary, with the first page.
- A rate-limited read waits at most 10 s for Clockify inside one tool call. Past that the call answers
  `rate_limited` or `rate_limited_retry_after` with `retryAfterSeconds` and a recovery that repeats the call.
  The 10 s cover the call's parallel lookups, the SDK's retries and its later reads: once they are spent, each read
  of the call ends at once, without a request or the SDK's backoff (the SDK's own backoff after a refusal took a
  review with parallel lookups to 18 s). Writes are still never retried. The SDK's retry settings are unchanged.
- The `clockify-getting-started` prompt says how the key reaches the server when the plugin starts it with
  `clk115 auth exec`, and leaves creating a project to the roles that `clockify_status` allows.
- The server instructions say that a clarification means nothing was done, and the agent-mode guide says to ask the
  user.

### Removed

- The internal `requiredFieldsRefused` alias in `role-access.ts`, which nothing called. No tool, result or listing
  changes.

## [0.1.0] — 2026-12-02

First release.
