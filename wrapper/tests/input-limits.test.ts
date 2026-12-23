import { readFileSync, readdirSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { createClockifyClient } from "../create-client.js";
import { INPUT_LIMIT_OPERATIONS, inputLimitProblems, inputLimitRefusal, visibleCustomFieldRefusal } from "../input-limits.js";
import { callOperation, operationInputProblems, operations } from "../operations.js";

import { officialDocument } from "./official-document.js";

interface Row {
    case: string;
    operationId: string;
    method: string;
    path?: string;
    route?: string;
    status: number;
    request: { body?: unknown };
    response: { code?: number; message?: string } | null;
    entity?: { input?: string };
}
const json = (file: string): unknown => JSON.parse(readFileSync(new URL(`../../${file}`, import.meta.url), "utf8"));
const read = (file: string) => (json(`spec/evidence/recordings/${file}`) as { rows: Row[] }).rows;
const rows = [...read("input-limits.json"), ...read("input-limits-more.json")].filter((row) => typeof row.entity?.input === "string");
const parity = json("spec/surface/operation-parity.json") as { operations: { operationId: string; method: string; path: string; sdk: string }[] };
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

// Every recorded write of an operation with limits, in all recordings, by SDK operation name.
const routes = new Map(parity.operations.map((op) => [`${op.method} ${op.path}`, op.sdk.slice("client.".length)]));
const writes = new Map<string, { row: Row; label: string }[]>();
for (const file of readdirSync(new URL("../../spec/evidence/recordings/", import.meta.url)).filter((name) => name.endsWith(".json"))) {
    for (const [i, row] of (read(file) ?? []).entries()) {
        const name = routes.get(`${row?.method} ${(row?.route ?? row?.path ?? "").split("?")[0]}`);
        if (name && INPUT_LIMIT_OPERATIONS.includes(name)) writes.set(name, [...(writes.get(name) ?? []), { row, label: `${file} row ${i} (${name})` }]);
    }
}
/** The request as it was sent, without the texts that the recorder replaced. */
const sent = ({ request }: Row): unknown =>
    JSON.parse(JSON.stringify(request && "body" in request ? request.body : request ?? null), (_key, value: unknown) => (value === "redacted" ? undefined : value));

interface Schema { $ref?: string; properties?: Record<string, Schema>; items?: Schema; format?: string; pattern?: string; minLength?: number; maxLength?: number; minimum?: number }
const official = officialDocument() as {
    paths: Record<string, Record<string, { requestBody?: { content: Record<string, { schema: Schema }> } }>>;
    components: { schemas: Record<string, Schema> };
};
const template = (path: string) => path.replace(/^\/v1/, "").replace(/\{\w+\}/g, "{}");
/** Whether Clockify's document refuses the value at this place (`body.name`) in the request of this very operation. */
function documented(name: string, at: string, body: unknown): boolean {
    const { method, path } = parity.operations.find((op) => op.sdk === `client.${name}`)!;
    const operation = Object.entries(official.paths).find(([key]) => template(key) === template(path))?.[1][method.toLowerCase()];
    const resolve = (schema?: Schema): Schema => (schema?.$ref ? resolve(official.components.schemas[schema.$ref.split("/").at(-1)!]) : schema ?? {});
    let schema = resolve(Object.values(operation?.requestBody?.content ?? {})[0]?.schema), value = body;
    for (const key of at.replace(/\[(\d+)\]/g, ".$1").split(".").slice(1)) {
        schema = resolve(/^\d+$/.test(key) ? schema.items : schema.properties?.[key]);
        value = (value as Record<string, unknown>)[key];
    }
    if (typeof value === "number") return value < (schema.minimum ?? -Infinity) || (schema.format === "int32" && Math.abs(value) >= 2 ** 31);
    return typeof value === "string" && (["email", "date-time"].includes(schema.format ?? "") || value.length > (schema.maxLength ?? Infinity) ||
        value.length < (schema.minLength ?? 0) || (schema.pattern !== undefined && !new RegExp(schema.pattern).test(value)));
}

const day = "2024-01-01", noon = `${day}T12:00:00Z`;
/** A value past each kind of limit, one in each body. */
const outside: Record<string, unknown>[] = [
    ...["name", "note", "notes", "address", "description", "number", "currency"].flatMap((key) => [{ [key]: "" }, { [key]: "x".repeat(20_000) }]),
    { name: "x" }, { name: "a<b>" }, { email: "no address" }, { ccEmails: Array(5).fill("a@example.com") }, { color: "red" }, { userIds: [] }, { timeEntryIds: [] },
    ...["start", "end", "date", "issuedDate", "dueDate"].map((key) => ({ [key]: day })),
    { start: noon, end: `${day}T11:00:00Z` }, { start: noon, end: "2024-03-01T12:00:00Z" }, { issuedDate: noon, dueDate: `${day}T11:00:00Z` },
    { datePeriod: { startDate: "2024-01-02", endDate: day } },
    ...[-1, 0, 2 ** 31].flatMap((amount) => [{ amount }, { hourlyRate: { amount } }, { costRate: { amount } }, { negativeBalance: { amount } },
        { memberships: [{ hourlyRate: { amount } }] }, { memberships: [{ costRate: { amount } }] }]),
    { estimate: "-PT1H" }, { timeEstimate: { estimate: "-PT1H" } }, { budgetEstimate: -1 }, { budgetEstimate: { estimate: -1 } },
    ...["taxPercent", "tax2Percent", "value", "balance", "balanceChange"].flatMap((key) => [{ [key]: 20_000 }, { [key]: -20_000 }]),
];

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

    it("refuses nothing that Clockify accepted in any recording", () => {
        const accepted = [...writes].flatMap(([name, all]) => all.filter(({ row }) => row.status < 400).map((write) => ({ name, ...write })));
        expect(accepted.length).toBeGreaterThan(1000);
        expect(accepted.flatMap(({ name, row, label }) => inputLimitProblems(name, sent(row)).map((problem) => `${label}: ${problem}`))).toEqual([]);
    });

    it("takes no limit from another route: each one is recorded for its own, or Clockify's document states it there", () => {
        const shape = (message?: string) => message?.replace(/\d[\d.:TZ-]*/g, "#");
        const refused = INPUT_LIMIT_OPERATIONS.flatMap((name) => outside.map((value) => {
            const body = name === "timeEntries.startTimer" ? [value] : value;
            return { name, body, refusal: inputLimitRefusal(name, body) };
        })).filter(({ refusal }) => refusal);
        expect(refused.length).toBeGreaterThan(100);
        const unproven = refused.filter(({ name, body, refusal }) => !documented(name, refusal!.at, body) &&
            !writes.get(name)?.some(({ row }) => row.status === refusal!.status && shape(row.response?.message) === shape(refusal!.message)));
        expect(unproven.map(({ name, refusal }) => `${name} ${refusal!.at}: ${refusal!.message}`)).toEqual([]);
    });

    it("refuses a name with < and > where Clockify did, with its code, in nine kinds of records", () => {
        // The renames that got 403 are left out: Clockify reads the name before it looks at the role.
        const named = [...writes].flatMap(([name, all]) => all.filter(({ row, label }) => label.startsWith("live-renamed-tags") && row.status !== 403)
            .map(({ row, label }) => ({ name, row, label })));
        expect(new Set(named.filter(({ row }) => row.status === 400).map(({ name }) => name)).size).toBe(18);
        for (const { name, row, label } of named) {
            const expected = row.status === 400 ? { status: 400, ...row.response, at: "body.name" } : undefined;
            expect(inputLimitRefusal(name, row.request.body), label).toEqual(expected);
        }
    });

    it("refuses the forms of a time that Clockify refused in live-more-time-forms.json, with the text of each write", () => {
        const sentTimes = [...writes].flatMap(([name, all]) => all.filter(({ label }) => /^(?:timeEntries|projects)\./.test(name) && label.startsWith("live-more-time-forms"))
            .map(({ row, label }) => ({ name, row, label })));
        expect(new Set(sentTimes.filter(({ row }) => row.status === 400).map(({ name }) => name))).toEqual(new Set(["timeEntries.create", "timeEntries.createForUser",
            "timeEntries.update", "timeEntries.startTimer", "timeEntries.updateForUser", "projects.create", "projects.update", "projects.updateUserCostRate"]));
        for (const { name, row, label } of sentTimes) {
            const refusal = inputLimitRefusal(name, row.request.body);
            expect(refusal && { code: refusal.code, message: refusal.message }, label).toEqual(row.status === 400 ? row.response : undefined);
        }
    });

    it("lets a balance go down only with an update", () => {
        const refusal = (name: string, key: string) => [-1, 0, 0.5].map((amount) => inputLimitRefusal(name, { [key]: amount })?.message);
        const positive = "Balance has to be a positive value";
        // live-balances.json rows 112, 113 and 133; live-balance-changes.json rows 17, 32 and 29.
        expect(refusal("balanceAssignment.createBalanceAssignment", "balance")).toEqual([positive, positive, undefined]);
        expect(refusal("balanceAssignment.updateBalanceAssignment", "balanceChange")).toEqual([undefined, undefined, undefined]);
        expect(refusal("balances.update", "value")).toEqual([undefined, undefined, undefined]);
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
        // live-empty-texts.json, client.create.email.empty and client.update.email.empty.
        for (const action of ["clients.create", "clients.update"]) {
            expect(inputLimitRefusal(action, { name: "a", email: "" }))
                .toEqual({ status: 400, code: 1045, message: "Provided email address is not valid", at: "body.email" });
            expect(inputLimitRefusal(action, { name: "a", email: null })).toBeUndefined();
        }
        // money-invoices.json, update.discount-101.
        expect(inputLimitRefusal("invoices.update", { discountPercent: 101 }))
            .toEqual({ status: 400, code: 501, message: "Discount must be a value between -100 and 100.", at: "body.discountPercent" });
        expect(inputLimitRefusal("invoices.update", { discountPercent: 100 })).toBeUndefined();
        expect(inputLimitRefusal("clients.update", { name: "a", email: "billing@example.com" })).toBeUndefined();
        expect(inputLimitProblems("clients.update", { name: "a", ccEmails: ["a@x.io", "b@x.io", "c@x.io", "d@x.io"] }))
            .toEqual(["body.ccEmails: Number of additional emails must be less than 3 (Clockify 400, code 501)"]);
    });

    // The same request can get two texts, for a missing and for a short value. Then the SDK names one of them.
    it("names an empty and a blank text as Clockify did on that route", () => {
        const refused = read("live-empty-names.json").filter(({ status }) => status === 400);
        expect([refused.length, new Set(refused.map((row) => row.case)).size]).toEqual([116, 24]);
        for (const row of refused) {
            const refusal = inputLimitRefusal(sdkName.get(row.operationId)!, row.request.body);
            const texts = refused.filter((other) => other.case === row.case).map(({ response }) => response!.message);
            expect(refusal, row.case).toMatchObject({ status: row.status, code: row.response!.code, at: row.case.startsWith("invoice.") ? "body.currency" : "body.name" });
            expect(texts, row.case).toContain(refusal!.message);
        }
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
