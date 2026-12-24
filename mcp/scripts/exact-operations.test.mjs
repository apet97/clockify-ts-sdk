import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { after, before, test } from "node:test";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { parse } from "yaml";
import { createContext } from "../src/client.ts";
import { exactOperations } from "../src/exact/catalog.ts";
import { buildServer } from "../src/server.ts";
import { createUpstream } from "./host-upstream.mjs";

function document(kind) {
    return parse(
        readFileSync(new URL(`../../spec/${kind}/clockify.${kind}.openapi.yaml`, import.meta.url), "utf8"),
    );
}
const spec = document("corrected");
function routes(doc) {
    return Object.entries(doc.paths).flatMap(([path, item]) =>
        Object.entries(item)
            .filter(([, operation]) => operation.responses)
            .map(([method, op]) => ({
                method: method.toUpperCase(),
                path,
                op,
                parameters: [...(item.parameters ?? []), ...(op.parameters ?? [])],
            })),
    );
}
const corrected = routes(spec);
const key = ({ method, path }) => method + " " + path.replace(/\{[^}]+\}/g, "{}");
function resolve(x) {
    if (x?.$ref)
        return resolve(
            x.$ref
                .slice(2)
                .split("/")
                .reduce((v, k) => v[k], spec),
        );
    return x;
}
const collapse = (text) => text?.replace(/\s+/g, " ").trim().replace(/^Represents (the |an? )?/, "").replace(/^./, (first) => first.toUpperCase());
const letters = (text) => text.replace(/[^a-z]/gi, "").toLowerCase();
function repeats(name, text) {
    const said = letters(text.replace(" identifier across the system.", " id"));
    return said === letters(name) || (name === "page" && said === "pagenumber") || (name === "size" && said === "pagesize");
}
/** The catalog leaves out a text that only repeats the name of its parameter. */
function told(name, value) {
    if (value.description && repeats(name, value.description)) delete value.description;
    return value;
}
function meaning(schema) {
    if (Array.isArray(schema)) return schema.map(meaning);
    if (!schema || typeof schema !== "object") return schema;
    let { $ref, description, nullable, properties, allOf = [], oneOf, anyOf = oneOf, ...facets } = { ...resolve(schema), ...schema };
    const result = {};
    for (const [key, value] of Object.entries(facets)) {
        const says = { format: !/^(int32|int64|float|double)$/.test(value), minLength: value !== 0 }[key] ?? true;
        if (says && key !== "example" && !key.startsWith("x-")) result[key] = meaning(value);
    }
    for (const [name, child] of Object.entries(properties ?? {})) (result.properties ??= {})[name] = told(name, meaning(child));
    for (const { properties: more, required, null: orNull, description: inherited, ...part } of allOf.map(meaning)) {
        assert.deepEqual({ ...part, ...result }, { ...result, ...part });
        Object.assign(result, part);
        description ??= inherited;
        if (more) result.properties = { ...result.properties, ...more };
        if (required) result.required = [...new Set([...(result.required ?? []), ...required])];
        if (orNull) result.null = true;
    }
    const forms = (anyOf ?? []).filter((form) => form.type !== "null").map(meaning);
    if (forms.length === 1) Object.assign(result, forms[0]);
    else if (forms.length) result.anyOf = forms;
    if ((nullable && (result.type || forms.length)) || forms.length < (anyOf ?? []).length) result.null = true;
    if (description) result.description = collapse(description);
    return result;
}
/** A POST has nothing to clear, so its listing leaves out the null that the document allows. The check takes it. */
const withoutNull = (value) => Array.isArray(value) ? value.map(withoutNull) : value && typeof value === "object" ?
    Object.fromEntries(Object.entries(value).filter(([key, item]) => key !== "null" || item !== true).map(([key, item]) => [key, withoutNull(item)])) : value;
/**
 * A listing explains a shape that it has several times at the first place only. So a text can be missing where the document has
 * one, if the same text stands in another place of the listing. Everything else is equal.
 */
