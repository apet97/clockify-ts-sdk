import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { seedId } from "./host-upstream.mjs";

const start = "2026-04-01T09:00:00Z";
const end = "2026-04-30T17:00:00Z";
// Optional fields needed to express a meaningful operation, beyond JSON Schema's required list.
const changes = {
    sdk_snippet: { topic: "pagination", surface: "sdk" },
    docs_search: { query: "authentication" },
    reports_summary: { summaryFilter: { groups: ["CLIENT"] } },
    operation_guide: { tool: "clockify_projects_update" },
    create_work_package: { client: "Sandbox client", project: "Sandbox project", task: "Sandbox task" },
    log_work: { description: "Design", project_id: seedId("projectId"), end, duration_seconds: 7200 },
    start_work: { description: "Design" }, switch_work: { description: "Planning" },
    fix_entry: { entry_id: seedId("timeEntryId"), new_description: "Corrected" },
    record_expense: { project_id: seedId("projectId"), category_id: seedId("categoryId") },
    schedule_work: { user_id: seedId("userId"), project_id: seedId("projectId") },
    invoice_client_work: { client_id: seedId("clientId"), number: "BENCH-1" },
    request_time_off: { policy_id: seedId("policyId"), start: "2026-04-01", days: 1 },
    setup_webhook: { event: "NEW_TIME_ENTRY" },
    reports_weekly: { dateRangeStart: "2026-04-01", dateRangeEnd: "2026-04-07", weeklyFilter: { group: "PROJECT", subgroup: "TIME" } },
    approvals_update_state: { state: "APPROVED" }, entity_changes_list: { changeType: "deleted" },
    tasks_update: { status: "DONE" }, entries_update: { description: "Corrected" },
    projects_estimates_update: { timeEstimate: "PT8H" }, member_profile_update: { name: "Updated member" },
    holidays_update: { name: "Updated holiday" }, webhooks_update: { url: "https://example.invalid/hook" },
    expenses_categories_update: { name: "Updated category" }, users_set_status: { status: "INACTIVE" },
};

function value(schema, key, root) {
    if (schema.$ref) return value(schema.$ref.slice(2).split("/").reduce((n, k) => n[k], root), key, root);
    if ("const" in schema) return schema.const;
    if (schema.enum) return schema.enum[0];
    if (schema.anyOf || schema.oneOf) return value((schema.anyOf ?? schema.oneOf)[0], key, root);
    if (schema.type === "array") return [value(schema.items, key.replace(/Ids$/, "Id"), root)];
    if (schema.type === "object") return Object.fromEntries((schema.required ?? []).map(
        (field) => [field, value(schema.properties[field], field, root)]));
    if (schema.type === "boolean") return true;
    if (schema.type === "integer" || schema.type === "number") return Math.max(1, schema.minimum ?? 0, (schema.exclusiveMinimum ?? 0) + 1);
    const camel = key.replace(/_(\w)/g, (_, c) => c.toUpperCase());
    if (camel.endsWith("Id")) return seedId(camel);
    if (/^(to|end|dueDate|dateRangeEnd|endDate)$/.test(key)) return end;
    if (/start|date|^from$/i.test(key)) return start;
    return { email: "colleague@example.invalid", currency: "USD", url: "https://example.invalid/hook",
        itemType: "Service", name: "Updated sandbox record" }[key] ?? "Sandbox " + key;
}

function argumentsFor(name, schema, task) {
    const short = name.slice(9);
    const args = { ...value(schema, "", schema), ...changes[short] };
    if (["tags_update", "projects_update", "clients_update"].includes(short))
        Object.assign(args, /archive/i.test(task.task) ? { archived: true } : { name: "Updated name" });
    if (task.task.includes("accessibility testing")) args.name = "Accessibility testing";
    if (task.task.includes("for operations")) args.name = "Operations";
    if (task.task.includes("Interviews")) args.name = "Interviews";
    if (task.task.includes("Beacon")) args.name = "Beacon";
    if (task.task.includes("New Site")) args.name = "New Site";
    return args;
}

function envelope(reply) {
    if (reply.structuredContent) return reply.structuredContent;
    try { return JSON.parse(reply.content[0].text); } catch { return {}; }
}

export async function scripted(config, task, surface, oracle) {
    const client = new Client({ name: oracle ? "oracle" : "fake-host", version: "1" });
    const hostCalls = [];
    const started = performance.now();
    const call = async (name, args) => {
        hostCalls.push(name);
        return envelope(await client.callTool({ name, arguments: args }));
    };
    try {
        await client.connect(new StdioClientTransport(config));
        const tools = [];
        let cursor;
        do {
            const page = await client.listTools(cursor ? { cursor } : {});
            tools.push(...page.tools);
            cursor = page.nextCursor;
        } while (cursor);
        const name = (surface !== "lean" && task.expected.find((name) => tools.some((t) => t.name === name))) || task.expected[0];
        let entry = tools.find((tool) => tool.name === name);
        if (oracle && surface === "baseline" && !entry && !tools.some((t) => t.name === "clockify_tools_search"))
            return { exclusion: "Baseline does not advertise any expected tool: " + task.expected.join(", ") };
        let entryPoint = name;
        if (oracle ? surface === "lean" : !entry) {
            const search = await call("clockify_tools_search", { query: oracle ? name : task.task, limit: oracle ? 1 : 5 });
            entry = search.data?.matches?.find((match) => match.tool === name);
            entryPoint = oracle && surface === "lean" && entry
                ? (entry.risk === "read" ? "clockify_tools_read" : "clockify_tools_write") : entry?.entryPoint;
        }
        if (entry && entryPoint) {
            const args = oracle ? argumentsFor(name, entry.inputSchema, task) : {};
            const invoke = (args) => call(entryPoint, entryPoint === name ? args : { tool: name, arguments: args });
            const guarded = oracle && !!entry.inputSchema?.properties?.dry_run;
            let reply = await invoke(guarded ? { ...args, dry_run: true } : args);
            if (guarded && reply.data?.confirm_token)
                reply = await invoke({ ...args, confirm_token: reply.data.confirm_token });
            if (oracle && (!reply.ok || reply.clarification)) {
                // Printed only as an offline gate diagnostic, never copied into receipts.
                throw new Error(name + ": " + (reply.error?.message ?? "validation or clarification"));
            }
        }
        return { hostCalls, toolCalls: hostCalls.length, wallMs: Math.round(performance.now() - started) };
    } finally {
        await client.close();
    }
}
