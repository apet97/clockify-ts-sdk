import { existsSync, readFileSync } from "node:fs";

import type { McpServer, StandardSchemaWithJSON } from "@modelcontextprotocol/server";
import { z } from "zod";

type JsonSchema = Record<string, unknown>;
type Direction = "input" | "output";
type ConversionOptions = Parameters<
    StandardSchemaWithJSON["~standard"]["jsonSchema"][Direction]
>[0];

export type ListedSchemaCache = Map<string, JsonSchema>;

export function initialListedSchemaCache(): ListedSchemaCache {
    const file = new URL("./generated/tool-inputs.json", import.meta.url);
    if (!existsSync(file)) return new Map();
    const inputs = JSON.parse(readFileSync(file, "utf8")) as Record<string, JsonSchema>;
    return new Map(Object.entries(inputs).map(([name, schema]) => [
        JSON.stringify([name, "input", "draft-2020-12"]),
        deepFreeze(schema),
    ]));
}

const serverCaches = new WeakMap<McpServer, ListedSchemaCache>();

export function shareListedSchemas(server: McpServer, cache: ListedSchemaCache): void {
    serverCaches.set(server, cache);
}

export function listedInputSchema<Input, Output>(
    server: McpServer,
    toolName: string,
    schema: StandardSchemaWithJSON<Input, Output>,
): StandardSchemaWithJSON<Input, Output> {
    const cache = serverCaches.get(server);
    return cache === undefined ? schema : memoizeListedSchema(namingMeantInput(schema), cache, toolName);
}

/** Adds to the refusal of an unknown input the inputs that begin with it, as `duration_seconds` begins with `duration`. */
function namingMeantInput<Input, Output>(schema: StandardSchemaWithJSON<Input, Output>): StandardSchemaWithJSON<Input, Output> {
    if (!(schema instanceof z.ZodObject)) return schema;
    const names = Object.keys(schema.shape);
    const standard = schema["~standard"] as StandardSchemaWithJSON<Input, Output>["~standard"];
    return {
        "~standard": {
            ...standard,
            validate: async (value) => {
                const result = await standard.validate(value);
                if (!result.issues) return result;
                return {
                    issues: result.issues.map((issue) => {
                        const keys = issue.path?.length || !("keys" in issue) ? [] : (issue.keys as string[]);
                        const meant = names.filter((name) => keys.some((key) => name.startsWith(key) && /^[_A-Z]/.test(name.slice(key.length))));
                        return meant.length === 0 ? issue : { ...issue, message: `${issue.message}. Did you mean ${meant.join(" or ")}?` };
                    }),
                };
            },
        },
    };
}

export function memoizeListedSchema<Input, Output>(
    schema: StandardSchemaWithJSON<Input, Output>,
    cache: ListedSchemaCache,
    name: string,
): StandardSchemaWithJSON<Input, Output> {
    const standard = schema["~standard"];
    const convert =
        (direction: Direction) =>
        (options: ConversionOptions): JsonSchema => {
            if (options.libraryOptions !== undefined) {
                return standard.jsonSchema[direction](options);
            }
            const key = JSON.stringify([name, direction, options.target]);
            let listed = cache.get(key);
            if (listed === undefined) {
                listed = deepFreeze(compactListedSchema(standard.jsonSchema[direction](options)));
                cache.set(key, listed);
            }
            return listed;
        };
    return {
        "~standard": {
            ...standard,
            jsonSchema: { input: convert("input"), output: convert("output") },
        },
    };
}

const SCHEMA_MAPS = new Set(["properties", "patternProperties", "$defs", "definitions"]);
const SCHEMA_LISTS = new Set(["anyOf", "oneOf", "allOf", "prefixItems"]);
const SCHEMA_VALUES = new Set(["items", "additionalProperties", "not", "contains", "propertyNames", "if", "then", "else"]);
const isPlainObject = (value: unknown): value is JsonSchema =>
    typeof value === "object" && value !== null && !Array.isArray(value);
const isEmptyObject = (value: unknown) => isPlainObject(value) && Object.keys(value).length === 0;

/**
 * Drops keywords that leave the accepted shape unchanged, so tools/list and search
 * spend no tokens on them: the default dialect (MCP assumes JSON Schema 2020-12),
 * zod's safe-integer bounds, and an empty additionalProperties. Empty items and properties stay:
 * strict hosts refuse an array schema without items, and clients read properties on every object.
 */
export function compactListedSchema(schema: JsonSchema): JsonSchema {
    const compacted: JsonSchema = {};
    for (const [key, value] of Object.entries(schema)) {
        if (key === "$schema") continue;
        if ((key === "minimum" && value === -Number.MAX_SAFE_INTEGER) || (key === "maximum" && value === Number.MAX_SAFE_INTEGER)) continue;
        if (key === "additionalProperties" && isEmptyObject(value)) continue;
        if (SCHEMA_MAPS.has(key) && isPlainObject(value)) {
            compacted[key] = Object.fromEntries(Object.entries(value).map(([name, child]) =>
                [name, isPlainObject(child) ? compactListedSchema(child) : child]));
        } else if (SCHEMA_LISTS.has(key) && Array.isArray(value)) {
            compacted[key] = (value as unknown[]).map((child) => isPlainObject(child) ? compactListedSchema(child) : child);
        } else if (SCHEMA_VALUES.has(key) && isPlainObject(value)) {
            compacted[key] = compactListedSchema(value);
        } else {
            compacted[key] = value;
        }
    }
    return compacted;
}

function deepFreeze<Value>(value: Value): Value {
    if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
        Object.freeze(value);
        for (const child of Object.values(value)) deepFreeze(child);
    }
    return value;
}