function sameMeaning(listed, expected) {
    const texts = new Set(), missing = [];
    const compare = (actual, wanted) => {
        if (Array.isArray(wanted)) return wanted.map((item, index) => compare(actual?.[index], item));
        if (!wanted || typeof wanted !== "object") return wanted;
        const { description, ...rest } = wanted;
        const isText = typeof description === "string";
        if (isText && actual?.description === undefined) missing.push(description);
        else if (isText) texts.add(description);
        return {
            ...Object.fromEntries(Object.entries(rest).map(([key, item]) => [key, compare(actual?.[key], item)])),
            ...(description !== undefined && (!isText || actual?.description !== undefined) && { description: isText ? description : compare(actual?.description, description) }),
        };
    };
    assert.deepEqual(listed, compare(listed, expected));
    assert.deepEqual(missing.filter((text) => !texts.has(text)), []);
}
function sample(schema, all, field = "") {
    if (schema.anyOf) return sample(schema.anyOf[0], all, field);
    if (schema.enum) return schema.enum[0];
    if (schema.type === "object" || schema.properties)
        return Object.fromEntries(
            Object.entries(schema.properties ?? {})
                .filter(([k]) => all || schema.required?.includes(k))
                .map(([k, v]) => [k, sample(v, all, k)]),
        );
    if (schema.type === "array")
        return Array.from({ length: Math.max(schema.minItems ?? 0, all ? 1 : 0) }, () =>
            sample(schema.items, all, field),
        );
    if (schema.type === "boolean") return false;
    if (["number", "integer"].includes(schema.type)) return schema.minimum ?? 1;
    if (schema.format === "date") return "2026-01-01";
    if (schema.format === "date-time") return "2026-01-01T00:00:00Z";
    if (schema.format === "binary") return "AP8=";
    if (schema.format === "email") return "example@example.invalid";
    if (schema.format === "uri" || /url/i.test(field)) return "https://example.com/events";
    if (schema.pattern?.includes("#")) return "#aabbcc";
    return "fixture".padEnd(schema.minLength ?? 0, "x");
}
function businessArgs(tool, all) {
    const args = sample(tool.inputSchema, all);
    delete args.confirm_token;
    delete args.dry_run;
    // A required ID list needs at least one value: the required-list rule refuses an empty one.
    for (const group of ["path", "query"]) {
        const schema = tool.inputSchema.properties[group];
        for (const name of schema?.required ?? []) {
            const field = schema.properties[name];
            if (Array.isArray(args[group]?.[name]) && args[group][name].length === 0)
                args[group][name] = [sample(field.items, all, name)];
        }
    }
    if (tool._meta.operationId === "uploadImage") {
        args.body = { filename: "image.png", contentType: "image/png", dataBase64: "AP8=" };
    }
    // A new amount is in force only with active: true and the type MANUAL, and one estimate can be active at a time
    // (live-project-details.json rows 19 to 28). projectEstimateBody refuses an amount that Clockify would drop.
    if (tool._meta.operationId === "updateProjectEstimate" && all) {
        Object.assign(args.body.timeEstimate, { active: true, type: "MANUAL", estimate: "PT8H" });
        delete args.body.budgetEstimate.estimate;
    }
    // The input limits refuse an empty list before it is sent.
    if (tool._meta.operationId === "patchWorkspacesWorkspaceIdTimeEntriesInvoiced" && !all) args.body.timeEntryIds = ["fixture"];
    return args;
}

function changedArgs(tool, args, all) {
    const other = businessArgs(tool, !all);
    if (!isDeepStrictEqual(other, args)) return other;
    for (const group of ["path", "body", "query"]) {
        const bag = other[group];
        if (!bag || typeof bag !== "object") continue;
        const schemas = tool.inputSchema.properties[group].properties ?? {};
        for (const [name, value] of Object.entries(bag)) {
            const field = schemas[name] ?? {};
            if (field.enum?.length > 1) bag[name] = field.enum.find((v) => v !== value);
            else if (field.enum) continue;
            else if (typeof value === "boolean") bag[name] = !value;
            else if (typeof value === "number") bag[name] = value + 1;
            else if (typeof value === "string") {
                const alternate = { "date-time": "2026-02-01T00:00:00Z", email: "another@example.invalid" };
                bag[name] = alternate[field.format] ?? "another";
            } else continue;
            return other;
        }
    }
    assert.fail("Need a second valid request for " + tool.name);
}
function withoutSigningToken(value) {
    if (Array.isArray(value)) return value.map(withoutSigningToken);
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(
        Object.entries(value).map(([k, v]) => [k, k === "authToken" ? "***redacted***" : withoutSigningToken(v)]),
    );
}
const postReads = new Set([
    "filterInvoices",
    "filterWorkspaceUsers",
    "searchAuditLogs",
    "getWebhookLogs",
    "getScheduledAssignmentsPerProject",
    "getUsersCapacityTotals",
    "getMultipleTimeEntries",
    "getAllTimeOffRequestsOnWorkspace",
    "generateAttendanceReport",
    "generateDetailedReport",
    "generateDetailedReportV1",
    "generateSummaryReport",
    "generateWeeklyReport",
]);
const ws = randomUUID();
let client, server, upstream, tools;
const seen = [];
let respond;
// A full-replace PUT builds its body from the record it replaces (mcp/src/exact/replacing-updates.ts). While
// `replaced` is set, the record the upstream answers at `replaced.path`, or the first record of a list it answers
// (some builders find the record in a list), gets `replaced.fields`; the listed one also gets `replaced.id`.
let replaced;
// Fields Clockify sends in a reply that the corrected spec's reply schema leaves out, so the upstream does not send
// them. The update builders refuse a record without them. The entry gets an end that fits the sample start: Clockify takes at most
// 999 hours.
const unlistedReplyFields = {
    putWorkspacesWorkspaceIdTimeEntriesTimeEntryId: { timeInterval: { start: "2026-01-01T00:00:00Z", end: "2026-01-01T01:00:00Z" } },
    putWorkspacesWorkspaceIdSharedReportsSharedReportId: { visibleToUsers: [], visibleToUserGroups: [] },
    updateTimeOffPolicy: {
        hasExpiration: false,
        negativeBalance: { amount: 0, period: "YEAR", shouldReset: false, timeUnit: "DAYS" },
        automaticAccrual: { amount: 0, period: "YEAR", timeUnit: "DAYS" },
    },
};
const replacing = new Set(
    [...exactOperations().values()].filter((op) => op.replacedBy).map((op) => op.operationId),
);

