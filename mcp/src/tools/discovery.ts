import type { McpServer, RegisteredTool } from "@modelcontextprotocol/server";
import { z } from "zod";

import { MAX_SEARCH_QUERY_LENGTH, MIN_SEARCH_QUERY_LENGTH, rankDocuments, type RankableDocument } from "../agent-docs/search.js";
import { exactOperations } from "../exact/catalog.js";
import { exactLinks, includeExactMatches, type SearchIntent } from "../exact/search.js";
import { OperatorError } from "../operator-error.js";
import { defineDelegatingTool, defineTool, successResult } from "../result.js";
import { registeredToolsFor } from "../tool-registry.js";
import { CONFIRMATION_META_KEY, riskForTool } from "../tool-risk.js";

export const TOOL_CATEGORY_HEADER = "x-clockify-tool-categories";

export type ToolCategorySelection = "all" | ReadonlySet<string>;

export const SEARCH_TOOL_NAME = "clockify_tools_search";

export const MAX_TOOLS_PER_SEARCH = 8;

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

export const MIN_REGISTERED_TOOLS = 150;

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
    ["can", "workspace", "admin"],
    ["apply_plan", "workspace", "admin"],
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
    if (raw.length > MAX_CATEGORY_INPUT_CHARS) return undefined;
    const trimmed = raw.trim().toLowerCase();
    if (trimmed.length === 0) return undefined;
    const parts = trimmed.split(",");
    if (parts.length > MAX_CATEGORY_PARTS) return undefined;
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
        if (token === "group:api") {
            selected.add("api");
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
    return mergeToolSelections(selectAll ? "all" : new Set(), selected);
}

export function mergeToolSelections(left: ToolCategorySelection, right: ToolCategorySelection): ToolCategorySelection {
    if (left === "all" || right === "all") {
        const groups = left === "all" ? right : left;
        return groups !== "all" && groups.has("api") ? new Set(["all", "api"]) : "all";
    }
    return new Set([...left, ...right]);
}

export function selectToolSurface(env: NodeJS.ProcessEnv): ToolCategorySelection {
    const selector = (env.CLOCKIFY_MCP_TOOLS ?? "lean").trim().toLowerCase();
    const [base, ...groups] = (selector === "group:api" ? "lean," + selector : selector).split(",");
    const selected = groups.length === 0 ? new Set<string>() : parseToolCategories(groups.join(","));
    if (selected === undefined || (base !== "lean" && !(base === "full" && (groups.length === 0 || groups.join(",") === "group:api")))) {
        throw new OperatorError("Invalid CLOCKIFY_MCP_TOOLS. Expected lean, full, lean,<group-or-category>, or full,group:api.");
    }
    return mergeToolSelections(base === "full" ? "all" : new Set(), selected);
}

function selectSwitch(env: NodeJS.ProcessEnv, name: string): boolean {
    const value = env[name]?.trim().toLowerCase() ?? "false";
    if (["0", "false", "no", "off"].includes(value)) return false;
    if (["1", "true", "yes", "on"].includes(value)) return true;
    throw new OperatorError(`Invalid ${name}. Use true or false.`);
}

export function selectReadOnly(env: NodeJS.ProcessEnv): boolean {
    return selectSwitch(env, "CLOCKIFY_MCP_READ_ONLY");
}

