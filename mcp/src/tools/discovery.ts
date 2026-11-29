/** Static tool selection and task discovery. All calls retain target authorization. */
import type { McpServer, RegisteredTool } from "@modelcontextprotocol/server";
import { z } from "zod";

import { MAX_SEARCH_QUERY_LENGTH, rankDocuments, type RankableDocument } from "../agent-docs/search.js";
import { defineDelegatingTool, defineTool, successResult } from "../result.js";
import { registeredToolsFor } from "../tool-registry.js";
import { CONFIRMATION_META_KEY, riskForTool } from "../tool-risk.js";

/** Deprecated stdio selector. */
export const DISCOVERY_ENV_VAR = "CLOCKIFY_MCP_DISCOVERY";

/** HTTP header that selects a stateless domain-tool subset per request. */
export const TOOL_CATEGORY_HEADER = "x-clockify-tool-categories";

export type ToolCategorySelection = "all" | ReadonlySet<string>;

export const SEARCH_TOOL_NAME = "clockify_tools_search";

/** Maximum matches returned by one search. A model that asks a broad
 *  question should get a shortlist, not the whole surface back. */
export const MAX_TOOLS_PER_SEARCH = 8;

/**
 * The tools that stay advertised in discovery mode: the workflow tools, the
 * orientation tools a model needs before it can search usefully, and the
 * search tool itself.
 *
 * This list is the runtime mirror of the `group: "workflow"` set in
 * `docs/mcp-tool-manifest.json`, which is generated from
 * `docs/mcp-tools.json`. `tests/discovery.test.ts` asserts the two agree, so
 * adding a workflow tool without updating this list fails there rather than
 * silently hiding the new tool.
 */
export const ALWAYS_ADVERTISED_TOOLS: readonly string[] = [
    "clockify_create_work_package",
    "clockify_demo_cleanup",
    "clockify_demo_seed",
    "clockify_docs_search",
    "clockify_doctor",
    "clockify_fix_entry",
    "clockify_invoice_client_work",
    "clockify_log_work",
    "clockify_operation_guide",
    "clockify_plan_change",
    "clockify_record_expense",
    "clockify_request_time_off",
    "clockify_review_day",
    "clockify_review_week",
    "clockify_schedule_work",
    "clockify_sdk_snippet",
    "clockify_setup_webhook",
    "clockify_start_work",
    "clockify_status",
    "clockify_stop_work",
    "clockify_switch_work",
    "clockify_tools_guide",
    "clockify_tools_read",
    SEARCH_TOOL_NAME,
    "clockify_tools_write",
];

/** Refuse to run against a surface this small. Discovery disables tools by
 *  name, so reading an empty or truncated registry would silently advertise
 *  nothing and look like a working server with no tools.
 *
 *  This is a safety floor, not the exact count, so it does not move on every
 *  tool addition. Its one job is to fail closed if central registration stops
 *  recording the public handles returned by the SDK. Exact-count regressions are caught elsewhere — the tool manifest
 *  drift gate and the hand anchors in `tests/server.test.ts` and
 *  `tests/tool-manifest.test.ts`. `tests/discovery.test.ts` keeps this floor
 *  strictly below the real registered count so it can never false-red. */
export const MIN_REGISTERED_TOOLS = 150;

/** Runtime mirror of `domainGroups` in `docs/mcp-tools.json` ([prefix, resourceGroup, category]);
 *  enforced by `tests/tool-categories.test.ts`. */
