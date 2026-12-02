import assert from "node:assert/strict";
import { readFileSync, statSync } from "node:fs";
import test from "node:test";

import { validateMutationModuleFloorScope } from "./mutation-score-contract.mjs";

const contract = JSON.parse(
    readFileSync(new URL("../../docs/mutation-score-contract.json", import.meta.url), "utf8"),
);
const wrapperStryker = JSON.parse(
    readFileSync(new URL("../../wrapper/stryker.conf.json", import.meta.url), "utf8"),
);
const mcpStryker = JSON.parse(
    readFileSync(new URL("../../mcp/stryker.conf.json", import.meta.url), "utf8"),
);
const cliStryker = JSON.parse(
    readFileSync(new URL("../../cli/stryker.conf.json", import.meta.url), "utf8"),
);

function wrapperModuleFloors(overrides = {}) {
    return {
        ...contract.packages.find((entry) => entry.id === "wrapper").moduleFloors,
        ...overrides,
    };
}

function moduleFloorsFor(packageId, overrides = {}) {
    return {
        ...contract.packages.find((entry) => entry.id === packageId).moduleFloors,
        ...overrides,
    };
}

function validatePackage(packageId, moduleFloors, mutate) {
    return validateMutationModuleFloorScope({
        packageId,
        moduleFloors,
        mutate,
        sourceExists(filePath) {
            try {
                return statSync(new URL(`../../${filePath}`, import.meta.url)).isFile();
            } catch {
                return false;
            }
        },
    });
}

function validate(moduleFloors, mutate = wrapperStryker.mutate) {
    return validatePackage("wrapper", moduleFloors, mutate);
}

function validateMcp(moduleFloors, mutate = mcpStryker.mutate) {
    return validatePackage("mcp", moduleFloors, mutate);
}

function cliModuleFloors(value = 0) {
    return Object.fromEntries(
        cliStryker.mutate.filter((entry) => !entry.startsWith("!")).map((entry) => [entry, value]),
    );
}

test("the wrapper floor contract exactly matches its positive Stryker source scope", () => {
    assert.deepEqual(validate(wrapperModuleFloors()), []);
});

test("the wrapper floor contract rejects missing authenticated mutation sources", () => {
    const floors = wrapperModuleFloors();
    delete floors["wrapper/create-client.ts"];

    assert.deepEqual(validate(floors), [
        "wrapper.moduleFloors: missing active mutate source wrapper/create-client.ts",
    ]);
});

test("the wrapper floor contract rejects authenticated module-floor extras", () => {
    assert.deepEqual(
        validate(wrapperModuleFloors({ "wrapper/internal/authenticated-boundary-fetch-copy.ts": 87 })),
        [
            "wrapper.moduleFloors: source path wrapper/internal/authenticated-boundary-fetch-copy.ts does not exist as a file",
            "wrapper.moduleFloors: floor path wrapper/internal/authenticated-boundary-fetch-copy.ts is not an active mutate source",
        ],
    );
});

test("the wrapper floor contract rejects duplicate, empty, and non-source mutate entries", () => {
    const duplicate = validate(wrapperModuleFloors(), [
        ...wrapperStryker.mutate,
        "wrapper/create-client.ts",
    ]);
    assert.ok(
        duplicate.some((failure) =>
            /duplicate positive source path wrapper\/create-client\.ts$/.test(failure),
        ),
    );

    const empty = validate(wrapperModuleFloors(), ["!wrapper/tests/**"]);
    assert.ok(empty.includes("wrapper.mutate: must include at least one positive source path"));

    const nonSource = validate(wrapperModuleFloors(), ["wrapper/tests/create-client.test.ts"]);
    assert.ok(
        nonSource.includes(
            "wrapper.mutate[0]: must be a repo-relative hand-written TypeScript source path",
        ),
    );
});

test("the wrapper floor contract rejects a nonexistent source even when its floor matches", () => {
    const phantom = "wrapper/internal/nonexistent-authenticated-boundary.ts";
    const failures = validate(wrapperModuleFloors({ [phantom]: 87 }), [
        ...wrapperStryker.mutate,
        phantom,
    ]);

    assert.ok(
        failures.includes(
            `wrapper.mutate[${wrapperStryker.mutate.length}]: source path ${phantom} does not exist as a file`,
        ),
    );
    assert.ok(
        failures.includes(`wrapper.moduleFloors: source path ${phantom} does not exist as a file`),
    );
});

