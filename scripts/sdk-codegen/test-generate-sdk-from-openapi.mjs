import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { appendFile, cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { runInNewContext } from "node:vm";

import { build } from "esbuild";

import YAML from "yaml";

import { replacingUpdates } from "../lib/operation-policy.mjs";
import { INPUT_OPENAPI } from "./constants.mjs";
import { methodSource, requestTypeSource, typeBarrelLine } from "./emitter.mjs";
import { buildModel } from "./model.mjs";
import { bodyFields, schemaToDeclaration, typeFromSchema } from "./schema.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const generator = path.join(root, "scripts/generate-sdk-from-openapi.mjs");
const fixtures = path.join(root, "scripts/sdk-codegen/__fixtures__");

test("fixture generation preserves schema fidelity and runtime compatibility", async () => {
    const temp = await mkdtemp(path.join(os.tmpdir(), "clockify-codegen-test-"));
    try {
        const out = path.join(temp, "out");
        const receipt = path.join(temp, "receipt.json");
        await runGenerator([
            "--write",
            "--input",
            path.join(fixtures, "golden.openapi.yaml"),
            "--out",
            out,
            "--receipt",
            receipt,
        ]);

        const invoiceFields = await readGenerated(out, "api/types/OpenapiInvoiceExportFields.ts");
        assert.match(invoiceFields, /RTL\?: boolean;/);
        assert.match(invoiceFields, /rtl\?: boolean;/);

        const auditLogEntry = await readGenerated(out, "api/types/AuditLogEntry.ts");
        assert.match(auditLogEntry, /content\?: string \| null;/);

        const customFieldValue = await readGenerated(out, "api/types/CustomFieldValue.ts");
        assert.match(
            customFieldValue,
            /export type CustomFieldValue = string \| number \| boolean \| string\[\] \| Record<string, unknown> \| null;/,
        );

        const tagRequest = await readGenerated(out, "api/resources/tags/client/requests/TagCreate.ts");
        assert.match(tagRequest, /workspaceId: string;/);
        assert.match(tagRequest, /name: string;/);
        assert.match(tagRequest, /body: TagCreateBody;/);

        const tagClient = await readGenerated(out, "api/resources/tags/client/Client.ts");
        assert.match(tagClient, /public list\(/);
        assert.match(tagClient, /"page-size": request\["page-size"\]/);
        assert.match(tagClient, /core\.bodyFromRequest/);

        const tagType = await readGenerated(out, "api/types/Tag.ts");
        assert.match(tagType, /colors\?: \("RED" \| "GREEN"\)\[\];/);

        const customFieldValueArray = await readGenerated(out, "api/types/CustomFieldValue.ts");
        assert.match(customFieldValueArray, /string\[\]/);

        const filesClient = await readGenerated(out, "api/resources/files/client/Client.ts");
        assert.match(filesClient, /multipart: true/);
        const uploadRequest = await readGenerated(out, "api/resources/files/client/requests/UploadImageFilesRequest.ts");
        assert.match(uploadRequest, /file: Blob \| File \| Buffer \| Uint8Array \| string;/);

        const reportsClient = await readGenerated(out, "api/resources/reports/client/Client.ts");
        assert.match(reportsClient, /core\.HttpResponsePromise<core\.BinaryResponse>/);
        assert.match(reportsClient, /responseType: "binary"/);
        assert.match(reportsClient, /baseUrl: "https:\/\/reports\.api\.clockify\.me\/v1"/);
        assert.match(reportsClient, /service: "reports"/);

        const auditLogClient = await readGenerated(out, "api/resources/auditLog/client/Client.ts");
        assert.match(auditLogClient, /baseUrl: "https:\/\/auditlog-api\.api\.clockify\.me\/v1"/);
        assert.match(auditLogClient, /service: "audit"/);

        assert.match(tagClient, /service: "regular"/);

        const parsedReceipt = JSON.parse(await readFile(receipt, "utf8"));
        assert.equal(parsedReceipt.ok, true);
        assert.deepEqual(
            parsedReceipt.operations.map((operation) => operation.operationId),
            ["listAuditLog", "uploadImage", "exportReport", "listTags", "createTag"],
        );
        assert.equal(parsedReceipt.operationCount, 5);
        assert.equal(parsedReceipt.resourceCount, 4);
        assert.deepEqual(parsedReceipt.diagnostics, []);
        assert.deepEqual(
            Object.fromEntries(parsedReceipt.operations.map((operation) => [operation.operationId, operation.service])),
            {
                listAuditLog: "audit",
                uploadImage: "regular",
                exportReport: "reports",
                listTags: "regular",
                createTag: "regular",
            },
        );

        await runGenerator([
            "--check",
            "--input",
            path.join(fixtures, "golden.openapi.yaml"),
            "--out",
            out,
            "--receipt",
            path.join(temp, "check-receipt.json"),
        ]);
    } finally {
        await rm(temp, { recursive: true, force: true });
    }
});

test("generated runtime models empty and mixed responses, prunes dead filter shadows, and exposes binary helpers", async () => {
    const temp = await mkdtemp(path.join(os.tmpdir(), "clockify-codegen-contract-"));
    try {
        const input = path.join(temp, "contract.openapi.json");
        const out = path.join(temp, "out");
        const fixture = {
            openapi: "3.0.3",
            info: { title: "Clockify contract fixture", version: "1.0.0" },
            paths: {
                "/workspaces/{workspaceId}/scheduling/empty": {
                    get: {
                        operationId: "getEmptySchedulingTotal",
                        tags: ["Scheduling"],
                        "x-fern-sdk-group-name": "scheduling",
                        "x-fern-sdk-method-name": "empty",
                        "x-clockify-empty-body-is-valid": true,
                        parameters: [
                            {
                                name: "workspaceId",
                                in: "path",
                                required: true,
                                schema: { type: "string" },
                            },
                        ],
                        responses: {
                            "200": {
                                description: "A total, or an empty body when no data exists",
                                content: {
                                    "application/json": {
                                        schema: { $ref: "#/components/schemas/EmptyTotal" },
                                    },
                                },
                            },
                        },
                    },
                },
                "/shared-reports/{sharedReportId}": {
                    get: {
                        operationId: "viewSharedReport",
                        tags: ["Shared Reports"],
                        "x-fern-sdk-group-name": "sharedReports",
                        "x-fern-sdk-method-name": "view",
                        parameters: [
                            {
                                name: "sharedReportId",
                                in: "path",
                                required: true,
                                schema: { type: "string" },
                            },
                            {
                                name: "exportType",
                                in: "query",
                                schema: { type: "string" },
                            },
                        ],
                        responses: {
                            "200": {
                                description: "JSON without exportType; PDF otherwise",
                                content: {
                                    "application/json": {
                                        schema: { $ref: "#/components/schemas/SharedReportData" },
                                    },
                                    "application/pdf": {
                                        schema: { type: "string", format: "binary" },
                                    },
                                },
                            },
                        },
                    },
                },
            },
            components: {
                schemas: {
                    EmptyTotal: { type: "object", properties: { total: { type: "number" } } },
                    SharedReportData: { type: "object", properties: { totals: { type: "number" } } },
                    OpenapiAttendanceFilter: { type: "object" },
                    OpenapiDetailedFilter: { type: "object" },
                    OpenapiSummaryFilter: { type: "object" },
                    OpenapiWeeklyFilter: { type: "object" },
                },
            },
        };
        await writeFile(input, JSON.stringify(fixture));
        await runGenerator([
            "--write",
            "--input",
            input,
            "--out",
            out,
            "--receipt",
            path.join(temp, "receipt.json"),
        ]);

        const schedulingClient = await readGenerated(out, "api/resources/scheduling/client/Client.ts");
        assert.match(schedulingClient, /HttpResponsePromise<ClockifyApi\.EmptyTotal \| undefined>/);
        assert.match(schedulingClient, /responseType: "json"/);

        const sharedReportsClient = await readGenerated(
            out,
            "api/resources/sharedReports/client/Client.ts",
        );
        assert.match(
            sharedReportsClient,
            /HttpResponsePromise<core\.BinaryResponse<ClockifyApi\.SharedReportData>>/,
        );
        assert.match(sharedReportsClient, /responseType: "mixed"/);

        const typeBarrel = await readGenerated(out, "api/types/index.ts");
        assert.doesNotMatch(typeBarrel, /Openapi(?:Attendance|Detailed|Summary|Weekly)Filter/);
        assert.match(typeBarrel, /^export type \{ SharedReportData \} from "\.\/SharedReportData\.js";$/m);
        for (const line of typeBarrel.split("\n").filter((entry) => entry.startsWith("export * from"))) {
            const module = /"\.\/([^"]+)\.js"/.exec(line)[1];
            assert.match(
                await readGenerated(out, `api/types/${module}.ts`),
                /^export (?:const|let|var|function|class|enum)\b/m,
                `${module} is re-exported at runtime but declares no value`,
            );
        }
        const resourceBarrel = await readGenerated(out, "api/resources/index.ts");
        assert.doesNotMatch(resourceBarrel, /^export \* from ".*\/requests\/index\.js";$/m);
        assert.match(resourceBarrel, /^export type \{ [A-Za-z, ]+ \} from "\.\/[A-Za-z]+\/client\/requests\/index\.js";$/m);

        const binaryResponse = await readGenerated(out, "core/fetcher/BinaryResponse.ts");
        assert.match(binaryResponse, /BinaryResponse<TJson = unknown>/);
        assert.match(binaryResponse, /text: \(\) => ReturnType<Response\["text"\]>;/);
        assert.match(binaryResponse, /json<T = TJson>\(\): Promise<T>;/);
        assert.match(binaryResponse, /text: response\.text\.bind\(response\)/);
        assert.match(binaryResponse, /json: response\.json\.bind\(response\)/);
    } finally {
        await rm(temp, { recursive: true, force: true });
    }
});