const TOOL_TAXONOMY: ReadonlyArray<readonly [string, string, string]> = [
    ["entries_", "entries", "time"],
    ["timer_", "timer", "time"],
    ["approvals_", "approvals", "time"],
    ["projects_", "projects", "projects"],
    ["clients_", "clients", "projects"],
    ["tasks_", "tasks", "projects"],
    ["tags_", "tags", "projects"],
    ["custom_fields_", "custom_fields", "projects"],
    ["project_custom_fields_", "custom_fields", "projects"],
    ["invoices_", "invoices", "billing"],
    ["expenses_", "expenses", "billing"],
    ["users_", "users", "people"],
    ["member_profile_", "users", "people"],
    ["groups_", "groups", "people"],
    ["time_off_", "time_off", "people"],
    ["holidays_", "holidays", "people"],
    ["scheduling_", "scheduling", "scheduling"],
    ["reports_", "reports", "reports"],
    ["shared_reports_", "shared_reports", "reports"],
    ["webhooks_", "webhooks", "admin"],
    ["audit_log_", "audit_log", "admin"],
    ["entity_changes_", "entity_changes", "admin"],
    ["workspace_", "workspace", "admin"],
];

export function toolTaxonomyFor(name: string): { group: string; category: string } | undefined {
    if (!name.startsWith("clockify_")) return undefined;
    const rest = name.slice("clockify_".length);
    for (const [prefix, group, category] of TOOL_TAXONOMY) {
        if (rest.startsWith(prefix)) {
            return { group, category };
        }
    }
    return undefined;
}

export function parseToolCategories(raw: string): ToolCategorySelection | undefined {
    if (raw.length > 256) return undefined;
    const trimmed = raw.trim().toLowerCase();
    if (trimmed.length === 0) return undefined;
    const parts = trimmed.split(",");
    if (parts.length > 24) return undefined;
    const selected = new Set<string>();
    let selectAll = false;
    for (const part of parts) {
        const token = part.trim();
        const match = /^(?:(group|category):)?([a-z_]{1,32})$/.exec(token);
        if (!match) return undefined;
        const [, qualifier, value] = match;
        if (token === "all") {
            selectAll = true;
            continue;
        }
        if (token === "workflow") continue;
        let matched = false;
        for (const [, group, category] of TOOL_TAXONOMY) {
            if ((qualifier !== "group" && category === value) || (qualifier !== "category" && group === value)) {
                selected.add(group);
                matched = true;
            }
        }
        if (!matched) return undefined;
    }
    return selectAll ? "all" : selected;
}

export function selectToolSurface(env: NodeJS.ProcessEnv): ToolCategorySelection {
    const raw = env.CLOCKIFY_MCP_TOOLS;
    const alias = env[DISCOVERY_ENV_VAR]?.trim().toLowerCase();
    if (raw === undefined && alias && !["0", "false", "1", "true", "yes", "on"].includes(alias)) {
        throw new Error("Invalid CLOCKIFY_MCP_DISCOVERY. Use CLOCKIFY_MCP_TOOLS=lean or full.");
    }
    const mode = raw ?? (alias === "0" || alias === "false" ? "full" : "lean");
    const [base, ...groups] = mode.trim().toLowerCase().split(",");
    const selected = groups.length === 0 ? new Set<string>() : parseToolCategories(groups.join(","));
    if (selected === undefined || (base !== "lean" && !(base === "full" && groups.length === 0))) {
        throw new Error("Invalid CLOCKIFY_MCP_TOOLS. Expected full, lean or lean,<group-or-category>.");
    }
    const categories = env.CLOCKIFY_MCP_TOOL_CATEGORIES;
    const extra = categories === undefined ? new Set<string>() : parseToolCategories(categories);
    if (extra === undefined) throw new Error("Invalid CLOCKIFY_MCP_TOOL_CATEGORIES.");
    return base === "full" || selected === "all" || extra === "all"
        ? "all"
        : new Set([...selected, ...extra]);
}

function readRegistry(server: McpServer): ReadonlyMap<string, RegisteredTool> {
    const registered = registeredToolsFor(server);
    if (registered.size < MIN_REGISTERED_TOOLS) {
        throw new Error(
            `discovery mode read ${registered.size} registered tools (expected >= ${MIN_REGISTERED_TOOLS}). ` +
                "The owned tool registry is missing or under-populated. " +
                "Refusing to disable a surface it cannot see.",
        );
    }
    return registered;
}

