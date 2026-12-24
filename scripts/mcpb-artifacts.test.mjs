import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

import {
    artifactPaths,
    createBuildReceipt,
    createMinimalServerEnvironment,
    EXPECTED_MCPB_RESOURCE_COUNT,
    expectedMcpbTools,
    findStaleArtifacts,
    lockedVersion,
    MCPB_LOCAL_DIST_ENTRIES,
    MCPB_REMOTE_DIST_ENTRIES,
    MCPB_REQUIRED_DIST_FILES,
    selectMcpbLocalDistEntries,
    validateArchiveEntries,
    validateArchiveFileContents,
    validateBuildReceipt,
    validateMcpbLocalDistFiles,
    validateProtocolSurface,
    validateSpdxDocument,
    validateStagedVersions,
    withCompiledInPackage,
    zipInfoLineIsSymlink,
} from "./mcpb-artifacts.mjs";

test("ships the runtime modules used for schema listing and setup receipts", () => {
    for (const name of ["listed-schema", "setup-error"]) {
        assert.ok(MCPB_LOCAL_DIST_ENTRIES.includes(name + ".js"), name);
        assert.ok(MCPB_LOCAL_DIST_ENTRIES.includes(name + ".d.ts"), name);
    }
});

test("classifies every entry that the MCP source compiles to", () => {
    const compiled = readdirSync(new URL("../mcp/src/", import.meta.url))
        .flatMap((name) =>
            name.endsWith(".ts") ? [name.replace(/ts$/, "js"), name.replace(/ts$/, "d.ts")] : [name],
        )
        .sort();
    assert.deepEqual([...MCPB_LOCAL_DIST_ENTRIES, ...MCPB_REMOTE_DIST_ENTRIES].sort(), compiled);
});

