import { readFileSync } from "node:fs";

import { describe, expect, expectTypeOf, it } from "vitest";

import {
    ADDON_SCOPE_OPERATIONS,
    operationsForScopes,
    scopesForOperations,
    type AddonScope,
    type AddonScopeName,
    type AddonScopeOperationName,
} from "../addon-scopes.js";
import type { OperationName } from "../operations.js";

const cassette = "spec/evidence/recordings/addon-scopes.json";
const recording = JSON.parse(readFileSync(new URL(`../../${cassette}`, import.meta.url), "utf8")) as {
    answers: { operation: string; finding: { kind: "scope" | "not-accessible" | "inconclusive"; scope?: string } }[];
};
const recordedAs = (kind: string) =>
    recording.answers.filter(({ finding }) => finding.kind === kind).map(({ operation }) => operation);
const withStatus = (status: AddonScope["status"]) =>
    ADDON_SCOPE_OPERATIONS.filter(({ addonScope }) => addonScope.status === status).map(({ operation }) => operation);
const scopeNames = [
    ...new Set(ADDON_SCOPE_OPERATIONS.flatMap(({ addonScope }) => ("scope" in addonScope ? [addonScope.scope] : []))),
];

describe("the add-on scope table", () => {
    it("has the statuses of the recording and no row without a status", () => {
        expect(withStatus("recorded").sort()).toEqual(recordedAs("scope").sort());
        expect(withStatus("unreachable").sort()).toEqual(recordedAs("not-accessible").sort());
        expect(withStatus("unverified").sort()).toEqual(recordedAs("inconclusive").sort());
        expect(withStatus("documented")).toEqual([]);
        expect(ADDON_SCOPE_OPERATIONS).toHaveLength(recording.answers.length);
    });

    it("names the recording in each recorded row", () => {
        for (const { operation, addonScope } of ADDON_SCOPE_OPERATIONS)
            if (addonScope.status === "recorded") expect(addonScope.cassette, operation).toBe(cassette);
    });

    it("has one row for each method, host and path template", () => {
        const keys = ADDON_SCOPE_OPERATIONS.map(({ method, service, path }) => `${method} ${service} ${path}`);
        expect(new Set(keys).size).toBe(keys.length);
        expect(new Set(ADDON_SCOPE_OPERATIONS.map(({ service }) => service))).toEqual(new Set(["regular", "reports", "audit"]));
    });

    it("types names as literals", () => {
        expectTypeOf<AddonScopeOperationName>().toEqualTypeOf<OperationName>();
        expectTypeOf<"TIME_ENTRY_READ" extends AddonScopeName ? true : false>().toEqualTypeOf<true>();
        expectTypeOf<"TIME_ENTRY" extends AddonScopeName ? true : false>().toEqualTypeOf<false>();
    });
});

describe("operationsForScopes and scopesForOperations", () => {
    it.each(scopeNames)("goes from %s to its operations and back", (scope) => {
        const operations = operationsForScopes([scope]).map(({ operation }) => operation);
        const recorded = recording.answers.filter(({ finding }) => finding.scope === scope).map(({ operation }) => operation);
        expect([...operations].sort()).toEqual(recorded.sort());
        expect(scopesForOperations(operations)).toEqual({ scopes: [scope], unverified: [], unreachable: [] });
    });

    it("gives every operation with a scope for all scopes, and none for no scope", () => {
        expect(operationsForScopes(scopeNames).map(({ operation }) => operation)).toEqual(withStatus("recorded"));
        expect(operationsForScopes([])).toEqual([]);
    });

    it("does not hide the operations without a known scope", () => {
        expect(scopesForOperations(ADDON_SCOPE_OPERATIONS.map(({ operation }) => operation))).toEqual({
            scopes: [...scopeNames].sort(),
            unverified: withStatus("unverified"),
            unreachable: withStatus("unreachable"),
        });
    });

    it("names each scope and operation once", () => {
        expect(scopesForOperations(["tags.list", "webhooks.list", "tags.get", "webhooks.list", "sharedReports.view"])).toEqual({
            scopes: ["TAG_READ"],
            unverified: ["sharedReports.view"],
            unreachable: ["webhooks.list"],
        });
    });

    it("refuses an operation that does not exist", () => {
        expect(() => scopesForOperations(["tags.fetch" as "tags.get"])).toThrow(
            new TypeError('There is no operation named "tags.fetch".'),
        );
    });
});
