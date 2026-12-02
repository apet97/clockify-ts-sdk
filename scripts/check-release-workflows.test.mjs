import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { releaseWorkflowProblems, releaseWorkflows } from "./check-release-workflows.mjs";

const read = ({ path }) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const guard = "        if: github.event_name == 'push' && github.ref_type == 'tag'\n";
const step = (lines) => `      - name: Extra\n${lines.map((line) => `        ${line}\n`).join("")}`;
const insertStep = (...lines) => (text) =>
    text.replace("      - name: Initialize release receipt\n", `${step(lines)}$&`);
const appendRun = (line) => (text) => text.replace("run: npm ci\n", `run: |\n          npm ci\n          ${line}\n`);
const swap = (from, to) => (text) => text.replace(from, to);
const without = (command) => (text) =>
    text
        .split("\n")
        .map((line) => {
            const active = line.trim().replace(/^run: /, "");
            return active === command || active.startsWith(`${command} `) ? line.replace(active, "true") : line;
        })
        .join("\n");

// The commands that block a release, listed apart from the table of the check, so that dropping one from the table
// and from the workflow together still fails here.
const blocking = [
    'if ! git merge-base --is-ancestor "$GITHUB_SHA" refs/remotes/origin/main;',
    "node scripts/release-state.mjs init",
    "make sdk-codegen",
    "make sdk-codegen-drift sdk-codegen-test",
    "make contract-gates",
    "make release-proof",
    "node scripts/release-publish.mjs",
    '--local-integrity "$LOCAL_INTEGRITY"',
    "node scripts/release-attestation.mjs",
];
const releaseBlocking = {
    sdk: [
        ...blocking,
        "--legacy-peer-deps --no-audit --no-fund",
        "npm sbom --package-lock-only --omit=dev",
        'test -s "$SBOM_PATH"',
        'if node scripts/registry-smoke.mjs sdk --version "$PACKAGE_VERSION" --timeout-ms',
        'test -s "$RUNNER_TEMP/sbom-${PACKAGE_VERSION}.spdx.json"',
    ],
    cli: [
        ...blocking,
        "npm run build -w clockify-sdk-ts-115",
        'if node scripts/registry-smoke.mjs cli --version "$PACKAGE_VERSION" --timeout-ms',
    ],
    mcp: [
        ...blocking,
        'npm view "clockify-sdk-ts-115@${SDK_VERSION}" version > /dev/null',
        "npm run lint -w @apet97/clockify-mcp-115",
        "make mcp-tool-manifest-drift mcp-write-safety mcp-contract",
        "node scripts/check-npm-audit.mjs",
        "make mcpb-validate",
        "make mcpb-smoke",
        "make secret-hygiene",
        'test -s "mcp/clockify115-mcp-${MCP_VERSION}.mcpb"',
        'test -s "mcp/clockify115-mcp-${MCP_VERSION}.spdx.json"',
        'if node scripts/registry-smoke.mjs mcp --version "$MCP_VERSION" --timeout-ms',
    ],
};

function blocks(text) {
    const [head, ...rest] = text.split(/^(?= {6}- name: )/m);
    return { head, steps: rest };
}

function rejects(spec, text, edited, message, label) {
    assert.notEqual(edited, text, `the edit did not change ${spec.path}: ${label}`);
    const problems = releaseWorkflowProblems(edited, spec);
    assert.ok(problems.some((problem) => message.test(problem)), `${label}\n${problems.join("\n")}`);
}

