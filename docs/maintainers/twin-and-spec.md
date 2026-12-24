# Recordings, twin baseline and API contract comparison

Maintainer detail. The [root README](../../README.md#development) lists the commands of a checkout.

## Make a recording

You need the developer workspace, whose ID `scripts/live/developer-recording.mjs` pins, and an API key of a person for each role that you record. `whole-reply-probe.mjs` refuses any other workspace. Before it starts, it compares the role of each key with the workspace.

1. Put the keys into the environment: `CLOCKIFY_OWNER_API_KEY`, `CLOCKIFY_ADMIN_API_KEY`, `CLOCKIFY_TEAM_MANAGER_API_KEY`, `CLOCKIFY_PROJECT_MANAGER_API_KEY` and `CLOCKIFY_REGULAR_MEMBER_API_KEY`. `whole-reply-probe.mjs` needs all of them except the project manager's. Other probes use other keys and names: read the header of a probe before you run it.
2. Add your requests as a topic to one of the `scripts/live/whole-reply-*.mjs` files. Then run it, for example `node scripts/live/whole-reply-probe.mjs <topic> --out spec/evidence/recordings/live-<name>.json`. The probe makes its own records, removes them at the end and masks private text.
3. After an interrupted run, `node scripts/live/whole-reply-probe.mjs --leftovers` lists the records that it left. `--sweep` removes them.
4. To record what a workspace setting changes, use `scripts/live/settings-session.mjs`. Run it with `--baseline` first: it stores the settings as they are, and refuses while the lock exists. Then a person changes the setting. Whoever does that holds the settings lock, a folder: `mkdir -p ~/.clockify-live && mkdir ~/.clockify-live/settings.lock`. `whole-reply-probe.mjs` then waits with its writes. Not every other probe looks for the lock, and `role-access-probe.mjs` does so only when `CLOCKIFY_SETTINGS_LOCK` names it. Remove it with `rmdir` after the setting is back. When several people or checkouts use one computer, set `CLOCKIFY_SETTINGS_LOCK` to the same path for all of them.
5. Run `npm run evidence:register`, then `npm run regenerate`.

## Twin baseline

`npm run twin:baseline` measures the emulator against the pinned recordings, offline. It writes `output/twin-baseline.json` and a Markdown summary. Exit 0 means that the measurement ended; exit 2 means a measurement error. The result always has `fidelityPass: false`. `npm run twin:baseline:test` checks how replies are scored.

Scoring:

- A match needs the same HTTP status and the same retained response shape, array lengths and the type of each item included. A missing recorded body earns no credit, except for a confirmed 204.
- A score describes the recorded fields only; the recorder and the operation set the field vocabulary. A probe summary, such as a list length or a report total, keeps less than a full reply. A field of the vocabulary that the recording lacks counts as a difference, also if the probe can have discarded it, so the baseline is conservative.
- The ceiling counts rows with independent evidence for status and shape. The denominator includes historical HTTP statuses that have no concrete request. Owner workspace reads supply their own context and earn no credit; the summary also shows the count with these reads, and the disagreements of error code and `Last-Page`.
- If a probe selected its own fixtures, or its projection cannot be told apart from a fixture-specific one, the report marks the body as withheld; the status still counts. A changed stored request is sent as recorded and flagged. A rewritten row can match only if its source citation shows that the body was fixed before sending; an uncited or changed source line caps it at `request-rewritten-by-probe`. A status or shape mismatch stays a mismatch.
- Only a successful local POST with status 201 and a top-level ID translates a recorded ID in later calls. The one exception is a payment: the reply to a new one is its invoice, and the recorder withholds a list of payments, so the first request that names a payment takes the only one that the emulator holds for that invoice. With two payments, or if that one already stands for another recorded ID, nothing is translated. Profiles and roles change the caller context on the same workspace. An unsupported switch, a changed primary owner profile included, counts as a mismatch. Default emulator fixtures can affect the start state, and no recorded outcome supplies state after a mismatch.
- A missing settings profile, an invalid UTC timestamp or an invalid role makes the recording unusable and stops the measurement, and so does a recording outside the declared vocabulary. A valid context that the emulator cannot represent is a mismatch.

The report lists shape differences as pairs of reason and JSON pointer for each unsealed reply. It separates pure extra-field mismatches at the last change of the recorder vocabulary; these rows must also agree on HTTP status and on any recorded code and `Last-Page` value. The summary counts files without extended keys by probe across the full inventory. The tag `after-unknown-outcome` marks requests that follow a request without a recorded outcome. Neither diagnostic changes a score. Held-out and unclassified pools report counts only; for the other pools the row index is zero-based in each file. No request or response body is saved.

When you edit a probe in `scripts/live`, check `scripts/twin/probe-writes.mjs`: the baseline tests check its source locations for assignments to stored replies and request bodies. Register each new projection with its request selector, or record why the regular projection still applies.

[Baseline history](../twin-baseline-history.json) has the measurements of 18 and 19 December 2026, each with its input and output hashes and the sealed pool counts. To reproduce one, run `npm run twin:baseline` at its commit; the output hash covers the full JSON file with the final newline. No command compares today's twin with the last entry, because many recordings have been added since. `node scripts/emulator-agreement.mjs --check` compares the twin with the [present recordings](../emulator-agreement.md) and fails when it disagrees with them more often than before.

## Held-out recordings

`npm run twin:measured` replays the measured recordings of the developer workspace and prints how many rows get Clockify's status, code and message. One recording in four is held out, by a hash of its file name (`scripts/twin/split.mjs`). The held-out score has three lines:

- **Named by a module:** a hand-written module of the emulator names the recording. Its rule was written with the recording in view, so this score does not check it.
- **Named only by a test:** a test in `testkit/test/` names the recording. The rule that the test checks can come from it.
- **Named by none:** no hand-written module and no test names the recording.

A pattern such as `write-errors-*.json` names each file that it fits. A citation that goes away does not make a recording unseen: `scripts/twin/held-out-named.json` keeps each held-out recording that was named once in its group. When you name a new one, add it to that file. `node scripts/twin/split.mjs` prints the counts of the [live agreement](#live-agreement) for the same groups.

Generated tables and the behaviour model read every recording, so none of these lines is a check on unseen requests. That check is the sealed walk: see "Nobody reads a sealed set" in [AGENTS.md](../../AGENTS.md).

## Sealed walk

A generated walk reads some rows as context, and the twin starts from these rows alone (`scripts/twin/seed.mjs`): the workspace as each role reads it, the custom fields of time entries and of people, and the list of people. After the first entry of a role, the walk also reads the profile of that role's user, because only a profile shows on which day the week of a person starts. When the twin is wrong because it was never told a fact about the workspace, add a context row to the walk (`scripts/sealed/live-walk.mjs`).

When you change how a walk is replayed (`scripts/twin/seed.mjs`, `scripts/sealed/replay-walk.mjs`), the same twin must give the same results for a recorded walk. Otherwise the first-contact scores in `spec/evidence/sealed-scores.json` cannot be compared with those of later sets. On 22 December 2026 the replay learned to read the profiles. A hash of all results was the same before and after for `set-001` (2,719 rows) and for `set-002` (5,229 rows), so both scores stand.

## Live agreement

`node scripts/twin/live-agreement.mjs --check` replays the recordings in `spec/evidence/recordings/` through the twin and compares the status, the refusal and every value of each reply with Clockify's. `make testkit-check` runs it. `spec/evidence/live-agreement.json` has the counts of each recording, the indexes of its wrong rows, and the reasons for the differences that may stay.

- **Live recordings (`live-*.json`):** the recorder kept whole replies. Each group of differences needs a reason of its own. That holds also for a row after a write that the twin did not take as Clockify did: the output names that write, but it can be innocent.
- **Older recordings:** many probes kept only some fields of a reply, or a hash or a count of it. The check compares what the probe kept (`keptBy` in the script). A reason in `reasons` covers whole recordings. `unexplained` is the number of recordings with differences that nobody has explained yet. It can only fall.

The check fails when a row that was right is wrong, when a group of differences in a live recording has no reason, when more older recordings than `unexplained` have differences without a reason, when a reason has no row any more, and when a recording is not in the file. A 501 in place of a wrong answer does not fail, because the twin then says that it does not know. A 501 in place of a right answer fails. The message shows the row, the request and both answers. Then:

- **A row got worse.** Repair the twin. `--write` keeps the old count, so the check stays red.
- **A group has no reason.** Repair the twin, or paste the entry that the message prints into `groups` and write the reason. A reason says why no rule can exist, and names the rows that show it: Clockify gives the same request two answers, no request shows the state that decides, or the recorder made the difference. "The twin does not do this" is no reason. One entry can cover several fields: make `field` a list.
- **An answer got better.** `--write` takes the better counts and drops the reasons without a row.
- **A recording is new or was recorded again.** `npm run evidence:register` enters it in the ledger, and `npm run regenerate` then stops here. `--accept <recording>` takes its counts as they are, worse ones too, so use it only for this. Then run `npm run regenerate` again. An entry that is there already covers the new rows of its group too: check that its reason is true for them.

Some values say nothing about the twin, such as a masked name or a colour that Clockify chose. `skipped` in the script names each such rule. A row is not scored when it leaves nothing to compare, for example when the probe kept a hash of the reply. A row after a write that the twin did not take as Clockify did is an effect of it: it counts, but the reason belongs to the write. A held-out recording (`scripts/twin/split.mjs`) gives counts only. These counts do not say how the twin does on unseen cases: most live recordings have a name that was chosen so that they are not held out, and [rules can cite a held-out one](#held-out-recordings).

## Inspect API contract changes

`npm run spec:decompose` compares the 175 operations of the two pinned documents and writes `output/spec-decompose.json`: both hashes, the operation names and the wire differences, grouped by official JSON pointer.

- A use records the local pointer and the path in the normalized operation. A new parameter gets an append slot after the existing ones. A large object is identified by its canonical JSON hash and byte length; scalar choices stay explicit for set comparisons. The structural stage alone establishes no correction.
- Each operation lists the checked facets, the reasons that a facet is unavailable and the violations of both documents. A change cites up to three recorded rows per outcome. Counts cover all occurrences by row, also where both documents failed. Historical rows check only status or code.
- After the citable comparison, a separate scan counts the checked facets of each side per reserved row. Only the aggregate counts of the two pools leave the scan. A check that passes under one contract never cancels a violation under the other.
- For each variant, `unseen` counts the rows that did not exercise the changed part, and `noRows` marks an operation with no citable recordings. A regularity needs at least one applicable row and no counterexample; it is not a server requirement. An example can support a new representation without making it the only valid one.
- Each local exception names the helper or test and the missing probe in `spec/evidence/wire-sources.json`. A provisional drop still needs regeneration and consumer checks.

With more than 1,000 undecided differences (deviations and provisional drops), the run also writes `output/spec-decompose-by-resource/`: one file per resource (the first literal path segment after the workspace) with each undecided difference and its uses, and `index.json` with the counts. A difference of several resources is in each, with `sharedWith`. The split never changes a disposition.

`npm run spec:decompose:check` compares a new computation with the totals and digests in `spec/evidence/wire-counts.json`, and also checks an earlier output file if present. The citable digest excludes the reserved totals. Read the full report before you change a pin. `npm run model:test` has the offline comparison tests.