test("the wrapper floor contract rejects exact and broad exclusions of governed sources", () => {
    for (const [exclusion, governedSource] of [
        ["!wrapper/create-client.ts", "wrapper/create-client.ts"],
        ["!wrapper/**", "wrapper/composed-fetch.ts"],
    ]) {
        const failures = validate(wrapperModuleFloors(), [...wrapperStryker.mutate, exclusion]);
        assert.ok(
            failures.includes(
                `wrapper.mutate[${wrapperStryker.mutate.length}]: exclusion ${exclusion.slice(1)} overlaps governed positive source ${governedSource}`,
            ),
            failures.join("\n"),
        );
    }
});

test("the wrapper floor contract rejects an exclusion outside its package", () => {
    const failures = validate(wrapperModuleFloors(), [...wrapperStryker.mutate, "!mcp/**"]);
    assert.ok(
        failures.includes(
            `wrapper.mutate[${wrapperStryker.mutate.length}]: exclusion must stay within wrapper/`,
        ),
        failures.join("\n"),
    );
});

test("the wrapper floor contract rejects parent-segment paths disguised as package-local", () => {
    const disguisedSource = "wrapper/../mcp/src/result.ts";
    const sourceFailures = validate(wrapperModuleFloors({ [disguisedSource]: 68 }), [
        ...wrapperStryker.mutate,
        disguisedSource,
    ]);
    assert.ok(
        sourceFailures.includes(
            `wrapper.mutate[${wrapperStryker.mutate.length}]: must be a repo-relative hand-written TypeScript source path`,
        ),
        sourceFailures.join("\n"),
    );

    const exclusionFailures = validate(wrapperModuleFloors(), [
        ...wrapperStryker.mutate,
        "!wrapper/../mcp/**",
    ]);
    assert.ok(
        exclusionFailures.includes(
            `wrapper.mutate[${wrapperStryker.mutate.length}]: exclusion must be a repo-relative path`,
        ),
        exclusionFailures.join("\n"),
    );
});

test("the MCP floor contract exactly matches its positive Stryker source scope", () => {
    assert.deepEqual(validateMcp(moduleFloorsFor("mcp")), []);
});

test("the MCP floor contract rejects a missing governed result floor", () => {
    const floors = moduleFloorsFor("mcp");
    delete floors["mcp/src/result.ts"];

    assert.deepEqual(validateMcp(floors), [
        "mcp.moduleFloors: missing active mutate source mcp/src/result.ts",
    ]);
});

test("the MCP floor contract rejects an existing but unmutated source", () => {
    assert.deepEqual(validateMcp(moduleFloorsFor("mcp", { "mcp/src/setup-error.ts": 1 })), [
        "mcp.moduleFloors: floor path mcp/src/setup-error.ts is not an active mutate source",
    ]);
});

test("the MCP floor contract rejects duplicate positive sources", () => {
    const duplicate = validateMcp(moduleFloorsFor("mcp"), [
        ...mcpStryker.mutate,
        "mcp/src/result.ts",
    ]);

    assert.ok(
        duplicate.some((failure) =>
            /duplicate positive source path mcp\/src\/result\.ts$/.test(failure),
        ),
    );
});

test("the MCP floor contract rejects invalid and package-escaping source and exclusion paths", () => {
    const escapedSource = "mcp/../wrapper/errors.ts";
    const sourceFailures = validateMcp(moduleFloorsFor("mcp", { [escapedSource]: 80 }), [
        ...mcpStryker.mutate,
        escapedSource,
    ]);
    assert.ok(
        sourceFailures.includes(
            `mcp.mutate[${mcpStryker.mutate.length}]: must be a repo-relative hand-written TypeScript source path`,
        ),
        sourceFailures.join("\n"),
    );
    assert.ok(
        sourceFailures.includes(
            `mcp.moduleFloors: floor path ${escapedSource} must be a repo-relative hand-written TypeScript source path`,
        ),
        sourceFailures.join("\n"),
    );

    const exclusionFailures = validateMcp(moduleFloorsFor("mcp"), [
        ...mcpStryker.mutate,
        "!mcp/../wrapper/**",
    ]);
    assert.ok(
        exclusionFailures.includes(
            `mcp.mutate[${mcpStryker.mutate.length}]: exclusion must be a repo-relative path`,
        ),
        exclusionFailures.join("\n"),
    );
});

test("the measured CLI floor contract has positive floors", () => {
    const cli = contract.packages.find((entry) => entry.id === "cli");
    assert.ok(cli, "CLI mutation package is required");
    assert.equal(cli.globalFloor, 96);
    assert.deepEqual(cli.moduleFloors, {
        "cli/src/commands/leaf-command.ts": 95,
        "cli/src/commands/resolve-refs.ts": 95,
        "cli/src/receipt.ts": 100,
    });
    assert.ok(Object.values(cli.moduleFloors).every((floor) => floor > 0));
});
