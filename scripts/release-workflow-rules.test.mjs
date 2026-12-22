import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, matchesGlob, relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import ts from "typescript";
import YAML from "yaml";

const dir = new URL("../.github/workflows/", import.meta.url);
const load = (file) => YAML.parse(readFileSync(new URL(file, dir), "utf8"));
const releases = {
    "release.yml": "clockify115-sdk-v*.*.*",
    "ci-cli-release.yml": "clockify115-cli-v*.*.*",
    "ci-mcp-release.yml": "clockify115-mcp-v*.*.*",
};
const runs = (step, pattern) => typeof step.run === "string" && pattern.test(step.run);

function publishJob(file) {
    const jobs = Object.entries(load(file).jobs).filter(([, job]) =>
        (job.steps ?? []).some((step) => runs(step, /scripts\/release-publish\.mjs/)),
    );
    assert.equal(jobs.length, 1, `${file}: one job runs scripts/release-publish.mjs`);
    return jobs[0];
}

test("each release workflow runs only on a push of its own tag", () => {
    for (const [file, tag] of Object.entries(releases)) {
        assert.deepEqual(load(file).on, { push: { tags: [tag] } }, file);
    }
});

test("the publish job may mint an OIDC token", () => {
    for (const file of Object.keys(releases)) {
        const [name, job] = publishJob(file);
        assert.equal(job.permissions?.["id-token"], "write", `${file}: job ${name} lacks id-token: write`);
    }
});

test("the publish step defines NODE_AUTH_TOKEN, empty unless the NPM_TOKEN secret is set", () => {
    for (const file of Object.keys(releases)) {
        const step = publishJob(file)[1].steps.find((s) => runs(s, /scripts\/release-publish\.mjs/));
        assert.ok(step.env && "NODE_AUTH_TOKEN" in step.env, `${file}: publish step lacks NODE_AUTH_TOKEN`);
        assert.match(String(step.env.NODE_AUTH_TOKEN ?? ""), /^(?:\$\{\{ secrets\.NPM_TOKEN \}\})?$/, file);
    }
});

test("the publish step comes after the release proof", () => {
    for (const file of Object.keys(releases)) {
        const steps = publishJob(file)[1].steps;
        const proof = steps.findIndex((s) => runs(s, /^make release-proof\s*$/m));
        const publish = steps.findIndex((s) => runs(s, /scripts\/release-publish\.mjs/));
        assert.ok(proof !== -1 && proof < publish, `${file}: make release-proof must run before the publish step`);
    }
});

test("every action is pinned to a full commit", () => {
    for (const file of readdirSync(dir).filter((name) => /\.ya?ml$/.test(name))) {
        for (const job of Object.values(load(file).jobs)) {
            for (const uses of [job.uses, ...(job.steps ?? []).map((s) => s.uses)].filter(Boolean)) {
                if (!uses.startsWith("./")) assert.match(uses, /@[0-9a-f]{40}$/, `${file}: ${uses}`);
            }
        }
    }
});

test("one macOS job runs the real-keychain credentials test and the packed install, and only one", () => {
    const macJobs = Object.entries(load("ci.yml").jobs).filter(([, job]) => String(job["runs-on"]).startsWith("macos"));
    assert.equal(macJobs.length, 1, "ci.yml: exactly one macOS job");
    const [name, job] = macJobs[0];
    assert.equal(job.strategy, undefined, `ci.yml: ${name} is not a matrix`);
    assert.ok(job.steps.some((s) => runs(s, /npm test -w @apet97\/clockify115-cli -- tests\/credentials\.test\.ts/)), `ci.yml: ${name} runs the credentials test`);
    assert.ok(job.steps.some((s) => runs(s, /scripts\/pack-consumer-smoke\.mjs/)), `ci.yml: ${name} runs the packed-install smoke`);
});

// The lines that `make <args>` would run, from make's own dry run. make does not pass -o on to a make that it
// starts, so the list is whole when a job runs this test under `make contract-gates -o <target>`.
const makeWouldRun = (args) =>
    execFileSync("make", ["-n", "--no-print-directory", ...args], { cwd: new URL("..", import.meta.url), encoding: "utf8" })
        .split("\n").map((line) => line.trim()).filter(Boolean);

