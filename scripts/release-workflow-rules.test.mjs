// The workflow rules whose breakage stopped or endangered a release before.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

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
