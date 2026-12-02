#!/usr/bin/env node
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import YAML from "yaml";

const pushedTag = "github.event_name == 'push' && github.ref_type == 'tag'";
const uploadArtifact = "actions/upload-artifact@043fb46d1a93c77aae656e7c1c64a875d1fc6a0a";
const externalWrite =
    /\bnpm\s+publish\b|\bscripts\/release-publish\.mjs\b|\bgh\s+(?:api\b|release\s+(?:create|edit|upload|delete)\b)|\bgit\s+(?:tag|push)\b|\bnpm\s+dist-tag\b/;
const rootCommand = /^(?:make\s|node\s+scripts\/|npm\s+(?:ci|pack\b|run\s.*\s-w|test\s.*\s-w))/m;

const sourceGuard = `
if [ "$GITHUB_EVENT_NAME" != "push" ] || [ "$GITHUB_REF_TYPE" != "tag" ]; then
echo "::error::Release workflow requires a pushed tag"
exit 1
fi
if ! git merge-base --is-ancestor "$GITHUB_SHA" refs/remotes/origin/main; then
echo "::error::Release tag commit $GITHUB_SHA is not reachable from origin/main"
exit 1
fi`.trim();

const generate = ["make sdk-codegen", "make sdk-codegen-drift sdk-codegen-test"];
const setupNode = { name: "Setup Node.js 22.13.0" };
const receipt = { name: "Initialize release receipt", runs: ["node scripts/release-state.mjs init \\"] };
const install = (name) => ({ name, runs: ["npm ci"] });
const source = { name: "Verify release source is on origin/main", is: sourceGuard };
const contracts = { name: "Run release-blocking contract proof", is: "make contract-gates" };
const compatibility = { name: "Run release-blocking compatibility proof", is: "make release-proof" };
const tagVersion = {
    name: "Verify tag matches package version",
    runs: ['if [ "$GITHUB_REF_NAME" = "$TAG_VERSION" ] || [ "$PACKAGE_VERSION" != "$TAG_VERSION" ]; then'],
};
const pack = (name) => ({
    name: "Pack exact artifact",
    runs: [
        `npm pack -w ${name} --json ...`,
        'PACKAGE_TARBALL="$PACK_DIR/$PACKAGE_FILENAME"',
        "LOCAL_INTEGRITY=\"$(node -e '",
        'echo "PACKAGE_TARBALL=$PACKAGE_TARBALL"',
        'echo "LOCAL_INTEGRITY=$LOCAL_INTEGRITY"',
        "node scripts/release-state.mjs set-artifact ...",
    ],
});
const publish = (name) => ({
    name,
    if: pushedTag,
    env: { NODE_AUTH_TOKEN: "${{ secrets.NPM_TOKEN }}" },
    runs: [
        "node scripts/release-publish.mjs ...",
        '--version "$PACKAGE_VERSION" ...',
        '--tarball "$PACKAGE_TARBALL" ...',
        '--local-integrity "$LOCAL_INTEGRITY"',
    ],
});
const smoke = (name, target, version) => ({
    name,
    runs: [`if node scripts/registry-smoke.mjs ${target} --version "${version}" --timeout-ms ...`],
});
const attestation = { name: "Check npm provenance/attestation", runs: ["node scripts/release-attestation.mjs ..."] };
const githubRelease = (name, ...assets) => ({
    name,
    if: pushedTag,
    runs: ["if gh release view ...", "gh release edit ...", "gh release create ...", ...assets],
});
const finalize = { name: "Finalize release receipt", if: "always()", runs: ["node scripts/release-state.mjs show ..."] };
const upload = { name: "Upload release receipt", if: "always()" };
const sbom = '"$RUNNER_TEMP/sbom-${PACKAGE_VERSION}.spdx.json"';
const mcpb = '"mcp/clockify115-mcp-${MCP_VERSION}.mcpb"';
const spdx = '"mcp/clockify115-mcp-${MCP_VERSION}.spdx.json"';

