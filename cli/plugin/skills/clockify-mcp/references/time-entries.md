# Timers and time entries

## Pick the tool

| The user wants to | Call |
|---|---|
| Log finished work | `clockify_log_work` with `start` and `end`, or with `duration_seconds` and `end` |
| Start, stop or switch a timer | `clockify_start_work`, `clockify_stop_work`, `clockify_switch_work` |
| See what was tracked | `clockify_review_day` or `clockify_review_week` |
| Change an entry | `clockify_review_day`, then `clockify_fix_entry` with the `entry_id` it returned |
| Delete an entry | `clockify_entries_delete` through `clockify_tools_write`, with a preview |
| Work on a project, task or tag that does not exist yet | `clockify_create_work_package`, then the time tool with the IDs it returned |

## Before the write

- The fields that every entry needs are in `access` of `clockify_status`. `clockify_log_work` and `clockify_fix_entry`
  stop before the write with `invalid_request` and name a missing field. Ask the user for it.
- Clockify starts a timer without a required field and then refuses to stop it. `clockify_start_work` warns with
  `required_field_missing`. Pass the missing values to `clockify_stop_work`: it takes `project`, `task`, `tag` and
  `description`, sets them, and stops the timer in one call.
- `clockify_create_work_package` reuses a client, project, task or tag of the same name. With `upsert: false` it
  creates new ones, so a repeated call makes duplicates.
- Pass the day explicitly near midnight. An omitted `date` or `week_start` means the UTC calendar day, which is the
  wrong day for a user far from UTC.

## Refusals

- `entry_locked`: the entry is in a locked period. An owner or an admin can make the change or move the lock date.
  Do not retry. The [approvals](approvals.md) reference covers an approved period.
- `manual_time_tracking_disabled`: the workspace forces the timer, so no write may set `end` or change `start`. Use
  the timer tools.
- Another user's time: only a Team manager with Edit time and expenses for others, for the users they manage, or an
  admin may add or change it. Report the refusal to anyone else.
- A private project of others answers 400 "You dont have a permission for that project." Ask for a project the user
  is a member of.

## Fewer tokens with the command line

To list or export many entries, and nothing is to change, `clk115` selects columns:

```sh
clk115 entries list --from 2026-12-01 --to 2026-12-07 --output csv --fields id,description,start
```
