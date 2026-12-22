#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";

const root = realpathSync(fileURLToPath(new URL("..", import.meta.url)));
const name = "@apet97/clockify115-testkit";
const entryPoints = {
    "": "index", "/server": "mock-clockify-server", "/scenarios": "scenarios", "/cassettes": "cassettes", "/emulator": "emulator", "/addon": "index",
};
const files = [
    "package.json", "LICENSE", "README.md", "CHANGELOG.md", "dist/fixtures.mjs", "dist/fixtures.cjs",
    "dist/entry-shapes.mjs", "dist/entry-shapes.cjs", "dist/report-rows.mjs", "dist/report-rows.cjs",
    ...[...new Set(Object.values(entryPoints))].flatMap((base) => ["mjs", "cjs", "d.mts", "d.cts"].map((ext) => `dist/${base}.${ext}`)),
].sort();
assert.equal(readFileSync(join(root, "testkit/.packsnapshot"), "utf8").replaceAll("\r\n", "\n"), files.join("\n") + "\n",
    "Stale testkit/.packsnapshot. Rebuild the testkit and compare the expected package files.");
// Clockify's recorded refusals of an add-on without scopes. The build cuts the scope table down, so the source can be right and the package wrong.
const refusals = JSON.parse(readFileSync(join(root, "spec/evidence/recordings/addon-scopes.json"), "utf8")).answers
    .filter(({ withoutScopes }) => withoutScopes.status === 401)
    .map(({ operation, method, path, withoutScopes: { message } }) => ({ operation, method, path, message }));
const temp = realpathSync(tmpdir());
const insideRepository = temp === root || temp.startsWith(root + sep);
const project = mkdtempSync(join(temp, "clockify-testkit-consumer-"));
const write = (file, text) => writeFileSync(join(project, file), text);
const read = (file) => JSON.parse(readFileSync(join(project, file), "utf8"));
const env = {
    PATH: process.env.PATH, HOME: project, USERPROFILE: project, TMPDIR: project, TMP: project, TEMP: project,
    npm_config_userconfig: join(project, "user.npmrc"), npm_config_globalconfig: join(project, "global.npmrc"),
    npm_config_cache: join(project, "cache"), npm_config_offline: "true", npm_config_ignore_scripts: "true",
    npm_config_update_notifier: "false", npm_config_audit: "false", npm_config_fund: "false",
};
const run = (command, args, capture = false) => execFileSync(command, args, {
    cwd: project, env, timeout: 60_000, encoding: "utf8", stdio: ["ignore", capture ? "pipe" : "inherit", "inherit"],
});

