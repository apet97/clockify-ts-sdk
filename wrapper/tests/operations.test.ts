import { readFileSync } from "node:fs";

import { describe, expect, expectTypeOf, it } from "vitest";

import { ADDON_SCOPE_OPERATIONS } from "../addon-scopes.js";
import { behavior } from "../behavior.js";
import { createClockifyClient } from "../create-client.js";
import {
    callOperation,
    currentRecord,
    findOperation,
    matchOperation,
    operationInputProblems,
    OperationInputError,
    operations,
    searchOperations,
    type Operation,
    type OperationCall,
    type OperationInput,
    type OperationName,
    type OperationSchema,
} from "../operations.js";
import type { ClockifyApi } from "../requests.js";
import * as updates from "../updates.js";

import { inputFor, sample } from "./operation-samples.js";

const all = [...operations().values()];
const parity = JSON.parse(readFileSync(new URL("../../spec/surface/operation-parity.json", import.meta.url), "utf8")) as {
    operations: { operationId: string; sdk: string; method: string; path: string }[];
};
const plainRequests = JSON.parse(readFileSync(new URL("./fixtures/plain-requests.json", import.meta.url), "utf8")) as [string, OperationName][];

function recordingClient() {
    const sent: Request[] = [];
    const client = createClockifyClient({
        apiKey: "k",
        fetch: async (input, init) => {
            sent.push(new Request(input, init));
            return Response.json({});
        },
    });
    return { client, sent };
}

function expectedPath(operation: Operation, input: OperationInput): string {
    const given: Record<string, unknown> = { workspaceId: input.workspaceId, ...input.path };
    return operation.path.replace(/\{([^}]+)\}/g, (_match, name: string) => encodeURIComponent(String(given[name])));
}

const queryPairs = (query: OperationInput["query"]) =>
    Object.entries(query ?? {})
        .flatMap(([name, value]) => (Array.isArray(value) ? value : [value]).map((item) => `${name}=${String(item)}`))
        .sort();