before(async () => {
    upstream = await createUpstream();
    const ctx = createContext({
        apiKey: randomUUID(),
        workspaceId: ws,
        fetch: async (input, init) => {
            const req = new Request(input, init);
            const url = new URL(req.url);
            let body;
            if (req.headers.get("content-type")?.includes("multipart")) {
                body = {};
                for (const [k, v] of await req.clone().formData()) {
                    const value =
                        typeof v === "string"
                            ? v
                            : {
                                  filename: v.name,
                                  contentType: v.type,
                                  dataBase64: Buffer.from(await v.arrayBuffer()).toString("base64"),
                              };
                    body[k] = k in body ? [body[k], value].flat() : value;
                }
            } else if (req.body) body = await req.clone().json();
            seen.push({
                method: req.method,
                host: url.host,
                pathname: url.pathname,
                query: [...url.searchParams],
                body,
                auth: req.headers.has("x-api-key"),
            });
            if (respond) return respond();
            const target = upstream.url + url.pathname.replace(/^\/(?:api\/)?v1/, "") + url.search;
            const response = await fetch(target, {
                method: req.method,
                headers: req.headers,
                body: req.body ? await req.arrayBuffer() : null,
            });
            const raw = await response.clone().text();
            const isJson = response.headers.get("content-type")?.includes("application/json");
            const data = isJson && raw ? JSON.parse(raw) : null;
            seen.at(-1).expectedMeta = {
                bodyKind: !raw ? "empty" : !isJson ? "binary" : data === null ? "json_null" : "json",
                ...(response.headers.has("last-page") && { lastPageHeader: response.headers.get("last-page") === "true" }),
            };
            if (isJson) seen.at(-1).expectedData = withoutSigningToken(data);
            if (replaced && req.method === "GET" && data && typeof data === "object") {
                const list =
                    url.pathname === replaced.path
                        ? undefined
                        : Array.isArray(data)
                          ? data
                          : Object.values(data).find(Array.isArray);
                const record = list ? list[0] : data;
                if (record && typeof record === "object") {
                    if (list) record.id = replaced.id;
                    Object.assign(record, replaced.fields);
                    return Response.json(data, { status: response.status, headers: response.headers });
                }
            }
            return response;
        },
    });
    server = buildServer(ctx, { discoveryEnv: { CLOCKIFY_MCP_TOOLS: "full,group:api" } });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(b);
    client = new Client({ name: "contract", version: "1" });
    await client.connect(a);
    tools = (await client.listTools()).tools.filter((t) => t.name.startsWith("clockify_api_"));
});
after(async () => {
    await client?.close();
    await server?.close();
    await upstream?.close();
});
function lookup(id) {
    const tool = tools.find((t) => t._meta.operationId === id);
    assert.ok(tool, id);
    return tool;
}
// The preview of a replacing PUT reads the record it carries fields from (mcp/src/exact/replacing-updates.ts). Before
// a write is sent, the client's write guard reads the caller and the workspace (wrapper/write-guard.ts), unless it
// keeps them from an earlier write. Only those GETs inside the caller's own workspace may come before the write.
// A replacing update sends each value the caller gave. Inside an object the caller gave, also one of a list, the
// builder carries the fields the caller left out.
const plain = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
function assertSentAsGiven(sent, given, label) {
    if (Array.isArray(given) && Array.isArray(sent)) {
        assert.equal(sent.length, given.length, label);
        return given.forEach((value, i) => assertSentAsGiven(sent[i], value, `${label}[${i}]`));
    }
    if (!plain(given) || !plain(sent)) return assert.deepEqual(sent, given, label);
    for (const [key, value] of Object.entries(given)) assertSentAsGiven(sent[key], value, `${label}.${key}`);
}
/** The path of every field that is sent and was not given. */
function added(sent, given, path) {
    if (Array.isArray(sent)) return sent.flatMap((value, i) => added(value, given[i], `${path}[${i}]`));
    if (!plain(sent)) return [];
    return Object.keys(sent).flatMap((key) => (key in given ? added(sent[key], given[key], `${path}.${key}`) : [`${path}.${key}`]));
}
function assertOnlyPreparationReads(start, end = seen.length) {
    // The API host serves /api/v1 and the reports host /v1.
    const own = new RegExp(`^/(?:api/)?v1/workspaces/${ws}(?:/|$)`);
    for (const { method, pathname } of seen.slice(start, end))
        assert.ok(
            method === "GET" && (pathname === "/api/v1/user" || own.test(pathname)),
            `${method} ${pathname} was sent before the confirmed write`,
        );
}
async function call(name, args, read) {
    return client.callTool({
        name: read ? "clockify_tools_read" : "clockify_tools_write",
        arguments: { tool: name, arguments: args },
    });
}
test("exactly one listed definition per official and corrected operation", () => {
    assert.deepEqual(
        routes(document("official"))
            .map((row) => key({ ...row, path: row.path.replace(/^\/v1(?=\/)/, "") }))
            .sort(),
        corrected.map(key).sort(),
    );
    assert.equal(tools.length, 175);
    assert.equal(new Set(tools.map((t) => t.name)).size, 175);
    assert.ok(tools.every((t) => /^clockify_api_[a-z0-9_]+$/.test(t.name) && t.name.length <= 60));
    const parity = JSON.parse(readFileSync(new URL("../../spec/surface/operation-parity.json", import.meta.url)));
    assert.equal(parity.summary.mcpOperationTools, tools.length);
    for (const row of parity.operations) assert.equal(lookup(row.operationId).name, row.exactOperation);
    assert.equal(tools.filter((tool) => tool._meta.deprecated === true).length, 9);
    for (const { op, path, method } of corrected) {
        const tool = lookup(op.operationId);
        assert.equal(tool._meta.path, path);
        assert.equal(tool._meta.method, method);
        assert.equal(tool._meta.server, (op.servers ?? spec.servers)[0].url);
        assert.deepEqual(tool._meta.tags, op.tags);
        assert.equal(tool.title, op.summary ?? op.operationId);
        assert.equal(tool.description, collapse(op.description) ?? op.summary ?? `${method} ${path}`);
        for (const field of ["summary", "deprecated"]) assert.equal(tool._meta[field], op[field]);
        assert.equal(tool._meta.description, collapse(op.description));
    }
});
test("no text of an exact tool only repeats the name of its parameter", () => {
    const repeated = [];
    const visit = (value, tool) => {
        if (!value || typeof value !== "object") return;
        for (const [name, child] of Object.entries(value.properties ?? {}))
            if (child.description && repeats(name, child.description)) repeated.push(tool + " " + name);
        for (const child of Object.values(value)) visit(child, tool);
    };
    for (const tool of tools) visit(tool.inputSchema, tool.name);
    assert.deepEqual(repeated, []);
});
for (const row of corrected) {
    const { op, path, method } = row;
    const read = method === "GET" || (method === "POST" && postReads.has(op.operationId));
    test(op.operationId + " independent schema and wire contract", async () => {
        const tool = lookup(op.operationId),
            schema = tool.inputSchema;
        assert.equal(tool.annotations.readOnlyHint, read);
        const body = resolve(op.requestBody),
            media = Object.keys(body?.content ?? {})[0];
        const required = [],
            groups = {};
        for (const param of row.parameters.map(resolve).filter((p) => p.name !== "workspaceId")) {
            (groups[param.in] ??= []).push(param);
        }
        for (const [group, params] of Object.entries(groups)) {
            assert.deepEqual(
                Object.keys(schema.properties[group].properties).sort(),
                params.map((p) => p.name).sort(),
            );
            assert.deepEqual(
                (schema.properties[group].required ?? []).toSorted(),
                params
                    .filter((p) => p.required)
                    .map((p) => p.name)
                    .sort(),
            );
            if (params.some((p) => p.required)) required.push(group);
            for (const p of params) {
                const expected = meaning(p.description === undefined ? p.schema : { ...resolve(p.schema), description: p.description });
                assert.deepEqual(meaning(schema.properties[group].properties[p.name]), told(p.name, expected));
            }
        }
        const keys = [
            ...Object.keys(groups),
            ...(body ? ["body"] : []),
            ...(read ? [] : ["dry_run", "confirm_token"]),
        ];
        assert.deepEqual(Object.keys(schema.properties).sort(), keys.sort());
        if (body?.required) required.push("body");
        assert.deepEqual((schema.required ?? []).toSorted(), required.sort());
        if (op.operationId === "uploadImage") {
            const form = meaning(body.content[media].schema);
            assert.deepEqual(Object.keys(form.properties), ["file"]);
            assert.deepEqual(form.required, ["file"]);
            assert.equal(form.properties.file.format, "binary");
            assert.deepEqual(schema.properties.body.required.toSorted(), [
                "contentType",
                "dataBase64",
                "filename",
            ]);
        }
        if (body && op.operationId !== "uploadImage") {
            const expected = meaning(body.content[media].schema);
            sameMeaning(meaning(schema.properties.body), method === "POST" ? withoutNull(expected) : expected);
        }
        for (const all of [false, true]) {
            const args = businessArgs(tool, all);
            const host = new URL((op.servers ?? spec.servers)[0].url);
            const expectedPath =
                host.pathname +
                path.replace(/\{(.*?)\}/g, (_, k) => encodeURIComponent(k === "workspaceId" ? ws : args.path[k]));
            const start = seen.length;
            let token;
            const replaces = replacing.has(op.operationId) && args.body !== undefined;
            if (replaces)
                replaced = {
                    path: expectedPath,
                    id: expectedPath.split("/").at(-1),
                    fields: unlistedReplyFields[op.operationId],
                };
            let sentBody = args.body;
            if (!read) {
                const preview = (await call(tool.name, { ...args, dry_run: true }, false)).structuredContent;
                assert.equal(preview.ok, true, JSON.stringify(preview.error));
                assertOnlyPreparationReads(start);
                assert.equal(preview.data.preview.host, host.host);
                assert.equal(preview.data.preview.path, expectedPath);
                assert.equal(preview.data.preview.method, method);
                assert.deepEqual(preview.data.preview.query, args.query ?? {});
                if (replaces) {
                    // The caller's fields are sent as given; the rest are carried from the record and named.
                    sentBody = preview.data.preview.body;
                    const pairs = Array.isArray(args.body) ? args.body.map((given, i) => [given, sentBody[i]]) : [[args.body, sentBody]];
                    for (const [given, sent] of pairs) {
                        for (const [key, value] of Object.entries(given)) {
                            // expenseUpdate derives changeFields from the fields it sends.
                            if (op.operationId === "updateExpense" && key === "changeFields") continue;
                            assertSentAsGiven(sent[key], value, key);
                        }
                    }
                    // The builder adds changeFields to an expense. The record does not have it, so it is not carried.
                    const left = added(sentBody, args.body, "").map((path) => path.replace(/^\./, ""));
                    assert.deepEqual(preview.data.preview.carried ?? [], left.filter((path) => op.operationId !== "updateExpense" || path !== "changeFields"));
                } else assert.deepEqual(preview.data.preview.body, args.body);
                token = preview.data.confirm_token;
                const changed = changedArgs(tool, args, all);
                const other = (await call(tool.name, { ...args, dry_run: true }, false)).structuredContent.data
                    .confirm_token;
                const mismatch = await call(tool.name, { ...changed, confirm_token: other }, false);
                assert.match(mismatch.structuredContent.error.message, /does not match this tool call/);
                assertOnlyPreparationReads(start);
            }
            // The confirmed call sends the operation's own request last. A read sends nothing else, and a write only
            // the write guard's reads.
            const prepared = seen.length;
            const receipt = await call(tool.name, token ? { ...args, confirm_token: token } : args, read);
            assert.equal(receipt.structuredContent.ok, true, JSON.stringify(receipt.structuredContent.error));
            const sent = seen.length;
            if (read) assert.equal(sent, prepared + 1);
            else {
                assert.ok(sent > prepared);
                assertOnlyPreparationReads(prepared, sent - 1);
            }
            const wire = seen.at(-1);
            assert.deepEqual(
                [wire.method, wire.host, wire.pathname, wire.auth],
                [method, host.host, expectedPath, true],
            );
            assert.deepEqual(
                wire.query.toSorted(),
                Object.entries(args.query ?? {})
                    .flatMap(([k, v]) => [v].flat().map((item) => [k, String(item)]))
                    .sort(),
            );
            if (media === "multipart/form-data") {
                const expected =
                    op.operationId === "uploadImage"
                        ? { file: args.body }
                        : Object.fromEntries(
                              Object.entries(sentBody).flatMap(([k, v]) =>
                                  Array.isArray(v) && !v.length
                                      ? []
                                      : [
                                            [
                                                k,
                                                k === "file"
                                                    ? {
                                                          filename: "receipt.bin",
                                                          contentType: "application/octet-stream",
                                                          dataBase64: v,
                                                      }
                                                    : Array.isArray(v)
                                                      ? v.length === 1
                                                          ? v[0]
                                                          : v
                                                      : String(v),
                                            ],
                                        ],
                              ),
                          );
                assert.deepEqual(wire.body, expected);
            } else assert.deepEqual(wire.body, sentBody);
            if ("expectedData" in wire) assert.deepEqual(receipt.structuredContent.data, wire.expectedData);
            assert.equal(upstream.requests.at(-1).route, path);
            assert.deepEqual(receipt.structuredContent.meta, {
                ...wire.expectedMeta,
                operationId: op.operationId,
                method,
                path: expectedPath,
                status: upstream.requests.at(-1).status,
            });
            if (token)
                assert.equal((await call(tool.name, { ...args, confirm_token: token }, false)).isError, true);
            assert.equal(seen.length, sent);
            replaced = undefined;
        }
    });
}
test("rejects invalid input and executor mismatches before dispatch", async () => {
    const start = seen.length;
    const projectId = randomUUID();
    for (const [id, args, read] of [
        ["getWorkspaceInfo", { extra: 1 }, true],
        ["getWorkspaceInfo", { path: { workspaceId: ws } }, true],
        ["getProjectById", { path: { projectId, workspaceId: randomUUID() } }, true],
        ["getProjectById", { path: { projectId }, query: { unknown: true } }, true],
        ["getAllMyWorkspaces", { query: { roles: ["UNKNOWN"] } }, true],
        ["getProjectById", {}, true],
        ["getProjectById", { path: { projectId: "." } }, true],
        ["generateDetailedReport", { body: { dateRangeStart: 1 } }, true],
        ["duplicateInvoice", { path: { invoiceId: randomUUID() } }, true],
    ])
        assert.equal(
            (await call(lookup(id).name, args, read)).structuredContent.error.code,
            "invalid_request",
            `${id} ${JSON.stringify(args)}`,
        );
    assert.equal(seen.length, start);
});

