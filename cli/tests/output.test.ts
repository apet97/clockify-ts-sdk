import { ClockifyApiError } from "clockify-sdk-ts-115";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { reportFailure, UsageError } from "../src/failure.js";
import {
    dataLines,
    printData,
    printError,
    printObject,
    printRecords,
    printWarning,
    requireColumns,
    rowLine,
    selectValue,
    writeLine,
    type OutputOptions,
} from "../src/output.js";
import { printReceipt } from "../src/receipt.js";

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

const csv = { mode: "csv" as const, color: false };

describe("CSV output", () => {
    it("quotes separators, quotes and line breaks, and keeps the column order of first appearance", () => {
        printRecords([{ a: "x,y", b: 'say "hi"' }, { b: "two\nlines", c: null }], csv);
        expect(logged).toEqual(["a,b,c", '"x,y","say ""hi""",', ',"two\nlines",']);
    });

    it.each([
        "=1+1", "+1", "-1", "@SUM(A1)", "\t=1", "\r=1", "\n=1", "\r\n=1", "\uff1d1", "\uff0b1", "\uff0d1", "\uff20A1",
        "\u0001=1", "\u001b[0m=1", "\u009b1m+1", "\u0007@A1",
    ])("keeps a spreadsheet from running the text %j, as a value and as a column", (text) => {
        printRecords([{ cell: text }, { [text]: "x" }], csv);
        for (const line of [logged[1]!, logged[0]!.slice("cell,".length)]) expect(line.replace(/^"/, "")).toMatch(/^'/);
    });

    it("keeps line breaks, whichever way they are written", () => {
        printRecords([{ cell: "a\rb" }, { cell: "a\r\nb" }, { cell: "a\nb" }], csv);
        expect(logged.slice(1)).toEqual(['"a\nb"', '"a\nb"', '"a\nb"']);
    });

    it("leaves numbers, booleans and nested values alone", () => {
        printRecords([{ n: -1, b: false, o: { k: [1] } }], csv);
        expect(logged[1]).toBe('-1,false,"{""k"":[1]}"');
    });

    it("strips terminal control sequences", () => {
        printRecords([{ name: "\u001b[31mred\u0007" }], csv);
        expect(logged[1]).toBe("red");
    });

    it("prints an object as one row and no rows as nothing", () => {
        printObject({ id: "x", name: "n" }, csv);
        printRecords([], csv);
        expect(logged).toEqual(["id,name", "x,n"]);
    });

    it("prints a header for the requested fields even without rows", () => {
        printRecords([], { ...csv, fields: ["id", "name"] });
        expect(logged).toEqual(["id,name"]);
    });
});

describe("--fields", () => {
    const rows = [{ id: "1", name: "n", nested: { deep: 7 } }, { id: "2", name: "m" }];

    it.each([
        ["json", (text: string) => JSON.parse(text) as unknown],
        ["ndjson", (text: string) => text.split("\n").map((line) => JSON.parse(line) as unknown)],
    ] as const)("picks, orders and reaches into nested fields in %s", (mode, parse) => {
        printRecords(rows, { mode, color: false, fields: ["nested.deep", "id"] });
        expect(parse(logged.join("\n"))).toEqual([{ "nested.deep": 7, id: "1" }, { "nested.deep": null, id: "2" }]);
    });

    it("picks the columns of a table", () => {
        printRecords(rows, { ...plain, fields: ["name"] });
        expect(logged.join("\n")).toContain("name");
        expect(logged.join("\n")).not.toContain("id");
    });

    it("picks the fields of an object", () => {
        printObject(rows[0]!, { ...json, fields: ["name"] });
        expect(JSON.parse(logged.join("\n"))).toEqual({ name: "n" });
        logged.length = 0;
        printObject(rows[0]!, { ...plain, fields: ["name"] });
        expect(logged.join("\n")).not.toContain("nested");
    });

    describe.each([
        ["printRecords", (opts: OutputOptions) => { printRecords(rows, opts); }],
        ["printObject", (opts: OutputOptions) => { printObject(rows[0]!, opts); }],
        ["printData of rows", (opts: OutputOptions) => { printData(rows, opts); }],
        ["printData of one record", (opts: OutputOptions) => { printData(rows[0], opts); }],
    ])("%s", (_label, print) => {
        it.each([json, ndjson, csv, plain])("refuses a field that no row has, and names the ones they have: $mode", (mode) => {
            expect(() => { print({ ...mode, fields: ["id", "nme", "nested.deap"] }); }).toThrow(
                new UsageError("Unknown --fields nme, nested.deap. Provide any of: id, name, nested."),
            );
            expect(logged).toEqual([]);
        });

        it.each([json, ndjson, csv])("warns about it, and prints null, after a write was applied: $mode", (mode) => {
            print({ ...mode, fields: ["id", "nme"], applied: true });
            expect(errored.join("\n")).toContain("WARN Unknown --fields nme. Provide any of: id, name, nested.");
            expect(logged.join("\n")).toMatch(mode.mode === "csv" ? /^id,nme\n1,(\n|$)/ : /"nme": ?null/);
        });
    });

    it("has nothing to check when there is no record", () => {
        for (const value of [[], undefined, null, "text", 7]) printData(value, { ...json, fields: ["nme"] });
        expect(logged.map((line) => JSON.parse(line) as unknown)).toEqual([[], null, null, "text", 7]);
    });

    it("counts a field that only one of the rows has", () => {
        printRecords(rows, { ...csv, fields: ["nested.deep"] });
        expect(logged).toEqual(["nested.deep", "7", ""]);
    });

    it("never fails a receipt, whose write was applied", () => {
        const receipt = { ok: true as const, action: "tags.create", entity: "tag", ids: {}, data: { id: "t1" } };
        printReceipt(receipt, { ...json, fields: ["id", "nme"] });
        expect(JSON.parse(logged.join("\n"))).toEqual({ id: "t1", nme: null });
        expect(errored.join("\n")).toContain("Unknown --fields nme.");
    });

    it("can be checked by its column before there is a record", () => {
        const check = (fields: string[]) => {
            requireColumns(["event", "payload"], { ...ndjson, fields });
        };
        expect(() => { check(["event", "payload.id"]); }).not.toThrow();
        expect(() => { check(["event", "pay", "id"]); }).toThrow(
            new UsageError("Unknown --fields pay, id. Provide any of: event, payload."),
        );
        expect(() => { requireColumns(["event"], ndjson); }).not.toThrow();
    });
});

describe("a row of a stream", () => {
    it("is one line with the chosen fields, or the selected part", () => {
        const row = { id: "1", nested: { deep: [1, 2] } };
        expect(rowLine(row, ndjson)).toBe('{"id":"1","nested":{"deep":[1,2]}}');
        expect(rowLine(row, { ...json, fields: ["nested.deep", "none"] })).toBe('{"nested.deep":[1,2],"none":null}');
        expect(rowLine(row, { ...ndjson, select: "nested.deep" })).toBe("[1,2]");
        expect(rowLine(row, { ...ndjson, select: "none" })).toBe("null");
    });

    it.each([
        ["is written", undefined],
        ["cannot be written", new Error("write EPIPE")],
    ])("says when it %s", async (_label, failure) => {
        const write = vi.spyOn(process.stdout, "write").mockImplementation(((_text: string, done: (err?: Error) => void) => {
            setTimeout(() => { done(failure); }, 1);
            return true;
        }) as typeof process.stdout.write);
        const line = writeLine("x");
        await (failure === undefined ? expect(line).resolves.toBeUndefined() : expect(line).rejects.toBe(failure));
        expect(write.mock.calls.map(([text]) => text)).toEqual(["x\n"]);
        write.mockRestore();
    });
});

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
        printError("HTTP 404: workspace not accessible", json, 404);
        expect(JSON.parse(errored[0] ?? "").code).toBe("not_found");
    });

    it("classifies a 400 'doesn't belong to' body as not_found (the id is wrong)", () => {
        printError("Project doesn't belong to Workspace", json, 400);
        expect(JSON.parse(errored[0] ?? "").code).toBe("not_found");
    });

    it("classifies the workspace-not-set setup error as auth_or_permission, not invalid_request", () => {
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

describe("printData", () => {
    it("prints compact json with a selected path", () => {
        printData({ data: { id: "tag-1" } }, { ...json, compact: true, select: "data" });
        expect(logged[0]).toBe('{"id":"tag-1"}');
    });

    it("prints arrays as one json object per line", () => {
        printData([{ id: "a" }, { id: "b" }], ndjson);
        expect(logged).toEqual(['{"id":"a"}', '{"id":"b"}']);
    });

    it("prints a non-array ndjson value as a single line", () => {
        printData({ id: "x" }, ndjson);
        expect(logged).toEqual(['{"id":"x"}']);
    });

    it("emits valid JSON null (not bare undefined) for a missing --select path in json mode", () => {
        printData({ data: {} }, { ...json, select: "data.missing" });
        expect(logged).toEqual(["null"]);
        expect(() => JSON.parse(logged[0] ?? "")).not.toThrow();
    });

    it("emits valid JSON null (not bare undefined) for a missing --select path in ndjson mode", () => {
        printData({ data: {} }, { ...ndjson, select: "data.missing" });
        expect(logged).toEqual(["null"]);
        expect(() => JSON.parse(logged[0] ?? "")).not.toThrow();
    });

    it("emits JSON null for inherited --select paths in both machine modes", () => {
        printData({}, { ...json, select: "toString" });
        printData({ data: {} }, { ...ndjson, select: "data.constructor" });
        expect(logged).toEqual(["null", "null"]);
        for (const line of logged) {
            expect(JSON.parse(line)).toBeNull();
        }
    });

    it("passes legitimate falsy selected values through unchanged (does not coerce to null)", () => {
        printData({ data: 0 }, { ...json, compact: true, select: "data" });
        expect(logged[0]).toBe("0");
    });

    it("prints nothing for no rows in ndjson", () => {
        expect(dataLines([], ndjson)).toEqual([]);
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

describe("table mode strips terminal control sequences from untrusted text (L3)", () => {
    const osc52 = "\x1b]52;c;ZXZpbC1wYXlsb2Fk\x07Acme";
    const clear = "\x1b[2JLaunch";
    const c1 = "\x9b2JBeta\x9d0;title\x9c\x7f\r";

    it("printRecords: no ESC/BEL/C1 bytes and no OSC payload survive, printable text does", () => {
        printRecords([{ id: "p1", name: osc52, note: clear, extra: c1 }], plain);
        const out = logged.join("\n");
        expect(out).not.toMatch(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/);
        expect(out).not.toContain("ZXZpbC1wYXlsb2Fk");
        expect(out).not.toContain("52;c;");
        expect(out).not.toContain("title");
        expect(out).toContain("Acme");
        expect(out).toContain("Launch");
        expect(out).toContain("Beta");
    });

    it("printRecords: nested values rendered via JSON.stringify are stripped too", () => {
        printRecords([{ id: "p1", meta: { name: "\x1b]52;c;cGF5\x07Inner\x85\x9b2J\x7f" } }], plain);
        const out = logged.join("\n");
        expect(out).not.toMatch(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/);
        expect(out).toContain("Inner");
    });

    it("printRecords: untrusted header keys are stripped", () => {
        printRecords([{ ["\x1b[2Jkey"]: "v" }], plain);
        expect(logged.join("\n")).not.toContain("\x1b");
        expect(logged.join("\n")).toContain("key");
    });

    it("printObject: values and keys are stripped, tabs and spaces kept", () => {
        printObject({ ["na\x1b[31mme"]: "Tab\there \x1b]8;;https://evil.test\x07link\x1b]8;;\x07" }, plain);
        const out = logged.join("\n");
        expect(out).not.toContain("\x1b");
        expect(out).not.toContain("evil.test");
        expect(out).toContain("name");
        expect(out).toContain("link");
    });

    it("printError and printWarning (table mode) strip the message, keeping newlines", () => {
        printError(`no project named "${osc52}"\nsecond line`, plain);
        printWarning(`skipped ${clear}`, plain);
        const out = errored.join("\n");
        expect(out).not.toContain("\x1b");
        expect(out).not.toContain("\x07");
        expect(out).not.toContain("ZXZpbC1wYXlsb2Fk");
        expect(out).toContain("Acme");
        expect(out).toContain("second line");
        expect(out).toContain("Launch");
    });

    it("keeps the CLI's own color codes when color is on", () => {
        printError(`bad ${clear}`, { mode: "table", color: true });
        expect(errored[0]).toContain("\x1b[31m");
        expect(errored[0]).not.toContain("\x1b[2J");
    });

    it("leaves JSON and NDJSON output byte-faithful (JSON.stringify escapes the bytes)", () => {
        printRecords([{ name: osc52 }], json);
        expect(JSON.parse(logged[0] ?? "")).toEqual([{ name: osc52 }]);
        printRecords([{ name: clear }], ndjson);
        expect(JSON.parse(logged[1] ?? "")).toEqual({ name: clear });
        printError(osc52, json);
        expect((JSON.parse(errored[0] ?? "{}") as { error?: unknown }).error).toBe(osc52);
    });
});

describe("JSON error envelope keeps the HTTP status and Clockify body code (M3)", () => {
    it("adds status and serverCode for a 403 code-4030 SDK error", async () => {
        const err = new ClockifyApiError({
            statusCode: 403,
            body: { message: "Manual time tracking disabled", code: 4030 },
        });
        expect(await reportFailure(err, json)).toBe(1);
        expect(JSON.parse(errored[0] ?? "")).toMatchObject({
            ok: false,
            code: "manual_time_tracking_disabled",
            status: 403,
            serverCode: 4030,
            retryable: false,
        });
    });

    it("omits both fields when the failure has neither (usage and local errors stay clean)", async () => {
        expect(await reportFailure(new Error("boom"), json)).toBe(1);
        const payload = JSON.parse(errored[0] ?? "") as Record<string, unknown>;
        expect(payload).not.toHaveProperty("status");
        expect(payload).not.toHaveProperty("serverCode");
    });

    it("keeps status but drops a non-numeric body code", async () => {
        await reportFailure(new ClockifyApiError({ statusCode: 500, body: { code: "mock_error" } }), json);
        const payload = JSON.parse(errored[0] ?? "") as Record<string, unknown>;
        expect(payload.status).toBe(500);
        expect(payload).not.toHaveProperty("serverCode");
    });
});
