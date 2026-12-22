import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { createClockifyClient } from "../create-client.js";
import { INPUT_LIMIT_OPERATIONS, inputLimitProblems, inputLimitRefusal } from "../input-limits.js";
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

    it("asks for a name when the update of a policy sends an empty one", () => {
        const row = read("live-policies.json")[47]!;
        expect(inputLimitRefusal("timeOffPolicies.update", row.request.body)).toEqual({ status: row.status, ...row.response, at: "body.name" });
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
