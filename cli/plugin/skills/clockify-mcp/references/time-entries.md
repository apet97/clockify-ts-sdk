# Timers and time entries

- Finished work goes to `clockify_log_work`, a timer to `clockify_start_work`, `clockify_stop_work` or `clockify_switch_work`. Review with `clockify_review_day` before `clockify_fix_entry`, and pass the `entry_id` it returned.
- A timer started without a required field cannot be stopped until the field is set. Pass the missing values to `clockify_stop_work`, which sets them and stops in one call.
- An omitted `date` or `week_start` means today in the account's time zone (UTC if unknown).
- Only a Team manager with Edit time and expenses for others, for the users they manage, or an admin may add or change another user's time.
- An entry in an approved period is refused even to the owner. See [approvals](approvals.md).

Fewer tokens for a read-only export:

```sh
clk115 entries list --from 2026-12-01 --to 2026-12-07 --output csv --fields id,description,start
```
