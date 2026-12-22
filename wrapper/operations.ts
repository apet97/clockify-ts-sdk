import { ADDON_SCOPE_CASSETTE } from "./addon-scope-cassette.js";
import type { AddonScope } from "./addon-scopes.js";
import { inputLimitProblems } from "./input-limits.js";
import { formBesideNull } from "./internal/form-beside-null.js";
import { isRecord } from "./internal/is-record.js";
import type { ClockifyService } from "./internal/routing.js";
import { OPERATION_ROWS, type OPERATION_NAMES } from "./operations-data.js";
import type { ClockifyRequestOptions } from "./request-options.js";
import { brandErrorClass } from "./src/errors/brand.js";
import type { ClockifyApiClient } from "./src/index.js";

export type OperationName = (typeof OPERATION_NAMES)[number];
export type OperationEffect = "read" | "business_write" | "external_side_effect" | "privileged" | "destructive";

export interface OperationSchema {
    readonly type?: string;
    readonly properties?: Readonly<Record<string, OperationSchema>>;
    readonly required?: readonly string[];
    readonly additionalProperties?: boolean | OperationSchema;
    readonly items?: OperationSchema;
    readonly enum?: readonly unknown[];
    readonly anyOf?: readonly OperationSchema[];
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
    readonly deprecated?: boolean;
}

