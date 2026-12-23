import { ADDON_SCOPE_CASSETTE } from "./addon-scope-cassette.js";
import type { AddonScope } from "./addon-scopes.js";
import { inputLimitProblems } from "./input-limits.js";
import type { CurrentRecord } from "./internal/current-record.js";
import { formBesideNull } from "./internal/form-beside-null.js";
import { isRecord } from "./internal/is-record.js";
import { withoutEnd } from "./internal/name-key.js";
import type { ClockifyService } from "./internal/routing.js";
import { OPERATION_ROWS, type OPERATION_NAMES } from "./operations-data.js";
import type { ClockifyRequestOptions } from "./request-options.js";
import { brandErrorClass } from "./src/errors/brand.js";
import type { ClockifyApiClient } from "./src/index.js";

export { currentRecord, type CurrentRecord } from "./internal/current-record.js";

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

/** The mark that classifyWriteOutcome and runWrite read: the call was refused before anything was sent. */
function notSent<E extends Error>(error: E): E {
    return Object.defineProperty(error, Symbol.for("@apet97/clockify115-sdk.notSent"), { value: true, configurable: true });
}

/** An operation input that does not fit its schema or a measured limit. It is thrown before anything is sent. */
export class OperationInputError extends TypeError {
    constructor(
        readonly operation: OperationName,
        readonly problems: readonly string[],
    ) {
        super(`${operation}: ${problems.join("; ")}`);
        this.name = "OperationInputError";
        notSent(this);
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
    const segments = withoutEnd(path, "/").split("/");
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

const stem = (word: string): string =>
    word
        .replace(/ies$/, "y")
        .replace(/([^s])s$/, "$1")
        .replace(/(?<=.{5})(?:ing|ed|al|e)$/, "");

/** Clockify calls a person a user or a member. Requests have more words for one. All of them count as one word. */
const PEOPLE = new Set("person people colleague somebody someone employee member".split(" ").map(stem));

const words = (text: string): string[] =>
    (text.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().match(/[a-z]+|[0-9]+/g) ?? [])
        .map(stem)
        .map((word) => (PEOPLE.has(word) ? "user" : word));

function vocabulary(schema: OperationSchema): string[] {
    const { properties = {}, items, anyOf = [] } = schema;
    const children = [...Object.values(properties), ...anyOf, ...(items === undefined ? [] : [items])];
    return [...Object.keys(properties), ...(schema.enum ?? []).map(String), ...children.flatMap(vocabulary)];
}

const SOMEBODY = "another|other|else|member|user";
const ENTRY = "time entry project task tag client workspace start billable type current progress new";

/**
 * What people ask for where Clockify's words name another call or none: `timeEntries.startTimer` replaces entries in bulk, and
 * a timer starts with `timeEntries.create`. A request means the call when it has the words of a phrase in this order and no
 * other word from the name of an operation: "cancel time off" means the request, "cancel a time off policy" does not.
 * `|` stands between words that say the same, and after `+` stand the words that change nothing.
 */
const REQUESTS: Readonly<Partial<Record<OperationName, readonly string[]>>> = {
    "approvals.resubmit": ["resubmit week|timesheet|hours + approval expense", "submit week|timesheet|hours again + approval expense"],
    "approvals.submit": ["submit week|timesheet|hours + approval expense"],
    "approvals.submitForUser": [`submit week|timesheet|hours ${SOMEBODY} + approval expense`],
    "approvals.updateStatus": [`approve|reject|withdraw week|timesheet|hours + approval expense ${SOMEBODY}`],
    "balances.update": ["delete|remove time off balance"],
    "customFields.removeFromProject": ["delete|remove custom field from|of project"],
    "expenseReport.generateDetailedReportV1": ["expense report + create get list show"],
    "expenses.create": ["log|record expense + project task"],
    "invoiceItems.delete": ["delete|remove line|item|expense|entry|hours from|of invoice + time line item"],
    "invoiceItems.import": ["add time|hours|entry|expense to|into invoice + time line item"],
    "invoices.updateStatus": ["mark|set invoice sent|unsent|paid|void|overdue"],
    "projects.setMembers": ["assign user to project"],
    "projects.update": ["delete|remove client from|of project", "delete|remove project color|note|rate + hourly",
        "delete|remove color|note|rate from|of project + hourly",
        "set|change rate of|for|on project + hourly billable", "set|change project rate + hourly billable"],
    "sharedReports.create": ["share report + link create public client project user"],
    "tasks.updateCostRate": ["delete|remove task rate"],
    "timeEntries.create": [
        `start|begin timer|tracking + ${ENTRY}`, `clock in + ${ENTRY}`, `book|enter|log|track|record time|hours + ${ENTRY}`,
    ],
    "timeEntries.createForUser": [`log|track|record|add time|hours|entry ${SOMEBODY} + ${ENTRY}`],
    "timeEntries.delete": ["delete|remove|discard timer|entry + time user running current progress"],
    "timeEntries.deleteMany": ["delete|remove|discard many|several|multiple|all entry + time user"],
    "timeEntries.duplicate": ["copy entry + time"],
    "timeEntries.listInProgress": [`running|current timer + ${ENTRY} get list user`, `timer running + ${ENTRY} get list user`],
    "timeEntries.startTimer": [`edit|change|update|replace many|several|multiple|all entry + ${ENTRY}`],
    "timeEntries.update": [
        `edit|change|fix|update entry + ${ENTRY}`, `custom field entry + ${ENTRY} set update change value`,
        "delete|remove description|note from|of entry + time",
        "delete|remove custom field from|of entry + time value", "add tag|note|description to entry + time",
    ],
    "timeEntries.updateForUser": [
        `stop|end|finish timer|tracking + ${ENTRY} user`, `clock out + ${ENTRY} user`,
    ],
    "users.getCurrentUser": ["who am i"],
    "users.removeRole": ["delete|remove project manager"],
    "workspaces.addUser": [`invite ${SOMEBODY} + workspace`],
};
/** Words in the names of operations that name no record. */
const JOINING = "and for from in on per with".split(" ");
const ARTICLES = new Set("a an the my".split(" "));

interface Phrase {
    /** For each word of the phrase, the stems that fit. */
    readonly forms: readonly (readonly string[])[];
    readonly beside: ReadonlySet<string>;
}

function phraseFrom(text: string): Phrase {
    const [asked = "", beside = ""] = text.split(" + ");
    const forms = asked.split(" ").map((form) => words(form));
    return { forms, beside: new Set([...forms.flat(), ...words(beside), ...JOINING]) };
}

function inOrder({ forms }: Phrase, asked: readonly string[]): boolean {
    let from = 0;
    return forms.every((form) => (from = asked.findIndex((word, at) => at >= from && form.includes(word)) + 1) > 0);
}

type Action = "create" | "get" | "list" | "change" | "delete";

/** The verbs of requests and of the names of operations, by what they do to a record. They say nothing about which record. */
const VERBS: Readonly<Record<Action, readonly string[]>> = {
    create: "add book create enter insert invite record submit".split(" "),
    get: "display fetch find get open read see show view".split(" "),
    list: "list search".split(" "),
    change: ("approve archive assign change close complete correct edit finish fix give make mark modify move reject rename reopen " +
        "restore set turn update").split(" "),
    delete: "cancel clear delete discard remove undo withdraw".split(" "),
};
const ACTIONS: ReadonlyMap<string, Action> = new Map(
    (Object.keys(VERBS) as Action[]).flatMap((action) => VERBS[action].map((verb) => [stem(verb), action] as const)),
);
const READS: ReadonlySet<Action> = new Set(["get", "list"]);
/** Between a part and the record that has it: "the note of a client", "a tag to an entry". */
const OWNING = new Set("for from in into of on to".split(" "));
/** Words of requests beside the words that Clockify has for the same. */
const SAME: Readonly<Record<string, string>> = {
    activate: "status", budget: "estimate", copy: "duplicate", deactivate: "status", download: "export", hourly: "billable",
    line: "item", my: "user", policy: "time off", vacation: "time off",
};
const MEANINGS: ReadonlyMap<string, readonly string[]> = new Map(Object.entries(SAME).map(([word, same]) => [stem(word), same.split(" ").map(stem)]));
/** Words in the names of operations that a request leaves out: every record is in a workspace, and every assignment is a "recurring" one. */
const UNSAID = new Set("workspace scheduling recurring for in to".split(" ").map(stem));

interface Indexed {
    readonly operation: Operation;
    readonly action: Action | undefined;
    /** The words for the record that the operation works on: from its name, and from its path. */
    readonly records: readonly (readonly string[])[];
    /** The words for the records above it in the path. */
    readonly within: ReadonlySet<string>;
    readonly name: ReadonlySet<string>;
    readonly fields: ReadonlySet<string>;
    readonly weights: ReadonlyMap<string, number>;
    readonly phrases: readonly Phrase[];
}

let index: { readonly entries: readonly Indexed[]; readonly rarity: ReadonlyMap<string, number>; readonly named: ReadonlySet<string> } | undefined;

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
        const [resource = "", call = ""] = name.split(".");
        const segments = path.split("/").filter((part) => part !== "" && part !== "v1" && part !== "workspaces" && part !== "recurring");
        const isId = (part: string | undefined): boolean => part?.startsWith("{") === true;
        const action = words(call).map((word) => ACTIONS.get(word)).find((found) => found !== undefined);
        const last = segments.findLastIndex(isId);
        // A call works on what stands after the last ID. Where nothing does, and for a change, it works on the record of that ID.
        const after = segments.slice(last + 1);
        const held = last < 0 || (after.length > 0 && action !== "change") ? after : segments.slice(last - 1, last);
        for (const word of held.flatMap(words)) weights.set(word, 8);
        const above = segments.filter((part, at) => !isId(part) && isId(segments[at + 1]) && !held.includes(part));
        return {
            operation,
            action,
            records: [resource, ...held].map(words),
            within: new Set(above.flatMap(words)),
            name: new Set(words(name)),
            fields: new Set(Object.keys(input.properties?.body?.properties ?? {}).flatMap(words)),
            weights,
            phrases: (REQUESTS[name] ?? []).map(phraseFrom),
        };
    });
    const rarity = new Map<string, number>();
    for (const { weights } of entries) for (const word of weights.keys()) rarity.set(word, (rarity.get(word) ?? 0) + 1);
    for (const [word, count] of rarity) rarity.set(word, Math.log(1 + entries.length / count));
    return (index = { entries, rarity, named: new Set(entries.flatMap(({ name }) => [...name])) });
}