test("every gate of make contract-gates, and every later check of the Contracts job, runs in a CI job on every push", () => {
    const workflow = load("ci.yml");
    for (const event of ["push", "pull_request"]) {
        assert.deepEqual(Object.keys(workflow.on[event]), ["branches"], `ci.yml: on.${event} has no path filter`);
    }
    // Only a step that always runs counts: no condition on the job or the step, and no wait for another job.
    const commands = Object.values(workflow.jobs)
        .filter((job) => job.if === undefined && job.needs === undefined)
        .flatMap((job) => job.steps.filter((step) => step.if === undefined && typeof step.run === "string"))
        .flatMap((step) => step.run.split("\n").map((line) => line.trim()));
    const ran = new Set(commands.filter((line) => /^make( [\w-]+)+$/.test(line)).flatMap((line) => makeWouldRun(line.split(" ").slice(1))));

    // What the Contracts job ran on 2026-12-21, when one job ran all of it.
    const targets = ["contract-gates", "sdk-codegen-drift", "sdk-codegen-test", "codegen-determinism", "build-determinism", "generator-comparison", "pack-smoke", "mutation-ci"];
    for (const target of targets) {
        for (const line of makeWouldRun([target])) assert.ok(ran.has(line), `ci.yml: no job runs \`${line}\` of make ${target}`);
    }
    for (const line of ["npm run model:test", "node --test scripts/check-npm-audit.test.mjs && node scripts/check-npm-audit.mjs"]) {
        assert.ok(commands.includes(line), `ci.yml: no job runs \`${line}\``);
    }
});

test("a CI run started by hand compares the changelogs with main, and has the history for it", () => {
    const jobs = Object.values(load("ci.yml").jobs).filter((job) => job.steps?.some((step) => runs(step, /make contract-gates/)));
    assert.equal(jobs.length, 1);
    const { env } = jobs[0].steps.find((step) => runs(step, /make contract-gates/));
    assert.equal(env.CHANGELOG_BASE_REF, "${{ github.event_name == 'workflow_dispatch' && 'origin/main' || '' }}");
    assert.equal(jobs[0].steps.find((step) => step.uses?.startsWith("actions/checkout@")).with["fetch-depth"], 0);
});

