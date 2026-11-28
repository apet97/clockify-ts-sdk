/**
 * Opt-in progressive tool disclosure and stateless remote category filtering.
 *
 * This server registers 163 tools. Every one of them costs context in the
 * client's tool list before the model does any work, and most sessions touch a
 * handful. Three surface modes share the same registered inventory:
 * - `full_surface` (default): all 162 user-facing tools enabled, search disabled.
 * - `progressive` (`CLOCKIFY_MCP_DISCOVERY` truthy on stdio): advertises the 22
 *   workflow and orientation tools plus `clockify_tools_search`, enabling domain
 *   tools in-session as searches match them.
 * - `stateless` (`statelessToolGroups` on remote HTTP): advertises the 22
 *   workflow tools, `clockify_tools_search` in read-only catalog mode, and only
 *   the selected domain resource groups, without mutating the tool list.
 *
 * Surface filtering is a context-window optimization, not an authorization
 * boundary; `authorizeTool`, OAuth scopes, and grant ceilings still govern
 * every call. Every tool stays *registered* in all three modes so the
 * write-safety, risk-metadata, and parity gates read one 163-tool inventory.
 */
import type { McpServer, RegisteredTool } from "@modelcontextprotocol/server";
import { z } from "zod";

import {
    MAX_SEARCH_QUERY_LENGTH,
    rankDocuments,
    type RankableDocument,
} from "../agent-docs/search.js";
import { defineTool, successResult } from "../result.js";
import { registeredToolsFor } from "../tool-registry.js";

/** Enables discovery mode when set to a truthy value. */
export const DISCOVERY_ENV_VAR = "CLOCKIFY_MCP_DISCOVERY";

/** HTTP header that selects a stateless domain-tool subset per request. */
export const TOOL_CATEGORY_HEADER = "x-clockify-tool-categories";

/** Deployment-default stateless domain-tool selection for remote HTTP. */
export const TOOL_CATEGORIES_ENV_VAR = "CLOCKIFY_MCP_TOOL_CATEGORIES";

export type ToolCategorySelection = "all" | ReadonlySet<string>;

/** The one tool discovery adds. Registered always, enabled only in discovery
 *  or stateless filtered mode, so every gate sees a single tool surface. */
export const SEARCH_TOOL_NAME = "clockify_tools_search";

/** Most domain tools one search may enable. A model that asks a broad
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
    SEARCH_TOOL_NAME,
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
        if (!/^[a-z_]{1,32}$/.test(token)) return undefined;
        if (token === "all") {
            selectAll = true;
            continue;
        }
        if (token === "workflow") continue;
        let matched = false;
        for (const [, group, category] of TOOL_TAXONOMY) {
            if (category === token || group === token) {
                selected.add(group);
                matched = true;
            }
        }
        if (!matched) return undefined;
    }
    return selectAll ? "all" : selected;
}

export function discoveryModeEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
    const raw = env[DISCOVERY_ENV_VAR]?.trim().toLowerCase();
    return raw !== undefined && raw !== "" && raw !== "0" && raw !== "false";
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

/** Rank tools using normalized query terms, Clockify synonyms, and rarity
 *  weighting against the searchable text.
 *  The name is worth more than the prose: a model that already half-knows the
 *  tool it wants should find it first.
 *
 *  Ranks over every searchable tool, loaded or not, so the same query always
 *  gives the same answer. Ranking only the still-hidden ones would make each
 *  repeat return the *next* eight matches, which reads as a paging API that
 *  nobody asked for and makes a re-run look like a different surface. */
