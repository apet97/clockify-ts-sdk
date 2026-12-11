# Clockify115 MCP agent qualification at `0f1d4c92`

Scripted tool calls against the role-aware mock Clockify. The numbers describe the server's contract and cost for fixed scripts; they are not a measure of any model.

Server source last changed in `0f1d4c92`; run at `0f1d4c92` over the in-process transport. Tokens: UTF-8 bytes / 4, rounded up: an estimate, not a tokenizer count.

## Outcome classes

| class | lean expected | lean observed | full expected | full observed |
|---|---:|---:|---:|---:|
| completed | 32 | 32 | 3 | 3 |
| missing_info | 6 | 6 | 0 | 0 |
| alternative | 1 | 1 | 1 | 1 |
| permission_or_config | 7 | 7 | 4 | 4 |
| partial | 1 | 1 | 0 | 0 |
| uncertain | 3 | 3 | 0 | 0 |
| rate_limited | 1 | 1 | 0 | 0 |

## Totals per surface

| | lean | full |
|---|---:|---:|
| runs (pass / known defect / fail) | 51 (51 / 0 / 0) | 8 (8 / 0 / 0) |
| tools listed | 25 | 165 |
| tools/list model bytes (est. tokens) | 14037 (3510) | 123468 (30867) |
| tool calls | 90 | 15 |
| Clockify requests | 200 | 17 |
| refused requests | 17 | 5 |
| writes applied | 41 | 4 |
| result text bytes | 179216 | 12490 |
| result structuredContent bytes | 179216 | 12490 |
| result tokens (est.) | 44804 | 3123 |
| dead-end next actions | 0 | 0 |
| next actions needing named input | 154 | 1 |
| repeated identical failing calls | 0 | 0 |
| unintended writes | 0 | 0 |

## Context cost per completed task

Runs whose observed class is completed. Result bytes are the text content of every tool result in the run; the listing is paid once per session on top.

| surface | runs | calls (mean) | result text bytes (median / max) | est. tokens with tools/list (median / max) |
|---|---:|---:|---:|---:|
| lean | 32 | 2.0 | 2037 / 62450 | 4019 / 19122 |
| full | 3 | 2.3 | 2918 / 3518 | 31597 / 31747 |

## Next actions that name the input they need

Offered actions, reads and writes, that declare `needs`: the caller adds that input; none is run to probe it.

- C2 lean: clockify_fix_entry {"entry_id":"<id>"} needs project (offered by clockify_review_week as next) (2 times)
- I1 lean: clockify_invoices_import_time {"invoiceId":"<id>"} needs from, to (offered by clockify_invoice_client_work as next)
- I1 full: clockify_invoices_import_time {"invoiceId":"<id>"} needs from, to (offered by clockify_invoice_client_work as next)
- N4 lean: clockify_fix_entry {"entry_id":"<id>"} needs project (offered by clockify_review_week as next)
- N12 lean: clockify_fix_entry {"entry_id":"<id>"} needs project (offered by clockify_review_week as next) (150 times)

## Known defects

| id | defect | runs |
|---|---|---|
