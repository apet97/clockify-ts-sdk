/**
 * Process-wide memo for the JSON Schema form of tool schemas.
 *
 * `tools/list` converts every tool's Zod schema to JSON Schema on each call,
 * and stateless HTTP builds a new server per request. The conversion is a pure
 * function of the schema, so its result is computed once and shared. Only the
 * listing is shared: validation still runs against the Zod schema owned by the
 * server that handles the call.
 */
import { existsSync, readFileSync } from "node:fs";

import type { McpServer, StandardSchemaWithJSON } from "@modelcontextprotocol/server";

type JsonSchema = Record<string, unknown>;
type Direction = "input" | "output";
type ConversionOptions = Parameters<
    StandardSchemaWithJSON["~standard"]["jsonSchema"][Direction]
>[0];

/** Listed schemas for one tool surface, keyed by schema name, direction, and target. */
export type ListedSchemaCache = Map<string, JsonSchema>;

/** The package build serializes the source server's listings. In development,
 * derive them on demand so schema edits are immediately visible. */
export function initialListedSchemaCache(): ListedSchemaCache {
    const file = new URL("./generated/tool-inputs.json", import.meta.url);
    if (!existsSync(file)) return new Map();
    const inputs: Record<string, JsonSchema> = JSON.parse(readFileSync(file, "utf8"));
    return new Map(Object.entries(inputs).map(([name, schema]) => [
        JSON.stringify([name, "input", "draft-2020-12"]),
        deepFreeze(schema),
    ]));
}

const serverCaches = new WeakMap<McpServer, ListedSchemaCache>();

/**
 * Share one listing cache among every server that registers the same tool
 * surface. Only `buildServer` opts in: its registrations are identical on
 * every call, which is what makes a name a sound cache key. A server assembled
 * any other way keeps converting its own schemas.
 */
export function shareListedSchemas(server: McpServer, cache: ListedSchemaCache): void {
    serverCaches.set(server, cache);
}

/** Memoise a tool input schema's listing when its server shares a cache. */
export function listedInputSchema<Input, Output>(
    server: McpServer,
    toolName: string,
    schema: StandardSchemaWithJSON<Input, Output>,
): StandardSchemaWithJSON<Input, Output> {
    const cache = serverCaches.get(server);
    return cache === undefined ? schema : memoizeListedSchema(schema, cache, toolName);
}

/**
 * Wrap a schema so each JSON Schema conversion runs once per cache. The cached
 * object is deeply frozen because it is handed to every request that lists it.
 */
export function memoizeListedSchema<Input, Output>(
    schema: StandardSchemaWithJSON<Input, Output>,
    cache: ListedSchemaCache,
    name: string,
): StandardSchemaWithJSON<Input, Output> {
    const standard = schema["~standard"];
    const convert =
        (direction: Direction) =>
        (options: ConversionOptions): JsonSchema => {
            // Library options can change the output, so they bypass the memo.
            if (options.libraryOptions !== undefined) {
                return standard.jsonSchema[direction](options);
            }
            const key = JSON.stringify([name, direction, options.target]);
            let listed = cache.get(key);
            if (listed === undefined) {
                // The reports reuse several large filters within a single tool.
                const conversion = direction === "input" && name.startsWith("clockify_reports_")
                    ? { ...options, libraryOptions: { reused: "ref" } }
                    : options;
                listed = deepFreeze(standard.jsonSchema[direction](conversion));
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