describe("the operation catalog", () => {
    it("lists each generated method once, under its SDK name", () => {
        expect(all.map(({ name, operationId, method, path }) => [`client.${name}`, operationId, method, path]).sort()).toEqual(
            parity.operations.map(({ sdk, operationId, method, path }) => [sdk, operationId, method, path]).sort(),
        );
    });

    it.each(["minimal", "full"])("sends every operation exactly as declared (%s input)", async (kind) => {
        for (const operation of all) {
            const { client, sent } = recordingClient();
            const input = inputFor(operation, kind === "full");
            expect(operationInputProblems(operation, input), operation.name).toEqual([]);
            const { rawResponse } = await callOperation(client, operation.name, input).withRawResponse();
            expect(rawResponse.expectsId, operation.name).toBe(operation.expectsId === true);
            expect(sent, operation.name).toHaveLength(1);
            const url = new URL(sent[0]!.url);
            expect(sent[0]!.method, operation.name).toBe(operation.method);
            expect(`${url.origin}${url.pathname}`, operation.name).toBe(
                operation.server + expectedPath(operation, input),
            );
            expect([...url.searchParams].map((pair) => pair.join("=")).sort(), operation.name).toEqual(
                queryPairs(input.query),
            );
            const type = sent[0]!.headers.get("content-type")?.split(";")[0];
            expect(type, operation.name).toBe(operation.media);
            if (type === "application/json")
                expect(await sent[0]!.json(), operation.name).toEqual(JSON.parse(JSON.stringify(input.body ?? {})));
        }
    });

    it("starts each list at the page that Clockify answered as the first one", () => {
        const lists = all.flatMap(({ name, input }) => {
            const { query, body } = input.properties ?? {};
            const page = (query?.properties?.page ?? body?.properties?.page)?.default;
            const first = behavior(name).pageSize.flatMap(({ label, value }) =>
                label === "observed" ? ((value as { firstPage?: number } | undefined)?.firstPage ?? []) : [],
            );
            return page === undefined || !first.length ? [] : [{ name, page, first: [...new Set(first)] }];
        });
        expect(lists.length).toBeGreaterThan(10);
        expect(lists.filter(({ page, first }) => first.some((value) => value !== page))).toEqual([]);
    });

    it("requires IDs only on creates returning the new record", () => {
        for (const name of ["tags.create", "timeEntries.duplicate", "projects.createFromTemplate", "expenses.create", "approvals.submit"]) {
            expect(findOperation(name)?.expectsId, name).toBe(true);
        }
        for (const name of ["tags.list", "tags.update", "projects.setMembers", "users.giveRole", "invoiceItems.create",
            "workspaces.addUser", "approvals.resubmit", "scheduling.createRecurring", "balanceAssignment.createBalanceAssignment"]) {
            expect(findOperation(name), name).toBeDefined();
            expect(findOperation(name)?.expectsId, name).toBeUndefined();
        }
    });

    it("has one risk order: only reads are free of effects", () => {
        for (const { name, method, effect } of all) {
            if (method === "GET") expect(effect, name).toBe("read");
            if (method === "DELETE") expect(effect, name).toBe("destructive");
            if (method === "PUT" || method === "PATCH") expect(effect, name).not.toBe("read");
        }
    });

    it("names an update helper for exactly the updates that have one", () => {
        const helpers = Object.keys(updates).filter((name) => /(Update|Body)$/.test(name));
        const named = all.flatMap(({ replacedBy }) => (replacedBy === undefined ? [] : [replacedBy]));
        expect(named.sort()).toEqual(helpers.sort());
    });

    it("says what an entry and a task lose when the body leaves a field out", () => {
        // live-update-part-of-a-second.json rows 20 and 21, live-task-empty-lists.json rows 18 and 36.
        expect(findOperation("timeEntries.update")?.description).toMatch(/`end` of a finished entry: without it, Clockify starts its timer again/);
        expect(findOperation("tasks.update")?.description).toMatch(/`assigneeIds` of the task: without them, Clockify removes the assignees/);
        const { end } = (findOperation("timeEntries.update")!.input.properties!.body as { properties: Record<string, { description?: string }> }).properties;
        expect(end?.description).toMatch(/null starts the timer of a finished entry again/);
    });

    it("says what a new entry is without `billable`", () => {
        for (const name of ["timeEntries.create", "timeEntries.createForUser"] as const) {
            const { billable } = (findOperation(name)!.input.properties!.body as { properties: Record<string, { description?: string }> }).properties;
            expect(billable?.description, name).toMatch(/Left out or null, the entry is saved as not billable, also on a billable project/);
        }
    });

    it("speaks of no repository that a reader does not have", () => {
        expect(all.filter((operation) => JSON.stringify(operation).includes("GOCLMCP")).map(({ name }) => name)).toEqual([]);
    });

    it("names one for each update that takes away a stored value when its body leaves something out", () => {
        // In these the schema requires the only field, so nothing can be left out.
        const oneField = ["expenseCategories.archive", "projects.updateTemplate", "users.updateUserCustomFieldValue"];
        const lost = Object.fromEntries(all.map(({ name }) => [name, [...new Set(behavior(name as OperationName).clears.flatMap(({ value }) => {
            const { field, onOmit } = (value ?? {}) as { field?: string; onOmit?: string };
            return field !== undefined && ["cleared", "reset"].includes(onOmit ?? "") ? [field] : [];
        }))]]));
        expect(all.filter(({ name, replacedBy }) => lost[name]!.length > 0 && replacedBy === undefined).map(({ name }) => name)).toEqual(oneField);
        for (const name of oneField) {
            const body = findOperation(name)!.input.properties!.body as { properties: object; required: string[] };
            expect(body.required, name).toEqual(Object.keys(body.properties));
        }
        // The add-on creator writes these fields into the stub of a handler.
        expect(lost).toMatchObject({
            "customFields.updateForProject": ["projectDefaultValues[0].value"],
            "projects.updateEstimate": ["timeEstimate.active", "timeEstimate.resetOption", "budgetEstimate.active", "budgetEstimate.resetOption", "budgetEstimate.includeExpenses"],
            "projects.updateMemberships": ["memberships[0].hourlyRate", "memberships[0].costRate", "memberships[1]"],
            "scheduling.updateRecurring": ["hoursPerDay", "billable", "note", "taskId", "startTime"],
        });
    });

    it("marks exactly the writes that do not name the record that they change", () => {
        expect(all.flatMap(({ name, actsOnCurrent }) => (actsOnCurrent === undefined ? [] : [[name, actsOnCurrent]])).sort()).toEqual([
            ["invoiceItems.delete", { record: "invoice line" }],
            ["timeEntries.create", { record: "running timer", unlessBodyHas: "end" }],
            ["timeEntries.createForUser", { record: "running timer", unlessBodyHas: "end" }],
            ["timeEntries.updateForUser", { record: "running timer" }],
        ]);
    });

    it.each([
        ["a start", "timeEntries.create", { body: { start: "2026-12-01T12:00:00Z" } }, "running timer"],
        ["a start with an empty end", "timeEntries.create", { body: { start: "2026-12-01T12:00:00Z", end: null } }, "running timer"],
        ["a start with a blank end", "timeEntries.create", { body: { start: "2026-12-01T12:00:00Z", end: "" } }, "running timer"],
        ["a start whose body is not known", "timeEntries.create", undefined, "running timer"],
        ["a start whose body is null", "timeEntries.create", { body: null }, "running timer"],
        ["an entry with an end", "timeEntries.create", { body: { start: "2026-12-01T12:00:00Z", end: "2026-12-01T13:00:00Z" } }, undefined],
        ["a stop, which has an end", "timeEntries.updateForUser", { body: { end: "2026-12-01T13:00:00Z" } }, "running timer"],
        ["the delete of an invoice line", "invoiceItems.delete", {}, "invoice line"],
        ["the update of a named entry", "timeEntries.update", { body: { start: "2026-12-01T12:00:00Z" } }, undefined],
    ])("says which record %s changes without naming it", (_name, operation, input, record) => {
        expect(currentRecord(findOperation(operation)!, input)).toBe(record);
    });

    it("finds each operation by its method and path", () => {
        for (const operation of all) {
            const input = inputFor(operation, false);
            const found = matchOperation(operation.method, expectedPath(operation, input));
            expect(found?.operation.name, operation.name).toBe(operation.name);
            for (const [name, value] of Object.entries(found!.path)) {
                expect(value, operation.name).toBe(String(name === "workspaceId" ? input.workspaceId : input.path?.[name]));
            }
        }
        expect(matchOperation("post", "/workspaces/w/time-entries/")?.operation.name).toBe("timeEntries.create");
        expect(matchOperation("PATCH", "/workspaces/w/tags")).toBeUndefined();
        expect(matchOperation("GET", "/workspaces/w/tags?page=2")).toBeUndefined();
    });

    it("gives each operation the add-on scope of the scope table", () => {
        expect(all.map(({ name, method, path, service, addonScope }) => ({ operation: name, method, path, service, addonScope }))).toEqual(
            ADDON_SCOPE_OPERATIONS,
        );
    });

    it("types a call by its operation name", () => {
        expectTypeOf<Awaited<OperationCall<"tags.get">>>().toEqualTypeOf<ClockifyApi.Tag>();
        expectTypeOf<"tags.get" extends OperationName ? true : false>().toEqualTypeOf<true>();
        expectTypeOf<"tags.fetch" extends OperationName ? true : false>().toEqualTypeOf<false>();
    });
});

