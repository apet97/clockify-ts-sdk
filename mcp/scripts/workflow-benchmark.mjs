import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createMockClockifyServer } from "../../scripts/mock-clockify-server.mjs";
import { defaultDist, stdio, rpc, initialize, measure } from "./benchmark-transport.mjs";

export async function workflows(surface, dist = defaultDist) {
    const progressive = surface === "progressive";
    const mock = createMockClockifyServer();
    const base = await mock.listen();
    const requests = [];
    mock.server.on("request", (request, response) =>
        response.once("finish", () => {
            requests.push({
                method: request.method,
                path: new URL(request.url, base).pathname,
                status: response.statusCode,
            });
        }),
    );
    const env = {
        ...(progressive ? { CLOCKIFY_MCP_DISCOVERY: "1" } : { CLOCKIFY_MCP_TOOLS: surface }),
        CLOCKIFY_BASE_URL: base,
        CLOCKIFY_API_KEY: crypto.randomUUID(),
        CLOCKIFY_WORKSPACE_ID: mock.workspaceId,
    };
    const transport = stdio(env, dist);
    const call = rpc(transport, "2025-11-25");
    try {
        await initialize(call, transport, "2025-11-25");
        const {
            result: { tools },
        } = await call("tools/list");
        const definitions = measure(
            tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
        ).proxyTokens;
        const start = "2026-06-01T09:00:00Z",
            end = "2026-06-01T10:00:00Z";
        const fixtureId = () => crypto.randomUUID().replaceAll("-", "").slice(0, 24);
        const jobs = [
            [
                "Log time by project name",
                [["log_work", { project: "Website", description: "Design", start, end }]],
                "POST",
                "/time-entries",
            ],
            [
                "Start and stop a timer",
                [
                    ["start_work", { description: "Planning", start }],
                    ["stop_work", { end }],
                ],
                "PATCH",
                "/time-entries",
            ],
            ["Review the week", [["review_week", { week_start: "2026-06-01" }]], "GET", "/time-entries"],
            [
                "Create a client, project and task",
                [
                    [
                        "create_work_package",
                        {
                            client: "Benchmark Client",
                            project: "Benchmark Project",
                            task: "Design",
                            upsert: false,
                        },
                    ],
                ],
                "POST",
                "/tasks",
            ],
            [
                "Invoice a client",
                [["invoice_client_work", { client: "Acme", currency: "USD", number: "BENCH-1" }]],
                "POST",
                "/invoices",
            ],
            [
                "Record an expense",
                [["record_expense", { category_id: fixtureId(), amount: 12.5, date: "2026-06-01" }]],
                "POST",
                "/expenses",
            ],
            [
                "Archive a project",
                [
                    [
                        "projects_update",
                        { projectId: mock.state.projects[0].id, archived: true },
                        "archive a project",
                    ],
                ],
                "PUT",
                "/projects/" + mock.state.projects[0].id,
            ],
            [
                "Add a user to a group",
                [
                    [
                        "groups_add_member",
                        { groupId: fixtureId(), userId: mock.userId },
                        "add a user to a group",
                    ],
                ],
                "POST",
                "/users",
            ],
            [
                "Run a summary report",
                [
                    [
                        "reports_summary",
                        {
                            dateRangeStart: start,
                            dateRangeEnd: end,
                            summaryFilter: { groups: ["CLIENT"] },
                        },
                        "summary report by client",
                    ],
                ],
                "POST",
                "/reports/summary",
            ],
        ];
        const rows = [];
        let advertised = tools;
        for (const [job, steps, method, suffix] of jobs) {
            const stats = {
                job,
                roundTrips: 0,
                requestBytes: 0,
                responseBytes: 0,
                requestProxyTokens: 0,
                responseProxyTokens: 0,
                discoveryProxyTokens: 0,
            };
            const first = requests.length;
            function recordTraffic({ message, response }, discovery) {
                const sent = measure(message),
                    received = measure(response);
                stats.roundTrips++;
                stats.requestBytes += sent.bytes;
                stats.responseBytes += received.bytes;
                stats.requestProxyTokens += sent.proxyTokens;
                stats.responseProxyTokens += received.proxyTokens;
                if (discovery) stats.discoveryProxyTokens += sent.proxyTokens + received.proxyTokens;
                return sent;
            }
            async function invoke(name, args) {
                const exchange = await call("tools/call", { name, arguments: args });
                const { message, result } = exchange;
                const sent = recordTraffic(exchange, name === "clockify_tools_search");
                if (name === "clockify_tools_read" || name === "clockify_tools_write") {
                    const direct = {
                        ...message,
                        params: { name: args.tool, arguments: args.arguments },
                    };
                    stats.discoveryProxyTokens += Math.max(
                        0,
                        sent.proxyTokens - measure(direct).proxyTokens,
                    );
                }
                assert.equal(
                    result.structuredContent?.ok,
                    true,
                    job + ": " + (result.structuredContent?.error?.message ?? "tool validation failed"),
                );
                return result.structuredContent;
            }
            for (const [short, args, query] of steps) {
                const name = "clockify_" + short;
                const direct = advertised.find((tool) => tool.name === name);
                let entry = name,
                    confirmation = direct?._meta["io.github.apet97.clockify115/confirmation"];
                if (!direct) {
                    const { data } = await invoke("clockify_tools_search", {
                        query,
                        limit: progressive ? 8 : 3,
                    });
                    if (progressive) {
                        assert.ok(
                            data.loaded.some((match) => match.tool === name),
                            job + ": old search missed target",
                        );
                        const refresh = await call("tools/list");
                        recordTraffic(refresh, true);
                        advertised = refresh.result.tools;
                        const target = advertised.find((tool) => tool.name === name);
                        assert.ok(target, job + ": tool missing after re-list");
                        confirmation = target._meta["io.github.apet97.clockify115/confirmation"];
                    } else {
                        const found = data.matches.find((match) => match.tool === name);
                        assert.ok(found, job + ": target missing from search");
                        entry = found.entryPoint;
                        confirmation = found.confirmation;
                    }
                }
                const run = (args) =>
                    invoke(entry, entry === name ? args : { tool: name, arguments: args });
                if (confirmation === "preview_token") {
                    const preview = await run({ ...args, dry_run: true });
                    assert.ok(preview.data.confirm_token, job);
                    await run({ ...args, confirm_token: preview.data.confirm_token });
                } else await run(args);
            }
            assert.ok(
                requests
                    .slice(first)
                    .some((r) => r.status < 300 && r.method === method && r.path.endsWith(suffix)),
                job +
                    ": missing successful upstream " +
                    method +
                    " " +
                    suffix.replace(/[\da-f]{24}/g, "{id}") +
                    "; received " +
                    requests
                        .slice(first)
                        .map(
                            (r) =>
                                r.method + " " + r.path.replace(/[\da-f]{24}/g, "{id}") + " " + r.status,
                        )
                        .join(","),
            );
            rows.push({
                ...stats,
                totalContextProxyTokens:
                    definitions + stats.requestProxyTokens + stats.responseProxyTokens,
            });
        }
        return rows;
    } finally {
        await transport.close();
        await mock.close();
    }
}
if (process.argv[1] === fileURLToPath(import.meta.url))
    console.log(await workflows(process.argv[2] ?? "lean"));