test("the read executor refuses every write, including each non-GET outside the read table", async () => {
    const start = seen.length;
    const writes = corrected.filter(({ method, op }) => method !== "GET" && !postReads.has(op.operationId));
    assert.equal(writes.length, 175 - corrected.filter(({ method }) => method === "GET").length - postReads.size);
    for (const { op } of writes) {
        const tool = lookup(op.operationId);
        assert.equal(tool.annotations.readOnlyHint, false, op.operationId);
        const args = businessArgs(tool, false);
        for (const controls of [{}, { dry_run: true }]) {
            const refused = (await call(tool.name, { ...args, ...controls }, true)).structuredContent;
            assert.equal(refused.ok, false, op.operationId);
            assert.equal(refused.error.code, "invalid_request", op.operationId);
        }
    }
    assert.equal(seen.length, start);
});

test("a webhook target on a private network is refused before the preview", async () => {
    const start = seen.length;
    for (const id of ["createWebhook", "updateWebhook"]) {
        const tool = lookup(id);
        const args = businessArgs(tool, false);
        args.body.url = "http://127.0.0.1:8080/hook";
        const refused = (await call(tool.name, { ...args, dry_run: true }, false)).structuredContent;
        assert.equal(refused.ok, false, id);
        assert.equal(refused.data?.confirm_token, undefined, id);
    }
    assert.equal(seen.length, start);
});