// The job has these steps in this order. A step has the lines of `runs` in this order (`...` is
// the rest of a line), or exactly the script in `is`. Only a step with an `if` has a condition.
export const releaseWorkflows = {
    sdk: {
        path: ".github/workflows/release.yml",
        name: "Release clockify-sdk-ts-115 to npm",
        job: "publish",
        tag: "wrapper-v*.*.*",
        steps: [
            setupNode,
            receipt,
            source,
            install("Install workspaces (root)"),
            { name: "Generate and verify the SDK", runs: generate },
            contracts,
            compatibility,
            tagVersion,
            pack("clockify-sdk-ts-115"),
            {
                name: "Generate required SBOM (SPDX JSON)",
                runs: [
                    'tar -xzf "$PACKAGE_TARBALL" -C "$SBOM_DIR"',
                    "--legacy-peer-deps --no-audit --no-fund ...",
                    "npm sbom --package-lock-only --omit=dev ...",
                    'test -s "$SBOM_PATH"',
                    "const described = new Set(sbom.documentDescribes ?? []);",
                    "roots[0].name !== expectedName ||",
                ],
            },
            publish("Publish to npm (with provenance from publishConfig)"),
            smoke("Post-publish smoke install (shared registry harness)", "sdk", "$PACKAGE_VERSION"),
            attestation,
            githubRelease("Create or update GitHub release (+ attach required SBOM)", `test -s ${sbom}`, "gh release upload ...", `${sbom} ...`, "--clobber"),
            finalize,
            upload,
        ],
    },
    cli: {
        path: ".github/workflows/ci-cli-release.yml",
        name: "Release @apet97/clockify-cli-115 to npm",
        job: "publish",
        tag: "cli-v*.*.*",
        steps: [
            setupNode,
            receipt,
            source,
            install("Install workspaces (root)"),
            { name: "Generate and verify the SDK", runs: [...generate, "npm run build -w clockify-sdk-ts-115"] },
            contracts,
            compatibility,
            tagVersion,
            pack("@apet97/clockify-cli-115"),
            publish("Publish to npm (with provenance from publishConfig)"),
            smoke("Registry smoke", "cli", "$PACKAGE_VERSION"),
            attestation,
            githubRelease("Create or update GitHub release"),
            finalize,
            upload,
        ],
    },
    mcp: {
        path: ".github/workflows/ci-mcp-release.yml",
        name: "Release @apet97/clockify-mcp-115 to npm",
        job: "proof-and-release",
        tag: "mcp-v*.*.*",
        steps: [
            setupNode,
            receipt,
            source,
            install("Install workspaces"),
            {
                name: "Verify package, manifest, tag, and SDK peer",
                runs: [
                    `MCP_PACKAGE_NAME="$(node -p "require('./mcp/package.json').name")"`,
                    `MANIFEST_NAME="$(node -p "require('./mcp/manifest.json').name")"`,
                    `MANIFEST_VERSION="$(node -p "require('./mcp/manifest.json').version")"`,
                    'if [ "$MCP_VERSION" != "$MANIFEST_VERSION" ]; then',
                    'TAG_VERSION="${GITHUB_REF_NAME#mcp-v}"',
                    'if [ "$GITHUB_REF_NAME" = "$TAG_VERSION" ] || [ "$MCP_VERSION" != "$TAG_VERSION" ]; then',
                    'npm view "clockify-sdk-ts-115@${SDK_VERSION}" version > /dev/null',
                ],
            },
            { name: "Generate and verify the SDK", runs: [...generate, "npm run build -w clockify-sdk-ts-115"] },
            {
                name: "Run full MCP gates",
                runs: [
                    "npm run lint -w @apet97/clockify-mcp-115",
                    "npm run type-check -w @apet97/clockify-mcp-115",
                    "npm test -w @apet97/clockify-mcp-115",
                    "npm run build -w @apet97/clockify-mcp-115",
                    "make mcp-tool-manifest-drift mcp-write-safety mcp-contract",
                    "npm pack --dry-run -w @apet97/clockify-mcp-115",
                ],
            },
            contracts,
            compatibility,
            {
                name: "Audit production dependencies (governed exceptions)",
                runs: ["node --test scripts/check-npm-audit.test.mjs", "node scripts/check-npm-audit.mjs"],
            },
            {
                name: "Build and validate MCPB and SPDX assets",
                runs: [
                    "make mcpb-validate",
                    "make mcpb-smoke",
                    "make secret-hygiene",
                    `test -s ${mcpb}`,
                    `test -s ${spdx}`,
                ],
            },
            pack("@apet97/clockify-mcp-115"),
            publish("Publish to npm"),
            smoke("Registry smoke", "mcp", "$MCP_VERSION"),
            attestation,
            githubRelease("Create or update GitHub release", "gh release upload ...", `${mcpb} ...`, `${spdx} ...`, "--clobber"),
            finalize,
            upload,
        ],
    },
};

