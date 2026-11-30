import { AGENT_DOC_CHUNKS, type AgentDocChunk } from "./catalog.js";

export interface RankableDocument {
    readonly key: string;
    readonly name: string;
    readonly text: string;
}

interface AgentDocSearchResult {
    chunk: AgentDocChunk;
    score: number;
    excerpt: string;
}

/** Longest accepted search query. Ranking cost grows with the number of
 *  distinct query terms, so an unbounded query lets one call hold the event
 *  loop (a 1 MiB query took ~0.6s). Real task descriptions are far shorter. */
export const MAX_SEARCH_QUERY_LENGTH = 500;

const DIRECT_WEIGHT = 2;
const SYNONYM_WEIGHT = 1;
const NAME_WEIGHT = 3;

const STOPWORDS: ReadonlySet<string> = new Set(
    (
        "a an and any are as at be by can do does for from get give have how i in is it its me my " +
        "need new next of on or our out please show some someone tell that the their them this to " +
        "want what which who whose with would you your"
    ).split(" "),
);

/** [triggers separated by "|", expansions separated by " "]. A trigger with a
 *  space is matched as a phrase; others are matched by stem. Expansions are
 *  canonical Clockify tool terms and tool-name fragments. */
const SYNONYMS: ReadonlyArray<readonly [string, string]> = [
    ["unpaid|unbilled|uninvoiced|owed|outstanding|overdue", "invoices_list reports_detailed reports_summary billable unsent overdue"],
    ["customer", "client"],
    ["pto|vacation|sick|leave|absence|absent|out of office|day off|days off", "time_off_requests_list time_off holidays_list"],
    ["stopwatch|clock in|clock out|punch|pause", "timer"],
    ["teammate|member|employee|coworker|colleague|staff|person|people", "users_ member"],
    ["salary|wage|pay rate|hourly", "set_member_rate set_rate"],
    ["workload|allocation|capacity|resourcing|staffing|roster", "scheduling_capacity scheduling_assignments_list scheduling"],
    ["callback|listen|hook|notify|notification", "webhooks_create webhooks_events webhook"],
    ["export|breakdown|analytics", "reports_detailed reports_summary reports_expense report"],
    ["timesheet", "reports_detailed reports_weekly approval"],
    ["lock|approve|sign off|signoff|reject", "approvals_update_state approvals_list"],
    ["deactivate|disable|offboard|suspend", "users_set_status"],
    ["timeentry|time entry|timelog", "entries"],
    ["bill|billing|charge", "invoice billable"],
    ["receipt|reimbursement|spend", "expense"],
    ["label", "tag"],
    ["history|audit", "audit_log entity_changes"],
    ["yesterday|today|minute|log hours|log time|work on", "entries_log entries"],
    ["remaining|left|accrued|allowance", "balance"],
    ["archive|unarchive|restore", "update archive"],
];

const TOOL_SYNONYMS: typeof SYNONYMS = [
    ...SYNONYMS,
    ["clock in|punch in", "timer_start"],
    ["clock out|punch out", "timer_stop"],
    ["rename|amend|modify|edit", "update"],
    ["erase|purge|permanently delete", "delete"],
    ["lookup|look up|fetch|details", "get"],
    ["browse|enumerate|available", "list"],
    ["who belongs|belongs to|group members", "groups_list_members"],
    ["project access|project member|has access|on the project", "projects_memberships_list"],
    ["purchase order|metadata field", "custom_fields"],
    ["template", "projects_templates_list"],
    ["time off requests|pending leave", "time_off_requests_list"],
    ["policy|policies", "time_off_policies"],
    ["sharing link|public link", "shared_reports"],
    ["line item", "invoices_items"],
    ["record payment", "invoices_payments_create"],
    ["workspace settings|settings of", "workspace_settings"],
    ["connected|connection status", "clockify_status"],
    ["set up|bundle", "create_work_package"],
    ["vacation balance|vacation days|have left", "time_off_balance_for_user"],
    ["request a day|request leave", "request_time_off"],
];

function stemTerm(term: string): string {
    let word = term;
    if (word.length > 4 && word.endsWith("ies")) word = word.slice(0, -3);
    else if (word.length > 3 && word.endsWith("s") && !word.endsWith("ss") && !word.endsWith("us")) {
        word = word.slice(0, -1);
    }
    const cut = word.length > 5 && word.endsWith("ing") ? 3 : word.length > 4 && word.endsWith("ed") ? 2 : 0;
    if (cut > 0) {
        word = word.slice(0, -cut);
        if (word.length > 2 && word.at(-1) === word.at(-2)) word = word.slice(0, -1);
    } else if (word.length > 4 && (word.endsWith("e") || word.endsWith("y"))) {
        word = word.slice(0, -1);
    }
    return word.length >= 3 ? word : term;
}