function rankTools(
    registry: ReadonlyMap<string, RegisteredTool>,
    query: string,
    searchable: ReadonlySet<string>,
): Array<{ name: string; description: string; score: number }> {
    const documents: RankableDocument[] = [];
    const descriptions = new Map<string, string>();
    for (const name of searchable) {
        const handle = registry.get(name);
        if (handle === undefined) continue;
        const description = handle.description ?? handle.title ?? "";
        descriptions.set(name, description);
        documents.push({
            key: name,
            name: name.toLowerCase(),
            text: `${name} ${handle.title ?? ""} ${description}`.toLowerCase(),
        });
    }
    const results: Array<{ name: string; description: string; score: number }> = [];
    for (const item of rankDocuments(documents, query)) {
        results.push({
            name: item.key,
            description: descriptions.get(item.key) ?? "",
            score: item.score,
        });
    }
    return results;
}

type DiscoveryToolVisibility = "hidden" | "loaded";

type DiscoverySurfaceState =
    | {
          readonly mode: "full_surface";
          readonly searchable: ReadonlySet<string>;
      }
    | {
          readonly mode: "progressive";
          readonly searchable: ReadonlySet<string>;
          readonly visibility: Map<string, DiscoveryToolVisibility>;
          remainingHidden: number;
      }
    | {
          readonly mode: "stateless";
          readonly searchable: ReadonlySet<string>;
          readonly groups: ReadonlySet<string>;
          readonly advertisedTools: ReadonlySet<string>;
      };

/**
 * Register the search tool and, in discovery or stateless category mode, hide
 * unselected domain tools.
 *
 * Call once, after every other tool is registered.
 *
 * `clockify_tools_search` is registered either way, so the risk registry, the
 * tool manifest, and the parity gates all read one surface rather than one per
 * environment. On the full surface it is registered **disabled**, which keeps
 * it out of `tools/list` and makes calling it an error — so the tools a client
 * can actually see are unchanged.
 */
