# Contributing

The repository holds three npm packages: the SDK in `wrapper/`, the CLI in `cli/` and the
MCP server in `mcp/`. The SDK core is generated from the OpenAPI file in `spec/corrected/`.

## Build and test

You need Node 22.13 or later. Nothing here needs Docker or Clockify credentials.

```bash
git clone https://github.com/apet97/clockify-ts-sdk.git
cd clockify-ts-sdk
npm ci
make sdk-codegen       # generates the SDK core
npm run build
npm test
CLOCKIFY_API_KEY='' CLOCKIFY_WORKSPACE_ID='' make contract-gates   # the offline checks CI runs
```

`make help` lists every other target.

## Edit-verify loop (for AI maintainers too)

1. **While editing:** `npm run verify:quick`. It reads the changed files (working tree against
   `HEAD` plus untracked files; `npm run verify:quick -- --base <ref>` for a branch, or
   `-- <paths>`) and runs only what they can affect: every test that imports a changed file
   (directly or through other files, stopping at widely imported files such as
   `wrapper/index.ts`), tests named after it or naming it in a spawn, the incremental type-check
   of each touched package, and the checks the paths select (`model:check` and `model:drift`
   for `spec/model`, `spec/corrected` and the generators, the codegen drift check for the
   OpenAPI input, doc links, `llms.txt` and README tables for Markdown). `-- --dry-run` prints
   the plan, `-- --deep` follows imports through the widely imported files too. Effects through
   a built package (the CLI and MCP server import the SDK's `dist/`) are left to the full run.
2. **Before a push:** `npm run verify:full`. It runs codegen and the four package builds, then
   the SDK, CLI, MCP and testkit tests, `model:test`, `type-check`, `make contract-gates` and
   `make formal-verify` as concurrent lanes, with one line per lane and each log in
   `node_modules/.cache/verify-full/`. Inside it, a package build or `model:drift` whose inputs
   did not change since its last clean run here is skipped (`VERIFY_BUILD_CACHE=1`); every test
   still runs. `npm test` and `make contract-gates` keep working on their own. After a change to
   a source that `formal/reviewed-source.pins` lists, review the change against the TLA+ model
   that `node formal/verify.mjs --pins` names, then run `node formal/verify.mjs --pin`; CI fails
   on drift.
3. **The push:** `scripts/ship.sh`. It pushes `HEAD` to `main` only when `origin/main` is an
   ancestor, never with force, then waits for every CI run of that commit and prints the jobs and
   steps that failed. It names three failures that do not come from the commit: a job that got
   no runner, a failed Pages deploy, and an npm `ETARGET` on a package published minutes ago.
   Run it again on the same commit to follow a rerun.

On a busy machine, `VERIFY_MAX_WORKERS=2 npm run verify:quick -- --serial` caps the test
workers and runs one step at a time.

Measured on 2026-12-19 (8 cores, other jobs holding the load average at 120-310, so a quiet
machine is several times faster): a one-file change took 2 s in `scripts/`, 21 s in `testkit/`
and 2-4 minutes in `wrapper/`, `cli/` or `mcp/` (most of it vitest start-up and the
incremental type-check); each run failed on a planted bug in that file. At the same load the
serial suite did not finish in 45 minutes: `model:test` alone took 7.6 minutes and the first
three commands of `make contract-gates` 20 minutes.

## Propose a change

1. Open an issue first for anything larger than a fix, so the approach can be agreed.
2. Do not edit `wrapper/src/**`: it is generated. Change the spec or the generator in
   `scripts/generate-sdk-from-openapi.mjs`, then run `make sdk-codegen`.
3. Add a test that fails without your change, and add a line to the `CHANGELOG.md` of each
   package you change.
4. Use [Conventional Commits](https://www.conventionalcommits.org/), one change per commit,
   and open a pull request. CI must pass.

Never commit `CLOCKIFY_API_KEY`, `CLOCKIFY_WORKSPACE_ID` or any other secret. Tests that call
the live API create and delete records, so run them only in a workspace you can throw away.

For security issues follow [SECURITY.md](./SECURITY.md) instead of opening an issue.