/** How well the nouns name the record of an operation: fully, by its last word ("entry" for a time entry), or not. */
function fit(records: Indexed["records"], nouns: ReadonlySet<string>): number {
    const one = (record: readonly string[]): number =>
        record.every((word) => nouns.has(word)) ? 2 + record.length / 2 : nouns.has(record.at(-1)!) ? 2 : 1;
    return Math.max(...records.map(one));
}

const withMeanings = (asked: readonly string[]): ReadonlySet<string> =>
    new Set(asked.flatMap((word) => [word, ...(MEANINGS.get(word) ?? [])]));

/**
 * What a request asks for: an action on a record. "Add a task to a project" creates a task, because tasks are kept under a project.
 * "Add a note to a client" and "delete a client note" change the client, because its update has a field for the note.
 */
function meaning(asked: readonly string[], verb: number, plural: boolean): { action: Action | undefined; nouns: ReadonlySet<string> } {
    const { entries } = searchIndex();
    const action = ACTIONS.get(asked[verb] ?? "");
    const after = asked.slice(verb + 1);
    // "projects get" and "approvals submit for user" name the record before the verb.
    const rest = (after.length === 0 || OWNING.has(after[0]!) ? [...asked.slice(0, verb), ...after] : after).filter((word) => !ARTICLES.has(word));
    const at = rest.findIndex((word) => OWNING.has(word));
    if (action === undefined || action === "get" || action === "list") {
        return { action: action === "get" && plural ? "list" : action, nouns: withMeanings(at < 0 ? rest : rest.slice(0, at)) };
    }
    const whole = at < 0 && entries.some(({ records }) => records.some((record) => record.join(" ") === rest.join(" ")));
    const part = at < 0 ? rest.slice(whole ? 0 : -1) : rest.slice(0, at);
    const object = withMeanings(part);
    const owner = withMeanings(rest.slice(at < 0 ? 0 : at + 1, at < 0 ? -1 : undefined));
    const kept = entries.some(({ action: does, records, within }) =>
        does === action && fit(records, object) > 1 && [...within].some((word) => owner.has(word)));
    const isPart = entries.some(({ operation, records, fields }) =>
        operation.replacedBy !== undefined && fit(records, owner) > 1 && [...object].some((word) => fields.has(word)));
    if (whole || kept) return { action, nouns: object };
    if (isPart) return { action: "change", nouns: owner };
    if (at < 0) return { action, nouns: withMeanings(rest) };
    const isRecord = entries.some(({ records }) => fit(records, object) > 1);
    return isRecord ? { action, nouns: object } : { action: "change", nouns: owner };
}