/** Nobody is there to answer a question: a delete or a privileged write needs only its `confirm_token`. */
export function selectUnattended(env: NodeJS.ProcessEnv): boolean {
    return selectSwitch(env, "CLOCKIFY_MCP_UNATTENDED");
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

/** The words that people use for what a tool does, where its name and its description have others. */
const VOCABULARY: Readonly<Record<string, string>> = {
    clockify_status: "connected identity signed in current workspace running timer",
    clockify_doctor: "diagnostic configuration health check troubleshooting credentials clock skew",
    clockify_tools_guide: "which workflows available capabilities tools inventory overview",
    clockify_plan_change: "plan proposed changes steps explain before modifying",
    clockify_can: "can I permission capability evidence access",
    clockify_apply_plan: "apply reviewed SDK plan mutation budget",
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
    clockify_invoice_client_work: "bill client tracked time",
    clockify_projects_list: "find project by part of name",
    clockify_projects_update: "metadata name client visibility color archive state",
    clockify_projects_memberships_update: "add user to project give access member",
    clockify_users_list: "find user people person colleague by name email",
    clockify_users_grant_role: "make manager admin",
};
const entityTerms = [...new Set(TOOL_TAXONOMY.map(([, group]) => group))]
    .map((group) => group.replaceAll("_", " ").replace(/ies$/, "y").replace(/s$/, ""));

const ACTIONS: ReadonlyArray<[RegExp, string]> = [
    [/\b(delete|remove|purge|erase)\b/, "delete"],
    [/\bcopy\b/, "copy"],
    [/\b(retrieve|fetch|look up|lookup)\b/, "get"],
    [/\b(list|show all|which .+ (exist|belong))\b/, "list"],
    [/\b(add|create)\b/, "create"],
    [/\b(archive|unarchive|restore)\b/, "archive"],
    [/\b(update|rename|edit|modify|change)\b/, "update"],
];

/** Requests whose single words lead elsewhere: "log" in "how many hours did she log" is no write, "I" and "am" are no words to search for. */
const PHRASES: ReadonlyArray<[RegExp, string]> = [
    [/\bwho ?am ?i\b|^(?!.*\b(update|change|edit|set|rename|delete)\b).*\bmy (own )?(user|account|user id|profile)$/, "clockify_status"],
    [/\b(update|change|edit|set)\b.* my (own )?(user|account|profile)$/, "clockify_member_profile_update"],
    [/\bhow (much|many)\b.*\b(time off|vacation|leave|pto)\b.*\b(have|got|left|remain(ing)?)\b/, "clockify_time_off_balance_for_user"],
    [/\b(move|split|reassign)\b.* (entry|entries)\b/, "clockify_entries_update"],
    [/^(?!.*\bbalance\b).*\b(move|shift|reschedule|postpone)\b.* assignments?\b/, "clockify_scheduling_assignments_update"],
    [/^(who|what|which|is|are)\b.*\bplanned (for|on)\b/, "clockify_scheduling_assignments_list"],
    [/^(who|is|are)\b.*\b(away|(?<!time )off|on (holiday|vacation|leave|pto))\b/, "clockify_time_off_requests_list"],
    [/^(?!.*\bshared\b).*\bshare\b.* reports?\b/, "clockify_shared_reports_create"],
    [/^(?!.*\b(hours|(?<!\b(this|last|part|full)[ -])time)\b).*(\bhow much\b.*\b(spend|spent)\b|\bspending\b)/, "clockify_reports_expense"],
    [/\b(over ?booked|overloaded|over capacity|double booked)\b/, "clockify_scheduling_capacity"],
    [/^(?!.*\b(entry|entries)\b).*\b(mark|set)\b.* invoices?\b.* (as )?(un)?sent\b/, "clockify_invoices_update_status"],
    [/\b(add|create|new|want|need)\b.* field\b.* entr(y|ies)\b/, "clockify_custom_fields_create"],
    [/\b(approve|reject|decline|deny)\b.*\b(vacation|leave|time off|pto|day off|days off|absence|holiday)\b/, "clockify_time_off_requests_update_status"],
    [/^(?!.*\b(member|user|person|people|cost|task)\b).*\b(rate (of|for) (a|the|my|this) ([\w-]+ )*project|project'?s? (hourly |billable )?rate)\b/, "clockify_projects_update"],
    [/^(?!.*\b(approve|reject|send|submit|resubmit|withdraw)\b).*\bapproval requests?\b/, "clockify_approvals_list"],
    // Other people's entries: the review tools and clockify_entries_list read only the time of the key's owner.
    [/^(?!.*\b(how (many|much)|schedul\w*|assign\w*|approv\w*|submit\w*|reject|add|create|log (a|time)|delete|remove|update|edit|change|fix|mark|move)\b)(?=.*\b(team|everyone|everybody|all users|all members|colleagues?)\b).*\b(entry|entries|timesheets?|work(ed|ing)? on)\b/, "clockify_reports_detailed"],
    [/^(?!.*\b(left|remaining|balance|capacity|per day|daily|every day|scheduled|planned|invoice|detailed|time off|vacation|leave|pto|holidays?)\b).*\b(how many hours|how much time|hours (per|by|of))\b/, "clockify_reports_summary"],
];

/** Who tracks time now. No curated tool lists the running timers of other people, and `PHRASES` ranks only curated tools. */
const RUNNING_TIMERS = "clockify_api_time_entries_list_in_progress";
const ASKS_WHO_TRACKS = /^(?!.*\b(stop|start|end|switch|my (own )?(timer|entry|entries))\b)(?=.*\b(who|whose|anyone|anybody|everyone|everybody|all users|all members|team|colleagues?|people)\b).*((?<!time )\btracking\b|\bworking\b.*\bnow\b|\b(running|in progress)\b.*\b(timers?|entry|entries)\b|\b(timers?|entry|entries)\b.*\b(running|in progress)\b)/;
/** The running timers, in the plural: one person has only one. The curated tool of this operation, which lists the caller's entries, comes first. */
const LISTS_RUNNING = /^(?!.*\bmy\b).*\b(running|in[- ]progress) (time )?(timers|entries)\b/;

function singularWords(text: string): string {
    return " " + text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)
        .map((word) => word.length > 2 ? word.replace(/ies$/, "y").replace(/s$/, "") : word).join(" ") + " ";
}

function updateCapabilities(name: string, handle: RegisteredTool): string {
    if (!name.endsWith("_update") || !handle.inputSchema) return "";
    const schema = handle.inputSchema["~standard"].jsonSchema.input({ target: "draft-2020-12" });
    const fields = Object.keys(schema.properties ?? {});
    const words = fields.filter((field) => !/Ids?$/.test(field))
        .map((field) => field.replace(/([a-z])([A-Z])/g, "$1 $2"));
    if (fields.includes("archived")) words.push("archive unarchive restore");
    return words.join(" ");
}

const DEFAULT_SEARCH_LIMIT = 3;
const MORE_NAMES = 5;
/** Room for the largest report schema that has a curated tool, and not for the schemas of two report tools. */
const MAX_SEARCH_RESULT_BYTES = 9_500;
const MAX_CATEGORY_INPUT_CHARS = 256;
const MAX_CATEGORY_PARTS = 24;

const MUTATION_VERBS = "add|approve|archive|assign|change|correct|create|deactivate|delete|edit|erase|grant|invite|copy|draft|import|mark|modify|move|split|reassign|pay|publish|purge|record|reject|remove|rename|restore|resubmit|revoke|rotate|set|start|stop|submit|switch|unarchive|update";
const MUTATION_VERB = new RegExp(String.raw`\b(?:${MUTATION_VERBS})\b|(?<!audit )\blog\b`);
const NAMES_A_WRITE = new RegExp(String.raw`\b(?:${MUTATION_VERBS})s?\b`, "i");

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
            if (field === "sortColumn") terms.set("sort by " + term, true);
            else if (field === "group" || field === "groups") terms.set("by " + term, true);
            else if (!terms.has(term)) terms.set(term, false);
        }
        for (const child of [node.items ?? [], node.anyOf ?? []].flat()) {
            visit(child, field);
        }
    }
    visit(schema, "");
    readFilterIndex.set(schema, terms);
    return terms;
}