test("an empty or untyped success follows the declared success media", async () => {
    const workspace = lookup("getWorkspaceInfo").name;
    const receipt = lookup("downloadExpenseReceipt").name;
    const receiptArgs = { path: { expenseId: randomUUID(), fileId: randomUUID() } };
    try {
        respond = () => new Response(new Uint8Array(), { status: 200 });
        const empty = await call(workspace, {}, true);
        assert.equal(empty.structuredContent.ok, true);
        assert.equal(empty.structuredContent.data, null);
        assert.equal(empty.content.some((c) => c.type === "resource"), false);
        respond = () => new Response(new TextEncoder().encode('{"id":"w"}'), { status: 200 });
        assert.deepEqual((await call(workspace, {}, true)).structuredContent.data, { id: "w" });
        respond = () => new Response(Uint8Array.of(1, 2), { status: 200 });
        const file = await call(receipt, receiptArgs, true);
        assert.deepEqual(file.structuredContent.data, { mimeType: "application/octet-stream", size: 2 });
        assert.equal(file.content.find((c) => c.type === "resource").resource.blob, "AQI=");
    } finally {
        respond = undefined;
    }
});

test("transport failures classify like generated SDK methods and redirects are never followed", async () => {
    const tool = lookup("duplicateInvoice"),
        args = { path: { invoiceId: randomUUID() } };
    try {
        respond = () => {
            throw new RangeError("stream ended unexpectedly");
        };
        const preview = (await call(tool.name, { ...args, dry_run: true }, false)).structuredContent;
        const failure = (await call(tool.name, { ...args, confirm_token: preview.data.confirm_token }, false))
            .structuredContent;
        assert.equal(failure.error.code, "connection_error");
        const start = seen.length;
        respond = () => new Response(null, { status: 302, headers: { location: "https://example.com/elsewhere" } });
        const redirect = (await call(lookup("getWorkspaceInfo").name, {}, true)).structuredContent;
        assert.equal(redirect.ok, false);
        assert.notEqual(redirect.error.code, "connection_error");
        assert.equal(seen.length, start + 1);
    } finally {
        respond = undefined;
    }
});
test("binary resources retain bytes; oversized upload and download fail closed", async () => {
    const start = seen.length,
        n = 1024 * 1024;
    const upload = await call(
        lookup("uploadImage").name,
        {
            body: { filename: "a", contentType: "image/png", dataBase64: Buffer.alloc(n + 1).toString("base64") },
            dry_run: true,
        },
        false,
    );
    assert.equal(upload.structuredContent.ok, false);
    assert.equal(seen.length, start);
    const download = () =>
        call(
            lookup("downloadExpenseReceipt").name,
            { path: { expenseId: randomUUID(), fileId: randomUUID() } },
            true,
        );
    try {
        respond = () => new Response(Uint8Array.of(0, 255), { headers: { "content-type": "image/png" } });
        const result = await download();
        assert.deepEqual(result.content.find((c) => c.type === "resource").resource.blob, "AP8=");
        respond = () =>
            new Response(new Uint8Array(n + 1), { headers: { "content-type": "application/octet-stream" } });
        assert.match((await download()).structuredContent.error.message, /1048577/);
    } finally {
        respond = undefined;
    }
});

