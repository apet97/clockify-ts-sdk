# Timers and time entries

- For finished work, use `clockify_log_work`. For a timer, use `clockify_start_work`, `clockify_stop_work` or `clockify_switch_work`.
- Call `clockify_review_day` before `clockify_fix_entry`, and pass the `entry_id` that it returned.
- Clockify does not stop a timer that lacks a required field. Pass the missing values to `clockify_stop_work`: it sets them and stops the timer in one call.
- An omitted `date` or `week_start` means today in the account's time zone (UTC if unknown).
- Only a Team manager with Edit time and expenses for others, for the users they manage, or an admin may add or change another user's time.
- Editing an entry in an approved period is refused, the owner included, and a Member cannot delete one (403, code 4005, `entry_approved`). The owner's delete was not measured: expect the same. New time in that period is accepted (201): add it, then `clockify_approvals_resubmit`. See [approvals](approvals.md).

For a read-only export, the command line costs fewer tokens:

```sh
clk115 entries list --from 2026-12-01 --to 2026-12-07 --limit 200 --output csv --fields id,description,start
```

One run reads one page of at most 200 entries. While stderr says that the page is full, read on with `--page 2`, then
`--page 3`.