function filterQuery(query: string): string {
    const comparison = /\b(shorter than|longer than|at least|under|over|less than|more than)\s+[\w.]+\s+(hours?|minutes?|seconds?)\b/gi;
    const text = query.replace(/\b(a|an|the)\s+/gi, "").replace(/\bper\b/gi, "by")
        .replace(comparison, "durationShorter");
    return " " + filterPhrase(text) + " ";
}

function filterScore(terms: FilterTerms, query: string, namedEntities: string[]): number {
    const hits = [...terms.keys()].filter((term) => query.includes(" " + term + " "));
    if (!hits.length) return 0;
    const distinct = hits.filter((term) => !hits.some((other) =>
        term !== other && (" " + other + " ").includes(" " + term + " ")));
    const explicit = distinct.some((term) => query.trim() === term || terms.get(term));
    if (!explicit && distinct.length < 2 && !namedEntities.some((entity) => !hits.includes(entity))) return 0;
    return distinct.join(" ").split(" ").length * 32 + namedEntities.length * 16;
}

function rankCurated(targets: ReadonlyMap<string, RegisteredTool>, query: string, mutation: boolean): string[] {
    if (targets.has(query)) return [query];
    const normalized = query.trim().toLowerCase();
    const words = (text: string) => singularWords(text).trim().split(" ").sort().join(" ");
    const queryWords = words(normalized.replace(/^remove\b/, "delete").replace(/^add\b/, "create"));
    const phrase = singularWords(query);
    const entities = entityTerms.filter((term) => phrase.includes(" " + term + " "));
    const action = ACTIONS.find(([pattern]) => pattern.test(phrase))?.[1];
    const filters = filterQuery(query);
    const scores = new Map<string, number>();
    const boosts = new Map<string, number>();
    const documents: RankableDocument[] = [];
    const exact: string[] = [];
    for (const [name, handle] of targets) {
        const title = (handle.title ?? "").toLowerCase();
        if (PHRASES.some(([pattern, tool]) => tool === name && pattern.test(normalized))) scores.set(name, 200);
        if (normalized === title || words(name.slice("clockify_".length)) === queryWords) exact.push(name);
        const entityName = singularWords(name.slice("clockify_".length));
        const namedEntities = entities.filter((term) => entityName.includes(" " + term + " "));
        const entityHits = namedEntities.length;
        const actionHit = action && (name.endsWith("_" + action) ||
            (action === "create" && name.endsWith("_add")));
        boosts.set(name, action ? entityHits * 16 + (entityHits && actionHit ? (action === "copy" ? 128 : 24) : 0) : 0);
        const collection = /_list(?:_|$)|_search$|^clockify_reports_/.test(name);
        if (!mutation && collection && handle.inputSchema && riskForTool(name) === "read") {
            const schema = handle.inputSchema["~standard"].jsonSchema.input({ target: "draft-2020-12" });
            const score = filterScore(readFilterTerms(schema), filters, action === "get" ? [] : namedEntities);
            if (score > 0) scores.set(name, (scores.get(name) ?? 0) + score);
        }
        documents.push({
            key: name,
            name,
            text: `${name} ${title} ${handle.description ?? ""} ${VOCABULARY[name] ?? ""} ${updateCapabilities(name, handle)}`.toLowerCase(),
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

const entityIndex = new WeakMap<ReadonlyMap<string, RegisteredTool>, ReadonlyMap<string, string>>();

function entitiesFor(targets: ReadonlyMap<string, RegisteredTool>): ReadonlyMap<string, string> {
    const cached = entityIndex.get(targets);
    if (cached) return cached;
    const entities = new Map<string, string>();
    for (const name of targets.keys()) {
        const parts = name.slice("clockify_".length).split("_");
        for (let length = parts.length - 1; length > 0; length -= 1) {
            const entity = parts.slice(0, length).join("_");
            if (targets.has(`clockify_${entity}_list`)) {
                entities.set(name, entity);
                break;
            }
        }
    }
    entityIndex.set(targets, entities);
    return entities;
}

const singular = (word: string) => singularWords(word).trim();

function entityMatch(words: readonly string[], start: number, entity: string, plural: boolean): number {
    const parts = entity.split("_");
    if (start + parts.length > words.length) return 0;
    for (const [offset, part] of parts.entries()) {
        const word = words[start + offset]!;
        const last = offset === parts.length - 1;
        const same = singular(word) === singular(part) ||
            (last && singular(word).length >= 4 && singular(part).startsWith(singular(word)));
        if (!same || (last && plural && singular(word) === word)) return 0;
    }
    return parts.length;
}

const BARE_PHRASE_EXEMPTIONS: ReadonlySet<string> = new Set(["invoice payment"]);

const queryWords = (query: string) => query.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

function bareEntity(targets: ReadonlyMap<string, RegisteredTool>, query: string): { bare?: string; exempt?: string } {
    const words = queryWords(query);
    for (const entity of new Set(entitiesFor(targets).values())) {
        if (entityMatch(words, 0, entity, false) !== words.length) continue;
        return BARE_PHRASE_EXEMPTIONS.has(words.join(" ")) ? { exempt: entity } : { bare: entity };
    }
    return {};
}

function orderByIntent(targets: ReadonlyMap<string, RegisteredTool>, query: string, ranked: string[]): string[] {
    const entities = entitiesFor(targets);
    const words = queryWords(query);
    const spans: Array<{ entity: string; start: number; end: number }> = [];
    const { bare, exempt } = bareEntity(targets, query);
    for (const entity of new Set(entities.values())) {
        for (let start = 0; start < words.length; start += 1) {
            const length = entityMatch(words, start, entity, true);
            if (length) spans.push({ entity, start, end: start + length });
        }
    }
    const named = new Set(spans.filter((span) => !spans.some((other) => other !== span &&
        other.start <= span.start && other.end >= span.end && other.end - other.start > span.end - span.start))
        .map((span) => span.entity));
    const lookup = /\b(get|retrieve|fetch|look up|lookup)\b/.test(query.toLowerCase());
    const title = query.trim().toLowerCase();
    const order = (name: string): number => {
        if (targets.get(name)?.title?.toLowerCase() === title) return -1;
        const risk = riskForTool(name);
        if (risk !== "read") return risk === "destructive" ? 5 : 4;
        if (lookup) return 0;
        const action = name.slice(`clockify_${entities.get(name)!}_`.length);
        return action === "list" ? 0 : action.startsWith("list") ? 1 : action === "get" ? 2 : 3;
    };
    const result = [...ranked];
    const groups = new Map<string, number[]>();
    result.forEach((name, index) => {
        const entity = entities.get(name);
        if (entity) groups.set(entity, [...(groups.get(entity) ?? []), index]);
    });
    const destructiveLast = (name: string) => Number(riskForTool(name) === "destructive");
    for (const [entity, slots] of groups) {
        const rank = entity === exempt ? destructiveLast : named.has(entity) || entity === bare ? order : undefined;
        if (!rank) continue;
        const members = slots.map((slot) => result[slot]!);
        const sorted = members.map((name, index) => ({ name, index }))
            .sort((a, b) => rank(a.name) - rank(b.name) || a.index - b.index);
        slots.forEach((slot, index) => { result[slot] = sorted[index]!.name; });
    }
    return result;
}

export function rankTools(targets: ReadonlyMap<string, RegisteredTool>, query: string): string[] {
    if (targets.has(query)) return [query];
    const natural = query.replace(/\b(raw api|exact api|exact operation)\b/gi, "").trim();
    const bare = natural === query.trim() ? bareEntity(targets, natural).bare : undefined;
    const lookup = /^(?:please\s+)?(?:list|show|find|view|read|get|retrieve|fetch|look up|lookup|who|which)\b/i.test(query.trim());
    const intent: SearchIntent = lookup ? "lookup" : !bare && MUTATION_VERB.test(query.toLowerCase()) ? "mutation" : "neutral";
    const mutation = intent === "mutation";
    const curated = rankCurated(targets, natural, mutation);
    if (lookup && curated[0]) {
        const subject = natural.match(/^(?:please\s+)?(?:show|get|view|read)\s+.+?\s+of\s+(?:(?:a|an|the)\s+)?([\w ]+)$/i)?.[1];
        if (subject) {
            const entity = bareEntity(targets, subject).bare;
            const get = `clockify_${entity}_get`;
            if (entity && targets.has(get) &&
                (riskForTool(curated[0]) !== "read" || entitiesFor(targets).get(curated[0]) !== entity)) {
                curated.unshift(get);
            }
        }
    }
    const ranked = includeExactMatches(query, mutation ? curated : orderByIntent(targets, natural, curated), intent);
    const running = ASKS_WHO_TRACKS.test(natural.toLowerCase()) ? [RUNNING_TIMERS]
        : lookup && !NAMES_A_WRITE.test(natural) && LISTS_RUNNING.test(natural.toLowerCase()) ? ["clockify_entries_list", RUNNING_TIMERS] : [];
    if (running.length) return [...running, ...ranked.filter((name) => !running.includes(name))];
    if (lookup && !bare && NAMES_A_WRITE.test(natural)) {
        const writer = includeExactMatches(query, rankCurated(targets, natural, true), "mutation")
            .find((name) => riskForTool(name) !== "read");
        if (writer && !ranked.slice(0, DEFAULT_SEARCH_LIMIT).includes(writer)) {
            const rest = ranked.filter((name) => name !== writer);
            return [...rest.slice(0, DEFAULT_SEARCH_LIMIT - 1), writer, ...rest.slice(DEFAULT_SEARCH_LIMIT - 1)];
        }
    }
    if (!bare) return ranked;
    const collection = `clockify_${bare}_list`;
    const rest = ranked.filter((name) => name !== collection);
    return [collection, ...rest.filter((name) => riskForTool(name) === "read"),
        ...rest.filter((name) => riskForTool(name) !== "read")];
}

export function registerDiscoveryTools(server: McpServer, selection: ToolCategorySelection,
    resolveExact: (name: string) => RegisteredTool | undefined, readOnly = false): void {
    const offered = (name: string) => !readOnly || riskForTool(name) === "read";
    const curated = [...readRegistry(server)].filter(([name]) => !name.startsWith("clockify_api_"));
    const targets = new Map(curated.filter(([name]) => offered(name)));
    const advertised = new Set(ALWAYS_ADVERTISED_TOOLS.filter(offered));
    for (const name of targets.keys()) {
        if (advertised.has(name)) continue;
        const taxonomy = toolTaxonomyFor(name);
        if (!taxonomy) throw new Error(`Unclassified domain tool: ${name}`);
        if (selection === "all" || selection.has("all") || selection.has(taxonomy.group)) advertised.add(name);
    }

    if (selection !== "all" && selection.has("api")) {
        for (const { name } of exactOperations().values()) {
            if (resolveExact(name)) advertised.add(name);
        }
    }
    defineDelegatingTool(server, "clockify_tools_read", targets, resolveExact);
    if (!readOnly) defineDelegatingTool(server, "clockify_tools_write", targets, resolveExact);
    defineTool(
        server,
        SEARCH_TOOL_NAME,
        {
            title: "Find Clockify tools",
            description:
                "Search by task, or describe one exact tool name. Call the returned entryPoint with its input schema.",
            inputSchema: {
                query: z.string().min(MIN_SEARCH_QUERY_LENGTH).max(MAX_SEARCH_QUERY_LENGTH),
                limit: z.number().int().min(1).max(MAX_TOOLS_PER_SEARCH).optional(),
            },
        },
        ({ query, limit }) => {
            const ranked = rankTools(targets, query).filter(offered);
            const names = ranked.slice(0, limit ?? DEFAULT_SEARCH_LIMIT);
            // Only names: a model that sees three wrong tools finds the right one here, and asks for it by name.
            const more = limit === undefined && names[0] !== query
                ? ranked.slice(DEFAULT_SEARCH_LIMIT, DEFAULT_SEARCH_LIMIT + MORE_NAMES) : [];
            let remainingBytes = MAX_SEARCH_RESULT_BYTES;
            // After the first schema that does not fit, a later match is described on request too: it is less likely the tool.
            const matches = names.map((tool) => {
                const operation = tool.startsWith("clockify_api_") ? exactOperations().get(tool) : undefined;
                const handle = targets.get(tool);
                const risk = riskForTool(tool);
                const inputSchema = operation?.listed ?? handle!.inputSchema!["~standard"].jsonSchema.input({
                    target: "draft-2020-12",
                });
                const size = Buffer.byteLength(JSON.stringify(inputSchema));
                const includeSchema = names.length === 1 || remainingBytes >= size;
                remainingBytes = includeSchema ? remainingBytes - size : 0;
                return {
                    tool,
                    description: operation?.summary ?? handle?.description,
                    ...(operation ? {
                        operationId: operation.operationId,
                        method: operation.method,
                        path: operation.path,
                        ...(operation.curatedTool ? { curatedTool: operation.curatedTool } : {}),
                    } : exactLinks(tool, names)),
                    risk,
                    confirmation: operation ? (risk === "read" ? "none" : "preview_token") : handle?._meta?.[CONFIRMATION_META_KEY],
                    entryPoint: advertised.has(tool)
                        ? tool
                        : risk === "read"
                          ? "clockify_tools_read"
                          : "clockify_tools_write",
                    ...(includeSchema ? { inputSchema } : { describe: tool }),
                };
            });
            const omitted = matches.find((match) => "describe" in match);
            return successResult(
                SEARCH_TOOL_NAME,
                { matches, ...(more.length ? { more } : {}) },
                undefined,
                matches.length
                    ? omitted ? { next: [{ tool: SEARCH_TOOL_NAME, args: { query: omitted.tool } }] } : {}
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

    for (const [name, handle] of curated) {
        if (!targets.has(name)) handle.remove();
        else if (!advertised.has(name)) handle.disable();
    }
}