// Search-only vocabulary for workflows whose spoken purpose is broader than
// their public names. Keep long-form guidance out of every tools/list.
const WORKFLOW_VOCABULARY: Readonly<Record<string, string>> = {
    clockify_status: "connected identity signed in current workspace running timer",
    clockify_doctor: "diagnostic configuration health check troubleshooting credentials clock skew",
    clockify_tools_guide: "which workflows available capabilities tools inventory overview",
    clockify_plan_change: "plan proposed changes steps explain before modifying",
    clockify_docs_search: "documentation SDK CLI MCP reference help usage",
    clockify_sdk_snippet: "code example TypeScript JavaScript snippet sample",
    clockify_operation_guide: "map SDK operation endpoint CLI command tool",
    clockify_create_work_package: "set up client project task together bundle onboarding",
    clockify_log_work: "log finished time hours spent duration",
    clockify_review_day: "daily timesheet today review missing gaps",
    clockify_review_week: "weekly timesheet review totals missing hours gaps",
    clockify_fix_entry: "correct amend time entry description",
    clockify_request_time_off: "request vacation leave day off PTO",
    clockify_record_expense: "record cost reimbursement receipt",
    clockify_schedule_work: "assign schedule work project staffed worker",
};
// Match entity words in public tool names. Multi-word groups retain their
// meaning (e.g. "time off" never boosts a query just for "time").
const entityTerms = [...new Set(TOOL_TAXONOMY.map(([, group]) => group))]
    .map((group) => group.replaceAll("_", " ").replace(/ies$/, "y").replace(/s$/, ""));

const ACTIONS: ReadonlyArray<[RegExp, string]> = [
    [/\b(delete|purge|erase)\b/, "delete"],
    [/\b(retrieve|fetch|look up|lookup)\b/, "get"],
    [/\b(list|show all|which .+ (exist|belong))\b/, "list"],
    [/\b(add|create)\b/, "create"],
    [/\b(archive|unarchive|restore)\b/, "archive"],
    [/\b(update|rename|edit|modify|change)\b/, "update"],
];

function singularWords(text: string): string {
    return " " + text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)
        .map((word) => word.replace(/ies$/, "y").replace(/s$/, "")).join(" ") + " ";
}

function updateCapabilities(name: string, handle: RegisteredTool): string {
    if (!name.endsWith("_update") || !handle.inputSchema) return "";
    const schema = handle.inputSchema["~standard"].jsonSchema.input({ target: "draft-2020-12" });
    const fields = Object.keys(schema.properties ?? {});
    const words = fields.filter((field) => !/Ids?$/.test(field))
        .map((field) => field.replace(/([a-z])([A-Z])/g, "$1 $2"));
    // An update accepting "archived" can both archive and restore the entity.
    if (fields.includes("archived")) words.push("archive unarchive restore");
    return words.join(" ");
}

// Match the verb as written. Stemming "approved" into "approve" would treat
// a requested row state as a request to change that state.
const MUTATION_VERB = /\b(add|approve|archive|assign|change|correct|create|deactivate|delete|edit|erase|grant|invite|copy|draft|import|mark|modify|pay|publish|purge|record|reject|remove|rename|restore|resubmit|revoke|set|start|stop|submit|switch|unarchive|update)\b|(?<!audit )\blog\b/;

// Cache by the immutable listing schema, which is shared across HTTP servers.
// A compound field or qualified enum (such as "sort by date") can express
// a complete filter on its own. A bare enum usually needs more context.
type FilterTerms = ReadonlyMap<string, boolean>;
const readFilterIndex = new WeakMap<object, FilterTerms>();

function filterPhrase(value: string): string {
    return singularWords(value.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/\bstatuses\b/gi, "status")).trim();
}

