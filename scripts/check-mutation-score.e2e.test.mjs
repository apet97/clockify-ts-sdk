import assert from "node:assert/strict";
import { cp, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createVitest } from "vitest/node";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CONTRACT_PATH = "scripts/contracts/mutation-score-contract.json";
const PACKAGES = ["wrapper", "mcp", "cli"];

function run(command, args, cwd) {
    return spawnSync(command, args, {
        cwd,
        encoding: "utf8",
        env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" },
    });
}

function contract(moduleFloor) {
    return {
        ratchet: "monotonic-up",
        packages: PACKAGES.map((id) => ({
            id,
            report: `${id}/reports/mutation/mutation.json`,
            globalFloor: 80,
            moduleFloors: { [`${id}/example.ts`]: id === "wrapper" ? moduleFloor : 80 },
        })),
        wiring: {
            makeTarget: "mutation",
            checker: "scripts/check-mutation-score.mjs",
            qualityGate: "make mutation",
            inventoryId: "mutation",
            auditId: "mutation",
        },
    };
}

async function readJson(root, relativePath) {
    return JSON.parse(await readFile(path.join(root, relativePath), "utf8"));
}

async function writeJson(root, relativePath, value) {
    await writeFile(path.join(root, relativePath), `${JSON.stringify(value, null, 2)}\n`);
}

const readContract = (root) => readJson(root, CONTRACT_PATH);
const writeContract = (root, moduleFloor) => writeJson(root, CONTRACT_PATH, contract(moduleFloor));
const wrapperOf = (contractValue) => contractValue.packages.find((entry) => entry.id === "wrapper");

function killedReport(files) {
    return {
        schemaVersion: "2",
        files: Object.fromEntries(files.map((file) => [file, { mutants: [{ status: "Killed" }] }])),
    };
}

async function writeSource(root, relativePath, name) {
    await mkdir(path.dirname(path.join(root, relativePath)), { recursive: true });
    await writeFile(path.join(root, relativePath), `export const ${name} = true;\n`);
}

async function writePackage(root, id, mutate) {
    await mkdir(path.join(root, id, "reports/mutation"), { recursive: true });
    await writeJson(root, `${id}/stryker.conf.json`, { mutate });
    await writeJson(root, `${id}/reports/mutation/mutation.json`, killedReport(mutate));
}

async function governSibling(root, contractValue) {
    wrapperOf(contractValue).moduleFloors["wrapper/sibling.ts"] = 80;
    await writeJson(root, CONTRACT_PATH, contractValue);
    await writeSource(root, "wrapper/sibling.ts", "sibling");
    await writePackage(root, "wrapper", ["wrapper/example.ts", "wrapper/sibling.ts"]);
}

function futurePackage() {
    return {
        id: "future",
        report: "future/reports/mutation/mutation.json",
        globalFloor: 80,
        moduleFloors: { "future/example.ts": 80 },
    };
}

function commit(root, message) {
    assert.equal(run("git", ["add", "."], root).status, 0);
    const result = run(
        "git",
        [
            "-c",
            "user.name=Mutation Ratchet Test",
            "-c",
            "user.email=mutation-ratchet@example.invalid",
            "commit",
            "-m",
            message,
        ],
        root,
    );
    assert.equal(result.status, 0, result.stderr);
}

async function tempDir(t, prefix) {
    const dir = await mkdtemp(path.join(tmpdir(), prefix));
    t.after(() => rm(dir, { recursive: true, force: true }));
    return dir;
}

async function createFixture(t, moduleFloor = 90) {
    const root = await tempDir(t, "clockify-mutation-ratchet-");
    await mkdir(path.join(root, "scripts/contracts"), { recursive: true });
    await mkdir(path.join(root, "scripts/lib"), { recursive: true });
    await Promise.all(
        [
            "scripts/check-mutation-score.mjs",
            "scripts/lib/mutation-score.mjs",
            "scripts/lib/mutation-score-contract.mjs",
        ].map((relativePath) => cp(path.join(repoRoot, relativePath), path.join(root, relativePath))),
    );
    for (const id of PACKAGES) {
        await writeSource(root, `${id}/example.ts`, "example");
        await writePackage(root, id, [`${id}/example.ts`]);
    }
    await writeContract(root, moduleFloor);
    assert.equal(run("git", ["init", "--quiet"], root).status, 0);
    commit(root, "baseline");
    return root;
}

