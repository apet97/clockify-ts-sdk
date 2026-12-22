import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { createClockifyClient } from "../create-client.js";
import { INPUT_LIMIT_OPERATIONS, inputLimitProblems, inputLimitRefusal, visibleCustomFieldRefusal } from "../input-limits.js";
import { callOperation, operationInputProblems, operations } from "../operations.js";

interface Row {
    case: string;
    operationId: string;
    status: number;
    request: { body?: unknown };
    response: { code?: number; message?: string } | null;
    entity?: { input?: string };
}
const read = (file: string) =>
    (JSON.parse(readFileSync(new URL(`../../spec/evidence/recordings/${file}`, import.meta.url), "utf8")) as { rows: Row[] }).rows;
const rows = [...read("input-limits.json"), ...read("input-limits-more.json")].filter((row) => typeof row.entity?.input === "string");
const parity = JSON.parse(readFileSync(new URL("../../spec/surface/operation-parity.json", import.meta.url), "utf8")) as {
    operations: { operationId: string; sdk: string }[];
};
const sdkName = new Map(parity.operations.map((op) => [op.operationId, op.sdk.slice("client.".length)]));

// Refusals that need the workspace's records or come from Clockify's parser on a value outside the SDK's types.
const unmodeled = new Set([
    "name-duplicate-exact", "name-duplicate-padded", "name-duplicate-archived", "unknown-user", "unknown-entry",
    "time-estimate-fraction", "template-flag-not-boolean", "archived-not-boolean", "status-unknown",
    "number-field-text-value", "bulk-size-500", "bulk-size-100", "bulk-size-1000", "rate-decimal",
]);

// With two dates malformed Clockify named either between identical requests (input-limits.json and earlier runs).
function sameField(row: Row, ours: string): string | undefined {
    const body = (row.request.body ?? {}) as Record<string, unknown>;
    const malformed = (value: unknown) => typeof value === "string" && !/T\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d:\d\d)$/.test(value);
    const theirs = row.response?.message;
    const named = /^You entered invalid value for field : \[(\w+)\]/.exec(theirs ?? "")?.[1];
    const other = /^You entered invalid value for field : \[(\w+)\]/.exec(ours)?.[1];
    if (!theirs || !named || !other || !malformed(body[named]) || !malformed(body[other])) return theirs;
    return theirs.replaceAll(`[${named}]`, `[${other}]`) === ours ? ours : theirs;
}

