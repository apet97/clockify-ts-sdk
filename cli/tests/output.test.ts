import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
    printError,
    printJson,
    printNdjson,
    printObject,
    printRecords,
    selectValue,
} from "../src/output.js";

let logSpy: ReturnType<typeof vi.spyOn>;
let errorSpy: ReturnType<typeof vi.spyOn>;
let logged: string[] = [];
let errored: string[] = [];

beforeEach(() => {
    logged = [];
    errored = [];
    logSpy = vi.spyOn(console, "log").mockImplementation((msg?: unknown) => {
        logged.push(String(msg ?? ""));
    });
    errorSpy = vi.spyOn(console, "error").mockImplementation((msg?: unknown) => {
        errored.push(String(msg ?? ""));
    });
});

afterEach(() => {
    logSpy.mockRestore();
    errorSpy.mockRestore();
});

const plain = { mode: "table" as const, color: false };
const json = { mode: "json" as const, color: false };
const ndjson = { mode: "ndjson" as const, color: false };

describe("printRecords", () => {
    it("emits a table with headers in insertion order", () => {
        printRecords(
            [
                { id: "a", name: "Alpha" },
                { id: "b", name: "Beta" },
            ],
            plain,
        );
        const out = logged.join("\n");
        expect(out).toMatch(/id/);
        expect(out).toMatch(/name/);
        expect(out).toMatch(/Alpha/);
        expect(out).toMatch(/Beta/);
    });

    it("handles empty arrays without crashing", () => {
        printRecords([], plain);
        expect(logged[0]).toBe("(no rows)");
    });

    it("emits raw JSON in json mode", () => {
        printRecords([{ id: "1" }], json);
        expect(JSON.parse(logged[0] ?? "")).toEqual([{ id: "1" }]);
    });
});

describe("printObject", () => {
    it("emits a two-column table for objects in table mode", () => {
        printObject({ id: "x", name: "Acme" }, plain);
        const out = logged.join("\n");
        expect(out).toMatch(/field/);
        expect(out).toMatch(/value/);
        expect(out).toMatch(/Acme/);
    });

    it("emits raw JSON in json mode", () => {
        printObject({ id: "x" }, json);
        expect(JSON.parse(logged[0] ?? "")).toEqual({ id: "x" });
    });
});

describe("printError", () => {
    it("prints the ERR prefix in plain mode", () => {
        printError("nope", plain);
        expect(errored[0]).toBe("ERR nope");
        // table mode now surfaces the stable code's recovery hint as a → line
        expect(errored[1]).toMatch(/^→ /);
        expect(errored[1]).toContain("classify the failure into a stable code");
    });

    it("emits structured JSON in json mode", () => {
        printError("nope", json);
        expect(JSON.parse(errored[0] ?? "")).toEqual({
            ok: false,
            error: "nope",
            code: "error",
            recovery:
                "Preserve the message and request ID if available, then classify the failure into a stable code before broadening behavior.",
            retryable: false,
        });
    });

    it("emits structured output in ndjson mode", () => {
        printError("nope", ndjson);
        expect(JSON.parse(errored[0] ?? "").ok).toBe(false);
    });

    it("classifies by HTTP status when provided, beating the message heuristic", () => {
        // The body text "workspace" would misclassify as auth_or_permission;
        // the attached 404 status must win and yield not_found.
        printError("HTTP 404: workspace not accessible", json, 404);
        expect(JSON.parse(errored[0] ?? "").code).toBe("not_found");
    });

    it("classifies a 400 'doesn't belong to' body as not_found (the id is wrong)", () => {
        // A wrong id 400s with "X doesn't belong to Workspace"; the not_found
        // message overrides the generic 400 -> invalid_request status mapping.
        printError("Project doesn't belong to Workspace", json, 400);
        expect(JSON.parse(errored[0] ?? "").code).toBe("not_found");
    });

    it("classifies the workspace-not-set setup error as auth_or_permission, not invalid_request", () => {
        // requireWorkspaceId throws "Clockify workspace ID not set. ..."; that is a
        // credential-setup failure with no HTTP status, so it must classify as
        // auth_or_permission (whose recovery names the workspace ID) instead of the
        // request-payload bucket invalid_request.
        printError(
            "Clockify workspace ID not set. Provide --workspace, set CLOCKIFY_WORKSPACE_ID, or add `workspaceId` to ~/.clockifyrc.json.",
            json,
        );
        expect(JSON.parse(errored[0] ?? "").code).toBe("auth_or_permission");
    });
});