test("ships every module that the stdio entry point imports", () => {
    const source = new URL("../mcp/src/", import.meta.url).href;
    const runtimeImport =
        /\b(?:import|export)\s+(?!type\b)(?:[^;"]*?\sfrom\s+)?"(\.[^"]+)\.js"|\bimport\("(\.[^"]+)\.js"\)/g;
    const reached = new Set();
    const pending = [`${source}index.ts`];
    for (let file = pending.pop(); file !== undefined; file = pending.pop()) {
        if (reached.has(file)) continue;
        reached.add(file);
        for (const [, imported, loaded] of readFileSync(new URL(file), "utf8").matchAll(runtimeImport)) {
            pending.push(new URL(`${imported ?? loaded}.ts`, file).href);
        }
    }
    const entries = new Set(
        [...reached].map((file) => file.slice(source.length).split("/")[0].replace(/ts$/, "js")),
    );
    for (const entry of ["server.js", "exact", "http-context.js", "tools"]) assert.ok(entries.has(entry), entry);
    assert.deepEqual([...entries].filter((entry) => !MCPB_LOCAL_DIST_ENTRIES.includes(entry)), []);
});

test("requires the exact operation catalog that the stdio server imports", () => {
    for (const file of ["exact/catalog.js", "exact/dispatch.js", "exact/search.js"]) {
        assert.ok(MCPB_REQUIRED_DIST_FILES.includes(file), file);
        assert.throws(
            () => validateMcpbLocalDistFiles(MCPB_REQUIRED_DIST_FILES.filter((entry) => entry !== file)),
            /missing required local files/i,
        );
    }
});

test("derives exact manifest-versioned MCPB and SPDX paths", () => {
    assert.deepEqual(artifactPaths("/repo", "0.6.0"), {
        bundle: "/repo/mcp/clockify115-mcp-0.6.0.mcpb",
        sbom: "/repo/mcp/clockify115-mcp-0.6.0.spdx.json",
        receipt: "/repo/mcp/clockify115-mcp-0.6.0.build.json",
    });
});

test("rejects stale wildcard-family artifacts instead of selecting one", () => {
    assert.deepEqual(
        findStaleArtifacts(
            [
                "clockify115-mcp-0.5.0.mcpb",
                "clockify115-mcp-0.6.0.mcpb",
                "clockify115-mcp-0.6.0.spdx.json",
                "README.md",
            ],
            "0.6.0",
        ),
        ["clockify115-mcp-0.5.0.mcpb"],
    );
});

test("accepts only the governed MCPB payload allowlist", () => {
    assert.doesNotThrow(() =>
        validateArchiveEntries([
            "manifest.json",
            "package.json",
            "README.md",
            "LICENSE",
            "dist/index.js",
            "node_modules/@apet97/clockify115-sdk/dist/esm/src/index.js",
            "node_modules/@opentelemetry/api/build/src/index.js",
            "node_modules/zod/package.json",
        ]),
    );
});

test("stages only the fail-closed stdio and App dist surface", () => {
    const selected = selectMcpbLocalDistEntries([
        ...MCPB_REMOTE_DIST_ENTRIES,
        ...MCPB_LOCAL_DIST_ENTRIES,
    ]);
    assert.deepEqual(selected, MCPB_LOCAL_DIST_ENTRIES);
    assert.ok(selected.includes("index.js"));
    assert.ok(selected.includes("apps"));
    assert.ok(!selected.includes("admin.js"));
    assert.ok(!selected.includes("http.js"));
    assert.ok(!selected.includes("remote"));
});

test("rejects unclassified or incomplete compiled output", () => {
    assert.throws(
        () => selectMcpbLocalDistEntries([...MCPB_LOCAL_DIST_ENTRIES, "new-entry.js"]),
        /unclassified output.*new-entry\.js/i,
    );
    assert.throws(
        () => selectMcpbLocalDistEntries(MCPB_LOCAL_DIST_ENTRIES.slice(1)),
        /missing local output/i,
    );
});

test("requires local runtime and App files and rejects remote artifact files", () => {
    assert.doesNotThrow(() => validateMcpbLocalDistFiles([...MCPB_REQUIRED_DIST_FILES]));
    for (const remoteFile of ["admin.js", "http.js", "http-node.d.ts", "remote/auth.js"]) {
        assert.throws(
            () => validateMcpbLocalDistFiles([...MCPB_REQUIRED_DIST_FILES, remoteFile]),
            /remote-only output/i,
        );
    }
    assert.throws(
        () => validateMcpbLocalDistFiles(MCPB_REQUIRED_DIST_FILES.slice(1)),
        /missing required local files/i,
    );
});

for (const entry of [
    "/absolute",
    "../escape",
    "dist/../../escape",
    "dist\\escape.js",
    "C:/escape",
    ".env",
    "node_modules/pkg/.npmrc",
    "node_modules/pkg/.github/workflows/publish.yml",
    "src/index.ts",
    "node_modules/pkg/src/index.js",
    "node_modules/pkg/dist/index.js.map",
    "tests/server.test.js",
    "dist/debug.log",
    "package-lock.json",
    "node_modules/.package-lock.json",
    "dist/private.pem",
    "dist/nested.zip",
    "unexpected.txt",
]) {
    test(`rejects unsafe archive entry ${entry}`, () => {
        assert.throws(() => validateArchiveEntries([entry]), /archive entry/i);
    });
}

test("recognizes symlink mode metadata before extraction", () => {
    assert.equal(zipInfoLineIsSymlink("lrwxr-xr-x  3.0 unx  10 bx stor 01-Jan-80 link"), true);
    assert.equal(zipInfoLineIsSymlink("-rw-r--r--  3.0 unx  10 tx defN 01-Jan-80 dist/index.js"), false);
});

test("launches the extracted server with only allowlisted host variables and blank Clockify state", () => {
    assert.deepEqual(
        createMinimalServerEnvironment({
            PATH: "/usr/bin:/bin",
            TMPDIR: "/tmp/safe",
            LANG: "en_US.UTF-8",
            HOME: "/Users/operator",
            CUSTOM_SECRET: "do-not-inherit",
            NPM_TOKEN: "do-not-inherit",
            CLOCKIFY_API_KEY: "do-not-inherit",
            CLOCKIFY_WORKSPACE_ID: "do-not-inherit",
        }),
        {
            PATH: "/usr/bin:/bin",
            TMPDIR: "/tmp/safe",
            LANG: "en_US.UTF-8",
            CLOCKIFY_API_KEY: "",
            CLOCKIFY_ADDON_TOKEN: "",
            CLOCKIFY_WORKSPACE_ID: "",
            CLOCKIFY_BASE_URL: "",
            CLOCKIFY_LIVE_WORKSPACE_CONFIRM: "",
        },
    );
});

test("rejects complete PEM private keys by content without including their content in the error", () => {
    const pem = [
        "ordinary prefix",
        "-----BEGIN PRIVATE KEY-----",
        "c3VwZXItc2VjcmV0",
        "-----END PRIVATE KEY-----",
    ].join("\n");
    assert.throws(
        () => validateArchiveFileContents([{ relative: "dist/index.js", content: Buffer.from(pem) }]),
        (error) => {
            assert.match(error.message, /private key.*dist\/index\.js/i);
            assert.doesNotMatch(error.message, /c3VwZXItc2VjcmV0/);
            return true;
        },
    );
});

for (const content of [
    "//registry.npmjs.org/:_authToken=npm_not_a_real_token",
    "_auth=bnBtOm5vdC1hLXJlYWwtdG9rZW4=",
    "_password=bnBtX3Bhc3N3b3Jk",
    'NPM_TOKEN="npm_not_a_real_token"',
    '"NODE_AUTH_TOKEN": "npm_not_a_real_token"',
    'npmAuthToken: "npm_not_a_real_token"',
]) {
    test(`rejects npm credential assignment content: ${content.split(/[=:]/, 1)[0]}`, () => {
        assert.throws(
            () =>
                validateArchiveFileContents([
                    { relative: "node_modules/pkg/README.md", content: Buffer.from(content) },
                ]),
            /npm credential.*README\.md/i,
        );
    });
}

test("allows documentation that only names npm environment variables", () => {
    assert.doesNotThrow(() =>
        validateArchiveFileContents([
            {
                relative: "README.md",
                content: Buffer.from("Configure NPM_TOKEN in CI; source reads process.env.NODE_AUTH_TOKEN."),
            },
        ]),
    );
});

const VALID_SPDX = {
    spdxVersion: "SPDX-2.3",
    SPDXID: "SPDXRef-DOCUMENT",
    name: "clockify115-mcp@0.6.0",
    documentNamespace:
        "http://spdx.org/spdxdocs/clockify115-mcp-0.6.0-11111111-1111-4111-8111-111111111111",
    creationInfo: {
        created: "2026-07-12T00:00:00.000Z",
        creators: ["Tool: npm/cli-11.12.1"],
    },
    dataLicense: "CC0-1.0",
    packages: [
        {
            SPDXID: "SPDXRef-Package-clockify115-mcp",
            name: "clockify115-mcp",
            versionInfo: "0.6.0",
        },
        {
            SPDXID: "SPDXRef-Package-modelcontextprotocol.ext-apps-2.0.4",
            name: "@modelcontextprotocol/ext-apps",
            versionInfo: "2.0.4",
        },
    ],
    relationships: [
        {
            spdxElementId: "SPDXRef-Package-clockify115-mcp",
            relatedSpdxElement: "SPDXRef-Package-modelcontextprotocol.ext-apps-2.0.4",
            relationshipType: "CONTAINS",
        },
    ],
};
const spdxWithComment = (comment) => ({
    ...VALID_SPDX,
    creationInfo: { ...VALID_SPDX.creationInfo, comment },
});

test("validates SPDX identity and package version", () => {
    assert.doesNotThrow(() => validateSpdxDocument(VALID_SPDX, "0.6.0"));
    assert.throws(
        () => validateSpdxDocument({ ...VALID_SPDX, packages: [{ ...VALID_SPDX.packages[0], versionInfo: "0.5.0" }] }, "0.6.0"),
        /SPDX/i,
    );
});

for (const [label, mutate] of [
    ["SPDX 2.3 version", (value) => ({ ...value, spdxVersion: "SPDX-2.2" })],
    ["document name", (value) => ({ ...value, name: "clockify115-mcp" })],
    ["document namespace", (value) => ({ ...value, documentNamespace: "not-a-url" })],
    ["creation info", (value) => ({ ...value, creationInfo: { created: "invalid", creators: [] } })],
    ["data license", (value) => ({ ...value, dataLicense: "NOASSERTION" })],
    ["packages", (value) => ({ ...value, packages: [] })],
]) {
    test(`requires strict SPDX 2.3 ${label}`, () => {
        assert.throws(() => validateSpdxDocument(mutate(VALID_SPDX), "0.6.0"), /SPDX/i);
    });
}

test("the SPDX document names the library that is compiled into the Reports App page", () => {
    const fromNpm = { ...VALID_SPDX, packages: [VALID_SPDX.packages[0]], relationships: [] };
    assert.throws(() => validateSpdxDocument(fromNpm, "0.6.0"), /contains @modelcontextprotocol\/ext-apps/);
    assert.throws(() => validateSpdxDocument({ ...VALID_SPDX, relationships: [] }, "0.6.0"), /ext-apps/);
    const rootLock = {
        packages: {
            "node_modules/@modelcontextprotocol/ext-apps": {
                version: "2.0.4",
                resolved: "https://registry.npmjs.org/@modelcontextprotocol/ext-apps/-/ext-apps-2.0.4.tgz",
                license: "MIT",
            },
        },
    };
    const complete = withCompiledInPackage(fromNpm, rootLock);
    assert.doesNotThrow(() => validateSpdxDocument(complete, "0.6.0"));
    assert.equal(
        complete.packages.at(-1).externalRefs[0].referenceLocator,
        "pkg:npm/%40modelcontextprotocol/ext-apps@2.0.4",
    );
});

test("rejects temporary build paths anywhere in SPDX metadata", () => {
    const document = spdxWithComment("built at /private/tmp/clockify115-mcpb-secret/bundle");
    assert.throws(() => validateSpdxDocument(document, "0.6.0"), /temporary path/i);
});

test("rejects macOS temporary staging paths without the /private prefix", () => {
    const document = spdxWithComment("built at /var/folders/aa/bb/T/clockify115-mcpb-stage");
    assert.throws(() => validateSpdxDocument(document, "0.6.0"), /temporary path/i);
});

test("creates and validates a deterministic exact-artifact build receipt", () => {
    const actual = {
        mcpb: { file: "clockify115-mcp-0.6.0.mcpb", bytes: 123, sha256: "a".repeat(64) },
        spdx: { file: "clockify115-mcp-0.6.0.spdx.json", bytes: 456, sha256: "b".repeat(64) },
    };
    const first = createBuildReceipt("0.6.0", actual);
    const second = createBuildReceipt("0.6.0", actual);
    assert.deepEqual(first, second);
    assert.equal(JSON.stringify(first), JSON.stringify(second));
    assert.doesNotThrow(() => validateBuildReceipt(first, "0.6.0", actual));
    assert.throws(
        () =>
            validateBuildReceipt(first, "0.6.0", {
                ...actual,
                mcpb: { ...actual.mcpb, sha256: "c".repeat(64) },
            }),
        /receipt.*mcpb.*sha256/i,
    );
    assert.throws(
        () => validateBuildReceipt({ ...first, generatedAt: "2026-07-12T00:00:00Z" }, "0.6.0", actual),
        /receipt.*deterministic/i,
    );
    assert.doesNotMatch(JSON.stringify(first), /created|timestamp|tmp/i);
});

test("make mcpb and mcpb-smoke both execute the artifact unit tests", () => {
    const makefile = readFileSync(new URL("../Makefile", import.meta.url), "utf8");
    assert.match(makefile, /^mcpb:\s+mcpb-validate\s*$/m);
    assert.match(makefile, /^mcpb-smoke:\s+mcpb(?:\s+mcpb-validate)?\s*$/m);
    assert.match(makefile, /^mcpb-validate:\n(?:\t.*\n)*\tnode --test scripts\/mcpb-artifacts\.test\.mjs/m);
});

test("expects the workflow tools plus the report group that the bundle selects", () => {
    const readJson = (file) => JSON.parse(readFileSync(new URL(file, import.meta.url), "utf8"));
    const { summary, tools } = readJson("../spec/surface/mcp-tool-manifest.json");
    const selector = readJson("../mcp/manifest.json").server.mcp_config.env.CLOCKIFY_MCP_TOOLS;
    const reports = ["attendance", "detailed", "expense", "summary", "weekly"].map(
        (name) => `clockify_reports_${name}`,
    );
    const expected = expectedMcpbTools(tools, selector);
    assert.deepEqual(expected.filter((name) => name.includes("reports_")), reports);
    assert.equal(expected.length, summary.workflowTools + reports.length);
    assert.deepEqual(expectedMcpbTools(tools, "lean,group:shared_reports").filter((name) => reports.includes(name)), []);
    for (const unsupported of ["full", "lean,reports", "group:reports", "", "lean,group:", undefined]) {
        assert.throws(() => expectedMcpbTools(tools, unsupported), /tool selector/i, String(unsupported));
    }
});

test("requires the exact tool names and seven resources/two prompts", () => {
    assert.doesNotThrow(() =>
        validateProtocolSurface({
            actualTools: ["a", "b"],
            expectedTools: ["b", "a"],
            resourceCount: EXPECTED_MCPB_RESOURCE_COUNT,
            promptCount: 2,
        }),
    );
    assert.throws(
        () =>
            validateProtocolSurface({
                actualTools: ["a", "c"],
                expectedTools: ["a", "b"],
                resourceCount: EXPECTED_MCPB_RESOURCE_COUNT,
                promptCount: 2,
            }),
        /tool names/i,
    );
    assert.throws(
        () =>
            validateProtocolSurface({
                actualTools: ["a", "b"],
                expectedTools: ["a", "b"],
                resourceCount: EXPECTED_MCPB_RESOURCE_COUNT - 1,
                promptCount: 2,
            }),
        /resources/i,
    );
});

const ROOT_LOCK = {
    packages: {
        "": {},
        mcp: { version: "0.6.0" },
        "node_modules/@modelcontextprotocol/server": { version: "2.4.0" },
        "node_modules/@modelcontextprotocol/core": { version: "2.4.0" },
        "node_modules/zod": { version: "3.25.0" },
        "mcp/node_modules/zod": { version: "4.4.3" },
    },
};
const stagedLock = (packages) => ({
    packages: {
        "": { version: "0.6.0" },
        "node_modules/@apet97/clockify115-sdk": { version: "0.15.0" },
        "node_modules/@modelcontextprotocol/server": { version: "2.4.0" },
        "node_modules/@modelcontextprotocol/core": { version: "2.4.0" },
        "node_modules/zod": { version: "4.4.3" },
        ...packages,
    },
});
const compareStaged = (packages) => () =>
    validateStagedVersions(stagedLock(packages), ROOT_LOCK, ["@apet97/clockify115-sdk"]);

test("the bundle takes the version that the MCP server resolves in the root lockfile", () => {
    assert.equal(lockedVersion(ROOT_LOCK, "@modelcontextprotocol/server"), "2.4.0");
    assert.equal(lockedVersion(ROOT_LOCK, "zod"), "4.4.3");
    assert.throws(() => lockedVersion(ROOT_LOCK, "absent"), /absent.*package-lock\.json/);
});

test("the staged install must hold the versions of the root lockfile", () => {
    assert.doesNotThrow(compareStaged({}));
    assert.throws(
        compareStaged({ "node_modules/@modelcontextprotocol/server": { version: "2.6.0" } }),
        /@modelcontextprotocol\/server 2\.6\.0.*2\.4\.0/,
    );
    assert.throws(
        compareStaged({ "node_modules/@modelcontextprotocol/server/node_modules/zod": { version: "4.9.0" } }),
        /zod 4\.9\.0/,
    );
    assert.throws(
        compareStaged({ "node_modules/@opentelemetry/api": { version: "1.9.0" } }),
        /@opentelemetry\/api 1\.9\.0.*not in package-lock\.json/,
    );
    assert.throws(() => validateStagedVersions({}, ROOT_LOCK, []), /no packages/);
});