test("empty binary download is a zero-byte file and size failures preserve HTTP status", async () => {
    const args = { path: { expenseId: randomUUID(), fileId: randomUUID() } };
    const download = () => call(lookup("downloadExpenseReceipt").name, args, true);
    try {
        respond = () => new Response(new Uint8Array(), { headers: { "content-type": "image/png" } });
        const empty = await download();
        assert.equal(empty.content.find((c) => c.type === "resource")?.resource.blob, "");
        respond = () => new Response(new Uint8Array(1024 * 1024 + 1), { status: 400 });
        assert.equal((await download()).structuredContent.error.status, 400);
        respond = () => Response.json({ message: "Rejected", code: 501 }, { status: 400 });
        const rejected = await download();
        assert.deepEqual(
            [rejected.structuredContent.error.status, rejected.structuredContent.error.serverCode],
            [400, 501],
        );
    } finally {
        respond = undefined;
    }
});

test("mirrors the trusted routing profile on a confirmed write and classifies an ambiguous response", async () => {
    const urls = [];
    const ctx = createContext({
        apiKey: randomUUID(),
        workspaceId: ws,
        routing: { profile: "eu", acknowledgeUnconfirmedRegion: true },
        fetch: async (input, init) => {
            const request = new Request(input, init);
            urls.push(request.method + " " + request.url);
            return Response.json({ message: "try later", code: 77 }, { status: 503 });
        },
    });
    const local = buildServer(ctx);
    const [a, b] = InMemoryTransport.createLinkedPair();
    const caller = new Client({ name: "routing", version: "1" });
    try {
        await local.connect(b);
        await caller.connect(a);
        const tool = lookup("deleteWorkspacesWorkspaceIdClientsClientId").name;
        const path = { clientId: randomUUID() };
        const write = async (controls) =>
            (
                await caller.callTool({
                    name: "clockify_tools_write",
                    arguments: { tool, arguments: { path, ...controls } },
                })
            ).structuredContent;
        const preview = await write({ dry_run: true });
        assert.equal(preview.data.preview.host, "euc1.clockify.me");
        assert.deepEqual(urls, []);
        const failure = await write({ confirm_token: preview.data.confirm_token });
        // The write guard's reads come first and follow the routing profile too. They fail here, so the write is sent.
        assert.equal(urls.at(-1), "DELETE https://euc1.clockify.me" + preview.data.preview.path);
        assert.ok(urls.length > 1 && urls.slice(0, -1).every((url) => url.startsWith("GET https://euc1.clockify.me/")), urls.join("\n"));
        assert.equal(failure.error.status, 503);
        assert.equal(failure.error.serverCode, 77);
        assert.equal(failure.recovery.retryable, false);
        assert.match(failure.recovery.hint, /may already/);
    } finally {
        await caller.close();
        await local.close();
    }
});

