# Twin baseline and API contract comparison

Maintainer detail for the twin baseline and `spec:decompose`. The [root README](../../README.md#repository-checks) lists the user-facing repository checks.

## Twin baseline

Run `npm run twin:baseline:test` to check how recorded responses are scored.
A match requires the same HTTP status and retained response shape, including array
lengths and the type of every item. A missing recorded body earns no credit except
for a confirmed 204. A score describes the recorded fields only. The
recorder and operation determine the field vocabulary. Probe summaries such as
list lengths and report totals retain less evidence than full responses. An
unexpected field in the vocabulary counts as a difference, even when the probe
may have discarded that field. This makes the baseline conservative.
The local report lists shape differences as reason and JSON pointer pairs for
each unsealed reply. It splits pure extra-field mismatches at the last recorder
vocabulary change. These rows must also agree on HTTP status and on any recorded
code and Last-Page value. The summary lists files lacking extended keys as counts
by probe across the full inventory, without splitting by pool. The tag `after-unknown-outcome` identifies later requests in a recording
after a request without a recorded HTTP outcome. Neither diagnostic changes a score.
A missing settings profile, invalid UTC timestamp or invalid role makes the recording unusable and
stops measurement. A valid context the emulator cannot represent is a mismatch.
When a probe selected its own fixtures or the projection cannot be distinguished
from a fixture-specific one, the report marks that body as withheld. The status
still counts. A changed stored request is sent as recorded and flagged in the report.
A rewrite can earn a match only when its source citation shows that the body
was fixed before sending. Uncited or changed source lines cap an otherwise
matching row at `request-rewritten-by-probe`. Status or shape mismatches remain
mismatches. A recording outside the declared vocabulary stops the measurement.

When editing probes in `scripts/live`, check `scripts/twin/probe-writes.mjs`.
The baseline tests check its source locations for assignments to stored responses
and request bodies. Register each new projection, including its request selector,
or record why the regular projection still applies.

Run `npm run twin:baseline` to measure the emulator against the pinned corpus.
This offline command writes `output/twin-baseline.json` and a Markdown summary.
Exit zero means measurement finished. Exit 2 means a measurement error. The result always has `fidelityPass: false`.
The ceiling counts rows with independent evidence for status and shape.
[Baseline history](../twin-baseline-history.json) records the measurements,
input and output hashes, including the sealed pool counts. Reproduce each
measurement by running the command at its recorded commit. The output hash
covers the full JSON file including the final newline. Run
`npm run twin:baseline:history` on the preparation branch to repeat the current
measurement and compare its full JSON digest, sealed and total counts with the
latest entry. Add an entry after two identical runs at the commit that changed
the report. Verification leaves the tracked history unchanged. The original
decision used the first measurement. Later measurements excluded context
supplied by the reply itself, then bodies selected using probe fixtures.
The denominator includes historical HTTP statuses that lack concrete requests.
Owner workspace reads supply their own context and cannot earn credit. The
summary also shows how many would match including those reads, along with
error code and Last-Page disagreements. Held-out and unclassified pools report
counts only. For the other pools, the index is zero-based within each file. Each result names the status and
shape comparison, any withheld evidence, the emulator's evidence label and the
number of keys dropped from its response. No request or response bodies are saved.

Only a successful local POST returning 201 and a top-level ID can translate
a recorded ID in later calls. Profiles and roles change caller context on the
same workspace. Unsupported switches, including a changed primary owner profile,
count as mismatches. Default emulator fixtures can affect the starting state.
No recorded outcome supplies missing state after a mismatch.

## Inspect API contract changes

Run `npm run spec:decompose` at the repository root. The structural comparison
pairs the 175 operations in the pinned documents and writes
`output/spec-decompose.json` with both hashes, operation names and wire
differences grouped by official JSON pointer. A use records the local pointer
and the path in the normalized operation. A new parameter gets an append slot
after the existing parameters. Large objects are identified by canonical JSON
hash and byte length. Scalar choices stay explicit for set comparisons. The structural stage alone establishes no correction.
Each operation lists checked facets, unavailable reasons and violations for
both documents. Evidence for a change includes up to three recorded row
references per outcome. Counts cover all occurrences by row, including cases
where both documents failed. Historical rows only check status or code.
After the citable comparison, a separate scan counts checked facets on
each side per reserved row. Only aggregate counts for the two pools leave
the scan. A successful check under one contract never cancels a violation
under the other.

For each variant, `unseen` counts rows that did not exercise the changed
part. `noRows` marks an operation with no citable recordings. A regularity
requires at least one applicable row, with no counterexample. It is not a
server requirement. An example can support allowing a new representation
without making it the only valid one. Each local exception identifies the
helper or test and the missing probe in `spec/evidence/wire-sources.json`.
Provisional drops still require regeneration and consumer checks.

When more than 1,000 differences are undecided (deviations and provisional
drops), the same run also writes `output/spec-decompose-by-resource/`: one
file per resource, the first literal path segment after the workspace, with
each undecided difference and its uses, plus `index.json` with the counts.
A difference used by several resources appears under each, with `sharedWith`.
The split only regroups the report for independent source inspection; it
never changes a disposition.

Run `npm run spec:decompose:check` to compare a freshly computed report
with the totals and digests in `spec/evidence/wire-counts.json`. It also
checks a previous output file when present. The citable digest excludes
the reserved totals. Inspect the complete report before changing a pin.
Use `npm run model:test` for the offline comparison tests.