describe("selectValue", () => {
    it("selects nested values by dot path", () => {
        expect(selectValue({ data: { id: "tag-1" } }, "data.id")).toBe("tag-1");
        expect(selectValue([{ id: "a" }, { id: "b" }], "1.id")).toBe("b");
        expect(selectValue({ data: {} }, "data.missing")).toBeUndefined();
        expect(selectValue([{ id: "a" }], "5")).toBeUndefined();
    });

    it("does not select inherited object properties", () => {
        expect(selectValue({}, "toString")).toBeUndefined();
        expect(selectValue({ data: {} }, "data.constructor")).toBeUndefined();
    });

    it("returns the whole value when no selector is given", () => {
        const value = { a: 1 };
        expect(selectValue(value)).toBe(value);
    });
});

describe("printJson / printNdjson", () => {
    it("prints compact json with a selected path", () => {
        printJson({ data: { id: "tag-1" } }, { compact: true, select: "data" });
        expect(logged[0]).toBe('{"id":"tag-1"}');
    });

    it("prints arrays as one json object per line", () => {
        printNdjson([{ id: "a" }, { id: "b" }]);
        expect(logged).toEqual(['{"id":"a"}', '{"id":"b"}']);
    });

    it("prints a non-array ndjson value as a single line", () => {
        printNdjson({ id: "x" });
        expect(logged).toEqual(['{"id":"x"}']);
    });

    it("emits valid JSON null (not bare undefined) for a missing --select path in json mode", () => {
        printJson({ data: {} }, { select: "data.missing" });
        expect(logged).toEqual(["null"]);
        expect(() => JSON.parse(logged[0] ?? "")).not.toThrow();
    });

    it("emits valid JSON null (not bare undefined) for a missing --select path in ndjson mode", () => {
        printNdjson({ data: {} }, { select: "data.missing" });
        expect(logged).toEqual(["null"]);
        expect(() => JSON.parse(logged[0] ?? "")).not.toThrow();
    });

    it("emits JSON null for inherited --select paths in both machine modes", () => {
        printJson({}, { select: "toString" });
        printNdjson({ data: {} }, { select: "data.constructor" });
        expect(logged).toEqual(["null", "null"]);
        for (const line of logged) {
            expect(JSON.parse(line)).toBeNull();
        }
    });

    it("passes legitimate falsy selected values through unchanged (does not coerce to null)", () => {
        printJson({ data: 0 }, { compact: true, select: "data" });
        expect(logged[0]).toBe("0");
    });
});

describe("ndjson list output", () => {
    it("emits one record per row", () => {
        printRecords([{ id: "1" }, { id: "2" }], ndjson);
        expect(logged).toEqual(['{"id":"1"}', '{"id":"2"}']);
    });
});

describe("printError subscription-plan classification", () => {
    it("classifies HTTP 401 'Wrong subscription plan' as feature_unavailable", () => {
        const errors: string[] = [];
        const spy = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
            errors.push(args.map(String).join(" "));
        });
        try {
            printError("UnauthorizedError\nStatus code: 401\nWrong subscription plan", json, 401);
        } finally {
            spy.mockRestore();
        }
        expect(JSON.parse(errors[0] ?? "{}")).toMatchObject({
            ok: false,
            code: "feature_unavailable",
            retryable: false,
        });
    });
});

describe("printError subscription-plan matching is exact (L1)", () => {
    const codeFor = (message: string, statusCode?: number): unknown => {
        const errors: string[] = [];
        const spy = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
            errors.push(args.map(String).join(" "));
        });
        try {
            printError(message, json, statusCode);
        } finally {
            spy.mockRestore();
        }
        return (JSON.parse(errors[0] ?? "{}") as { code?: unknown }).code;
    };

    it('(a) 401 {"message":"Wrong subscription plan"} -> feature_unavailable', () => {
        expect(codeFor("UnauthorizedError\nStatus code: 401\nWrong subscription plan", 401)).toBe("feature_unavailable");
        expect(codeFor("Wrong subscription plan", 403)).toBe("feature_unavailable");
    });

    it("(b) a not-found message that quotes the phrase stays not_found", () => {
        expect(codeFor('no project named "Wrong subscription plan" (not found)')).toBe("not_found");
    });

    it("(c) a validation message that quotes the phrase stays invalid_request", () => {
        expect(codeFor('invalid date "wrong subscription plan"')).toBe("invalid_request");
    });

    it("a 401 that merely quotes the phrase stays auth_or_permission", () => {
        expect(codeFor('UnauthorizedError: no access to "Wrong subscription plan"', 401)).toBe("auth_or_permission");
    });
});