function check(root, packageId = "wrapper") {
    return run(process.execPath, ["scripts/check-mutation-score.mjs", "--package", packageId], root);
}

function expectFail(result, pattern) {
    assert.notEqual(result.status, 0, `${result.stdout}${result.stderr}`);
    assert.match(result.stderr, pattern);
}

function expectPass(result, pattern = /mutation score check passed/) {
    assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
    assert.match(result.stdout, pattern);
}

for (const id of PACKAGES) {
    test(`Stryker finds the test files of ${id}`, async () => {
        const { vitest: options, testFiles } = JSON.parse(
            await readFile(path.join(repoRoot, id, "stryker.conf.json"), "utf8"),
        );
        // Stryker's Vitest runner opens the config this way: from the repository root, with the package as `dir`.
        const vitest = await createVitest("test", {
            root: repoRoot,
            config: path.join(repoRoot, options.configFile),
            dir: path.join(repoRoot, options.dir),
            watch: false,
        });
        try {
            const specifications = await vitest.globTestSpecifications(testFiles);
            const found = new Set(specifications.map(({ moduleId }) => path.relative(repoRoot, moduleId)));
            assert.ok(found.size > 0, `${id}: no test file found`);
            assert.deepEqual((testFiles ?? []).filter((file) => !found.has(file)), []);
        } finally {
            await vitest.close();
        }
    });
}

test("duplicate, substituted, reordered, and unknown mutation package IDs fail closed", async (t) => {
    const root = await createFixture(t);
    for (const [name, mutate] of [
        ["duplicate", (value) => (value.packages[2].id = "mcp")],
        ["substituted", (value) => (value.packages[2].id = "unknown")],
        ["reordered", (value) => value.packages.reverse()],
    ]) {
        const value = await readContract(root);
        mutate(value);
        await writeJson(root, CONTRACT_PATH, value);
        const result = check(root);
        assert.notEqual(result.status, 0, `${name}: ${result.stdout}${result.stderr}`);
        assert.match(result.stderr, /packages.*ordered package ids wrapper, mcp, cli/i);
        await writeContract(root, 90);
    }

    expectFail(check(root, "unknown"), /argv\.--package: unknown package id unknown/i);
});

test("a committed mutation-floor decrease is rejected against historical maxima", async (t) => {
    const root = await createFixture(t);
    await writeContract(root, 80);
    commit(root, "lower floor");

    expectFail(check(root), /floor 80% is BELOW.*historical maximum floor 90%/i);
});

test("a lower committed floor remains rejected after a later unchanged commit", async (t) => {
    const root = await createFixture(t);
    await writeContract(root, 80);
    commit(root, "lower floor without proof");
    await writeFile(path.join(root, "later.txt"), "later unchanged commit\n");
    commit(root, "later unchanged commit");

    expectFail(check(root), /wrapper\/example\.ts.*historical.*90%/i);
});

test("a committed paired governed-source and floor deletion is rejected", async (t) => {
    const root = await createFixture(t);
    const contractValue = await readContract(root);
    const wrapper = wrapperOf(contractValue);
    await governSibling(root, contractValue);
    commit(root, "govern two modules");

    delete wrapper.moduleFloors["wrapper/example.ts"];
    await rm(path.join(root, "wrapper/example.ts"));
    await writeJson(root, CONTRACT_PATH, contractValue);
    await writePackage(root, "wrapper", ["wrapper/sibling.ts"]);
    commit(root, "drop governed module");

    expectFail(
        check(root),
        /wrapper\.moduleFloors\.wrapper\/example\.ts.*missing a historically governed floor/i,
    );
});