function readFilterTerms(schema: z.core.JSONSchema.JSONSchema): FilterTerms {
    const cached = readFilterIndex.get(schema);
    if (cached) return cached;
    const terms = new Map<string, boolean>();
    function visit(node: z.core.JSONSchema.JSONSchema | boolean, field: string): void {
        if (typeof node === "boolean") return;
        for (const [name, child] of Object.entries(node.properties ?? {})) {
            const term = filterPhrase(name);
            terms.set(term, term.includes(" "));
            if (/Ids?$/.test(name)) terms.set(filterPhrase(name.replace(/Ids?$/, "")), false);
            visit(child, name);
        }
        for (const value of node.enum ?? [node.const]) {
            if (typeof value !== "string") continue;
            const term = filterPhrase(value);
            // Distinguish sorting and grouping by a dimension from filtering on it.
            if (field === "sortColumn") terms.set("sort by " + term, true);
            else if (field === "group" || field === "groups") terms.set("by " + term, true);
            else if (!terms.has(term)) terms.set(term, false);
        }
        for (const child of [node.items ?? [], node.anyOf ?? [], node.oneOf ?? [], node.allOf ?? []].flat()) {
            visit(child, field);
        }
    }
    visit(schema, "");
    readFilterIndex.set(schema, terms);
    return terms;
}

function filterQuery(query: string): string {
    // Both directions of a duration comparison use the durationShorter field.
    const comparison = /\b(shorter than|longer than|at least|under|over|less than|more than)\s+[\w.]+\s+(hours?|minutes?|seconds?)\b/gi;
    const text = query.replace(/\b(a|an|the)\s+/gi, "").replace(/\bper\b/gi, "by")
        .replace(comparison, "durationShorter");
    return " " + filterPhrase(text) + " ";
}

function filterScore(terms: FilterTerms, query: string, namedEntities: string[]): number {
    const hits = [...terms.keys()].filter((term) => query.includes(" " + term + " "));
    if (!hits.length) return 0;
    // "This week" and "week" are one constraint, as are "without project" and "project".
    const distinct = hits.filter((term) => !hits.some((other) =>
        term !== other && (" " + other + " ").includes(" " + term + " ")));
    const explicit = distinct.some((term) => query.trim() === term || terms.get(term));
    if (!explicit && distinct.length < 2 && !namedEntities.some((entity) => !hits.includes(entity))) return 0;
    return distinct.join(" ").split(" ").length * 32 + namedEntities.length * 16;
}

/** Exact titles and plain-language permutations of a tool name rank first.
 * Other queries use the shared Clockify vocabulary and rarity weighting. */
export function rankTools(targets: ReadonlyMap<string, RegisteredTool>, query: string): string[] {
    if (targets.has(query)) return [query];
    const normalized = query.trim().toLowerCase();
    const words = (text: string) =>
        text
            .split(/[ _]+/)
            .map((word) => word.replace(/s$/, ""))
            .sort()
            .join(" ");
    const queryWords = words(normalized);
    const phrase = singularWords(query);
    const entities = entityTerms.filter((term) => phrase.includes(" " + term + " "));
    const action = ACTIONS.find(([pattern]) => pattern.test(phrase))?.[1];
    const mutation = MUTATION_VERB.test(normalized);
    const filters = filterQuery(query);
    const scores = new Map<string, number>();
    const boosts = new Map<string, number>();
    const documents: RankableDocument[] = [];
    const exact: string[] = [];
    for (const [name, handle] of targets) {
        const title = (handle.title ?? "").toLowerCase();
        if (normalized === title || words(name.slice(9)) === queryWords) exact.push(name);
        const entityName = singularWords(name.slice(9));
        const namedEntities = entities.filter((term) => entityName.includes(" " + term + " "));
        const entityHits = namedEntities.length;
        const actionHit = action && (name.endsWith("_" + action) ||
            (action === "create" && name.endsWith("_add")));
        // Entity mentions can also qualify a reporting question. Apply the
        // action/entity boost when the query asks to act on that entity.
        boosts.set(name, action ? entityHits * 16 + (entityHits && actionHit ? 24 : 0) : 0);
        const collection = /_list(?:_|$)|_search$|^clockify_reports_/.test(name);
        if (!mutation && collection && handle.inputSchema && riskForTool(name) === "read") {
            const schema = handle.inputSchema["~standard"].jsonSchema.input({ target: "draft-2020-12" });
            // A single incidental field ("fetch one project by name") should not
            // outweigh an explicit lookup. Multiple requested filters still count.
            const score = filterScore(readFilterTerms(schema), filters, action === "get" ? [] : namedEntities);
            if (score > 0) scores.set(name, score);
        }
        documents.push({
            key: name,
            name,
            text: `${name} ${title} ${handle.description ?? ""} ${WORKFLOW_VOCABULARY[name] ?? ""} ${updateCapabilities(name, handle)}`.toLowerCase(),
        });
    }
    for (const { key, score } of rankDocuments(documents, query, true)) {
        scores.set(key, (scores.get(key) ?? 0) + score + boosts.get(key)!);
    }
    const breakTie = (a: string, b: string) =>
        (mutation ? 0 : Number(riskForTool(b) === "read") - Number(riskForTool(a) === "read")) ||
        a.localeCompare(b);
    const ranked = [...scores]
        .sort(([a, left], [b, right]) => right - left || breakTie(a, b))
        .map(([name]) => name);
    return [...new Set([...exact.sort(breakTie), ...ranked])];
}

