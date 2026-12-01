import type { ClockifyService } from "./internal/routing.js";
import { OPERATION_ROWS, type OPERATION_NAMES } from "./operations-data.js";
import type { ClockifyRequestOptions } from "./request-options.js";
import { brandErrorClass } from "./src/errors/brand.js";
import type { ClockifyApiClient } from "./src/index.js";

export type OperationName = (typeof OPERATION_NAMES)[number];
export type OperationEffect = "read" | "business_write" | "external_side_effect" | "privileged" | "destructive";

export interface OperationSchema {
    readonly type?: string | readonly string[];
    readonly properties?: Readonly<Record<string, OperationSchema>>;
    readonly required?: readonly string[];
    readonly additionalProperties?: boolean | OperationSchema;
    readonly items?: OperationSchema;
    readonly enum?: readonly unknown[];
    readonly allOf?: readonly OperationSchema[];
    readonly oneOf?: readonly OperationSchema[];
    readonly minLength?: number;
    readonly maxLength?: number;
    readonly pattern?: string;
    readonly minimum?: number;
    readonly maximum?: number;
    readonly minItems?: number;
    readonly maxItems?: number;
    readonly uniqueItems?: boolean;
    readonly format?: string;
    readonly default?: unknown;
    readonly description?: string;
}

export interface Operation {
    readonly name: OperationName;
    readonly operationId: string;
    readonly method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
    readonly path: string;
    readonly service: ClockifyService;
    readonly server: string;
    readonly tags: readonly string[];
    readonly summary?: string;
    readonly description?: string;
    readonly deprecated?: boolean;
    readonly effect: OperationEffect;
    readonly destructiveHint?: true;
    readonly openWorldHint?: true;
    readonly replacedBy?: string;
    readonly mcp: { readonly exact: `clockify_api_${string}`; readonly curated?: string };
    readonly cli?: string;
    readonly media?: string;
    readonly responseMedia?: readonly string[];
    readonly returnsSigningToken?: true;
    readonly input: OperationSchema;
}

export interface OperationInput {
    readonly workspaceId?: string | undefined;
    readonly path?: Readonly<Record<string, unknown>> | undefined;
    readonly query?: Readonly<Record<string, unknown>> | undefined;
    readonly body?: unknown;
}

type Member<Name extends OperationName> = Name extends `${infer Group}.${infer Method}`
    ? Group extends keyof ClockifyApiClient
        ? Method extends keyof ClockifyApiClient[Group]
            ? ClockifyApiClient[Group][Method]
            : never
        : never
    : never;

export type OperationCall<Name extends OperationName> =
    Member<Name> extends (...args: never[]) => infer Call ? Call : never;

export class OperationInputError extends TypeError {
    constructor(
        readonly operation: OperationName,
        readonly problems: readonly string[],
    ) {
        super(`${operation}: ${problems.join("; ")}`);
        this.name = "OperationInputError";
    }
}
brandErrorClass(OperationInputError, "OperationInputError");

let catalog: ReadonlyMap<string, Operation> | undefined;

export function operations(): ReadonlyMap<string, Operation> {
    catalog ??= new Map(
        OPERATION_ROWS.map((row) => JSON.parse(row) as Operation).map((operation) => [operation.name, operation]),
    );
    return catalog;
}

export function findOperation(reference: string): Operation | undefined {
    const named = operations().get(reference);
    if (named !== undefined) return named;
    for (const operation of operations().values()) {
        if ([operation.operationId, operation.mcp.exact].includes(reference)) return operation;
    }
    return undefined;
}

const stem = (word: string): string =>
    word
        .replace(/ies$/, "y")
        .replace(/([^s])s$/, "$1")
        .replace(/(?<=.{5})(?:ing|ed|al|e)$/, "");

const words = (text: string): string[] =>
    (text.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().match(/[a-z0-9]+/g) ?? []).map(stem);

function vocabulary(schema: OperationSchema): string[] {
    const { properties = {}, items, allOf = [], oneOf = [] } = schema;
    const children = [...Object.values(properties), ...allOf, ...oneOf, ...(items === undefined ? [] : [items])];
    return [...Object.keys(properties), ...(schema.enum ?? []).map(String), ...children.flatMap(vocabulary)];
}

interface Indexed {
    readonly operation: Operation;
    readonly name: ReadonlySet<string>;
    readonly weights: ReadonlyMap<string, number>;
}

let index: { readonly entries: readonly Indexed[]; readonly rarity: ReadonlyMap<string, number> } | undefined;

function searchIndex(): NonNullable<typeof index> {
    if (index !== undefined) return index;
    const entries = Array.from(operations().values(), (operation): Indexed => {
        const { name, operationId, summary = "", tags, method, path, description = "", input } = operation;
        const weights = new Map<string, number>();
        const texts = [
            [1, `${description} ${vocabulary(input).join(" ")}`],
            [2, `${tags.join(" ")} ${method} ${path}`],
            [4, `${operationId} ${summary}`],
            [8, name],
        ] as const;
        for (const [weight, text] of texts) for (const word of words(text)) weights.set(word, weight);
        return { operation, name: new Set(words(name)), weights };
    });
    const rarity = new Map<string, number>();
    for (const { weights } of entries) for (const word of weights.keys()) rarity.set(word, (rarity.get(word) ?? 0) + 1);
    for (const [word, count] of rarity) rarity.set(word, Math.log(1 + entries.length / count));
    return (index = { entries, rarity });
}

