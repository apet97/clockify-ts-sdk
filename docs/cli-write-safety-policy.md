# CLI Write Safety Policy

The CLI is a scriptable operator surface. It must not surprise users
with hidden prompts, implicit workspace changes, or vague success
messages. Safety comes from explicit arguments, stable JSON, clear exit
codes, and receipts that can be logged by automation.

## Rules

1. CLI writes stay non-interactive.

   Do not add prompt-only confirmation to write commands. Shell scripts,
   CI probes, and local operators need deterministic exits. If a future
   command needs a confirmation guard, it should be an explicit flag or
   dry-run option, not a blocking prompt.

2. Destructive resource commands must be explicitly scoped.

   Delete/remove commands must require an explicit `<id>` argument and
   print a success receipt naming the deleted resource. No destructive
   command may infer a target from a name search alone. The raw `api`
   command is conservatively classified as destructive because its single
   leaf permits `DELETE`; its explicit API path is the target boundary.
   `operations call` and `batch` are destructive for the same reason. They
   take an operation by its exact name, and they check every input against
   its schema before the first request.

3. Create commands must return identifiers.

   Creation commands must print at least the new object ID in JSON mode
   and a concise human-readable receipt otherwise.

4. Write JSON is receipt-shaped.

   In `--json` and `--output ndjson`, successful writes include `ok`,
   `action`, `entity`, `ids`, `changed`, `warnings`, and `next` fields.
   Legacy top-level fields such as `id` remain so simple shell scripts do not
   break.

5. High-risk writes need wording in the README.

   Invoice, scheduling, webhook, time-off, timer, and delete commands
   must be visible in `cli/README.md` so users can review side effects
   before running them.

6. Errors must stay machine-readable.

   `--json` errors must include stable error codes and recovery hints.
   Usage errors must keep the documented exit-code contract.

7. `local` commands never write to Clockify.

   They change only this machine: the keychain, the rc file, an agent's
   skill directory, or a loopback address. `auth login` reads from Clockify
   to check a key before it keeps it. `auth exec` runs the program it is
   given; what that program does is not this command's risk class.

8. A key is never an argument and never in a file.

   `auth login` reads it from stdin or a hidden prompt, passes it to the OS
   keychain on stdin, and fails closed where there is no keychain. The
   keychain account contains the host, so a stored key is not found for
   another one.

9. A batch reports every row and applies none twice.

   All rows are checked before the first request. A row is sent again only
   after a 429, which changed nothing. A write whose outcome is unknown
   stops the batch, and its result says to read the record back. An
   interrupt lets the requests in flight finish and reports the rest as
   skipped. A second one gives the requests in flight up and ends the batch
   although nobody reads its output. `formal/cli/BatchRun.tla` states these
   rules and checks them.

## Required proof

- `make cli-write-safety` checks the contract in this file.
- The gate walks the real Commander tree and runs success/failure proofs
  for every mutating leaf; it does not infer safety from source markers.
- `make cli-contract` checks that `docs/cli-commands.json` names every
  command, flag and global flag, and that every command shows examples.
- `make perfect-fast` and `make perfect-full` include both gates.
