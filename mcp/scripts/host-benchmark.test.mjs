import assert from "node:assert/strict";
import test from "node:test";
import { benchmarkHost, parseHost } from "./host-benchmark.mjs";
test("fresh fake hosts prove selection, upstream success and failed completion independently", async () => {
    const tasks = [
        { task: "List all tags", expected: ["clockify_tags_list"] },
        { task: "Delete a tag", expected: ["clockify_tags_delete"] },
    ];
    const receipt = await benchmarkHost({ host: "fake", surface: "lean", tasks });
    assert.deepEqual(
        receipt.rows.map((row) => [row.correctSelection, row.upstream, row.completed]),
        [
            [true, true, true],
            [true, false, false],
        ],
    );
    assert.deepEqual(receipt.rows[0].hostCalls, ["clockify_tools_search", "clockify_tools_read"]);
    assert.equal(receipt.rows[0].inputTokens, null);
    assert.doesNotMatch(JSON.stringify(receipt), /Bearer |confirm_token|CLOCKIFY_API_KEY/);
});

test("reads completed MCP events and total usage from both CLI output formats", () => {
    const claude = [
        {
            type: "assistant",
            message: { content: [{ type: "tool_use", name: "mcp__clockify__clockify_tools_read" }] },
        },
        {
            type: "result",
            usage: {
                input_tokens: 6,
                cache_creation_input_tokens: 3,
                cache_read_input_tokens: 1,
                output_tokens: 2,
            },
        },
    ];
    assert.deepEqual(parseHost("claude", JSON.stringify(claude)), {
        hostCalls: ["mcp__clockify__clockify_tools_read"],
        inputTokens: 10,
        outputTokens: 2,
        hostFailure: false,
    });
    const item = { type: "mcp_tool_call", tool: "clockify_tools_read" };
    const codex = [
        { type: "item.started", item },
        { type: "item.completed", item },
        { type: "turn.completed", usage: { input_tokens: 9, cached_input_tokens: 4, output_tokens: 3 } },
    ];
    assert.deepEqual(parseHost("codex", codex.map((row) => JSON.stringify(row)).join("\n")), {
        hostCalls: ["clockify_tools_read"],
        inputTokens: 9,
        outputTokens: 3,
        hostFailure: false,
    });
});
