import { readFileSync } from "node:fs";

import { afterAll, describe, expect, it } from "vitest";

import { loadContext } from "../src/client.js";
import { buildServer, registeredToolsFor } from "../src/server.js";
import { riskForTool } from "../src/tool-risk.js";
import { rankTools } from "../src/tools/discovery.js";

// Catalog-wide search intent: entity phrases are derived from the curated
// tool names, never listed by hand, so a new tool is covered automatically.
const server = buildServer(loadContext({}));
afterAll(() => server.close());
const catalog = new Map([...registeredToolsFor(server)].filter(([name]) =>
    !["clockify_tools_search", "clockify_tools_read", "clockify_tools_write"].includes(name)));
const names = [...catalog.keys()];
const isRead = (name: string) => riskForTool(name) === "read";
const singular = (word: string) => word.replace(/ies$/, "y").replace(/s$/, "");

/** Entity of a tool: the longest name prefix with a `clockify_<entity>_list`. */
function entityOf(name: string): string | undefined {
    const parts = name.slice("clockify_".length).split("_");
    for (let length = parts.length - 1; length > 0; length -= 1) {
        const entity = parts.slice(0, length).join("_");
        if (catalog.has(`clockify_${entity}_list`)) return entity;
    }
    return undefined;
}

/** Plural phrases as written in the name and as spoken, plus the singular. */
function phrases(entity: string) {
    const words = entity.split("_");
    const leading = words.slice(0, -1).map(singular);
    return {
        plural: [...new Set([words.join(" "), [...leading, words.at(-1)!].join(" ")])],
        singular: [...leading, singular(words.at(-1)!)].join(" "),
    };
}

const collections = names.filter((name) => /_list$/.test(name) && entityOf(name) === name.slice(9, -5));

/** Phrases whose established meaning is pinned by an older search contract. */
const EXEMPT_BARE_PHRASES: Readonly<Record<string, string>> = {
    // search-relevance "exact queries stay sharp" ranks recording a payment first.
    "invoice payment": "clockify_invoices_payments_create",
};

function readsAboveWritesInTopThree(ranked: readonly string[]): boolean {
    return ranked.slice(0, 3).every((name, index) => isRead(name) || !ranked.slice(index + 1).some(isRead));
}

function entityReadsAboveWrites(ranked: readonly string[], entity: string): boolean {
    const own = ranked.filter((name) => entityOf(name) === entity);
    const lastRead = own.map(isRead).lastIndexOf(true);
    return own.slice(0, lastRead).every(isRead);
}

describe("bare entity phrases select the collection read", () => {
    const cases = collections.flatMap((name) => {
        const { plural, singular: one } = phrases(name.slice(9, -5));
        return [...plural, one].map((query) => ({ name, query }));
    });

    it("derives a phrase for every curated collection", () => {
        expect(collections.length).toBeGreaterThan(20);
    });

    it.each(cases)("$query ranks $name first with reads above writes", ({ name, query }) => {
        const ranked = rankTools(catalog, query);
        const exempt = EXEMPT_BARE_PHRASES[query];
        if (exempt) {
            expect(ranked[0]).toBe(exempt);
            expect(entityReadsAboveWrites(ranked.filter((tool) => riskForTool(tool) !== "routine_write" &&
                tool !== exempt), name.slice(9, -5))).toBe(true);
            return;
        }
        expect(ranked[0]).toBe(name);
        expect(readsAboveWritesInTopThree(ranked)).toBe(true);
    });
});

describe("a plural entity inside a read request keeps the entity's reads first", () => {
    const carriers = ["{} next week", "{} for this workspace", "show {} from last month", "open {} for the client"];
    const cases = collections.flatMap((name) => {
        const entity = name.slice(9, -5);
        return phrases(entity).plural.flatMap((phrase) =>
            carriers.map((carrier) => ({ entity, name, query: carrier.replace("{}", phrase) })));
    });

    it.each(cases)("$query", ({ entity, name, query }) => {
        const ranked = rankTools(catalog, query);
        const own = ranked.filter((tool) => entityOf(tool) === entity);
        expect(own[0]).toBe(name);
        expect(entityReadsAboveWrites(ranked, entity)).toBe(true);
    });

    // Same check over the development tasks the selection benchmark scores.
    const mutationVerb = /\b(add|approve|archive|assign|change|correct|create|deactivate|delete|edit|erase|grant|invite|copy|draft|import|mark|modify|pay|publish|purge|record|reject|remove|rename|restore|resubmit|revoke|rotate|set|start|stop|submit|switch|unarchive|update)\b|(?<!audit )\blog\b/;
    const tasks = (JSON.parse(readFileSync(new URL("./fixtures/tool-selection-tasks.json", import.meta.url), "utf8")) as
        Array<{ task: string; split: string }>)
        .filter((row) => row.split === "development" && !mutationVerb.test(row.task.toLowerCase()));
    const entities = [...new Set(collections.map((name) => name.slice(9, -5)))];

    it("covers the development tasks without a mutation verb", () => {
        expect(tasks.length).toBeGreaterThan(40);
    });

    it.each(tasks)("$task", ({ task }) => {
        const text = " " + task.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).join(" ") + " ";
        const ranked = rankTools(catalog, task);
        for (const entity of entities) {
            if (phrases(entity).plural.some((phrase) => text.includes(` ${phrase} `))) {
                expect(entityReadsAboveWrites(ranked, entity), entity).toBe(true);
            }
        }
    });
});

describe("an explicit mutation verb selects the matching action", () => {
    const cases = names.flatMap((name) => {
        const match = /^clockify_(.+)_(create|update|delete)$/.exec(name);
        if (!match || entityOf(name) !== match[1]) return [];
        const { plural, singular: one } = phrases(match[1]!);
        const verbs = match[2] === "delete" ? ["delete", "remove"] : match[2] === "create" ? ["create", "add"] : ["update"];
        return verbs.flatMap((verb) => [...new Set([one, ...plural])].map((phrase) => ({ name, query: `${verb} ${phrase}` })));
    });

    it.each(cases)("$query selects $name", ({ name, query }) => {
        expect(rankTools(catalog, query)[0]).toBe(name);
    });

    it.each([
        ["copy scheduling assignments", "clockify_scheduling_copy"],
        ["copy last week's schedule", "clockify_scheduling_copy"],
        ["remove a tag", "clockify_tags_delete"],
    ])("%s selects %s", (query, name) => {
        expect(rankTools(catalog, query)[0]).toBe(name);
    });
});

describe("reviewed probes", () => {
    it.each([
        ["scheduling assignments", "clockify_scheduling_assignments_list"],
        ["project members", "clockify_projects_memberships_list"],
        ["who is on the project", "clockify_projects_memberships_list"],
        ["webhooks", "clockify_webhooks_list"],
        ["invoices", "clockify_invoices_list"],
        ["time off requests", "clockify_time_off_requests_list"],
        ["please show all invoices", "clockify_invoices_list"],
        ["scheduling assignments in this workspace", "clockify_scheduling_assignments_list"],
        ["show project members", "clockify_projects_memberships_list"],
    ])("%s ranks %s first and no destructive write above a read", (query, name) => {
        const ranked = rankTools(catalog, query);
        expect(ranked[0]).toBe(name);
        const firstDestructive = ranked.findIndex((tool) => riskForTool(tool) === "destructive");
        const sameEntityRead = ranked.findIndex((tool) => isRead(tool) &&
            entityOf(tool) === entityOf(ranked[firstDestructive] ?? ""));
        if (firstDestructive >= 0 && sameEntityRead >= 0) expect(sameEntityRead).toBeLessThan(firstDestructive);
    });
});