export function searchOperations(query: string): Operation[] {
    const exact = findOperation(query.trim());
    if (exact !== undefined) return [exact];
    const wanted = new Set(words(query));
    const { entries, rarity } = searchIndex();
    return entries
        .map(({ operation, name, weights }) => {
            let score = 0;
            for (const word of wanted) score += (weights.get(word) ?? 0) * (rarity.get(word) ?? 0);
            const unasked = [...name].filter((word) => !wanted.has(word)).length;
            return { operation, score: score === 0 ? 0 : score / (1 + unasked / 4) };
        })
        .filter(({ score }) => score > 0)
        .sort((a, b) => b.score - a.score)
        .map(({ operation }) => operation);
}

const isObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);

const IS_TYPE: Readonly<Record<string, (value: unknown) => boolean>> = {
    string: (value) => typeof value === "string",
    boolean: (value) => typeof value === "boolean",
    number: (value) => Number.isFinite(value),
    integer: (value) => Number.isInteger(value),
    array: (value) => Array.isArray(value),
    object: isObject,
    null: (value) => value === null,
};

function limitProblem(schema: OperationSchema, value: unknown): string | undefined {
    const [measured, least, most, unit] =
        typeof value === "string"
            ? [value.length, schema.minLength, schema.maxLength, " characters"]
            : typeof value === "number"
              ? [value, schema.minimum, schema.maximum, ""]
              : Array.isArray(value)
                ? [value.length, schema.minItems, schema.maxItems, " items"]
                : [0, undefined, undefined, ""];
    if (least !== undefined && measured < least) return `must be at least ${least}${unit}`;
    if (most !== undefined && measured > most) return `must be at most ${most}${unit}`;
    if (typeof value === "string" && schema.pattern !== undefined && !new RegExp(schema.pattern).test(value))
        return `must match ${schema.pattern}`;
    return undefined;
}

function problemsIn(schema: OperationSchema, value: unknown, at: string): string[] {
    if (schema.format === "binary") return value == null ? [`${at} must hold a file`] : [];
    if (schema.oneOf !== undefined && !schema.oneOf.some((form) => problemsIn(form, value, at).length === 0))
        return [`${at} has none of the accepted forms`];
    const combined = (schema.allOf ?? []).flatMap((part) => problemsIn(part, value, at));
    const types = typeof schema.type === "string" ? [schema.type] : (schema.type ?? []);
    if (types.length > 0 && !types.some((type) => IS_TYPE[type]?.(value) === true))
        return [...combined, `${at} must be ${types.join(" or ")}`];
    if (schema.enum !== undefined && !schema.enum.includes(value))
        return [...combined, `${at} must be one of ${schema.enum.join(", ")}`];
    const limit = limitProblem(schema, value);
    if (limit !== undefined) combined.push(`${at} ${limit}`);
    if (Array.isArray(value)) {
        const { items } = schema;
        return items === undefined
            ? combined
            : [...combined, ...value.flatMap((item, index) => problemsIn(items, item, `${at}[${index}]`))];
    }
    return isObject(value) ? [...combined, ...fieldProblems(schema, value, at)] : combined;
}

function fieldProblems(schema: OperationSchema, value: Record<string, unknown>, at: string): string[] {
    const properties = schema.properties ?? {};
    const missing = (schema.required ?? []).filter((name) => value[name] === undefined);
    return [
        ...missing.map((name) => `${at}.${name} is missing`),
        ...Object.entries(value).flatMap(([name, item]) => {
            if (item === undefined) return [];
            if (Object.hasOwn(properties, name)) return problemsIn(properties[name]!, item, `${at}.${name}`);
            return schema.additionalProperties === false ? [`${at}.${name} is not a field of this operation`] : [];
        }),
    ];
}

export function operationInputProblems(operation: Operation, input: OperationInput): string[] {
    const { path = {}, query = {}, body } = input;
    const needsWorkspace = operation.path.includes("{workspaceId}") && !input.workspaceId;
    const given: Record<string, unknown> = { path, query, body };
    return [
        ...(needsWorkspace ? ["workspaceId is missing"] : []),
        ...["path", "query", "body"].flatMap((part) => {
            const schema = operation.input.properties?.[part];
            const value = given[part];
            if (schema !== undefined) {
                const required = operation.input.required?.includes(part) === true;
                return value === undefined && !required ? [] : problemsIn(schema, value ?? {}, part);
            }
            return value === undefined || (isObject(value) && Object.keys(value).length === 0)
                ? []
                : [`${part} is not an input of this operation`];
        }),
    ];
}

export function callOperation<Name extends OperationName>(
    client: ClockifyApiClient,
    name: Name,
    input: OperationInput = {},
    options?: ClockifyRequestOptions,
): OperationCall<Name> {
    const operation = operations().get(name)!;
    const problems = operationInputProblems(operation, input);
    if (problems.length > 0) throw new OperationInputError(name, problems);
    const [group, method] = name.split(".") as [Exclude<keyof ClockifyApiClient, "fetch">, string];
    const resource = client[group] as unknown as Record<string, (request: object, options?: object) => OperationCall<Name>>;
    const { workspaceId, path, query, body } = input;
    return resource[method]!(
        { ...query, ...path, ...(workspaceId && { workspaceId }), ...(body !== undefined && { body }) },
        options,
    );
}