describe("findOperation and searchOperations", () => {
    it.each(["tags.get", "getWorkspacesWorkspaceIdTagsTagId", "clockify_api_tags_get"])("knows an operation as %s", (reference) => {
        expect(findOperation(reference)?.name).toBe("tags.get");
        expect(searchOperations(reference).map(({ name }) => name)).toEqual(["tags.get"]);
    });

    it("does not guess", () => {
        expect(findOperation("tags.fetch")).toBeUndefined();
        expect(searchOperations("zebra quasar")).toEqual([]);
    });

    it("finds every operation by its own words and by its summary", () => {
        const rank = ({ name }: Operation, query: string) =>
            searchOperations(query).findIndex((operation) => operation.name === name);
        for (const operation of all) {
            expect(rank(operation, operation.name.replace(".", " ")), operation.name).toBeOneOf([0, 1]);
            expect(rank(operation, operation.summary ?? operation.name), operation.name).toBeOneOf([0, 1, 2, 3, 4]);
        }
    });

    it.each([
        ["create a project", "projects.create"],
        ["list all the tags", "tags.list"],
        ["delete client", "clients.delete"],
        ["detailed report", "reports.detailed"],
        ["mark entries as invoiced", "timeEntries.markInvoiced"],
        ["who is logged in", "users.getCurrentUser"],
    ])("answers %j with %s among the first five", (query, name) => {
        expect(searchOperations(query).slice(0, 5).map((operation) => operation.name)).toContain(name);
    });

    // Clockify's words mislead here: timeEntries.startTimer replaces entries in bulk, and timeEntries.updateForUser stops a timer.
    it.each(plainRequests)("answers %j with %s first", (query, name) => {
        expect(searchOperations(query)[0]?.name).toBe(name);
    });

    it("puts a deletion first only when the request asks for one", () => {
        const nouns = ["entry", "timer", "project", "task", "tag", "client", "expense", "invoice", "holiday", "webhook", "user group", "time off policy"];
        const verbs = ["change", "edit", "rename", "archive", "show", "open", "copy", "stop", "approve", "record"];
        const requests = nouns.flatMap((noun) => verbs.flatMap((verb) => [`${verb} a ${noun}`, `${verb} the ${noun} of a user`]));
        expect(requests.filter((request) => searchOperations(request)[0]?.method === "DELETE")).toEqual([]);
        expect(searchOperations("remove a tag")[0]?.name).toBe("tags.delete");
        // What stands after "from" or "of" is not what the request deletes.
        for (const [request, kept] of [
            ["remove the assignees of a task", "tasks"], ["remove a tag from a time entry", "timeEntries"],
            ["remove the client from a project", "projects"], ["remove a user from a project", "projects"],
        ] as const) {
            const first = searchOperations(request).slice(0, 3).filter(({ method, name }) => method === "DELETE" && name.startsWith(`${kept}.`));
            expect(first.map(({ name }) => name), request).toEqual([]);
        }
    });

    it("says that the call named startTimer starts no timer", () => {
        expect(operations().get("timeEntries.startTimer")?.summary).toBe("Bulk replace time entries, no timer");
    });
});