export function registerDiscoveryTools(
    server: McpServer,
    env: NodeJS.ProcessEnv = process.env,
    statelessGroups?: ReadonlySet<string>,
): void {
    const progressive = statelessGroups === undefined && discoveryModeEnabled(env);
    const registry = readRegistry(server);
    const advertised = new Set(ALWAYS_ADVERTISED_TOOLS);
    const searchable = new Set<string>();
    const visibility = new Map<string, DiscoveryToolVisibility>();
    const advertisedTools = new Set<string>();

    for (const [name, handle] of registry) {
        if (advertised.has(name)) continue;
        searchable.add(name);
        if (statelessGroups !== undefined) {
            const taxonomy = toolTaxonomyFor(name);
            if (taxonomy === undefined) {
                throw new Error(`stateless tool filtering found unclassified domain tool: ${name}`);
            }
            if (statelessGroups.has(taxonomy.group)) {
                advertisedTools.add(name);
            } else {
                handle.disable();
            }
        } else if (progressive) {
            visibility.set(name, "hidden");
            handle.disable();
        }
    }

    const surfaceState: DiscoverySurfaceState =
        statelessGroups !== undefined
            ? {
                  mode: "stateless",
                  searchable,
                  groups: statelessGroups,
                  advertisedTools,
              }
            : progressive
              ? {
                    mode: "progressive",
                    searchable,
                    visibility,
                    remainingHidden: visibility.size,
                }
              : { mode: "full_surface", searchable };

    const description =
        surfaceState.mode === "stateless"
            ? `Search this server's ${surfaceState.searchable.size} domain tools by task and get exact tool names with their category. ` +
              "This server is stateless: a search never changes your tool list. " +
              "A match marked advertised is callable now by its exact name. " +
              "For other matches, send the returned x-clockify-tool-categories header value on your next tools/list and tools/call requests. " +
              "Workflow tools are always available — try those first."
            : `Search this server's ${surfaceState.searchable.size} domain tools and load the best matches, ` +
              "which then appear in your tool list. Search by what you want to do " +
              '("archive a project", "weekly report", "invoice payment"), not by tool name. ' +
              "Workflow tools are always available — try those first.";

    defineTool(
        server,
        SEARCH_TOOL_NAME,
        {
            title: "Find Clockify tools",
            description,
            inputSchema: {
                query: z
                    .string()
                    .min(2)
                    .max(MAX_SEARCH_QUERY_LENGTH)
                    .describe('What you are trying to do, for example "log time against a task".'),
                limit: z
                    .number()
                    .int()
                    .min(1)
                    .max(MAX_TOOLS_PER_SEARCH)
                    .optional()
                    .describe(`Most tools to load. Default and maximum ${MAX_TOOLS_PER_SEARCH}.`),
            },
        },
        (args) => {
            const limit = args.limit ?? MAX_TOOLS_PER_SEARCH;
            const matches = rankTools(registry, args.query, surfaceState.searchable).slice(
                0,
                limit,
            );
            if (surfaceState.mode === "stateless") {
                const headerGroups = new Set<string>(surfaceState.groups);
                let needsHeader = false;
                const statelessMatches: Array<{
                    tool: string;
                    description: string;
                    group: string;
                    category: string;
                    advertised: boolean;
                }> = [];
                for (const match of matches) {
                    const taxonomy = toolTaxonomyFor(match.name);
                    if (taxonomy === undefined) {
                        throw new Error(
                            `stateless tool search found unclassified domain tool: ${match.name}`,
                        );
                    }
                    const isAdvertised = surfaceState.advertisedTools.has(match.name);
                    if (!isAdvertised) {
                        needsHeader = true;
                    }
                    headerGroups.add(taxonomy.group);
                    statelessMatches.push({
                        tool: match.name,
                        description: match.description,
                        group: taxonomy.group,
                        category: taxonomy.category,
                        advertised: isAdvertised,
                    });
                }
                const value = [...headerGroups].sort((a, b) => a.localeCompare(b)).join(",");
                const next: Array<{ tool: string; reason: string }> = [];
                if (statelessMatches.length === 0) {
                    next.push({
                        tool: "clockify_tools_guide",
                        reason: "No tool matched. Browse the surface, or search different words.",
                    });
                } else {
                    for (const item of statelessMatches) {
                        next.push({
                            tool: item.tool,
                            reason: item.advertised
                                ? "Advertised on this request. Call it by this exact name."
                                : `Not in this request's tool list. Resend tools/list and tools/call with ${TOOL_CATEGORY_HEADER}: ${value}.`,
                        });
                    }
                }
                return successResult(
                    SEARCH_TOOL_NAME,
                    {
                        mode: "stateless",
                        matches: statelessMatches,
                        categoryHeader: needsHeader ? { name: TOOL_CATEGORY_HEADER, value } : null,
                    },
                    undefined,
                    { next },
                );
            }

            for (const match of matches) {
                // enable() on an already-enabled tool is a no-op, so re-running
                // a query neither double-loads nor grows the surface.
                registry.get(match.name)?.enable();
                if (
                    surfaceState.mode === "progressive" &&
                    surfaceState.visibility.get(match.name) === "hidden"
                ) {
                    surfaceState.visibility.set(match.name, "loaded");
                    surfaceState.remainingHidden -= 1;
                }
            }
            const remainingHidden =
                surfaceState.mode === "progressive" ? surfaceState.remainingHidden : 0;

            return successResult(
                SEARCH_TOOL_NAME,
                {
                    loaded: matches.map((match) => ({
                        tool: match.name,
                        description: match.description,
                    })),
                    remainingHidden,
                },
                undefined,
                {
                    next:
                        matches.length === 0
                            ? [
                                  {
                                      tool: "clockify_tools_guide",
                                      reason: "No tool matched. Browse the surface, or search different words.",
                                  },
                              ]
                            : matches.map((match) => ({
                                  tool: match.name,
                                  reason: "Loaded by this search and callable now.",
                              })),
                },
            );
        },
    );

    if (surfaceState.mode === "full_surface") {
        readRegistry(server).get(SEARCH_TOOL_NAME)?.disable();
    }
}
