#!/usr/bin/env node
// Turns an agent-qualification receipt (make mcp-agent-qualification) into a short markdown summary on stdout.
// Usage: node mcp/scripts/agent-qualification-summary.mjs <receipt.json>
import { readFileSync } from "node:fs";

const OUTCOMES = ["completed", "missing_info", "alternative", "permission_or_config", "partial", "uncertain", "rate_limited", "unclassified"];

export function summarize(receipt) {
    const surfaces = Object.keys(receipt.totals);
    const lines = [
        `# Clockify115 MCP agent qualification at \`${receipt.server.head}\``,
        "",
        receipt.note,
        "",
        `Server source last changed in \`${receipt.server.sourceCommit}\`; run at \`${receipt.server.head}\` over the ${receipt.server.transport === "stdio" ? `stdio transport (${receipt.server.entry})` : "in-process transport"}. Tokens: ${receipt.tokenMethod}.`,
        "",
        "## Outcome classes",
        "",
        `| class | ${surfaces.map((surface) => `${surface} expected | ${surface} observed`).join(" | ")} |`,
        `|---|${surfaces.map(() => "---:|---:").join("|")}|`,
    ];
    for (const outcome of OUTCOMES) {
        const cells = surfaces.map((surface) => `${receipt.totals[surface].expected[outcome] ?? 0} | ${receipt.totals[surface].observed[outcome] ?? 0}`);
        if (cells.every((cell) => cell === "0 | 0")) continue;
        lines.push(`| ${outcome} | ${cells.join(" | ")} |`);
    }
    lines.push("", "## Totals per surface", "", "| | " + surfaces.join(" | ") + " |", "|---|" + surfaces.map(() => "---:").join("|") + "|");
    const row = (label, pick) => lines.push(`| ${label} | ${surfaces.map((surface) => pick(surface)).join(" | ")} |`);
    row("runs (pass / known defect / fail)", (surface) => {
        const { status, runs } = receipt.totals[surface];
        return `${runs} (${status.pass} / ${status.known_defect} / ${status.fail})`;
    });
    row("tools listed", (surface) => receipt.surfaces[surface].tools);
    row("tools/list model bytes (est. tokens)", (surface) => `${receipt.surfaces[surface].modelBytes} (${receipt.surfaces[surface].tokensEstimate})`);
    for (const [label, key] of [
        ["tool calls", "toolCalls"],
        ["Clockify requests", "requests"],
        ["refused requests", "refusedRequests"],
        ["writes applied", "writesApplied"],
        ["result text bytes", "resultTextBytes"],
        ["result structuredContent bytes", "resultStructuredBytes"],
        ["result tokens (est.)", "resultTokensEstimate"],
        ["dead-end next actions", "deadEnds"],
        ["next actions needing named input", "needsInput"],
        ["repeated identical failing calls", "repeatedFailingCalls"],
        ["unintended writes", "unintendedWrites"],
    ])
        row(label, (surface) => receipt.totals[surface][key]);

    lines.push("", "## Context cost per completed task", "", "Runs whose observed class is completed. Result bytes are the text content of every tool result in the run; the listing is paid once per session on top.", "");
    lines.push("| surface | runs | calls (mean) | result text bytes (median / max) | est. tokens with tools/list (median / max) |", "|---|---:|---:|---:|---:|");
    for (const surface of surfaces) {
        const done = receipt.runs.filter((run) => run.surface === surface && run.observed === "completed");
        if (done.length === 0) continue;
        const sorted = (values) => [...values].sort((a, b) => a - b);
        const median = (values) => sorted(values)[Math.floor((values.length - 1) / 2)];
        const bytes = done.map((run) => run.metrics.resultBytes.text);
        const tokens = done.map((run) => run.metrics.tokensEstimate.withList);
        const calls = done.reduce((sum, run) => sum + run.metrics.toolCalls, 0) / done.length;
        lines.push(`| ${surface} | ${done.length} | ${calls.toFixed(1)} | ${median(bytes)} / ${Math.max(...bytes)} | ${median(tokens)} / ${Math.max(...tokens)} |`);
    }

    const needing = receipt.runs.filter((run) => run.metrics.needsInput.length > 0);
    if (needing.length > 0) {
        lines.push("", "## Next actions that name the input they need", "", "Offered actions, reads and writes, that declare `needs`: the caller adds that input; none is run to probe it.", "");
        for (const run of needing) {
            const counts = new Map();
            for (const label of run.metrics.needsInput) counts.set(label, (counts.get(label) ?? 0) + 1);
            lines.push(`- ${run.id} ${run.surface}: ${[...counts].map(([label, count]) => (count > 1 ? `${label} (${count} times)` : label)).join("; ")}`);
        }
    }

    lines.push("", "## Known defects", "", "| id | defect | runs |", "|---|---|---|");
    for (const [id, defect] of Object.entries(receipt.knownDefects)) lines.push(`| ${id} | ${defect.description} | ${defect.runs.join(", ")} |`);

    const failing = receipt.runs.filter((run) => run.status === "fail");
    if (failing.length > 0) {
        lines.push("", "## Failing runs", "");
        for (const run of failing) lines.push(`- ${run.id} ${run.surface}: ${run.failures.join("; ")}`);
    }
    return `${lines.join("\n")}\n`;
}

if (import.meta.url === `file://${process.argv[1]}`) {
    const path = process.argv[2];
    if (!path) {
        console.error("usage: node mcp/scripts/agent-qualification-summary.mjs <receipt.json>");
        process.exit(2);
    }
    process.stdout.write(summarize(JSON.parse(readFileSync(path, "utf8"))));
}