/** A record that a write changes without naming it. Clockify takes the one that is there when the request arrives. */
export interface CurrentRecord {
    readonly record: "running timer" | "invoice line";
    /** A request with a value in this field of its body does not touch that record: an entry with an `end` is no timer. */
    readonly unlessBodyHas?: string;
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
    /**
     * The function on `/updates` that builds the body of this update from the stored record. Without it, Clockify can clear or
     * reset what the body leaves out: a finished time entry without `end` becomes a running timer.
     */
    readonly replacedBy?: string;
    /**
     * Set for a write that changes a record without naming it, such as the stop of the running timer. After a pause that can
     * be another record. Read it again before you send the write once more, also after a refusal for the rate limit.
     * `currentRecord` answers for one request.
     */
    readonly actsOnCurrent?: CurrentRecord;
    readonly mcp: { readonly exact: `clockify_api_${string}`; readonly curated?: string };
    readonly cli?: string;
    readonly media?: string;
    readonly responseMedia?: readonly string[];
    readonly returnsSigningToken?: true;
    readonly expectsId?: true;
    readonly input: OperationSchema;
    /** The scope that an add-on token needs for this operation. */
    readonly addonScope: AddonScope;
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

type RecordedScope = Extract<AddonScope, { status: "recorded" }>;
type CatalogOperationRow = Omit<Operation, "addonScope"> & {
    readonly addonScope: Exclude<AddonScope, RecordedScope> | Omit<RecordedScope, "cassette">;
};

function parseRow(row: string): Operation {
    const operation = JSON.parse(row) as CatalogOperationRow;
    const { addonScope } = operation;
    return {
        ...operation,
        addonScope: addonScope.status === "recorded" ? { ...addonScope, cassette: ADDON_SCOPE_CASSETTE } : addonScope,
    };
}

export function operations(): ReadonlyMap<string, Operation> {
    catalog ??= new Map(OPERATION_ROWS.map(parseRow).map((operation) => [operation.name, operation]));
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

/**
 * The one operation that a raw method and path call, with the values of its path parameters. `path` is like
 * `Operation.path`: relative to the API base URL, and without a query. Of several path templates that fit, the one with the
 * fewest parameters is the call.
 */
export function matchOperation(method: string, path: string): { operation: Operation; path: Record<string, string> } | undefined {
    const segments = path.replace(/\/+$/, "").split("/");
    let best: { operation: Operation; path: Record<string, string> }[] = [];
    for (const operation of operations().values()) {
        const template = operation.path.split("/");
        if (operation.method !== method.toUpperCase() || template.length !== segments.length) continue;
        const values: Record<string, string> = {};
        const fits = template.every((part, index) => {
            const name = /^\{(\w+)\}$/.exec(part)?.[1];
            if (name === undefined) return part === segments[index];
            try {
                values[name] = decodeURIComponent(segments[index]!);
            } catch {
                return false;
            }
            return values[name] !== "";
        });
        if (!fits) continue;
        const fewest = best[0] && Object.keys(best[0].path).length;
        const count = Object.keys(values).length;
        if (fewest === undefined || count < fewest) best = [{ operation, path: values }];
        else if (count === fewest) best.push({ operation, path: values });
    }
    return best.length === 1 ? best[0] : undefined;
}

/**
 * The record that this request changes without naming it, and that you read again before you send the request once more.
 * Undefined when there is none.
 */
export function currentRecord(
    { actsOnCurrent }: Pick<Operation, "actsOnCurrent">,
    { body }: Pick<OperationInput, "body"> = {},
): CurrentRecord["record"] | undefined {
    if (actsOnCurrent?.unlessBodyHas === undefined) return actsOnCurrent?.record;
    const value = (body as Readonly<Record<string, unknown>> | null | undefined)?.[actsOnCurrent.unlessBodyHas];
    return value ? undefined : actsOnCurrent.record;
}

const stem = (word: string): string =>
    word
        .replace(/ies$/, "y")
        .replace(/([^s])s$/, "$1")
        .replace(/(?<=.{5})(?:ing|ed|al|e)$/, "");

const words = (text: string): string[] =>
    (text.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().match(/[a-z0-9]+/g) ?? []).map(stem);

function vocabulary(schema: OperationSchema): string[] {
    const { properties = {}, items, anyOf = [] } = schema;
    const children = [...Object.values(properties), ...anyOf, ...(items === undefined ? [] : [items])];
    return [...Object.keys(properties), ...(schema.enum ?? []).map(String), ...children.flatMap(vocabulary)];
}

const SOMEBODY = "somebody|someone|another|other|else|colleague|member|user";

/**
 * What people ask for where Clockify's words name another call or none: `timeEntries.startTimer` is the bulk replacement, and
 * a timer starts with `timeEntries.create`. A request that has the words of a phrase in this order means the call, and the
 * longest phrase comes first. `|` stands between words that say the same.
 */
const REQUESTS: Readonly<Partial<Record<OperationName, readonly string[]>>> = {
    "approvals.submit": ["submit week|timesheet|hours"],
    "approvals.submitForUser": [`submit week|timesheet|hours ${SOMEBODY}`],
    "approvals.updateStatus": ["approve|reject|withdraw week|timesheet|hours"],
    "auditLogReport.search": ["audit log"],
    "expenses.create": ["log|record expense"],
    "projects.update": ["archive|rename project"],
    "timeEntries.create": ["start|begin timer|tracking", "timer start", "clock in", "log|track|record time|hours"],
    "timeEntries.createForUser": [`log|track|record|add time|hours|entry ${SOMEBODY}`],
    "timeEntries.listInProgress": ["running timer", "timer running"],
    "timeEntries.startTimer": ["edit|change|update|replace many|several|multiple|all entry", "bulk entry"],
    "timeEntries.update": ["edit|change|fix entry", "custom field entry"],
    "timeEntries.updateForUser": ["stop|end|finish timer|tracking", "timer stop", "clock out"],
    "timeOff.changeTimeOffRequestStatus": ["approve|reject time off"],
    "timeOff.list": ["list|show|see|find time off request"],
    "timeOff.submit": ["request|ask time off"],
    "timeOff.submitForUser": [`request|ask time off ${SOMEBODY}`],
    "timeOff.withdraw": ["withdraw|cancel|delete time off"],
    "webhooks.searchLogs": ["webhook log", "log webhook"],
    "workspaces.addUser": [`invite person|people|${SOMEBODY}`],
};

interface Indexed {
    readonly operation: Operation;
    readonly name: ReadonlySet<string>;
    readonly weights: ReadonlyMap<string, number>;
    /** The phrases of REQUESTS: for each word, the stems that fit. */
    readonly phrases: readonly (readonly (readonly string[])[])[];
}

function inOrder(phrase: readonly (readonly string[])[], asked: readonly string[]): boolean {
    let from = 0;
    return phrase.every((forms) => (from = asked.findIndex((word, at) => at >= from && forms.includes(word)) + 1) > 0);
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
        const phrases = (REQUESTS[name] ?? []).map((phrase) => phrase.split(" ").map((forms) => forms.split("|").map(stem)));
        return { operation, name: new Set(words(name)), weights, phrases };
    });
    const rarity = new Map<string, number>();
    for (const { weights } of entries) for (const word of weights.keys()) rarity.set(word, (rarity.get(word) ?? 0) + 1);
    for (const [word, count] of rarity) rarity.set(word, Math.log(1 + entries.length / count));
    return (index = { entries, rarity });
}

export function searchOperations(query: string): Operation[] {
    const exact = findOperation(query.trim());
    if (exact !== undefined) return [exact];
    const asked = words(query);
    const wanted = new Set(asked);
    const { entries, rarity } = searchIndex();
    return entries
        .map(({ operation, name, weights, phrases }) => {
            let score = 0;
            for (const word of wanted) score += (weights.get(word) ?? 0) * (rarity.get(word) ?? 0);
            const unasked = [...name].filter((word) => !wanted.has(word)).length;
            const meant = Math.max(0, ...phrases.filter((phrase) => inOrder(phrase, asked)).map(({ length }) => length));
            return { operation, meant, score: score === 0 ? 0 : score / (1 + unasked / 4) };
        })
        .filter(({ meant, score }) => meant > 0 || score > 0)
        .sort((a, b) => b.meant - a.meant || b.score - a.score)
        .map(({ operation }) => operation);
}

const IS_TYPE: Readonly<Record<string, (value: unknown) => boolean>> = {
    string: (value) => typeof value === "string",
    boolean: (value) => typeof value === "boolean",
    number: (value) => Number.isFinite(value),
    integer: (value) => Number.isInteger(value),
    array: (value) => Array.isArray(value),
    object: isRecord,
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
    if (Array.isArray(value) && schema.uniqueItems && new Set(value.map((item) => JSON.stringify(item))).size < value.length)
        return "must not repeat an item";
    return undefined;
}