const activeRun = (step) =>
    typeof step?.run !== "string"
        ? ""
        : step.run
              .split("\n")
              .map((line) => line.replace(/\s+#.*$/, "").trim())
              .filter((line) => line !== "" && !line.startsWith("#"))
              .join("\n");

const matches = (line, wanted) =>
    wanted.endsWith(" ...") ? line.startsWith(wanted.slice(0, -3)) : line === wanted;

const sameJson = (left, right) => JSON.stringify(left) === JSON.stringify(right);

export function releaseWorkflowProblems(text, spec) {
    let workflow;
    try {
        workflow = YAML.parse(text);
    } catch (error) {
        return [`${spec.path}: invalid YAML: ${error.message}`];
    }
    const problems = [];
    const need = (ok, message) => ok || problems.push(`${spec.path}: ${message}`);

    need(workflow?.name === spec.name, `the workflow must be named ${spec.name}`);
    need(
        sameJson(workflow?.on, { push: { tags: [spec.tag] } }),
        `a publish-capable workflow must be triggered only by pushed tags that match ${spec.tag}`,
    );
    need(sameJson(Object.keys(workflow?.jobs ?? {}), [spec.job]), `the only job must be ${spec.job}`);
    const job = workflow?.jobs?.[spec.job];
    const steps = Array.isArray(job?.steps) ? job.steps : [];
    const runs = steps.map(activeRun);
    const allRuns = runs.join("\n");
    const names = steps.map((step) => step?.name);

    need(job?.if === undefined, "the job must not have a condition");
    need(job?.permissions?.["id-token"] === "write", "the job needs id-token: write for trusted publishing");

    need(new Set(names).size === names.length, "every step needs a name of its own");
    let previous = -1;
    for (const { name, is, env, runs: lines = [] } of spec.steps) {
        const index = names.indexOf(name);
        need(index > previous, `step ${index < 0 ? "is missing" : "is out of order"}: ${name}`);
        previous = Math.max(previous, index);
        if (is !== undefined) need(runs[index] === is, `step must run exactly its canonical script: ${name}`);
        if (env !== undefined) need(sameJson(steps[index]?.env, env), `step has the wrong environment: ${name}`);
        const actual = (runs[index] ?? "").split("\n");
        let next = 0;
        for (const line of lines) {
            const found = actual.flatMap((candidate, at) => (matches(candidate, line) ? [at] : []));
            need(found.length === 1 && found[0] >= next, `step ${name} must run once, in order: ${line}`);
            next = (found[0] ?? -1) + 1;
        }
    }

    const conditions = new Map(spec.steps.map((step) => [step.name, step.if]));
    for (const [index, step] of steps.entries()) {
        const name = step?.name ?? `step ${index + 1}`;
        need(step?.if === conditions.get(name), `step has the wrong condition: ${name}`);
        need(!step?.["continue-on-error"], `step must not continue on error: ${name}`);
        need(
            !rootCommand.test(runs[index]) || step["working-directory"] === ".",
            `step runs a root command and must set working-directory: .: ${name}`,
        );
        need(
            !externalWrite.test(runs[index]) || step.if === pushedTag,
            `external write must be limited to pushed tags: ${name}`,
        );
        if (step?.uses === undefined) continue;
        need(/@[0-9a-f]{40}$/.test(step.uses), `action must be pinned to a commit: ${step.uses}`);
        if (String(step.uses).startsWith("actions/checkout@")) {
            need(step.with?.["fetch-depth"] === 0, "checkout must fetch the full history for the ancestry proof");
            need(step.with?.["persist-credentials"] === false, "checkout must not persist credentials");
        }
        if (String(step.uses).startsWith("actions/setup-node@")) {
            need(step.with?.["node-version"] === "22.13.0", "setup-node must use Node 22.13.0 exactly");
        }
        if (String(step.uses).startsWith("actions/upload-artifact@")) {
            need(step.uses === uploadArtifact, "the receipt upload must use the approved commit");
            need(name === upload.name, `only the receipt may be uploaded: ${name}`);
            need(step.with?.["if-no-files-found"] === "error", "the receipt upload must fail when the receipt is missing");
        }
    }
    for (const action of ["checkout", "setup-node", "upload-artifact"]) {
        need(
            steps.some((step) => String(step?.uses).startsWith(`actions/${action}@`)),
            `actions/${action} is missing`,
        );
    }

    const packs = allRuns.match(/\bnpm\s+pack\b(?![^\n]*--dry-run)/g) ?? [];
    need(packs.length === 1, `the artifact must be packed exactly once, found ${packs.length}`);
    need(allRuns.includes("$GITHUB_STEP_SUMMARY"), "the receipt must reach the step summary");
    for (const [pattern, message] of [
        [/\bgit (?:tag|push)\b/, "the workflow must not move tags"],
        [/\bREMOTE_INTEGRITY\b/, "only the publish helper may read the remote integrity"],
        [/registry-smoke\.mjs[^\n]*(?:GITHUB_REF_NAME|github\.ref_name)/, "registry smoke must use the manifest version"],
        [/scripts\/release-state\.mjs\s+proof-only\b/, "a tag-only workflow must not enter proof_only"],
        [/scripts\/release-state\.mjs\s+(?:show|fail)[^\n]*\|\|\s*true/, "receipt commands must not be masked"],
        [/release-state\.mjs\s+publish\b|published_now/, "only the publish helper may record a publication"],
    ]) {
        need(!pattern.test(allRuns), message);
    }
    need(!/mcp\/clockify115-mcp-[^\n"']*[*?]/.test(text), "artifacts must not be selected by wildcard");
    need(!/CLOCKIFY_API_KEY|CLOCKIFY_WORKSPACE_ID|secrets\.CLOCKIFY_/.test(text), "live credentials are not allowed");
    return problems;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const problems = Object.values(releaseWorkflows).flatMap((spec) =>
        releaseWorkflowProblems(readFileSync(new URL(`../${spec.path}`, import.meta.url), "utf8"), spec),
    );
    if (problems.length > 0) {
        console.error(`Release workflow check failed:\n${problems.map((problem) => `  - ${problem}`).join("\n")}`);
        process.exit(1);
    }
    console.log("Release workflow check passed: pushed tags only, every proof before one exact artifact.");
}
