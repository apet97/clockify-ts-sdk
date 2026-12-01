# Formal verification

Use the [verification skill](../.claude/skills/verify-clockify-invariants/SKILL.md) to run the bounded TLA+ checks, interpret a counterexample and reconcile source drift. Its [coverage record](../.claude/skills/verify-clockify-invariants/references/coverage.md) explains how the SDK request lifecycle, request links, composition, CLI batch, API-key verification, guarded confirmation, read-only deployments, write recovery and HTTP drain map to the implementation. The models carry no comments: the runner pins the source fragments that each action encodes and labels them.

`make formal-verify` runs the current-code suite. The runner needs Java 11+ and the pinned TLC jar. A missing jar produces installation instructions. Set `TLA2TOOLS_JAR` to use a local jar at another path; an explicit override with a different digest produces a warning.

Use `node formal/verify.mjs --help` for the optional deep suite, run selection, coverage table and exit codes. A default or mutant suite can check the models while the old source pin is still in place. Source drift keeps the gate red until the review is recorded.