function problemsIn(field: OperationSchema, value: unknown, at: string): string[] {
    const schema = value === null ? field : formBesideNull(field);
    if (schema.format === "binary")
        return value instanceof Blob || value instanceof Uint8Array ? [] : [`${at} must be a file (a Blob or bytes)`];
    if (schema.anyOf !== undefined && !schema.anyOf.some((form) => problemsIn(form, value, at).length === 0))
        return [`${at} has none of the accepted forms`];
    if (schema.type !== undefined && IS_TYPE[schema.type]?.(value) !== true) return [`${at} must be ${schema.type}`];
    if (schema.enum !== undefined && !schema.enum.includes(value))
        return [`${at} must be one of ${schema.enum.join(", ")}`];
    const limit = limitProblem(schema, value);
    const found = limit === undefined ? [] : [`${at} ${limit}`];
    const { items } = schema;
    if (Array.isArray(value) && items !== undefined)
        found.push(...value.flatMap((item, index) => problemsIn(items, item, `${at}[${index}]`)));
    return isRecord(value) ? [...found, ...fieldProblems(schema, value, at)] : found;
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

const hasLoneSurrogate = (value: unknown): boolean => typeof value === "string" && /\p{Surrogate}/u.test(value);

function segmentProblems(value: unknown, at: string): string[] {
    const unsafe = hasLoneSurrogate(value) || (typeof value === "string" && ["", ".", ".."].includes(value.trim()));
    return unsafe ? [`${at} must not be ${JSON.stringify(value)}`] : [];
}

function partProblems({ input }: Operation, part: string, value: unknown): string[] {
    const schema = input.properties?.[part];
    if (schema === undefined) {
        const empty = value === undefined || (isRecord(value) && Object.keys(value).length === 0);
        return empty ? [] : [`${part} is not an input of this operation`];
    }
    if (value !== undefined) return problemsIn(schema, value, part);
    if (input.required?.includes(part) !== true) return [];
    const missing = (schema.required ?? []).map((name) => `${part}.${name} is missing`);
    return missing.length > 0 ? missing : [`${part} is missing`];
}

/** A required query list needs at least one value, and none may be blank. The generated client checks it again after request options merge. */
function requiredListProblems({ input }: Operation, query: unknown): string[] {
    const schema = input.properties?.query;
    if (schema === undefined || !isRecord(query)) return [];
    return (schema.required ?? [])
        .filter((name) => schema.properties?.[name]?.type === "array" && query[name] !== undefined)
        .filter((name) => {
            const items = [query[name]].flat();
            return items.length === 0 || items.some((item) => typeof item !== "string" || item.trim() === "");
        })
        .map((name) => `query.${name} needs at least one value, and none may be blank`);
}

/**
 * A rate's `since` may not lie in the future: Clockify answers 400 code 501 ("... can't be in future ...") on
 * PUT /users/{userId}/hourly-rate, recorded in spec/evidence/recordings/settings-variation.json. Omit `since`
 * to set the rate from now.
 */
function rateSinceProblems({ path }: Operation, body: unknown, now = Date.now()): string[] {
    if (!/\/(hourly|cost)-rate$/.test(path) || !isRecord(body) || typeof body.since !== "string") return [];
    return Date.parse(body.since) > now ? ["body.since must not be in the future"] : [];
}

export function operationInputProblems(operation: Operation, input: OperationInput): string[] {
    const { workspaceId, query, body } = input;
    const path = input.path ?? {};
    const workspace =
        workspaceId === undefined
            ? ["workspaceId is missing"]
            : [...problemsIn({ type: "string" }, workspaceId, "workspaceId"), ...segmentProblems(workspaceId, "workspaceId")];
    const problems = [
        ...(operation.path.includes("{workspaceId}") ? workspace : []),
        ...partProblems(operation, "path", path),
        ...Object.entries(path).flatMap(([name, value]) => segmentProblems(value, `path.${name}`)),
        ...partProblems(operation, "query", query),
        ...requiredListProblems(operation, query),
        ...Object.entries(query ?? {})
            .filter(([, value]) => [value].flat().some(hasLoneSurrogate))
            .map(([name]) => `query.${name} must be well-formed Unicode`),
        ...partProblems(operation, "body", body),
        ...rateSinceProblems(operation, body),
    ];
    // Clockify answers one refused value at a time; its measured answer is added when the schema finds nothing.
    return problems.length > 0 ? problems : inputLimitProblems(operation.name, body);
}

/** Checks the input against the schema of the operation and sends it as it is. For an update with a `replacedBy`, build the body with that function. */
export function callOperation<Name extends OperationName>(
    client: ClockifyApiClient,
    name: Name,
    input: OperationInput = {},
    options?: ClockifyRequestOptions,
): OperationCall<Name> {
    const operation = operations().get(name);
    if (operation === undefined) throw new TypeError(`There is no operation named ${JSON.stringify(name)}.`);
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