describe("measured input limits", () => {
    it("names only operations the SDK has", () => {
        const names = new Set(operations().keys());
        expect(INPUT_LIMIT_OPERATIONS.filter((name) => !names.has(name as never))).toEqual([]);
    });

    // The recorded answers of directory-user-groups.json, rows 0, 5 to 7, 69 and 71.
    it.each(["userGroups.create", "userGroups.update"])("refuses the group names that Clockify refused in %s", (name) => {
        const refused = (value: string) => inputLimitRefusal(name, { name: value });
        const required = { status: 400, code: 501, message: "User group name is required", at: "body.name" };
        expect(refused("")).toEqual(required);
        expect(refused(" ")).toEqual(required);
        expect(refused("x".repeat(101))).toEqual({ ...required, message: "User group name cannot be longer than 100" });
        expect(refused("x".repeat(100))).toBeUndefined();
        expect(refused("bravo")).toBeUndefined();
    });

    // The recorded answers of directory-custom-field-limit.json, rows 11, 12, 15, 16, 19 and 20.
    it("refuses a sixth visible custom field for time entries, and counts no field for users", () => {
        const field = (n: number, entityType = "TIMEENTRY", status = "VISIBLE") => ({ id: String(n), entityType, status });
        const full = [...[1, 2, 3, 4, 5].map((n) => field(n)), field(6, "USER"), field(7, "TIMEENTRY", "INVISIBLE")];
        const refusal = { status: 400, code: 4033, message: "You reached the limit of 5 visible custom fields.", at: "body.status" };
        expect(visibleCustomFieldRefusal({ status: "VISIBLE" }, full)).toEqual(refusal);
        expect(visibleCustomFieldRefusal({ status: "VISIBLE" }, full.slice(1))).toBeUndefined();
        expect(visibleCustomFieldRefusal({ status: "VISIBLE", entityType: "USER" }, full)).toBeUndefined();
        expect(visibleCustomFieldRefusal({ status: "INVISIBLE" }, full)).toBeUndefined();
        expect(visibleCustomFieldRefusal({ status: "VISIBLE" }, full, "7")).toEqual(refusal);
        expect(visibleCustomFieldRefusal({ status: "VISIBLE" }, full, "1")).toBeUndefined();
        expect(visibleCustomFieldRefusal({ status: "VISIBLE" }, full, "6")).toBeUndefined();
    });

    it("agrees with every recorded answer: refuses what Clockify refused, with its message, and nothing it accepted", () => {
        expect(rows.length).toBeGreaterThan(100);
        for (const row of rows) {
            const name = sdkName.get(row.operationId)!;
            const refusal = inputLimitRefusal(name, row.request.body);
            const label = `${row.case} (${name}, ${row.entity!.input})`;
            if (row.status < 400) expect(refusal, label).toBeUndefined();
            else if (refusal) expect({ status: refusal.status, code: refusal.code, message: refusal.message }, label)
                .toEqual({ status: row.status, code: row.response?.code, message: sameField(row, refusal.message) });
            else if (!unmodeled.has(row.entity!.input!) && INPUT_LIMIT_OPERATIONS.includes(name))
                expect.fail(`${label}: Clockify refused it with ${row.response?.message}, the SDK does not`);
        }
    });

    it("trims names before measuring them and reports where the value is", () => {
        expect(inputLimitRefusal("tags.create", { name: "  " })).toEqual({ status: 400, code: 501, message: "Tag name is required", at: "body.name" });
        expect(inputLimitRefusal("tags.create", { name: ` ${"a".repeat(100)} ` })).toBeUndefined();
        expect(inputLimitRefusal("projects.create", { name: "ab", memberships: [] })).toBeUndefined();
        expect(inputLimitRefusal("projects.updateMemberships", { memberships: [{ userId: "u", hourlyRate: { amount: -5 } }] }))
            .toMatchObject({ at: "body.memberships[0].hourlyRate.amount", message: "Amount has to be a positive value." });
        expect(inputLimitRefusal("timeEntries.startTimer", [{ id: "e", start: "2024-01-01T10:00:00Z", end: "2024-01-01T09:00:00Z" }]))
            .toMatchObject({ at: "body[0].start", message: "Start datetime 2024-01-01T10:00:00Z is greater than end datetime 2024-01-01T09:00:00Z." });
        expect(inputLimitRefusal("timeEntries.create", { start: "2024-01-01T10:00:00.250+02:00", end: "2024-01-01T10:00:00.250+02:00" })).toBeUndefined();
        expect(inputLimitRefusal("timeEntries.create", { start: "2024-01-01T00:00:00Z", end: "2024-02-12T00:00:00Z" }))
            .toMatchObject({ message: "Time entry cannot have duration more than 999 hours." });
        expect(inputLimitRefusal("clients.update", { name: "a", email: "not-an-email" }))
            .toEqual({ status: 400, code: 501, message: "Please enter valid value for email", at: "body.email" });
        expect(inputLimitRefusal("clients.create", { name: "a", email: "not-an-email" })).toMatchObject({ at: "body.email" });
        // Only a malformed address was recorded refused; an empty one is unmeasured and is sent.
        expect(inputLimitRefusal("clients.update", { name: "a", email: "" })).toBeUndefined();
        expect(inputLimitRefusal("clients.create", { name: "a", email: "" })).toBeUndefined();
        expect(inputLimitRefusal("clients.update", { name: "a", email: "billing@example.com" })).toBeUndefined();
        expect(inputLimitProblems("clients.update", { name: "a", ccEmails: ["a@x.io", "b@x.io", "c@x.io", "d@x.io"] }))
            .toEqual(["body.ccEmails: Number of additional emails must be less than 3 (Clockify 400, code 501)"]);
    });

    it("stops the request before it is sent", () => {
        const sent: string[] = [];
        const client = createClockifyClient({ apiKey: "k", fetch: async (input) => { sent.push(String(input)); return new Response("{}"); } });
        const tags = operations().get("tags.create")!;
        expect(operationInputProblems(tags, { workspaceId: "w", body: { name: "x".repeat(101) } }))
            .toEqual(["body.name: Tag name cannot be longer than 100. (Clockify 400, code 501)"]);
        expect(() => callOperation(client, "tags.create", { workspaceId: "w", body: { name: "a<b>" } })).toThrow(/Don't use "<" and ">"/);
        expect(sent).toEqual([]);
    });
});