test("scope-changing inputs and all deletes require admin authorization", () => {
    for (const tool of tools) {
        const { method, path, operationId } = tool._meta;
        const risk = tool._meta["io.github.apet97.clockify115/risk"];
        if (method === "DELETE") assert.equal(risk, "destructive", operationId);
        if (tool.annotations.readOnlyHint) continue;
        const body = tool.inputSchema.properties.body?.properties ?? {};
        if (
            path.includes("{userId}") ||
            path.endsWith("/cost-rate") ||
            path.endsWith("/hourly-rate") ||
            path.endsWith("/memberships") ||
            path.endsWith("/token") ||
            path.endsWith("/invoices/settings") ||
            path === "/workspaces" ||
            body.assigneeIds ||
            body.costRate ||
            body.memberships ||
            body.automaticTimeEntryCreation
        )
            assert.ok(["privileged", "destructive"].includes(risk), operationId);
        assert.equal(tool._meta["io.github.apet97.clockify115/confirmation"], "preview_token");
    }
});

test("multipart expense file can carry arbitrary octets using the declared string field", async () => {
    const op = lookup("createExpense");
    const args = sample(op.inputSchema, false);
    args.body.file = "AP8=";
    const preview = (await call(op.name, { ...args, dry_run: true }, false)).structuredContent;
    assert.ok(preview.ok);
    const commit = await call(op.name, { ...args, confirm_token: preview.data.confirm_token }, false);
    assert.equal(commit.structuredContent.ok, true);
    assert.equal(seen.at(-1).body.file.dataBase64, "AP8=");
});

test("the bare group selector adds exact operations to lean", async () => {
    const selected = buildServer(
        createContext({
            apiKey: randomUUID(),
            workspaceId: ws,
            fetch: async () => assert.fail("listing dispatched"),
        }),
        { discoveryEnv: { CLOCKIFY_MCP_TOOLS: "group:api" } },
    );
    const [a, b] = InMemoryTransport.createLinkedPair();
    const caller = new Client({ name: "selector", version: "1" });
    try {
        await selected.connect(b);
        await caller.connect(a);
        assert.equal((await caller.listTools()).tools.length, 200);
    } finally {
        await caller.close();
        await selected.close();
    }
});

test("a POST takes null where the document allows it, and its listing does not offer it", async () => {
    const op = lookup("filterInvoices"), body = { page: 1, pageSize: 50, companies: null, statuses: null };
    assert.doesNotMatch(JSON.stringify(op.inputSchema), /"null"/);
    assert.match(JSON.stringify(lookup("updateInvoice").inputSchema.properties.body.properties.note), /"null"/);
    assert.equal((await call(op.name, { body }, true)).structuredContent.ok, true);
    assert.deepEqual(seen.at(-1).body, body);
    assert.equal((await call(op.name, { body: { ...body, strictSearch: "yes" } }, true)).structuredContent.ok, false);
});

test("a lost write response is a classified connection error with verification recovery", async () => {
    const op = lookup("duplicateInvoice"),
        args = { path: { invoiceId: randomUUID() } };
    const preview = (await call(op.name, { ...args, dry_run: true }, false)).structuredContent;
    const start = seen.length;
    try {
        respond = () => {
            throw new TypeError("socket closed");
        };
        const failure = (await call(op.name, { ...args, confirm_token: preview.data.confirm_token }, false))
            .structuredContent;
        // The write guard's reads are lost too, so the write is sent unchecked, once.
        assert.deepEqual(seen.slice(start).filter(({ method }) => method !== "GET").map(({ method }) => method), ["POST"]);
        assert.equal(failure.error.code, "connection_error");
        assert.match(failure.recovery.hint, /may already/);
        assert.equal(failure.recovery.retryable, false);
    } finally {
        respond = undefined;
    }
});

test("the upload bound includes multipart headers and delimiters", async () => {
    const start = seen.length;
    const body = {
        filename: "image.png",
        contentType: "image/png",
        dataBase64: Buffer.alloc(1024 * 1024).toString("base64"),
    };
    const answer = await call(lookup("uploadImage").name, { body, dry_run: true }, false);
    assert.equal(answer.structuredContent.error?.code, "invalid_request");
    assert.equal(seen.length, start);
});