test("emitted request runtime shares replay-safe typed and passthrough execution", async () => {
    const temp = await mkdtemp(path.join(os.tmpdir(), "clockify-codegen-runtime-"));
    try {
        const out = path.join(temp, "out");
        await runGenerator([
            "--write",
            "--input",
            path.join(fixtures, "golden.openapi.yaml"),
            "--out",
            out,
            "--receipt",
            path.join(temp, "receipt.json"),
        ]);
        for (const file of ["generated/behavior-policy.ts", "internal/deep-freeze.ts"]) {
            await cp(fileURLToPath(new URL(`../../wrapper/${file}`, import.meta.url)), path.join(temp, file));
        }

        const browser = await build({
            entryPoints: [path.join(out, "core/index.ts")],
            platform: "browser", format: "iife", globalName: "clockify", bundle: true, write: false,
        });
        for (const context of [{}, { process: {} }, { process: { versions: { node: "22" } } }]) {
            const version = runInNewContext(browser.outputFiles[0].text + "\nclockify.RUNTIME.version", context);
            assert.equal(version, context.process?.versions?.node ?? "unknown");
        }

        const requestRuntime = await readGenerated(out, "core/request.ts");
        assert.match(requestRuntime, /baseUrl\?: string;/);
        assert.match(
            requestRuntime,
            /suppliedBaseUrl \?\? suppliedEnvironment \?\? serviceBaseUrl \?\? operationBaseUrl \?\? ClockifyApiEnvironment\.Default/,
        );
        assert.match(requestRuntime, /resolveBaseUrl\(/);
        assert.match(
            requestRuntime,
            /resolveBaseUrl\(clientOptions, undefined, "regular", effectiveSignal\)/,
        );
        assert.match(requestRuntime, /parsed\.username \|\| parsed\.password/);
        assert.match(requestRuntime, /target\.username \|\| target\.password/);
        assert.match(requestRuntime, /base URL must not contain embedded credentials/);
        assert.match(requestRuntime, /executeRequest\(/);
        assert.equal(requestRuntime.match(/async function executeRequest<T>\(/g)?.length, 1);
        assert.equal(requestRuntime.match(/await executeRequest\(/g)?.length, 2);
        assert.match(requestRuntime, /type ExecuteOutcome<T>/);
        assert.match(requestRuntime, /const value = await abortable\(controller\.signal, \(\) => consume\(keepAbortable\(response, template, sent\), controller\.signal\)\)/);
        assert.match(requestRuntime, /await response\.body\?\.cancel\(reason\)/);
        assert.match(requestRuntime, /template\.clone\(\)/);
        assert.match(requestRuntime, /reader\.cancel\(error\)/);
        assert.match(requestRuntime, /new TextDecoder\("utf-8", \{ fatal: true \}\)/);
        assert.match(requestRuntime, /if \(bytes > limit\) break;/);
        assert.match(requestRuntime, /throw markBodyError\(response, new ResponseTooLargeError\(limit, response\.status\)\)/);
        // AM-4: a 429 body never decides whether a call is repeated. It is read in one place, after that decision, and says
        // only whether the refused attempt may have applied its write.
        assert.equal(requestRuntime.match(/isClockifyRateLimitBody\(JSON\.parse/g)?.length, 1);
        assert.match(requestRuntime, /if \(canRetry\(\) && shouldRetryResponse\(response, repeatable, RETRYABLE_STATUS_CODES\)\) \{\s*const mayHaveApplied = await answerMayHaveApplied\(response, read, signal\);\s*return \{ kind: "retry"/);
        assert.match(requestRuntime, /export function repeatClass\(/);
        assert.doesNotMatch(requestRuntime, /response\.text\(\)|copy\.json\(\)/);
        assert.match(requestRuntime, /validateMaxRetries\(/);
        assert.match(requestRuntime, /if \(!response\.ok\) \{\s*let body: unknown;\s*try \{\s*body = await parseBody\(response, signal, "json", "tolerant"\);/);
        assert.match(requestRuntime, /throw errorForResponse\(response\.status, body, rawResponse\);\s*\}\s*let data: unknown;\s*try \{\s*data = await parseBody\(response, signal, operation\.responseType, requestOptions\?\.jsonDecoding \?\? \(asksForFile\(operation\.body\) \? "tolerant" : undefined\)\);\s*\} catch \(cause\) \{\s*throw bodyReadFailure\(response, rawResponse, cause\);/);
        assert.match(
            requestRuntime,
            /responseType === "binary" \|\| responseType === "mixed"/,
        );
        assert.match(requestRuntime, /isTerminalTransportError\(cause\)\) throw cause;/);
        assert.match(requestRuntime, /cause instanceof ResponseTooLargeError \|\| .*cause\.name === "AbortError"/);
        assert.match(requestRuntime, /if \(!repeatable \|\| !canRetry\(\)\) throw cause;/);
        assert.equal(requestRuntime.match(/applyAuthenticationHeaders\(/g)?.length, 3);
        assert.match(requestRuntime, /const addonToken = requestOptions\?\.addonToken;/);
        assert.match(
            requestRuntime,
            /headers\.has\("X-Api-Key"\) && headers\.has\("X-Addon-Token"\)/,
        );

        assert.match(requestRuntime, /const segment = pathSegment\(key, value\);/);
        assert.doesNotMatch(requestRuntime, /url\.encodePathParam\(String\(value\)\)/);
        assert.equal(requestRuntime.match(/queryValue\(key, /g)?.length, 3);
        assert.doesNotMatch(requestRuntime, /searchParams\.(?:append|set)\(key, String\(/);
        assert.doesNotMatch(requestRuntime, /new Headers\(\{ \.\.\.optionHeaders/);
        assert.doesNotMatch(requestRuntime, /headers\.set\(key, String\(value\)\)/);
        assert.match(
            requestRuntime,
            /const resetAt = reset == null \? undefined : rateLimitResetAtMs\(reset\);\s*if \(resetAt === undefined\) return undefined;\s*const delay = resetAt - Date\.now\(\);\s*return delay > 0 \? delay : undefined;/,
        );
        assert.match(
            await readGenerated(out, "core/headers.ts"),
            /export function rateLimitResetAtMs[\s\S]*?return Number\.isFinite\(ms\) \? ms : undefined;/,
        );
        assert.match(requestRuntime, /return \{ \.\.\.\(envelope as Record<string, unknown>\), \.\.\.overrides \};/);

        const client = await readGenerated(out, "Client.ts");
        assert.match(client, /baseUrl: this\._options\.baseUrl,/);
        assert.match(client, /environment: this\._options\.environment,/);
        assert.match(client, /serviceBaseUrls: this\._options\.serviceBaseUrls,/);
        assert.match(client, /retryMutationMethods: this\._options\.retryMutationMethods,/);
    } finally {
        await rm(temp, { recursive: true, force: true });
    }
});

test("an unclassified Openapi* twin schema fails generation loudly (GEN-5)", async () => {
    const temp = await mkdtemp(path.join(os.tmpdir(), "clockify-codegen-shadow-"));
    try {
        const result = await runGenerator(
            [
                "--write",
                "--input",
                path.join(fixtures, "shadow-twin.openapi.yaml"),
                "--out",
                path.join(temp, "out"),
            ],
            { reject: false },
        );
        assert.notEqual(result.code, 0);
        assert.match(result.stderr, /unclassified Openapi\* twin schema/);
        assert.match(result.stderr, /OpenapiExpenseFilter/);
    } finally {
        await rm(temp, { recursive: true, force: true });
    }
});

test("unsupported schema features fail with JSON-pointer diagnostics and a receipt", async () => {
    const temp = await mkdtemp(path.join(os.tmpdir(), "clockify-codegen-unsupported-"));
    try {
        const receipt = path.join(temp, "receipt.json");
        const result = await runGenerator(
            [
                "--write",
                "--input",
                path.join(fixtures, "unsupported.openapi.yaml"),
                "--out",
                path.join(temp, "out"),
                "--receipt",
                receipt,
            ],
            { reject: false },
        );

        assert.notEqual(result.code, 0);
        assert.match(result.stderr, /#\/components\/schemas\/UnsupportedThing\/not/);

        const parsedReceipt = JSON.parse(await readFile(receipt, "utf8"));
        assert.equal(parsedReceipt.ok, false);
        assert.deepEqual(parsedReceipt.diagnostics, [
            {
                severity: "error",
                pointer: "#/components/schemas/UnsupportedThing/not",
                message: "Unsupported schema keyword: not",
            },
        ]);
    } finally {
        await rm(temp, { recursive: true, force: true });
    }
});

test("--out pointing at an existing directory is rejected without deleting its contents", async () => {
    const temp = await mkdtemp(path.join(os.tmpdir(), "clockify-codegen-unrelated-"));
    try {
        const existing = path.join(temp, "unrelated");
        await mkdir(existing);
        const sentinel = path.join(existing, "sentinel.txt");
        await writeFile(sentinel, "do-not-delete");

        const result = await runGenerator(
            ["--write", "--input", path.join(fixtures, "golden.openapi.yaml"), "--out", existing],
            { reject: false },
        );

        assert.notEqual(result.code, 0);
        assert.match(result.stderr, /unsafe --out/);
        assert.equal(await readFile(sentinel, "utf8"), "do-not-delete");
    } finally {
        await rm(temp, { recursive: true, force: true });
    }
});

test("--check that finds drift exits 1 and removes its temporary tree", async () => {
    const temp = await mkdtemp(path.join(os.tmpdir(), "clockify-codegen-drift-"));
    try {
        const out = path.join(temp, "out");
        const tmpdir = path.join(temp, "tmpdir");
        await mkdir(tmpdir);
        const input = path.join(fixtures, "golden.openapi.yaml");
        await runGenerator(["--write", "--input", input, "--out", out]);
        await appendFile(path.join(out, "api/types/AuditLogEntry.ts"), "// drift\n");

        const result = await runGenerator(["--check", "--input", input, "--out", out], {
            reject: false,
            env: { ...process.env, TMPDIR: tmpdir },
        });

        assert.equal(result.code, 1);
        assert.match(result.stderr, /sdk-codegen-drift failed/);
        assert.deepEqual(await readdir(tmpdir), []);
    } finally {
        await rm(temp, { recursive: true, force: true });
    }
});

test("union members keep balanced brackets when a structured member has an internal union", () => {
    const schema = {
        oneOf: [
            { type: "object", additionalProperties: { oneOf: [{ type: "string" }, { type: "number" }] } },
            { type: "object", additionalProperties: { oneOf: [{ type: "string" }, { type: "boolean" }] } },
        ],
    };
    assert.equal(
        typeFromSchema(schema, { doc: {} }),
        "Record<string, string | number> | Record<string, string | boolean>",
    );

    const flat = { oneOf: [{ type: "string" }, { type: "string" }, { type: "number" }] };
    assert.equal(typeFromSchema(flat, { doc: {} }), "string | number");
});

test("an OpenAPI 3.1 `type` array and the equivalent 3.0 `nullable` flag emit the identical declaration", () => {
    const model = { doc: {} };
    const dialectPairs = [
        [{ type: ["string", "null"] }, { type: "string", nullable: true }],
        [{ type: ["integer", "null"] }, { type: "integer", nullable: true }],
        [{ type: ["boolean", "null"] }, { type: "boolean", nullable: true }],
        [{ type: ["array", "null"], items: { type: "string" } }, { type: "array", items: { type: "string" }, nullable: true }],
    ];
    for (const [threeOne, threeZero] of dialectPairs) {
        assert.equal(typeFromSchema(threeOne, model), typeFromSchema(threeZero, model));
    }

    assert.equal(typeFromSchema({ type: ["string"] }, model), typeFromSchema({ type: "string" }, model));

    assert.equal(typeFromSchema({ type: ["string", "integer"] }, model), "unknown");
});

test("a $ref's OpenAPI 3.1 `type: [\"null\"]` sibling is recognized as nullable, like the 3.0 `nullable` sibling", () => {
    const model = { doc: { components: { schemas: { Widget: { type: "object", properties: { id: { type: "string" } } } } } } };
    const threeZero = typeFromSchema({ $ref: "#/components/schemas/Widget", nullable: true }, model);
    const threeOne = typeFromSchema({ $ref: "#/components/schemas/Widget", type: ["null"] }, model);
    assert.equal(threeZero, "ClockifyApi.Widget | null");
    assert.equal(threeOne, threeZero);
});

test("a reference to a schema declared nullable publishes `| null` unless the reference says otherwise", () => {
    const model = { doc: { components: { schemas: { Rate: { type: "object", nullable: true, properties: { amount: { type: "number" } } } } } } };
    assert.equal(typeFromSchema({ $ref: "#/components/schemas/Rate" }, model), "ClockifyApi.Rate | null");
    assert.equal(typeFromSchema({ $ref: "#/components/schemas/Rate", nullable: false }, model), "ClockifyApi.Rate");
});

test("every arm of a request union can carry the operation's request body", async () => {
    const model = buildModel(YAML.parse(await readFile(path.join(root, INPUT_OPENAPI), "utf8")));
    const bodyless = model.operations
        .filter((operation) => operation.requestBody)
        .flatMap((operation) => {
            const source = requestTypeSource(model, operation);
            const referenced = new Set(source.match(/^export type \w+ = (.+);$/m)?.[1].split(" | ") ?? []);
            const bodyKeys = bodyFields(model, operation).map((field) => field.name);
            return (source.match(/^export interface \w+ \{[\s\S]*?^\}/gm) ?? [])
                .filter((arm) => referenced.has(arm.match(/^export interface (\w+)/)[1]))
                .filter(
                    (arm) =>
                        !/^ {4}body\??:/m.test(arm) &&
                        !(bodyKeys.length > 0 && bodyKeys.every((key) => declaresProperty(arm, key))),
                )
                .map((arm) => `${operation.operationId}:${arm.match(/^export interface (\w+)/)[1]}`);
        });
    assert.deepEqual(bodyless, []);
});

test("a method says what it does, and an update what it does with a field that the request leaves out", async () => {
    const model = buildModel(YAML.parse(await readFile(path.join(root, INPUT_OPENAPI), "utf8")));
    const comments = new Map(model.operations.map((operation) => [operation.operationId, methodSource(model, operation, "X").split("*/")[0]]));
    assert.deepEqual(model.operations.filter(({ operationId, summary }) => summary && !comments.get(operationId).startsWith(`/**\n * ${summary}\n`)), []);
    const named = [...comments].flatMap(([operationId, comment]) => {
        const builder = /`(\w+)` from `@apet97\/clockify115-sdk\/updates` keeps it\.$/m.exec(comment)?.[1];
        return builder ? [[operationId, builder]] : [];
    });
    assert.deepEqual(Object.fromEntries(named), replacingUpdates);
    // live-update-part-of-a-second.json rows 20 and 21, live-task-empty-lists.json rows 18 and 36.
    assert.match(comments.get("putWorkspacesWorkspaceIdTimeEntriesTimeEntryId"), /`end` of a finished entry: without it, Clockify starts its timer again\./);
    assert.match(comments.get("updateTaskOnProject"), /`assigneeIds` of the task: without them, Clockify removes the assignees\./);
});

function declaresProperty(source, name) {
    return new RegExp(`^ {4}(${escapeRegExp(name)}|${escapeRegExp(JSON.stringify(name))})\\??:`, "m").test(source);
}

function escapeRegExp(value) {
    return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

test("an inline object schema keeps its declared properties instead of collapsing to Record<string, unknown>", () => {
    const model = { doc: {} };
    assert.equal(
        typeFromSchema(
            {
                type: "object",
                required: ["customFieldId"],
                properties: {
                    customFieldId: { type: "string" },
                    sourceType: { type: "string", enum: ["WORKSPACE", "PROJECT"] },
                    value: { description: "Polymorphic" },
                },
            },
            model,
        ),
        '{ customFieldId: string; sourceType?: "WORKSPACE" | "PROJECT"; value?: unknown }',
    );

    assert.equal(
        typeFromSchema({ type: "object", additionalProperties: true, properties: { id: { type: "string" } } }, model),
        "{ id?: string; [key: string]: unknown }",
    );
    assert.equal(typeFromSchema({ type: "object", additionalProperties: true }, model), "Record<string, unknown>");
    assert.equal(typeFromSchema({ type: "object" }, model), "Record<string, unknown>");

    assert.equal(
        typeFromSchema({ type: "array", items: { type: "object", properties: { a: { enum: ["X", "Y"] } } } }, model),
        '{ a?: "X" | "Y" }[]',
    );
});

test("a bracket inside a string literal is text, not structure, when splitting a union", () => {
    const model = { doc: {} };
    assert.equal(
        typeFromSchema({ type: "array", items: { enum: ["a>b", "c"] } }, model),
        '("a>b" | "c")[]',
    );
    assert.equal(typeFromSchema({ type: "array", items: { enum: ['say "["'] } }, model), '"say \\"[\\""[]');
});

test("a named schema with additionalProperties: true declares an index signature", () => {
    const model = { doc: {} };
    assert.equal(
        schemaToDeclaration("Widget", { type: "object", additionalProperties: true, properties: { id: { type: "string" } } }, model),
        "export interface Widget {\n    id?: string;\n    [key: string]: unknown;\n}",
    );
    assert.equal(
        schemaToDeclaration("Closed", { type: "object", properties: { id: { type: "string" } } }, model),
        "export interface Closed {\n    id?: string;\n}",
    );
});

async function readGenerated(out, relativePath) {
    return await readFile(path.join(out, relativePath), "utf8");
}

function runGenerator(args, options = {}) {
    return new Promise((resolve, reject) => {
        execFile(process.execPath, [generator, ...args], { cwd: root, env: options.env }, (error, stdout, stderr) => {
            const result = { code: error?.code ?? 0, stdout, stderr };
            if (error && options.reject !== false) {
                error.stdout = stdout;
                error.stderr = stderr;
                reject(error);
                return;
            }
            resolve(result);
        });
    });
}

test("the type barrel re-exports type-only modules type-only and value modules at runtime", () => {
    assert.equal(
        typeBarrelLine("Tag", "export interface Tag {\n    id?: string;\n}"),
        'export type { Tag } from "./Tag.js";',
    );
    assert.equal(
        typeBarrelLine("Status", 'export type Status = "A" | "B";'),
        'export type { Status } from "./Status.js";',
    );
    assert.equal(
        typeBarrelLine(
            "AuditLogAction",
            'export const AUDIT_LOG_ACTIONS = ["A"] as const;\nexport type AuditLogAction = typeof AUDIT_LOG_ACTIONS[number];',
        ),
        'export * from "./AuditLogAction.js";',
    );
    assert.equal(
        typeBarrelLine("Wrapper", "export interface Wrapper {\n    export?: string;\n}"),
        'export type { Wrapper } from "./Wrapper.js";',
    );
    assert.throws(() => typeBarrelLine("Empty", "// nothing"), /declares nothing the type barrel can re-export/);
});