test("a CI job builds and starts the MCP container image on every push, with the commands of the operations guide", () => {
    const guide = readFileSync(new URL("../docs/mcp-remote-operations.md", import.meta.url), "utf8");
    const commands = /^```sh\n(export CLOCKIFY_MCP_HOST_ALLOWLIST=[^`]+docker compose [^`]+\/healthz\n[^`]+)```$/m.exec(guide)?.[1];
    assert.ok(commands, "docs/mcp-remote-operations.md starts the service and asks /healthz");
    const jobs = Object.values(load("ci.yml").jobs).filter((job) => job.if === undefined && job.needs === undefined);
    const job = jobs.find(({ steps }) => steps.some((step) => step.run?.includes(commands)));
    assert.ok(job, "ci.yml: a step runs these commands as the guide gives them");
    // The step runs on one leg of the matrix. A condition that names no leg would skip it without a word.
    const [, name, node] = /^matrix\.target\.package == '(\S+)' && matrix\.node == '(\S+)'$/.exec(job.steps.find((step) => step.run?.includes(commands)).if);
    assert.ok(job.strategy.matrix.target.some((target) => target.package === name) && job.strategy.matrix.node.includes(node), `ci.yml: ${name} runs on Node ${node}`);
});

// The image is built from the files that .dockerignore lets through, and only one CI job builds it. This follows the imports of that build without Docker.
test(".dockerignore lets through each file that the build of the MCP container image imports", () => {
    const root = fileURLToPath(new URL("../", import.meta.url));
    const read = (file) => readFileSync(join(root, file), "utf8");
    const tracked = new Set(execFileSync("git", ["ls-files"], { cwd: root, encoding: "utf8", maxBuffer: 1 << 26 }).split("\n"));
    const folders = Object.fromEntries(["wrapper", "mcp"].map((folder) => [JSON.parse(read(`${folder}/package.json`)).name, folder]));

    const queue = [];
    const follow = (commands, folder) => {
        for (const command of commands.split("&&").map((part) => part.trim())) {
            const at = folders[/ -w (\S+)/.exec(command)?.[1]] ?? folder;
            const script = /^npm run (\S+)/.exec(command)?.[1];
            const config = /\btsc -p (\S+)/.exec(command)?.[1];
            const program = /^node .*?(\S+\.mjs)/.exec(command)?.[1];
            if (script) follow(JSON.parse(read(`${at}/package.json`)).scripts[script], at);
            if (program) queue.push(join(at, program));
            if (config) {
                const file = join(root, at, config);
                queue.push(...ts.parseJsonConfigFileContent(ts.readConfigFile(file, ts.sys.readFile).config, ts.sys, dirname(file)).fileNames.map((name) => relative(root, name)));
            }
        }
    };
    const steps = read("mcp/Dockerfile.remote").replaceAll("\\\n", " ").matchAll(/^RUN (node .*)$/gm);
    for (const [, commands] of steps) follow(commands, "");

    const needed = new Set();
    for (const file of queue) {
        // The build writes the rest itself, such as wrapper/src.
        if (needed.has(file) || !tracked.has(file)) continue;
        needed.add(file);
        for (const { fileName } of ts.preProcessFile(read(file), true, true).importedFiles) {
            if (fileName.startsWith(".")) queue.push(...[fileName, fileName.replace(/\.js$/, ".ts")].map((name) => join(dirname(file), name)));
        }
    }
    assert.ok(["scripts/sdk-codegen/model.mjs", "wrapper/updates.ts", "mcp/src/server.ts"].every((file) => needed.has(file)), "the walk reaches the generator, the SDK and the server");

    const rules = read(".dockerignore").split("\n").filter((line) => line && !line.startsWith("#"));
    const kept = (file) => {
        const paths = file.split("/").map((_, i, parts) => parts.slice(0, i + 1).join("/"));
        const last = rules.findLast((rule) => paths.some((path) => matchesGlob(path, rule.replace(/^!|\/$/g, ""))));
        return last === undefined || last.startsWith("!");
    };
    assert.deepEqual([...needed].filter((file) => !kept(file)), [], "files that the image build cannot find");
});

test("one CI job runs make formal-verify in parts that cover every model, on every push and pull request, with the TLC that formal/verify.mjs pins", () => {
    const workflow = load("ci.yml");
    assert.ok("push" in workflow.on && "pull_request" in workflow.on, "ci.yml runs on push and pull_request");
    const command = /^make formal-verify FORMAL_ARGS="\$\{\{ matrix\.part \}\}"\s*$/m;
    const jobs = Object.entries(workflow.jobs).filter(([, job]) => job.steps.some((s) => runs(s, command)));
    assert.equal(jobs.length, 1, "ci.yml: one job runs make formal-verify");
    const [name, job] = jobs[0];
    const { part, include, exclude } = job.strategy.matrix;
    const id = /^--only (\S+)$/.exec(part[0])?.[1];
    assert.deepEqual([part, include, exclude], [[`--only ${id}`, `--except ${id}`], undefined, undefined], `ci.yml: the parts of ${name} are one model and every other`);
    assert.equal(job.needs ?? job.if, undefined, `ci.yml: ${name} waits for no other job and has no condition`);
    const check = job.steps.findIndex((s) => runs(s, /^\s*echo "\$TLA2TOOLS_SHA256 {2}\$jar" \| sha256sum -c -$/m));
    const models = job.steps.findIndex((s) => runs(s, command));
    assert.ok(check !== -1 && check < models, `ci.yml: ${name} checks the jar's SHA-256 before it runs the models`);

    const runner = readFileSync(new URL("../formal/verify.mjs", import.meta.url), "utf8");
    const text = readFileSync(new URL("ci.yml", dir), "utf8");
    for (const [constant, variable] of [["JAR_VERSION", "TLA2TOOLS_VERSION"], ["JAR_SHA256", "TLA2TOOLS_SHA256"]]) {
        const pinned = new RegExp(`^const ${constant} = "([^"]+)";$`, "m").exec(runner)?.[1];
        assert.ok(pinned, `formal/verify.mjs declares ${constant}`);
        assert.equal(workflow.env?.[variable], pinned, `ci.yml: env.${variable} is formal/verify.mjs ${constant}`);
        assert.equal(text.split(pinned).length - 1, 1, `ci.yml: ${pinned} is written once, in env.${variable}`);
    }
});
