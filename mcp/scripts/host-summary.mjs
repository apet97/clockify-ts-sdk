import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

export function wilson(successes, n) {
    if (!n) return [null, null];
    const z = 1.959963984540054, p = successes / n, denominator = 1 + z * z / n;
    const center = (p + z * z / (2 * n)) / denominator;
    const radius = z / denominator * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n));
    return [Math.max(0, center - radius), Math.min(1, center + radius)];
}
function rate(rows, field) {
    if (!rows.length) return "—";
    const successes = rows.filter((row) => row[field]).length;
    const pct = (v) => (100 * v).toFixed(1) + "%";
    return pct(successes / rows.length) + " [" + wilson(successes, rows.length).map(pct).join(", ") + "]";
}
function quantile(values, q) {
    const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
    if (!sorted.length) return "—";
    if (q === 0.5) return (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2;
    return sorted[Math.ceil(q * sorted.length) - 1];
}
const fields = ["firstTurnPromptTokens", "totalInputTokens", "outputTokens", "modelRequests", "toolCalls", "wallMs"];
const cell = (s) => String(s).replaceAll("|", "\\|").replaceAll("\n", " ");
const line = (cells) => "| " + cells.map(cell).join(" | ") + " |";
export function summary(receipts) {
    const hosts = Map.groupBy(receipts, (r) => r.host);
    const output = [];
    for (const [host, group] of hosts) {
        const columns = ["Configuration", "n", "Discovered (95% CI)", "Selected (95% CI)", "Completed (95% CI)",
            "Wrong writes", ...fields.map((f) => f + " (median / p90)"), "Completed vs baseline (better / same / worse)",
            "Median Δ first prompt", "Median Δ total input"];
        output.push("## " + host, "", line(columns), line(columns.map(() => "---")));
        for (const receipt of group) for (const run of receipt.runs) {
            const isControl = (r) => r.surface === "baseline" && r.toolSearch === run.toolSearch;
            const comparable = ["hostVersion", "requestedModel", "harnessCommit", "dirty", "upstream", "instruction", "split", "seed"];
            const candidates = group.filter((other) => comparable.every((f) => other[f] === receipt[f]))
                .flatMap((other) => other.runs.filter(isControl));
            const baseline = receipt.runs.find(isControl) ?? (candidates.length === 1 ? candidates[0] : undefined);
            const controls = new Map(baseline?.rows.map((r) => [r.task, r]));
            const paired = run.surface === "baseline" ? [] : run.rows.filter((r) => controls.has(r.task));
            const counts = [0, 0, 0];
            for (const row of paired) counts[1 - (Number(row.completed) - Number(controls.get(row.task).completed))]++;
            const delta = (field) => quantile(paired.flatMap((r) => {
                const other = controls.get(r.task)[field];
                return Number.isFinite(r[field]) && Number.isFinite(other) ? [r[field] - other] : [];
            }), 0.5);
            const { rows } = run;
            output.push(line([[receipt.requestedModel, run.surface, host === "claude" && run.toolSearch].filter(Boolean).join(" / "),
                rows.length, ...["discovered", "selected", "completed"].map((f) => rate(rows, f)),
                rows.reduce((n, r) => n + r.wrongWrites, 0),
                ...fields.map((f) => [0.5, 0.9].map((q) => quantile(rows.map((r) => r[f]), q)).join(" / ")),
                paired.length ? counts.join(" / ") : "—", delta(fields[0]), delta(fields[1])]));
        }
        output.push("");
    }
    return output.join("\n");
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
    if (!process.argv[2]) throw new Error("Specify one or more receipts");
    const receipts = await Promise.all(process.argv.slice(2).map(async (f) => JSON.parse(await readFile(f, "utf8"))));
    console.log(summary(receipts));
}