export function searchOperations(query: string): Operation[] {
    const exact = findOperation(query.trim());
    if (exact !== undefined) return [exact];
    const asked = words(query);
    const { entries, rarity, named } = searchIndex();
    const naming = asked.filter((word) => named.has(word));
    const verb = asked.findIndex((word) => ACTIONS.has(word));
    const { action, nouns } = meaning(asked, verb, /\b(?:all|every|[a-z]+[^aius\s]s)\b/i.test(query));
    const wanted = withMeanings(asked.filter((_word, at) => at !== verb));
    return entries
        .map(({ operation, action: does, records, name, weights, phrases }) => {
            // The longest phrase comes first, then what deletes only when somebody asks for that, then the best fit of the words.
            const meant = phrases.filter((phrase) => naming.every((word) => phrase.beside.has(word)) && inOrder(phrase, asked));
            const length = Math.max(0, ...meant.map(({ forms }) => forms.length));
            const unwanted = operation.method === "DELETE" && action !== "delete" ? 1 : 0;
            let score = 0;
            for (const word of wanted) score += (weights.get(word) ?? 0) * (rarity.get(word) ?? 0);
            // A request of only a verb still finds the calls with that verb.
            if (score === 0 && asked.some((word) => weights.has(word))) score = 0.1;
            const unasked = [...name].filter((word) =>
                !wanted.has(word) && !ACTIONS.has(word) && !UNSAID.has(word) && !(word === "user" && does === "list")).length;
            // A name without a verb, such as reports.weekly, fits each action a little. So does a list for one record, and the reverse.
            const near = does === undefined || (READS.has(does) && action !== undefined && READS.has(action));
            if (action !== undefined) score *= does === action ? 3 : near ? 2.5 : 1;
            // The request has every word of the name.
            if ([...name].every((word) => asked.includes(word))) score *= 1.5;
            return { operation, length, unwanted, score: (score * fit(records, nouns)) / (1 + unasked / 3) };
        })
        .filter(({ length, score }) => length > 0 || score > 0)
        .sort((a, b) => b.length - a.length || a.unwanted - b.unwanted || b.score - a.score)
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
    if (operation === undefined) throw notSent(new TypeError(`There is no operation named ${JSON.stringify(name)}.`));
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
