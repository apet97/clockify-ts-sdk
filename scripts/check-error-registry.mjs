#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const TESTS = {
    invalid_request: "wrapper/tests/error-code-wiring.test.ts",
    auth_or_permission: "wrapper/tests/error-code-wiring.test.ts",
    feature_unavailable: "wrapper/tests/errors.test.ts",
    not_found: "wrapper/tests/error-code-wiring.test.ts",
    conflict: "mcp/tests/tasks-tool.test.ts",
    rate_limited: "wrapper/tests/error-code-wiring.test.ts",
    clockify_upstream_error: "wrapper/tests/errors.test.ts",
    connection_error: "wrapper/tests/errors.test.ts",
    aborted: "wrapper/tests/errors.test.ts",
    rate_limited_retry_after: "wrapper/tests/error-code-wiring.test.ts",
    addon_token_restricted: "wrapper/tests/error-code-wiring.test.ts",
    host_routing_required: null,
    active_resource_delete_blocked: "wrapper/tests/error-code-wiring.test.ts",
    manual_time_tracking_disabled: "wrapper/tests/error-code-wiring.test.ts",
    entry_locked: "wrapper/tests/error-code-wiring.test.ts",
    entry_approved: "wrapper/tests/error-code-wiring.test.ts",
    dead_route: null,
    name_reserved_after_delete: "wrapper/tests/error-code-wiring.test.ts",
    error: "wrapper/tests/errors.test.ts",
    setup_required: "mcp/tests/setup-required.test.ts",
    role_access_restricted: "mcp/tests/role-access.test.ts",
};
const CLASSIFIERS = ["wrapper/error-codes.ts", "wrapper/errors.ts", "mcp/src/result.ts"];

const isText = (value) => typeof value === "string" && value.trim() !== "";
const FIELDS = {
    httpStatus: Array.isArray,
    retry: (value) => typeof value === "boolean",
    surfaces: (value) => Array.isArray(value) && value.length > 0,
    meaning: isText,
    recovery: isText,
    reachable: (value) => typeof value === "boolean",
};
const producesOrAsserts = (code, text) =>
    // `?? "code"` is the fallback of a classifier that returns the first match or that code.
    new RegExp(`(?:return\\s*|\\?\\?\\s*|code\\s*=\\s*|code:\\s*|(?:toBe|toEqual)\\(\\s*)"${code}"`).test(text);

/**
 * The error codes are public. Their names and fields are complete, the SDK has a copy of each, and every code that a
 * response can have is asserted by a test and, when no HTTP status maps to it, returned by a classifier.
 */
export function checkErrorRegistry(codes, read) {
    const failures = [];
    const classifiers = CLASSIFIERS.map(read).join("\n");
    const copy = read("wrapper/error-codes.ts");
    for (const name of Object.keys(TESTS)) {
        if (codes.filter((entry) => entry.code === name).length !== 1) failures.push(`the registry must have ${name} once`);
    }
    for (const entry of codes) {
        const { code, httpStatus, reachable } = entry;
        if (!Object.hasOwn(TESTS, code)) {
            failures.push(`the registry has the unknown code ${code}`);
            continue;
        }
        for (const [field, isValid] of Object.entries(FIELDS)) {
            if (!isValid(entry[field])) failures.push(`${code}: ${field} is missing or invalid`);
        }
        if (!copy.includes(`"code": "${code}"`)) failures.push(`${code}: wrapper/error-codes.ts has no copy (run make error-docs)`);
        const testFile = TESTS[code];
        if (reachable !== (testFile !== null)) failures.push(`${code}: a reachable code needs a test and an unreachable one has none`);
        if (testFile === null) continue;
        if (!producesOrAsserts(code, read(testFile))) failures.push(`${code}: ${testFile} does not assert it`);
        if (httpStatus?.length === 0 && !producesOrAsserts(code, classifiers)) failures.push(`${code}: no classifier returns it`);
    }
    return failures;
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
    const { codes } = JSON.parse(read("spec/surface/error-codes.json"));
    const failures = checkErrorRegistry(codes, read);
    if (failures.length > 0) {
        console.error("error registry integrity failed:");
        for (const failure of failures) console.error(`- ${failure}`);
        process.exit(1);
    }
    console.log(`error registry integrity passed (${codes.length} codes, ${Object.values(TESTS).filter(Boolean).length} with a test)`);
}