/** Select visible handles once. Executors retain the original target handles. */
export function registerDiscoveryTools(server: McpServer, selection: ToolCategorySelection): void {
    const registry = readRegistry(server);
    // Snapshot before registering the meta-tools: delegation cannot recurse.
    const targets = new Map(registry);
    const advertised = new Set(ALWAYS_ADVERTISED_TOOLS);
    for (const name of targets.keys()) {
        if (advertised.has(name)) continue;
        const taxonomy = toolTaxonomyFor(name);
        if (!taxonomy) throw new Error(`Unclassified domain tool: ${name}`);
        if (selection === "all" || selection.has(taxonomy.group)) advertised.add(name);
    }

    defineDelegatingTool(server, "clockify_tools_read", targets);
    defineDelegatingTool(server, "clockify_tools_write", targets);
    defineTool(
        server,
        SEARCH_TOOL_NAME,
        {
            title: "Find Clockify tools",
            description:
                "Search by task, or describe one exact tool name. Call the returned entryPoint with its input schema.",
            inputSchema: {
                query: z.string().min(2).max(MAX_SEARCH_QUERY_LENGTH),
                limit: z.number().int().min(1).max(MAX_TOOLS_PER_SEARCH).optional(),
            },
        },
        ({ query, limit }) => {
            const names = rankTools(targets, query).slice(0, limit ?? 3);
            let remainingBytes = 10_000;
            const matches = names.map((tool) => {
                const handle = targets.get(tool)!;
                const risk = riskForTool(tool);
                const inputSchema = handle.inputSchema!["~standard"].jsonSchema.input({
                    target: "draft-2020-12",
                });
                const size = Buffer.byteLength(JSON.stringify(inputSchema));
                const includeSchema = names.length === 1 || remainingBytes >= size;
                if (includeSchema) remainingBytes -= size;
                return {
                    tool,
                    description: handle.description,
                    risk,
                    confirmation: handle._meta?.[CONFIRMATION_META_KEY],
                    entryPoint: advertised.has(tool)
                        ? tool
                        : risk === "read"
                          ? "clockify_tools_read"
                          : "clockify_tools_write",
                    ...(includeSchema ? { inputSchema } : { describe: tool }),
                };
            });
            return successResult(
                SEARCH_TOOL_NAME,
                { matches },
                undefined,
                matches.length
                    ? {}
                    : {
                          next: [
                              {
                                  tool: "clockify_tools_guide",
                                  reason: "No matches. Browse workflows or try another query.",
                              },
                          ],
                      },
            );
        },
    );

    for (const [name, handle] of targets) {
        if (!advertised.has(name)) handle.disable();
    }
}