test("a historical governed-floor deletion remains rejected after reintroduction", async (t) => {
    const root = await createFixture(t);
    const contractValue = await readContract(root);
    const wrapper = wrapperOf(contractValue);
    await governSibling(root, contractValue);
    commit(root, "govern two modules");

    delete wrapper.moduleFloors["wrapper/example.ts"];
    await rm(path.join(root, "wrapper/example.ts"));
    await writeJson(root, CONTRACT_PATH, contractValue);
    await writePackage(root, "wrapper", ["wrapper/sibling.ts"]);
    commit(root, "delete governed floor");

    wrapper.moduleFloors["wrapper/example.ts"] = 90;
    await writeSource(root, "wrapper/example.ts", "example");
    await writeJson(root, CONTRACT_PATH, contractValue);
    await writePackage(root, "wrapper", ["wrapper/example.ts", "wrapper/sibling.ts"]);
    commit(root, "reintroduce governed floor");

    expectFail(
        check(root),
        /wrapper\.moduleFloors\.wrapper\/example\.ts.*missing a historically governed floor/i,
    );
});

test("an uncommitted mutation-floor decrease is rejected against historical maxima", async (t) => {
    const root = await createFixture(t);
    await writeContract(root, 80);

    expectFail(check(root), /floor 80% is BELOW.*historical maximum floor 90%/i);
});

for (const [label, floor] of [
    ["unchanged", 90],
    ["raised", 95],
]) {
    test(`a committed ${label} mutation floor passes the full-history ratchet`, async (t) => {
        const root = await createFixture(t);
        await writeContract(root, floor);
        await writeFile(path.join(root, `${label}.txt`), `${label}\n`);
        commit(root, `${label} floor`);

        expectPass(check(root));
    });
}

test("unknown governed packages are rejected even when their report and source exist", async (t) => {
    const root = await createFixture(t);
    const contractValue = await readContract(root);
    contractValue.packages.push(futurePackage());
    await governSibling(root, contractValue);
    await writeSource(root, "future/example.ts", "future");
    await writePackage(root, "future", ["future/example.ts"]);
    commit(root, "add governed package and module");

    expectFail(check(root), /packages.*ordered package ids wrapper, mcp, cli/i);
});

test("historical maxima permit legitimate module additions and floor raises", async (t) => {
    const root = await createFixture(t);
    const contractValue = await readContract(root);
    const wrapper = wrapperOf(contractValue);
    wrapper.moduleFloors["wrapper/example.ts"] = 95;
    await governSibling(root, contractValue);
    commit(root, "add module and raise floor");

    wrapper.moduleFloors["wrapper/sibling.ts"] = 85;
    await writeJson(root, CONTRACT_PATH, contractValue);
    commit(root, "raise added module floor");
    await writeFile(path.join(root, "later.txt"), "later unchanged commit\n");
    commit(root, "later unchanged commit");

    expectPass(check(root));
});

test("a committed historically governed-package deletion is rejected", async (t) => {
    const root = await createFixture(t);
    const contractValue = await readContract(root);
    contractValue.packages.push(futurePackage());
    await writeJson(root, CONTRACT_PATH, contractValue);
    await writeSource(root, "future/example.ts", "future");
    await writePackage(root, "future", ["future/example.ts"]);
    commit(root, "govern future package");

    contractValue.packages = contractValue.packages.filter((entry) => entry.id !== "future");
    await writeJson(root, CONTRACT_PATH, contractValue);
    commit(root, "drop governed package");

    expectFail(check(root), /packages\.future.*missing a historically governed package/i);
});

test("a targeted wrapper check still rejects a historical MCP floor decrease", async (t) => {
    const root = await createFixture(t);
    const contractValue = await readContract(root);
    contractValue.packages.find((entry) => entry.id === "mcp").moduleFloors["mcp/example.ts"] = 79;
    await writeJson(root, CONTRACT_PATH, contractValue);
    commit(root, "lower non-target floor");

    expectFail(
        check(root),
        /mcp\.moduleFloors\.mcp\/example\.ts.*79%.*historical maximum floor 80%/i,
    );
});

test("a non-shallow root commit is the explicit mutation-ratchet bootstrap", async (t) => {
    expectPass(check(await createFixture(t, 80)));
});

test("a zero floor fails the current contract, though the history check accepts it", async (t) => {
    const root = await createFixture(t, 0);

    expectFail(
        check(root),
        /wrapper\.moduleFloors\.wrapper\/example\.ts.*must be an integer in \[1,100\]/,
    );
});

