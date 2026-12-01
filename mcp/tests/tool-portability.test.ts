import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";

import { loadContext } from "../src/client.js";
import { buildServer } from "../src/server.js";
import { RISK_META_KEY } from "../src/tool-risk.js";

type Schema = Readonly<Record<string, unknown>>;

interface ListedTool {
    readonly name: string;
    readonly title?: string | undefined;
    readonly description?: string | undefined;
    readonly inputSchema: Schema;
    readonly outputSchema?: Schema | undefined;
    readonly annotations?: Schema | undefined;
    readonly _meta?: Schema | undefined;
}

const KEYWORDS = new Set([
    "$schema", "type", "title", "description", "default", "format", "enum", "anyOf", "deprecated",
    "properties", "required", "additionalProperties", "items", "minItems", "maxItems", "uniqueItems",
    "minimum", "maximum", "minLength", "maxLength", "pattern",
]);
const TYPES = new Set(["object", "array", "string", "number", "integer", "boolean", "null"]);
const HINTS = ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"];
const LIMITS = { name: 64, title: 100, description: 1024, depth: 12 };
const HIDDEN = /[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Zl}\p{Zp}]/u;

const isSchema = (value: unknown): value is Schema =>
    typeof value === "object" && value !== null && !Array.isArray(value);

function schemaProblems(schema: unknown, at: string, depth = 1): string[] {
    if (schema === true || (isSchema(schema) && Object.keys(schema).length === 0)) return [];
    if (!isSchema(schema)) return [`${at}: not a schema`];
    if (depth > LIMITS.depth) return [`${at}: nested too deeply`];
    const { type, properties, required, items, anyOf, additionalProperties } = schema;
    const problems = Object.keys(schema).filter((key) => !KEYWORDS.has(key)).map((key) => `${at}: keyword ${key}`);
    if (type !== undefined && !TYPES.has(type as string)) problems.push(`${at}: type ${JSON.stringify(type)}`);
    if (type === "array" && items === undefined) problems.push(`${at}: array without items`);
    if ("enum" in schema) {
        const values = schema.enum as unknown[];
        if (values.length === 0 || new Set(values).size !== values.length || values.some((value) => value === "" || typeof value !== "string"))
            problems.push(`${at}: enum ${JSON.stringify(values)}`);
    }
    if (typeof schema.pattern === "string" && /\(\?[=!<]|\\[1-9]|\\[pP]\{/.test(schema.pattern)) problems.push(`${at}: pattern ${schema.pattern}`);
    if (typeof schema.description === "string" && HIDDEN.test(schema.description)) problems.push(`${at}: hidden character`);
    const declared = isSchema(properties) ? properties : {};
    for (const name of (required ?? []) as string[]) if (!Object.hasOwn(declared, name)) problems.push(`${at}: requires undeclared ${name}`);
    const children: Array<readonly [unknown, string]> = Object.entries(declared).map(([name, child]) => [child, `${at}.${name}`]);
    for (const name of Object.keys(declared)) if (!/^[a-zA-Z0-9_.-]{1,64}$/.test(name)) problems.push(`${at}: property name ${name}`);
    if (items !== undefined) children.push([items, `${at}[]`]);
    if (additionalProperties !== undefined && additionalProperties !== false) children.push([additionalProperties, `${at}{}`]);
    for (const form of (anyOf ?? []) as unknown[]) children.push([form, `${at}|`]);
    return [...problems, ...children.flatMap(([child, path]) => schemaProblems(child, path, depth + 1))];
}

function rootProblems(schema: Schema, at: string): string[] {
    const rootType = schema.type === "object" && schema.anyOf === undefined ? [] : [`${at}: the root must be a plain object`];
    return [...rootType, ...schemaProblems(schema, at)];
}

function textProblems(tool: ListedTool, field: "title" | "description"): string[] {
    const text = tool[field] ?? "";
    if (text.trim() === "") return [`${field}: empty`];
    if (text.length > LIMITS[field]) return [`${field}: ${text.length} characters`];
    return HIDDEN.test(text) ? [`${field}: hidden character`] : [];
}

function hintProblems({ annotations = {}, _meta = {} }: ListedTool): string[] {
    const problems = HINTS.filter((hint) => typeof annotations[hint] !== "boolean").map((hint) => `${hint}: missing`);
    const { readOnlyHint, destructiveHint } = annotations;
    if (readOnlyHint !== (_meta[RISK_META_KEY] === "read")) problems.push("readOnlyHint: not what the risk says");
    if (readOnlyHint === true && destructiveHint === true) problems.push("destructiveHint: on a read");
    return problems;
}

function problemsOf(tool: ListedTool): string[] {
    return [
        ...(/^clockify_[a-z0-9_]+$/.test(tool.name) && tool.name.length <= LIMITS.name ? [] : ["name: not portable"]),
        ...textProblems(tool, "title"),
        ...textProblems(tool, "description"),
        ...hintProblems(tool),
        ...rootProblems(tool.inputSchema, "input"),
        ...(tool.outputSchema === undefined ? ["output: missing"] : rootProblems(tool.outputSchema, "output")),
    ];
}

async function listed(surface: string, readOnly = false) {
    const server = buildServer(loadContext({}), { discoveryEnv: { CLOCKIFY_MCP_TOOLS: surface }, readOnly });
    const client = new Client({ name: "portability-test", version: "1" });
    const [left, right] = InMemoryTransport.createLinkedPair();
    await server.connect(right);
    await client.connect(left);
    try {
        const tools: ListedTool[] = [];
        let cursor: string | undefined;
        do {
            const page = await client.listTools(cursor === undefined ? {} : { cursor });
            tools.push(...(page.tools as ListedTool[]));
            cursor = page.nextCursor;
        } while (cursor !== undefined);
        return tools;
    } finally {
        await client.close();
        await server.close();
    }
}

describe.each(["lean", "full", "full,group:api"])("the %s listing", (surface) => {
    it("is accepted by strict hosts", async () => {
        const tools = await listed(surface);
        expect(tools.length).toBeGreaterThan(20);
        expect(tools.flatMap((tool) => problemsOf(tool).map((problem) => `${tool.name}: ${problem}`))).toEqual([]);
        expect(new Set(tools.map(({ name }) => name)).size).toBe(tools.length);
    });

    it("is byte-identical from two servers", async () => {
        expect(JSON.stringify(await listed(surface))).toBe(JSON.stringify(await listed(surface)));
    });
});

it("the lean listing stays under the 128 tools a strict client takes, with or without one group more", async () => {
    for (const surface of ["lean", "lean,reports", "lean,time"]) expect((await listed(surface)).length).toBeLessThan(128);
});

describe("the linter", () => {
    const good: ListedTool = {
        name: "clockify_things_list",
        title: "List things",
        description: "List the things.",
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        _meta: { [RISK_META_KEY]: "read" },
        inputSchema: { type: "object", properties: {}, additionalProperties: false },
        outputSchema: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"], additionalProperties: {} },
    };
    const withField = (field: Schema): ListedTool => ({ ...good, inputSchema: { type: "object", properties: { field } } });
    const deep = (levels: number): Schema => (levels === 0 ? { type: "string" } : { type: "array", items: deep(levels - 1) });

    it("accepts a portable tool", () => {
        expect(problemsOf(good)).toEqual([]);
        expect(problemsOf(withField({ anyOf: [{ type: "string", enum: ["A", "B"] }, { type: "null" }], description: "Letters, any." }))).toEqual([]);
    });

    it.each<[string, ListedTool, string]>([
        ["a foreign name", { ...good, name: "things.list" }, "name: not portable"],
        ["a long name", { ...good, name: `clockify_${"x".repeat(60)}` }, "name: not portable"],
        ["no title", { ...good, title: "" }, "title: empty"],
        ["no description", { ...good, description: undefined }, "description: empty"],
        ["a long description", { ...good, description: "x".repeat(1025) }, "description: 1025 characters"],
        ["a zero-width space", { ...good, description: `List${String.fromCodePoint(0x200b)} things` }, "description: hidden character"],
        ["a bidirectional override", { ...good, title: `List ${String.fromCodePoint(0x202e)}gnp` }, "title: hidden character"],
        ["a missing hint", { ...good, annotations: { ...good.annotations, idempotentHint: undefined } }, "idempotentHint: missing"],
        ["a write called read-only", { ...good, _meta: { [RISK_META_KEY]: "destructive" } }, "readOnlyHint: not what the risk says"],
        ["a destructive read", { ...good, annotations: { ...good.annotations, destructiveHint: true } }, "destructiveHint: on a read"],
        ["a root union", { ...good, inputSchema: { anyOf: [{ type: "object" }, { type: "object" }] } }, "input: the root must be a plain object"],
        ["a root that is no object", { ...good, inputSchema: { type: "array", items: {} } }, "input: the root must be a plain object"],
        ["no output schema", { ...good, outputSchema: undefined }, "output: missing"],
        ["a bad output schema", { ...good, outputSchema: { type: "object", propertyNames: {} } }, "output: keyword propertyNames"],
        ["a numeric exclusiveMinimum", withField({ type: "number", exclusiveMinimum: 0 }), "input.field: keyword exclusiveMinimum"],
        ["a const", withField({ const: "A" }), "input.field: keyword const"],
        ["a not", withField({ not: {} }), "input.field: keyword not"],
        ["an allOf", withField({ allOf: [{ type: "string" }] }), "input.field: keyword allOf"],
        ["a reference", withField({ $ref: "#/$defs/thing" }), "input.field: keyword $ref"],
        ["a vendor keyword", withField({ type: "string", "x-note": 1 }), "input.field: keyword x-note"],
        ["a list of types", withField({ type: ["string", "null"] }), 'input.field: type ["string","null"]'],
        ["an unknown type", withField({ type: "any" }), 'input.field: type "any"'],
        ["an array of nothing", withField({ type: "array" }), "input.field: array without items"],
        ["an empty enum value", withField({ type: "string", enum: ["A", ""] }), 'input.field: enum ["A",""]'],
        ["a repeated enum value", withField({ type: "string", enum: ["A", "A"] }), 'input.field: enum ["A","A"]'],
        ["a numeric enum", withField({ type: "integer", enum: [1, 2] }), "input.field: enum [1,2]"],
        ["an empty enum", withField({ type: "string", enum: [] }), "input.field: enum []"],
        ["a lookahead", withField({ type: "string", pattern: "^(?!x)" }), "input.field: pattern ^(?!x)"],
        ["a backreference", withField({ type: "string", pattern: "(a)\\1" }), "input.field: pattern (a)\\1"],
        ["a hidden character in a field", withField({ type: "string", description: `a${String.fromCodePoint(0x2066)}b` }), "input.field: hidden character"],
        ["an undeclared requirement", withField({ type: "object", properties: {}, required: ["id"] }), "input.field: requires undeclared id"],
        ["a property name with a space", withField({ type: "object", properties: { "a b": {} } }), "input.field: property name a b"],
        ["a problem inside an array", withField({ type: "array", items: { type: "array" } }), "input.field[]: array without items"],
        ["a problem inside a map", withField({ type: "object", additionalProperties: { const: 1 } }), "input.field{}: keyword const"],
        ["a problem inside a union", withField({ anyOf: [{ type: "string" }, { not: {} }] }), "input.field|: keyword not"],
        ["a schema that is no schema", withField({ type: "array", items: "string" }), "input.field[]: not a schema"],
        ["a schema nested too deeply", withField(deep(12)), `input.field${"[]".repeat(11)}: nested too deeply`],
    ])("reports %s", (_label, tool, problem) => {
        expect(problemsOf(tool)).toEqual([problem]);
    });
});