describe("operationInputProblems", () => {
    const problems = (name: OperationName, input: OperationInput) =>
        operationInputProblems(operations().get(name)!, input);
    const project = { workspaceId: "w", path: { projectId: "p" } };

    it("refuses a rate whose since lies in the future, as Clockify does with 400 code 501", () => {
        const user = { workspaceId: "w", path: { userId: "u" } };
        const later = new Date(Date.now() + 86_400_000).toISOString().replace(/\.\d{3}Z$/, "Z");
        for (const name of ["workspaces.updateUserHourlyRate", "workspaces.updateUserCostRate"] as const) {
            expect(problems(name, { ...user, body: { amount: 50, since: later } })).toEqual(["body.since must not be in the future"]);
            expect(problems(name, { ...user, body: { amount: 50, since: "2020-01-01T00:00:00Z" } })).toEqual([]);
            expect(problems(name, { ...user, body: { amount: 50 } })).toEqual([]);
        }
    });

    it("names everything that is missing", () => {
        expect(problems("tasks.create", {})).toEqual([
            "workspaceId is missing",
            "path.projectId is missing",
            "body.name is missing",
        ]);
        expect(problems("workspaces.list", {})).toEqual([]);
    });

    it.each([
        [{ ...project, body: { name: "Name", nme: "x" } }, "body.nme is not a field of this operation"],
        [{ ...project, body: { name: "Name", billable: "yes" } }, "body.billable must be boolean"],
        [{ ...project, body: { name: "Name", color: "red" } }, "body.color must match ^#(?:[0-9a-fA-F]{6}){1}$"],
        [{ ...project, body: { name: "Name", costRate: { amount: -1 } } }, "body.costRate.amount must be at least 0"],
        [{ ...project, body: { name: "Name", costRate: { amount: 1.5 } } }, "body.costRate.amount must be integer"],
        [{ ...project, body: { name: "Name", costRate: {} } }, "body.costRate.amount is missing"],
        [{ ...project, body: [] }, "body must be object"],
        [{ ...project, query: { archived: true }, body: { name: "Name" } }, "query is not an input of this operation"],
        [{ workspaceId: "w", path: { projectId: 7 }, body: { name: "Name" } }, "path.projectId must be string"],
    ] as [OperationInput, string][])("refuses %j", (input, problem) => {
        expect(problems("projects.update", input)).toEqual([problem]);
    });

    it.each([
        [{ type: "string", minLength: 2, maxLength: 3 }, "a", "ab", "abc", "abcd", " characters"],
        [{ type: "number", minimum: 2, maximum: 3 }, 1.9, 2, 3, 3.1, ""],
        [{ type: "array", minItems: 2, maxItems: 3 }, [1], [1, 2], [1, 2, 3], [1, 2, 3, 4], " items"],
    ] as [OperationSchema, unknown, unknown, unknown, unknown, string][])("holds a value to the limits of %j", (schema, below, least, most, above, unit) => {
        const operation = { ...operations().get("tags.create")!, path: "/tags", input: { type: "object", properties: { body: schema } } };
        const check = (body: unknown) => operationInputProblems(operation, { body });
        expect([check(least), check(most)]).toEqual([[], []]);
        expect(check(below)).toEqual([`body must be at least 2${unit}`]);
        expect(check(above)).toEqual([`body must be at most 3${unit}`]);
    });

    it("takes a member of a body that the API leaves open", () => {
        const open = [...operations().values()].find(({ input }) => {
            const body = input.properties?.body;
            return body?.type === "object" && body.properties !== undefined && body.additionalProperties !== false;
        })!;
        const input = inputFor(open, false);
        const body = { ...(input.body as object), unheardOf: 1 };
        expect(operationInputProblems(open, { ...input, body })).toEqual([]);
    });

    it.each(["\ud800", "a\udc00b", ["x", "\ud800"]])("refuses the query value %j, which no URL can carry", (name) => {
        expect(problems("tags.list", { workspaceId: "w", query: { name } as never })).toContain("query.name must be well-formed Unicode");
        expect(problems("tags.list", { workspaceId: "w", query: { name: "\u{1f600}" } })).toEqual([]);
    });

    it("does not take a member every object has for a declared field", () => {
        const body = { name: "Name", toString: "x" } as unknown;
        expect(problems("projects.update", { ...project, body })).toEqual(["body.toString is not a field of this operation"]);
    });

    it("checks enums, array items and alternatives", () => {
        const request = { workspaceId: "w", path: { userId: "u" } };
        expect(problems("timeEntries.listForUser", { ...request, query: { "timeViewMode": "X" } })[0]).toMatch(
            /^query\.timeViewMode must be one of /,
        );
        const invoice = operations().get("invoices.update")!.input.properties!.body!;
        const body = sample(invoice, false) as Record<string, unknown>;
        const given = (visibleZeroFields: unknown) =>
            problems("invoices.update", { workspaceId: "w", path: { invoiceId: "i" }, body: { ...body, visibleZeroFields } });
        expect(given(["TAX"])).toEqual([]);
        expect(given(["VAT"])).toEqual(["body.visibleZeroFields has none of the accepted forms"]);
    });

    it("accepts null exactly where the API does", () => {
        const logs = (sortByNewest: unknown) =>
            problems("webhooks.searchLogs", { workspaceId: "w", path: { webhookId: "h" }, body: { sortByNewest } });
        expect(logs(null)).toEqual([]);
        expect(logs(true)).toEqual([]);
        expect(logs("yes")).toEqual(["body.sortByNewest must be boolean"]);
        const field = { workspaceId: "w", path: { userId: "u", customFieldId: "f" } };
        expect(problems("users.updateUserCustomFieldValue", { ...field, body: { value: null } })).toEqual([]);
        expect(problems("tags.create", { workspaceId: "w", body: { name: null } })).toEqual(["body.name must be string"]);
    });

    it("says in which order the delivery log answers, as recorded", () => {
        type Row = { path: string; request: { body?: object }; response: { id: string }[] };
        const file = new URL("../../spec/evidence/recordings/live-webhooks.json", import.meta.url);
        const searches = (JSON.parse(readFileSync(file, "utf8")) as { rows: Row[] }).rows.filter(row => row.path.endsWith("/logs"));
        /** The attempts of the recorded search with this body, in the order of the reply. */
        const order = (body: object) =>
            searches.find(row => JSON.stringify(row.request.body) === JSON.stringify(body))!.response.map(attempt => attempt.id);
        const body = operations().get("webhooks.searchLogs")!.input.properties!.body!;
        const [{ default: usual }] = body.properties!.sortByNewest!.anyOf as [OperationSchema];
        expect(order({})).toHaveLength(3);
        expect(order({})).toEqual(order({ sortByNewest: usual, status: "ALL" }));
        expect(order({})).not.toEqual(order({ sortByNewest: !usual, status: "ALL" }));
    });

    it("checks a body the spec assembles from two schemas", () => {
        const update = (body: object) => problems("clients.update", { workspaceId: "w", path: { clientId: "c" }, body });
        expect(update({ name: "Acme", ccEmails: ["a@example.com"] })).toEqual([]);
        expect(update({ ccEmails: "a@example.com" })).toEqual(["body.name is missing", "body.ccEmails must be array"]);
    });

    it("describes inputs with one small set of keywords", () => {
        const known = new Set([
            "type", "properties", "required", "additionalProperties", "items", "enum", "anyOf", "minLength", "maxLength", "pattern",
            "minimum", "maximum", "minItems", "maxItems", "uniqueItems", "format", "default", "description", "deprecated",
        ]);
        const unknown: string[] = [];
        const visit = (schema: OperationSchema, at: string): void => {
            for (const key of Object.keys(schema)) if (!known.has(key)) unknown.push(`${at}.${key}`);
            for (const [name, child] of Object.entries(schema.properties ?? {})) visit(child, `${at}.${name}`);
            for (const child of [...(schema.anyOf ?? []), ...(schema.items ? [schema.items] : [])]) visit(child, at);
        };
        for (const { name, input } of all) visit(input, name);
        expect(unknown).toEqual([]);
    });

    it("accepts an empty group the operation does not declare, and an undefined field", () => {
        expect(problems("workspaces.list", { path: {}, query: {} })).toEqual([]);
        expect(problems("projects.update", { ...project, body: { name: "Name", note: undefined } })).toEqual([]);
    });

    it("wants a file for a binary field", () => {
        const upload = (body: unknown) => problems("files.uploadImage", { body });
        expect(upload({ file: new Blob(["x"]) })).toEqual([]);
        expect(upload({ file: new Uint8Array([1]) })).toEqual([]);
        for (const file of [null, undefined, "text", {}, 5, [1]]) {
            const problem = file === undefined ? "body.file is missing" : "body.file must be a file (a Blob or bytes)";
            expect(upload({ file })).toEqual([problem]);
        }
    });

    it.each([
        "projects.update", "tags.update", "timeEntries.update", "projects.setMembers", "memberProfiles.update",
    ] as const)("wants the body of %s, but accepts an empty one it is given", (name) => {
        const { path } = inputFor(operations().get(name)!, false);
        const { body: schema } = operations().get(name)!.input.properties!;
        const required = (schema?.required ?? []).map((field) => `body.${field} is missing`);
        const given = (body: unknown) => problems(name, { workspaceId: "w", ...(path ? { path } : {}), body } as OperationInput);
        expect(given(undefined)).toEqual(required.length > 0 ? required : ["body is missing"]);
        expect(given(null)).toEqual(["body must be object"]);
        expect(given({})).toEqual(required);
    });

    it("names the time unit of a new time-off policy, without which Clockify refuses it", () => {
        const { rows } = JSON.parse(readFileSync(new URL("../../spec/evidence/recordings/live-policies.json", import.meta.url), "utf8"));
        for (const { status, request, response } of rows.slice(59, 61)) {
            expect([status, response.message]).toEqual([400, expect.stringContaining("'timeUnit'")]);
            expect(problems("timeOffPolicies.create", { workspaceId: "w", body: request.body } as OperationInput)).toEqual(["body.timeUnit is missing"]);
        }
    });

    it("says what is wrong with the value of a field that can also be null", () => {
        const holiday = (automaticTimeEntryCreation: unknown) => problems("holidays.create", { workspaceId: "w",
            body: { name: "Day", datePeriod: { startDate: "2026-01-01", endDate: "2026-01-01" }, automaticTimeEntryCreation } } as OperationInput);
        expect(holiday({ enabled: true })).toEqual(["body.automaticTimeEntryCreation.defaultEntities is missing"]);
        expect(holiday(null)).toEqual([]);
        expect(problems("projects.update", { workspaceId: "w", path: { projectId: "p" }, body: { clientId: 7 } })).toEqual(["body.clientId must be string"]);
    });

    it("takes null where Clockify accepted a recorded request with null", () => {
        // Recorded requests with a null that the official document does not allow. scripts/spec/sdk-document.test.mjs has all fields. Two rows are
        // not here, because the SDK refuses another part of them: a budget with a fraction of a cent, and a client whose email the recorder hid.
        const accepted: Record<string, number[]> = {
            "live-holiday-parts": [2, 5, 7, 10], "live-time-off-entries": [22], "live-project-details": [13],
            "probe-project-lists": [64, 65, 66], "report-surface-detailed": [90], "live-empty-report-filters": [64, 65], "directory-clients": [90],
            "live-project-writes": [175], "live-plan-lists": [144], "live-tag-null": [11, 15],
            "live-rates-after-updates": [74], "live-plan-forms": [71, 76, 83, 121],
        };
        type Row = { operationId: string; status: number; request: { body: object } };
        const hasNull = (value: unknown): boolean => value === null || (typeof value === "object" && Object.values(value).some(hasNull));
        for (const [name, indexes] of Object.entries(accepted)) {
            const { rows } = JSON.parse(readFileSync(new URL(`../../spec/evidence/recordings/${name}.json`, import.meta.url), "utf8")) as { rows: Row[] };
            for (const index of indexes) {
                const { operationId, status, request: { body } } = rows[index]!, operation = all.find((item) => item.operationId === operationId)!;
                const path = Object.fromEntries((operation.input.properties?.path?.required ?? []).map((key) => [key, "x"]));
                expect([Math.floor(status / 100), hasNull(body)], `${name} ${index}`).toEqual([2, true]);
                expect(operationInputProblems(operation, { workspaceId: "w", path, body } as OperationInput), `${name} ${index}`).toEqual([]);
            }
        }
    });

    it("refuses null where a publication then reached another person too, or where its effect is unknown", () => {
        const dates = { start: "2093-03-02T00:00:00Z", end: "2093-03-08T00:00:00Z" };
        const publish = (body: object) => problems("scheduling.publish", { workspaceId: "w", body: { ...dates, ...body } });
        // live-plan-forms.json rows 77 to 79: userFilter null published the drafts of both people.
        expect(publish({ userFilter: null })).toEqual(["body.userFilter must be object"]);
        expect(publish({ notifyUsers: null })).toEqual(["body.notifyUsers must be boolean"]);
        expect(publish({ viewType: null })).toHaveLength(1);
        expect(publish({ search: null, userGroupFilter: null })).toEqual([]);
    });

    it("takes a recorded null of a create and a filter, and of a change that then shows no value", () => {
        type Row = { case: string; operationId: string; method: string; status: number; request: { body?: object }; response: Record<string, unknown> | null };
        // Two requests share the type of these bodies, and the other one refuses null or reads it as a value. The estimates: projectEstimateBody.
        const refused = ["time-off.own.note", "webhook.update.name", "project.estimate.budgetEstimate", "project.estimate.estimateReset"];
        // An update never changes the type and the filter of a shared report, so null says the same as leaving them out.
        const kept = ["link.update.type", "link.update.filter"];
        const wrong: string[] = [];
        for (const file of ["live-null-fields", "live-empty-texts"]) {
            const { rows } = JSON.parse(readFileSync(new URL(`../../spec/evidence/recordings/${file}.json`, import.meta.url), "utf8")) as { rows: Row[] };
            for (const [index, { case: name, operationId, method, status, request: { body }, response }] of rows.entries()) {
                const field = /^(.+)\.null$/.exec(name)?.[1];
                if (field === undefined || status >= 300 || body === undefined) continue;
                const operation = all.find((item) => item.operationId === operationId)!, path = Object.fromEntries((operation.input.properties?.path?.required ?? []).map((key) => [key, "x"]));
                const key = field.split(".").at(-1)!, reply = [response].flat()[0], value = key === "end" ? (reply?.timeInterval as Record<string, unknown>).end : reply?.[key];
                const empty = value === null || (key === "clientId" && value === "");
                const expected = !refused.includes(field) && (method === "POST" || empty || kept.includes(field));
                const problems = operationInputProblems(operation, { workspaceId: "w", path, body } as OperationInput);
                if ((problems.length === 0) !== expected) wrong.push(`${file} ${index} ${name}: ${problems.join() || "taken"}`);
            }
        }
        expect(wrong).toEqual([]);
    });

    it("wants every part that is required, and no null in place of one", () => {
        for (const operation of all) {
            const input = inputFor(operation, false);
            for (const part of ["path", "query", "body"] as const) {
                const schema = operation.input.properties?.[part];
                const without = { ...input, [part]: undefined };
                const isRequired = operation.input.required?.includes(part) === true;
                const missing = (schema?.required ?? []).map((name) => `${part}.${name} is missing`);
                expect(operationInputProblems(operation, without as OperationInput), `${operation.name} ${part}`).toEqual(
                    isRequired && missing.length === 0 ? [`${part} is missing`] : isRequired ? missing : [],
                );
                if (part === "path") continue;
                const nulled = operationInputProblems(operation, { ...input, [part]: null } as unknown as OperationInput);
                expect(nulled, `${operation.name} ${part}`).toEqual([
                    schema === undefined ? `${part} is not an input of this operation` : `${part} must be ${schema.type}`,
                ]);
            }
        }
    });

    it("refuses a repeated item where the API wants distinct ones", () => {
        const create = (assigneeIds: unknown) =>
            problems("tasks.create", { workspaceId: "w", path: { projectId: "p" }, body: { name: "Task", assigneeIds } });
        expect(create(["u", "v"])).toEqual([]);
        expect(create([])).toEqual([]);
        expect(create(["u", "u"])).toEqual(["body.assigneeIds must not repeat an item"]);
        const repeatable = { type: "array", items: {} };
        const operation = { ...operations().get("tags.list")!, input: { type: "object", properties: { query: repeatable } } };
        expect(operationInputProblems(operation as unknown as Operation, { workspaceId: "w", query: ["a", "a"] as never })).toEqual([]);
    });

    it.each(["", " ", ".", "..", " .. ", "\ud800", "a\udc00b"])("refuses %j, which is not the name of a record", (segment) => {
        const shown = JSON.stringify(segment);
        expect(problems("tags.get", { workspaceId: "w", path: { tagId: segment } })).toEqual([`path.tagId must not be ${shown}`]);
        expect(problems("tags.get", { workspaceId: segment, path: { tagId: "t" } })).toEqual([`workspaceId must not be ${shown}`]);
    });

    it.each(["a b", "ä", "\u{1f600}", "…"])("sends %j as a path parameter", (segment) => {
        expect(problems("tags.get", { workspaceId: segment, path: { tagId: segment } })).toEqual([]);
    });

    it.each([[{}], [5], [null], [true], [["w"]]])("refuses the workspace id %j", (workspaceId) => {
        const input = { workspaceId, path: { tagId: "t" } } as unknown as OperationInput;
        expect(problems("tags.get", input)).toEqual(["workspaceId must be string"]);
    });

    it("says that an operation does not exist", () => {
        const { client, sent } = recordingClient();
        expect(() => callOperation(client, "tags.fetch" as "tags.get")).toThrow(
            new TypeError('There is no operation named "tags.fetch".'),
        );
        expect(sent).toEqual([]);
    });

    it("stops a call before anything is sent", () => {
        const { client, sent } = recordingClient();
        expect(() => callOperation(client, "tags.get", { workspaceId: "w" })).toThrow(OperationInputError);
        expect(() => callOperation(client, "tags.get", { workspaceId: "w" })).toThrow(
            "tags.get: path.tagId is missing",
        );
        expect(sent).toEqual([]);
    });

    it("passes request options to the generated method", async () => {
        const { client, sent } = recordingClient();
        await callOperation(client, "workspaces.list", {}, { headers: { "X-Trace": "t" } });
        expect(sent[0]!.headers.get("x-trace")).toBe("t");
    });
});