function expandQuery(query: string, toolSearch: boolean): Map<string, number> {
    const raw: string[] = [];
    const kept: string[] = [];
    const stems = new Set<string>();
    for (const part of query.toLowerCase().split(/[^a-z0-9_]+/)) {
        if (part.length > 1) {
            raw.push(part);
            stems.add(stemTerm(part));
            if (!STOPWORDS.has(part)) {
                kept.push(part);
            }
        }
    }
    const weights = new Map<string, number>();
    if (raw.length === 0) {
        return weights;
    }
    const words = toolSearch || kept.length ? kept : raw;
    for (const word of words) {
        weights.set(stemTerm(word), DIRECT_WEIGHT);
    }
    const phrase = ` ${raw.join(" ")} `;
    for (const [triggers, expansions] of toolSearch ? TOOL_SYNONYMS : SYNONYMS) {
        let hit = false;
        for (const trigger of triggers.split("|")) {
            if (trigger.includes(" ") ? phrase.includes(` ${trigger} `) : stems.has(stemTerm(trigger))) {
                hit = true;
                break;
            }
        }
        if (hit) {
            for (const expansion of expansions.split(" ")) {
                if (!weights.has(expansion)) {
                    weights.set(expansion, toolSearch && expansion.includes("_") ? DIRECT_WEIGHT : SYNONYM_WEIGHT);
                }
            }
        }
    }
    return weights;
}

export function rankDocuments(
    documents: readonly RankableDocument[],
    query: string,
    toolSearch = false,
): Array<{ key: string; score: number }> {
    const weights = expandQuery(query, toolSearch);
    if (documents.length === 0 || weights.size === 0) {
        return [];
    }
    const scores = new Float64Array(documents.length);
    for (const [term, weight] of weights) {
        const matchedIndices: number[] = [];
        const rawScores: number[] = [];
        for (let i = 0; i < documents.length; i += 1) {
            const doc = documents[i]!;
            const textCount = occurrences(doc.text, term);
            if (textCount > 0) {
                matchedIndices.push(i);
                rawScores.push(occurrences(doc.name, term) * NAME_WEIGHT + textCount);
            }
        }
        if (matchedIndices.length === 0) {
            continue;
        }
        const idf = 1 + Math.log(documents.length / matchedIndices.length);
        for (let j = 0; j < matchedIndices.length; j += 1) {
            const idx = matchedIndices[j]!;
            scores[idx] = scores[idx]! + rawScores[j]! * weight * idf;
        }
    }
    const ranked: Array<{ key: string; score: number }> = [];
    for (let i = 0; i < documents.length; i += 1) {
        const score = scores[i]!;
        if (score > 0) {
            ranked.push({ key: documents[i]!.key, score });
        }
    }
    ranked.sort((left, right) => right.score - left.score || left.key.localeCompare(right.key));
    return ranked;
}

/** Rank catalog chunks by normalized term, synonym, and rarity score against a query. */
export function searchAgentDocs(query: string, maxResults = 5): AgentDocSearchResult[] {
    const chunksById = new Map<string, AgentDocChunk>();
    const documents: RankableDocument[] = [];
    for (const chunk of AGENT_DOC_CHUNKS) {
        chunksById.set(chunk.id, chunk);
        const text = [
            chunk.id,
            chunk.title,
            chunk.surface,
            chunk.text,
            chunk.tools.join(" "),
            chunk.sdkImports.join(" "),
            chunk.cliExamples.join(" "),
            chunk.next.join(" "),
        ]
            .join(" ")
            .toLowerCase();
        documents.push({ key: chunk.id, name: "", text });
    }
    const ranked = rankDocuments(documents, query).slice(0, maxResults);
    const results: AgentDocSearchResult[] = [];
    for (const item of ranked) {
        const chunk = chunksById.get(item.key);
        if (chunk !== undefined) {
            results.push({ chunk, score: item.score, excerpt: chunk.text });
        }
    }
    return results;
}

export function occurrences(haystack: string, needle: string): number {
    let count = 0;
    let index = haystack.indexOf(needle);
    while (index >= 0) {
        count += 1;
        index = haystack.indexOf(needle, index + needle.length);
    }
    return count;
}
