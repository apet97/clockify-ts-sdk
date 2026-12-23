import { rankDocuments, type RankableDocument } from "../agent-docs/search.js";
import { riskForTool } from "../tool-risk.js";

import { exactOperations, type ExactOperation } from "./catalog.js";

function words(value: string) {
    return value
        .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
        .replace(/[^a-z0-9]+/gi, " ")
        .trim()
        .toLowerCase();
}
function entityIntent(value: string) {
    return words(value)
        .replace(/\brotate\b/g, "update")
        .split(" ")
        .map((word) => word.replace(/ies$/, "y").replace(/s$/, ""))
        .sort()
        .join(" ");
}
const MAX_FIELD_TERM_MATCHES = 3;
const SHOWN_CURATED_TOOLS = 8;
const indexed: RankableDocument[] = [];
const fields = new Map<string, Set<string>>();
const twins = new Map<string, ExactOperation[]>();
function index() {
    if (indexed.length) return;
    for (const op of exactOperations().values()) {
        const vocabulary = new Set<string>();
        function visit(value: unknown) {
            if (!value || typeof value !== "object") return;
            if ("properties" in value && value.properties && typeof value.properties === "object") {
                for (const key of Object.keys(value.properties)) vocabulary.add(key);
            }
            if ("enum" in value && Array.isArray(value.enum))
                for (const item of value.enum) vocabulary.add(String(item));
            for (const child of Object.values(value)) visit(child);
        }
        visit(op.schema);
        for (const term of vocabulary) {
            const key = term.toLowerCase();
            if (!fields.has(key)) fields.set(key, new Set());
            fields.get(key)!.add(op.name);
        }
        const title = [op.operationId, op.summary, ...op.tags, op.name].join(" ");
        indexed.push({
            key: op.name,
            name: words(title),
            text: words([title, op.method, op.path, op.description, ...vocabulary].join(" ")),
        });
        if (op.curatedTool) {
            if (!twins.has(op.curatedTool)) twins.set(op.curatedTool, []);
            twins.get(op.curatedTool)!.push(op);
        }
    }
}
export function exactLinks(name: string, matches: readonly string[]) {
    index();
    const operations = twins.get(name);
    if (!operations?.length) return {};
    const names: string[] = operations.map((operation) => operation.name);
    const selected = matches.find((match) => names.includes(match));
    return { exactOperation: selected ?? names[0], ...(names.length > 1 ? { exactOperations: names } : {}) };
}

/**
 * The operations on a route that the query names, also as a whole URL, with the /v1 of Clockify's own documentation, with other
 * parameter names or with IDs in their place. A path without parameters goes before one that has a parameter there.
 */
function operationsOnRoute(query: string, ops: Iterable<ExactOperation>): ExactOperation[] {
    const [, method, path] = /(?:(get|post|put|patch|delete)\s+)?(?:https?:\/\/[^\s/]+)?(\/[a-z0-9_{}\/-]+)/.exec(query) ?? [];
    if (path === undefined) return [];
    const asked = path.replace(/^(?:\/api)?\/v1(?=\/)/, "").replace(/\/$/, "").split("/");
    const parameters = (op: ExactOperation) => op.path.split("{").length;
    const found = [...ops].filter((op) => {
        const parts = op.path.toLowerCase().split("/");
        return (method === undefined || method === op.method.toLowerCase()) && parts.length === asked.length &&
            parts.every((part, index) => part === asked[index] || (part.startsWith("{") && asked[index] !== ""));
    });
    const fewest = Math.min(...found.map(parameters));
    return found.filter((op) => parameters(op) === fewest);
}

export type SearchIntent = "lookup" | "mutation" | "neutral";
export function includeExactMatches(query: string, curated: string[], searchIntent: SearchIntent): string[] {
    const mutation = searchIntent === "mutation";
    index();
    const ops = exactOperations();
    const literal = query.trim().toLowerCase();
    if (ops.has(literal)) return [literal];
    const raw = /\braw api\b|\bexact (?:api|operation)\b/i.test(query);
    const identifiers = new Set(literal.match(/[a-z0-9_]+/g));
    const onRoute = new Set(operationsOnRoute(literal, ops.values()));
    const direct = [...ops.values()].filter((op) => {
        const id = op.operationId.toLowerCase();
        return (
            literal === id ||
            (/[A-Z_]/.test(op.operationId) && identifiers.has(id)) ||
            onRoute.has(op)
        );
    });
    const terms = query.replace(/\b(raw api|exact api|exact operation)\b/gi, "").trim();
    const intent = entityIntent(terms);
    const ranked = [
        ...new Set([
            ...(fields.get(literal) ?? []),
            ...rankDocuments(indexed, direct[0]?.summary || words(terms), true).map((doc) => doc.key),
        ]),
    ];
    const picks = new Set<string>();
    for (const op of direct) picks.add(op.name);
    if (direct.length) for (const op of direct) if (op.curatedTool) picks.add(op.curatedTool);
    const fieldMatches = new Set<string>();
    const tokens = query.match(/[A-Za-z0-9_-]+/g) ?? [];
    for (const term of tokens.filter((token) => /[a-z][A-Z]|[-_]|^[A-Z]{2,}$/.test(token))) {
        const matches = fields.get(term.toLowerCase());
        if (matches && matches.size <= MAX_FIELD_TERM_MATCHES) for (const name of matches) fieldMatches.add(name);
    }
    const preferred = curated[0];
    if (!raw && preferred && twins.get(preferred)?.some((op) => fieldMatches.has(op.name))) {
        picks.add(preferred);
    }
    for (const name of ranked) {
        const op = ops.get(name)!;
        const spoken = words(op.operationId);
        const sdkWords = words(name.slice("clockify_api_".length));
        const entityMatch =
            entityIntent(sdkWords) === intent ||
            (op.risk === "read" && entityIntent(sdkWords.replace(/\b(get|list|search)\b/g, "")) === intent);
        const twinShown = Boolean(op.curatedTool && curated.slice(0, SHOWN_CURATED_TOOLS).includes(op.curatedTool));
        if (
            fieldMatches.has(name) ||
            ((raw || !twinShown) &&
                (entityMatch || spoken === words(terms) || words(op.summary ?? "") === words(terms)))
        ) {
            if (op.curatedTool && !raw) picks.add(op.curatedTool);
            picks.add(name);
        }
    }
    if (raw && !direct.length) {
        const bestTwin = curated[0] && twins.get(curated[0])?.[0]?.name;
        if (bestTwin) picks.add(bestTwin);
        for (const name of ranked) picks.add(name);
    }
    for (const name of curated) picks.add(name);
    for (const name of ranked) {
        const op = ops.get(name)!;
        if (op.curatedTool && !raw && (mutation || op.risk === "read")) picks.add(op.curatedTool);
        if (mutation || op.risk === "read" || !curated.length || raw || direct.length) picks.add(name);
    }
    const matches = [...picks];
    if (searchIntent === "lookup" && !direct.length && !raw) {
        return [...matches.filter((name) => riskForTool(name) === "read"),
            ...matches.filter((name) => riskForTool(name) !== "read")];
    }
    return matches;
}