for (const [kind, spec] of Object.entries(releaseWorkflows)) {
    const text = read(spec);
    const { head, steps } = blocks(text);
    const join = (list) => head + list.join("");

    test(`${kind}: the workflow passes`, () => {
        assert.deepEqual(releaseWorkflowProblems(text, spec), []);
    });

    test(`${kind}: every command that blocks the release is required`, () => {
        for (const command of releaseBlocking[kind]) rejects(spec, text, without(command)(text), /must run/, command);
    });

    test(`${kind}: a comment that names a command is not the command`, () => {
        for (const line of ["# npm publish", "true # npm publish"]) {
            const edited = appendRun(line)(text);
            assert.notEqual(edited, text);
            assert.deepEqual(releaseWorkflowProblems(edited, spec), []);
        }
    });

    test(`${kind}: every step is required, in its place`, () => {
        for (const { name } of spec.steps) {
            const index = steps.findIndex((block) => block.startsWith(`      - name: ${name}\n`));
            assert.ok(index >= 0, name);
            const others = steps.filter((_, position) => position !== index);
            rejects(spec, text, join(others), /missing/, `without ${name}`);
            const place = spec.steps.findIndex((entry) => entry.name === name);
            const moved = place === 0 ? [...others, steps[index]] : [steps[index], ...others];
            rejects(spec, text, join(moved), /out of order/, `moved ${name}`);
        }
    });

    test(`${kind}: every line of a step is required once, and a comment or a mask does not replace it`, () => {
        for (const { name, is, runs = is?.split("\n") ?? [] } of spec.steps) {
            const index = steps.findIndex((block) => block.startsWith(`      - name: ${name}\n`));
            for (const wanted of runs) {
                const exact = wanted.replace(/ \.\.\.$/, "");
                const lines = steps[index].split("\n");
                const at = lines.findIndex((line) => line.trim().replace(/^run: /, "").startsWith(exact));
                assert.ok(at >= 0, `${name}: ${wanted}`);
                for (const replacement of ["true", `# ${exact}`, `true # ${exact}`, `echo '${exact}'`]) {
                    const block = lines.with(at, lines[at].replace(lines[at].trim().replace(/^run: /, ""), () => replacement));
                    rejects(spec, text, join(steps.with(index, block.join("\n"))), /must run/, `${name}: ${replacement}`);
                }
                if (!lines[at].includes("run: ")) {
                    const twice = lines.toSpliced(at, 0, lines[at]);
                    rejects(spec, text, join(steps.with(index, twice.join("\n"))), /must run/, `${name}: twice ${exact}`);
                }
                if (exact !== wanted) continue;
                const masked = lines.with(at, `${lines[at]} || true`);
                rejects(spec, text, join(steps.with(index, masked.join("\n"))), /must run/, `${name}: masked ${exact}`);
            }
        }
    });

    test(`${kind}: the lines of a step are required in their order`, () => {
        for (const { name, runs = [] } of spec.steps) {
            const index = steps.findIndex((block) => block.startsWith(`      - name: ${name}\n`));
            const lines = steps[index].split("\n");
            const places = runs.map((wanted) => lines.findIndex((line) => line.trim().startsWith(wanted.replace(/ \.\.\.$/, ""))));
            for (const [order, place] of places.entries()) {
                if (order === 0) continue;
                const before = places[order - 1];
                const [first, second] = [lines[before].trim(), lines[place].trim()];
                const swapped = lines
                    .with(before, lines[before].replace(first, () => second))
                    .with(place, lines[place].replace(second, () => first));
                rejects(spec, text, join(steps.with(index, swapped.join("\n"))), /must run/, `${name}: ${runs[order]}`);
            }
        }
    });

    for (const [title, edit, message] of [
        ["a name of its own", swap(/^name: .*/, "name: Release"), /must be named/],
        ["no manual trigger", swap("on:\n", "on:\n  workflow_dispatch: {}\n"), /only by pushed tags/],
        ["no branch trigger", swap("    tags:\n", "    branches: [main]\n    tags:\n"), /only by pushed tags/],
        ["no broader tag", swap(spec.tag, "*"), /only by pushed tags/],
        ["no second job", (all) => `${all}\n  other:\n    runs-on: ubuntu-latest\n    steps: []\n`, /only job/],
        ["no condition on the job", swap("    runs-on:", "    if: always()\n    runs-on:"), /job must not have a condition/],
        ["trusted publishing", swap("id-token: write", "id-token: read"), /id-token/],
        ["the pushed-tag condition of each write", swap(guard, "        if: github.ref_type == 'tag'\n"), /wrong condition/],
        ["the condition on the step, not in its environment", swap(/( {8}if: github[^\n]*\n)( {8}working-directory: \.\n)( {8}env:\n)/, "$2$3  $1"), /wrong condition/],
        ["no condition on another step", insertStep("if: always()", "run: 'true'"), /wrong condition/],
        ["the token variable of the publish step", swap("          NODE_AUTH_TOKEN:", "          NODE_TOKEN:"), /wrong environment/],
        ["a finalizer that always runs", swap("        if: always()\n", ""), /wrong condition/],
        ["no ignored failure", insertStep("continue-on-error: true", "run: 'true'"), /continue on error/],
        ["unique step names", (all) => all.replace(/ {6}- name: Upload release receipt[\s\S]*$/, "$&$&"), /name of its own/],
        ["root commands at the root", insertStep("working-directory: cli", "run: make help"), /working-directory/],
        ["no unguarded npm publish", insertStep("run: npm publish"), /limited to pushed tags/],
        ["no unguarded publish helper", insertStep("working-directory: .", "run: node scripts/release-publish.mjs"), /limited to pushed tags/],
        ["no unguarded GitHub write", insertStep("run: gh api --method POST x"), /limited to pushed tags/],
        ["no unguarded dist-tag", insertStep("run: npm dist-tag add x"), /limited to pushed tags/],
        ["no tag move", insertStep("run: git push origin x"), /must not move tags/],
        ["immutable actions", swap(/actions\/checkout@[0-9a-f]{40}.*/, "actions/checkout@v7"), /pinned to a commit/],
        ["the full commit of an action", swap(/(actions\/checkout@[0-9a-f]{7})[0-9a-f]{33}/, "$1"), /pinned to a commit/],
        ["immutable actions in flow style", swap("    steps:\n", "    steps:\n      - { name: X, uses: actions/cache@v4 }\n"), /pinned to a commit/],
        ["full history", swap("fetch-depth: 0", "fetch-depth: 1"), /full history/],
        ["no persisted credentials", swap("persist-credentials: false", "persist-credentials: true"), /persist credentials/],
        ["the exact Node version", swap('node-version: "22.13.0"', 'node-version: "22"'), /22\.13\.0/],
        ["a Node setup", swap(/ {6}- name: Setup Node[\s\S]*?\n\n/, ""), /setup-node is missing/],
        ["the approved upload action", swap(/upload-artifact@[0-9a-f]{40}/, `upload-artifact@${"0".repeat(40)}`), /approved commit/],
        ["only the receipt upload", insertStep(`uses: actions/upload-artifact@${"0".repeat(40)}`), /only the receipt/],
        ["a receipt that must exist", swap("if-no-files-found: error", "if-no-files-found: warn"), /receipt is missing/],
        ["one exact artifact", insertStep("working-directory: .", "run: npm pack -w x"), /packed exactly once/],
        ["a step summary", (all) => all.replaceAll("$GITHUB_STEP_SUMMARY", "/dev/null"), /step summary/],
        ["no remote integrity in the workflow", appendRun("echo ${REMOTE_INTEGRITY:-$LOCAL_INTEGRITY}"), /remote integrity/],
        ["a timeout for the registry smoke", swap(" --timeout-ms 120000", " --retries 0"), /must run/],
        ["the manifest version for the registry smoke",appendRun('node scripts/registry-smoke.mjs x --version "$GITHUB_REF_NAME"'), /manifest version/],
        ["no proof-only state", appendRun("node scripts/release-state.mjs proof-only"), /proof_only/],
        ["receipt commands that can fail", appendRun("node scripts/release-state.mjs fail || true"), /must not be masked/],
        ["no publication record outside the helper", appendRun("node scripts/release-state.mjs publish --mode x"), /only the publish helper/],
        ["no wildcard artifact", appendRun("ls mcp/clockify115-mcp-*.mcpb"), /wildcard/],
        ["no live credentials", appendRun("echo ${{ secrets.CLOCKIFY_API_KEY }}"), /live credentials/],
        ["valid YAML", (all) => `${all}\n\t- x`, /invalid YAML/],
    ]) {
        test(`${kind}: requires ${title}`, () => rejects(spec, text, edit(text), message, title));
    }
}