test("the exact tier preserves the legacy lean and full tool listings byte for byte", async () => {
    const { stdio, rpc, initialize, legacy } = await import("./benchmark-transport.mjs");
    const snapshots = {
        // 2026-12-22: periodStart of the approval tools names the instant to send, and the days of the review tools say that
        // a week starts on the account's own week start. Nothing else differs.
        // 2026-12-22: clockify_create_work_package says that a repeated call fails, clockify_log_work which two of start, end and
        // duration_seconds to give, clockify_record_expense that an amount counts units in a category with a unit price, and
        // clockify_schedule_work that start and end need a time and a zone. clockify_request_time_off and clockify_review_day
        // have shorter texts. Nothing else differs.
        // 2026-12-23: clockify_schedule_work says that it makes a draft and takes days, and clockify_fix_entry that tag
        // joins the present ones and tag_ids replaces them. Nothing else differs.
        // 2026-12-24: shorter texts for the review tools, the guides, clockify_doctor, clockify_fix_entry, the demo tools, clockify_record_expense,
        // clockify_request_time_off, clockify_plan_change and clockify_create_work_package. confirm_token has no minLength. Nothing else differs.
        // 2026-12-24: clockify_start_work says that it ends the running timer, the two review tools that they show your own time.
        // clockify_tools_read allows a result of 100,000 characters. Nothing else differs.
        lean: "e663323331965256dec58701d2e3484b2880ba1dc3adaa8291db8634007e1906",
        // b62b9509d: clockify_reports_attendance.pageSize maximum 1000 became the measured 201.
        // 2026-12-21: clockify_entries_list describes start and end as instants and says a windowed page can hold
        // fewer rows than pageSize. Nothing else differs.
        // 2026-12-22: page and limit of clockify_entity_changes_list are integers with minimum 1, not strings, and its
        // text says that page starts at 1. Nothing else differs.
        // 2026-12-22: the same six texts as in lean, and nothing else.
        // 2026-12-22: clockify_time_off_balances_update says that value is added, clockify_time_off_balance_assignments_create
        // that balance is more than 0, and clockify_project_custom_fields_list that there are no pages. Nothing else differs.
        // 2026-12-22: clockify_time_off_policies_create requires timeUnit. Nothing else differs.
        // 2026-12-22: shorter texts for periodStart of the four approval tools and for balance of
        // clockify_time_off_balance_assignments_create. Nothing else differs.
        // 2026-12-22: the same six texts as in lean. Inputs: clockify_shared_reports_update needs only the ID of the report, refuses
        // another type or filter, and takes fixed_date and both lists of viewers; clockify_scheduling_assignments_update takes
        // includeNonWorkingDays; clockify_time_off_requests_create_for_user requires a note; clockify_invoices_import_time takes
        // the time of every project, not only of the active ones. Texts: the unit of an expense, the form of a date or a time in
        // entries_log, invoices_import_time, invoices_payments_create, scheduling_assignments_create and the four tools that set
        // a rate, and what turns an estimate on. Shorter ones: the reports, shared_reports_view, entries_list,
        // time_off_requests_submit and both lists of assignments. Nothing else differs.
        // 2026-12-22: clockify_entries_update says that billable is kept, clockify_holidays_update and clockify_time_off_policies_update
        // that new users leave the named groups in place and the other way round, clockify_time_off_policies_create that it needs
        // users or groups, and clockify_scheduling_capacity and clockify_scheduling_publish that start and end need a time and a
        // zone. The last two no longer describe extra, and clockify_scheduling_publish says whose drafts it publishes. Nothing
        // else differs.
        // 2026-12-23: clockify_approvals_submit says that it submits the time only while the expenses have another approval period,
        // and end of clockify_entries_log that it is now only with durationSeconds alone. Nothing else differs.
        // 2026-12-23: since of clockify_projects_set_member_rate says which existing entries the rate changes, and
        // roundTimeEntryDuration of clockify_invoices_import_time that a line rounds its hours. Nothing else differs.
        // 2026-12-23: the same texts as in lean. Inputs: clockify_shared_reports_create takes projects and users in filter,
        // clockify_shared_reports_update any filter, to compare it with the stored one, and clockify_projects_update hourlyRate.
        // The three rate tools say that since is not in the future. Shorter texts: timeViewMode, itemType, the
        // memberships, clockify_projects_update, both tools that archive a category or a policy, and userId and projectId of clockify_scheduling_assignments_update. Nothing else differs.
        // 2026-12-24: the same texts as in lean, and confirm_token of every tool. hourlyRate of clockify_projects_update says which entries
        // it reprices, and roundTimeEntryDuration of clockify_invoices_import_time what it rounds. Shorter texts: clockify_invoices_update_status,
        // both tools that archive a category or a policy, and the period of a time-off request. Nothing else differs.
        // 2026-12-24: the same as in lean, and clockify_timer_start says the same. The three reports say whose time they show. start and
        // end of the changes, the time-off requests and the holidays say that days are allowed. clockify_projects_memberships_update no
        // longer takes rates and says which tool does. clockify_entries_list says that an absent field is empty, and it and
        // clockify_reports_detailed allow a result of 100,000 characters. Nothing else differs.
        full: "dbb4d768fb7df887833d433b867d1b1190ea68b33deac29749a76e626b5329dd",
    };
    for (const [selector, digest] of Object.entries(snapshots)) {
        const entry = fileURLToPath(new URL("../src/index.ts", import.meta.url));
        const transport = stdio({ CLOCKIFY_MCP_TOOLS: selector }, undefined, ["--import", "tsx", entry]);
        try {
            const call = rpc(transport, legacy);
            await initialize(call, transport, legacy);
            const { result } = await call("tools/list");
            assert.equal(
                createHash("sha256").update(JSON.stringify(result.tools)).digest("hex"),
                digest,
                selector,
            );
        } finally {
            await transport.close();
        }
    }
});
