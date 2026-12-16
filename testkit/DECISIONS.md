# Emulator response rules

| Request | Rule and evidence |
| --- | --- |
| Filter a list | Missing fields and matches that depend on letter case leave the result unknown. OpenAPI gives no rule for case folding. Users sort by email in ascending order. A masked or partial address cannot determine a page. |
| Read a record | A plain read establishes no rule for hydration, embedded pages or other duration formats. |
| Show member durations | The member controls hid durations on project reads, lists and creates and on task reads, creates and updates. The hidden task list was empty. Check the status flag separately from permission and keep stored totals intact. An untimed task has `PT0S` on create and detail, and null in a list. |
| Delete a parent | Refuse a delete that would leave a broken reference. Permission alone gives no rule for deleting children. |
| Set billable status | Tasks inherit the verified project flag. Project creation can depend on the workspace default even when permission does not. Replacement uses its own recorded rule. |
| List shared reports | The sparse list returned empty arrays for both unassigned audiences. Writes returned null. |
| List entries | The timer schema defaults to 10 and the corrected description says 50. Require an explicit size above 10 timers. The endpoint may treat Z as user wall time. Outside UTC, use only matches independent of the offset, as in `entryListBounds`. |
| Mark entries invoiced | The PATCH succeeded and both entries survived. Later reads omitted the invoiced flag, so the commit leaves the records unchanged. |
| Omit tags or a custom field | On PUT the owner saw an empty tag array. Other roles saw null. A missing custom value produced a field reference without a value. A webhook needs an array for tags and an explicit value for each custom field. |
| Read reports | The one-minute controls in capability-core and capability-manager establish each report shape and rate visibility for that request only. Visible rates were explicit zero USD rates. Never supply a rate from user, project or workspace defaults. In the visible weekly result the project child retained the minute while the parent and top-level days showed zero. |
