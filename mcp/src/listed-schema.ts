import { existsSync, readFileSync } from "node:fs";

import type { McpServer, StandardSchemaWithJSON } from "@modelcontextprotocol/server";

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
    return cache === undefined ? schema : memoizeListedSchema(schema, cache, toolName);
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
                listed = deepFreeze(standard.jsonSchema[direction](options));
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

function deepFreeze<Value>(value: Value): Value {
    if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
        Object.freeze(value);
        for (const child of Object.values(value)) deepFreeze(child);
    }
    return value;
}