test("the first contract introduction with no earlier first-parent history is a bootstrap", async (t) => {
    const root = await createFixture(t, 80);
    const orphan = run("git", ["checkout", "--quiet", "--orphan", "contract-introduction"], root);
    assert.equal(orphan.status, 0, orphan.stderr);
    await rm(path.join(root, CONTRACT_PATH));
    commit(root, "pre-contract root");
    await writeContract(root, 80);
    commit(root, "introduce contract");

    expectPass(check(root), /ratchet history: 1 complete first-parent contract revision/);
});

test("the repository's complete legacy contract history satisfies the immutable ratchet", async (t) => {
    const cloneParent = await tempDir(t, "clockify-mutation-real-history-");
    const root = path.join(cloneParent, "repo");
    const clone = run("git", ["clone", "--quiet", "--shared", repoRoot, root], cloneParent);
    assert.equal(clone.status, 0, clone.stderr);
    await Promise.all(
        [
            "scripts/check-mutation-score.mjs",
            CONTRACT_PATH,
            "scripts/lib/mutation-score-contract.mjs",
        ].map((relativePath) => cp(path.join(repoRoot, relativePath), path.join(root, relativePath))),
    );

    const wrapper = wrapperOf(await readContract(root));
    await mkdir(path.dirname(path.join(root, wrapper.report)), { recursive: true });
    await writeJson(root, wrapper.report, killedReport(Object.keys(wrapper.moduleFloors)));

    expectPass(check(root), /ratchet history: \d+ complete first-parent contract revisions?/);
});

test("an invalid historical contract fails closed", async (t) => {
    const root = await createFixture(t);
    await writeFile(path.join(root, CONTRACT_PATH), "{ invalid json\n");
    commit(root, "invalid contract");
    await writeContract(root, 90);
    commit(root, "repair contract");

    expectFail(check(root), /historical contract at [0-9a-f]{40} is invalid JSON/i);
});

test("an invalid historical floor cannot silently disable comparison", async (t) => {
    const root = await createFixture(t);
    const contractValue = await readContract(root);
    wrapperOf(contractValue).moduleFloors["wrapper/example.ts"] = "not-a-floor";
    await writeJson(root, CONTRACT_PATH, contractValue);
    commit(root, "invalid predecessor floor");
    await writeContract(root, 90);
    commit(root, "repair floor");

    expectFail(
        check(root),
        /ratchet\.history\.[0-9a-f]{40}\.wrapper\.moduleFloors\.wrapper\/example\.ts.*integer/i,
    );
});

test("an empty historical floor set cannot silently disable comparison", async (t) => {
    const root = await createFixture(t);
    const contractValue = await readContract(root);
    wrapperOf(contractValue).moduleFloors = {};
    await writeJson(root, CONTRACT_PATH, contractValue);
    commit(root, "empty predecessor floors");
    await writeContract(root, 90);
    commit(root, "restore floors");

    expectFail(
        check(root),
        /ratchet\.history\.[0-9a-f]{40}\.wrapper\.moduleFloors.*at least one governed floor/i,
    );
});

for (const [label, depth, prepare] of [
    [
        "a shallow HEAD without its parent fails closed instead of becoming a bootstrap",
        "--depth=1",
        async (source) => {
            await writeContract(source, 90);
            await writeFile(path.join(source, "second.txt"), "second\n");
            commit(source, "second commit");
        },
    ],
    [
        "a depth-two shallow contract reintroduction cannot reset a historical floor",
        "--depth=2",
        async (source) => {
            await rm(path.join(source, CONTRACT_PATH));
            commit(source, "delete contract");
            await writeFile(path.join(source, "unrelated.txt"), "unrelated\n");
            commit(source, "unrelated commit");
            await writeContract(source, 80);
            commit(source, "reintroduce lower contract");
        },
    ],
]) {
    test(label, async (t) => {
        const source = await createFixture(t);
        const cloneParent = await tempDir(t, "clockify-mutation-shallow-");
        const shallow = path.join(cloneParent, "repo");
        await prepare(source);

        const clone = run("git", ["clone", "--quiet", depth, `file://${source}`, shallow], cloneParent);
        assert.equal(clone.status, 0, clone.stderr);

        expectFail(check(shallow), /complete first-parent.*shallow|shallow.*historical maxima/i);
    });
}