try {
    write("package.json", JSON.stringify({ name: "testkit-consumer", private: true }));
    const [pack] = JSON.parse(run("npm", ["pack", "--json", join(root, "testkit")], true));
    assert.equal(pack.name, name);
    assert.deepEqual(pack.files.map((file) => file.path).sort(), files);
    const bytes = readFileSync(join(project, pack.filename));
    assert.equal(pack.integrity, "sha512-" + createHash("sha512").update(bytes).digest("base64"));
    run("npm", ["install", "--silent", "./" + pack.filename]);
    const installed = "node_modules/" + name;
    const lock = read("package-lock.json").packages;
    assert.deepEqual(Object.keys(lock).sort(), ["", installed], "Expected a single dependency-free install");
    assert.equal(lock[installed].integrity, pack.integrity);
    const manifest = read(installed + "/package.json");
    assert.equal(manifest.name, name);
    assert.equal(manifest.version, pack.version);
    for (const field of ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]) {
        assert.deepEqual(Object.keys(manifest[field] ?? {}), [], field);
    }

    write("consumer.test.mjs", `
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
const require = createRequire(import.meta.url);
const name = ${JSON.stringify(name)};
const entries = ${JSON.stringify(entryPoints)};
const refusals = ${JSON.stringify(refusals)};
for (const format of ["mjs", "cjs"]) {
    test("seed a workspace from the installed " + format + " package", async (t) => {
        assert.equal(Object.keys(process.env).some((key) => key.includes("CLOCKIFY")), false);
        const load = (suffix) => format === "mjs" ? import(name + suffix) : require(name + suffix);
        const kit = await load("");
        for (const [suffix, base] of Object.entries(entries)) {
            const path = format === "mjs" ? import.meta.resolve(name + suffix) : require.resolve(name + suffix);
            assert.ok(path.replaceAll("\\\\", "/").endsWith("dist/" + base + "." + format), path);
        }
        assert.equal(typeof (await load("/server")).createMockClockifyServer, "function");
        assert.equal(typeof (await load("/scenarios")).seedWorkspace, "function");
        assert.equal(typeof (await load("/cassettes")).createReplay, "function");
        const { emulateAddon } = await load("/addon");
        assert.equal(typeof emulateAddon, "function");
        assert.equal(emulateAddon, kit.emulateAddon);
        const addon = emulateAddon({ manifest: { key: "no-scopes" }, rateLimit: false });
        for (const { operation, method, path, message } of refusals) {
            const target = path.replace("{workspaceId}", addon.workspaceId).replace(/\\{\\w+\\}/g, "local-id");
            const refused = await addon.fetch(target, { method, headers: { "X-Addon-Token": addon.authToken } });
            assert.deepEqual([refused.status, await refused.json()], [401, { code: 401, message: message.replace("<id>", addon.addonId) }], operation);
        }
        const { createClockifyEmulator } = await load("/emulator");
        assert.equal(createClockifyEmulator, kit.createClockifyEmulator);
        const twin = createClockifyEmulator({ role: "member", visibilityDelayMs: { tags: 5 } });
        const tags = "/workspaces/" + twin.workspaceId + "/tags";
        const created = await twin.fetch(tags, { method: "POST", body: JSON.stringify({ name: "Local" }) });
        assert.equal(created.status, 201);
        const path = tags + "/" + (await created.json()).id;
        assert.equal((await twin.fetch(path)).status, 400);
        await twin.advance(5);
        assert.equal((await twin.fetch(path)).status, 200);
        const mock = kit.seedWorkspace();
        t.after(() => mock.close());
        assert.match(mock.workspaceId, /^[0-9a-f]{24}$/);
        assert.match(mock.userId, /^[0-9a-f]{24}$/);
        const url = await mock.listen();
        assert.match(url, /^http:\\/\\/127\\.0\\.0\\.1:\\d+\\/api\\/v1$/);
        const response = await fetch(url + "/workspaces/" + mock.workspaceId, { redirect: "error" });
        assert.equal(response.status, 200);
        assert.equal((await response.json()).id, mock.workspaceId);

        const locked = kit.seedWorkspace({ role: "member", scenarios: ["locked"], lockSchedule: "weekly" });
        t.after(() => locked.close());
        const endpoint = await locked.listen() + "/workspaces/" + locked.workspaceId;
        const snapshot = await (await fetch(endpoint, { redirect: "error" })).json();
        assert.equal(snapshot.workspaceSettings.automaticLock.type, "WEEKLY");
        assert.equal(snapshot.workspaceSettings.lockTimeEntries, "2026-12-07T08:00:00Z");
        const currency = kit.seedWorkspace({ scenarios: ["multiple-currencies"], reportRounding: "nearest-10" });
        t.after(() => currency.close());
        assert.deepEqual(currency.workspace.currencies.map((v) => v.code).sort(), ["EUR", "USD"]);
        assert.equal(currency.state.reportRounding, "nearest-10");
    });
}
`);
    const isolatedRuntime = insideRepository
        ? ["--permission", "--allow-fs-read=" + project, ...(process.allowedNodeEnvironmentFlags.has("--allow-net") ? ["--allow-net"] : [])]
        : ["--test"];
    run(process.execPath, [...isolatedRuntime, "consumer.test.mjs"]);

    for (const ext of ["mts", "cts"]) {
        write("consumer." + ext, `
import * as kit from "${name}";
import type { MockClockifyServer } from "${name}/server";
import type { SeededWorkspace } from "${name}/scenarios";
import { createReplay } from "${name}/cassettes";
import { emulateAddon } from "${name}/addon";
const addon: typeof kit.emulateAddon = emulateAddon;
import { createClockifyEmulator } from "${name}/emulator";
const emulator: kit.ClockifyEmulator = createClockifyEmulator({ role: "owner" });
const transport: typeof fetch = emulator.fetch;
const mock = kit.seedWorkspace();
const weekly = kit.seedWorkspace({ role: "member", scenarios: ["locked"], lockSchedule: "weekly" });
const rounded = kit.seedWorkspace({ reportRounding: "nearest-10" });
// @ts-expect-error Only the recorded rounding profiles are available.
kit.seedWorkspace({ reportRounding: "nearest-37" });
const seeded: SeededWorkspace = mock;
const server: MockClockifyServer = seeded;
const replay: typeof kit.createReplay = createReplay;
const workspaceId: string = mock.workspaceId;
const userId: string = mock.userId;
const url: Promise<string> = mock.listen();
const closed: Promise<void> = mock.close();
// @ts-expect-error A workspace ID cannot silently degrade to any.
const invalid: number = mock.workspaceId;
`);
    }
    write("tsconfig.json", JSON.stringify({
        compilerOptions: {
            strict: true, noEmit: true, module: "NodeNext", target: "ES2022",
            types: ["node"], typeRoots: [join(root, "node_modules", "@types")],
        },
        files: ["consumer.mts", "consumer.cts"],
    }));
    const rootCompiler = join(root, "node_modules/typescript/bin/tsc");
    const declarations = run(process.execPath, [rootCompiler, "-p", "tsconfig.json", "--listFiles"], true);
    for (const format of ["mts", "cts"]) {
        const entry = join(project, installed, "dist", "index.d." + format).replaceAll("\\", "/");
        assert.ok(declarations.replaceAll("\\", "/").includes(entry), "Expected installed declarations at " + entry);
    }
    console.log(`Verified ${name}@${pack.version} ${pack.integrity} (${files.length} files, ESM, CJS, NodeNext).`);
} finally {
    rmSync(project, { recursive: true, force: true });
}
