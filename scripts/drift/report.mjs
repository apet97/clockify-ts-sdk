// Verdicts and the readable report. Distinct outcomes: pass, drift, inconclusive.
// Drift wins over inconclusive; any inconclusive check makes a non-drift run inconclusive.
// The report carries operation names, claim IDs, statuses, field paths and kinds only.

export const EXIT = Object.freeze({ pass: 0, drift: 1, inconclusive: 2, refused: 3 });

export function verdictOf(checks, { forcedInconclusive } = {}) {
    if (checks.some((c) => c.result === "drift")) return "drift";
    if (forcedInconclusive || !checks.length || checks.some((c) => c.result === "inconclusive")) return "inconclusive";
    return "pass";
}

export function buildReport({ mode, target, run, planted = [], inconclusive, startedAt, finishedAt, coverage = null }) {
    const checks = run ? run.steps.flatMap((s) => s.checks) : [];
    const verdict = inconclusive ? "inconclusive" : verdictOf(checks, { forcedInconclusive: run?.stopped });
    const count = (r) => checks.filter((c) => c.result === r).length;
    return {
        schemaVersion: 1,
        kind: "clockify-drift-report",
        verdict,
        mode,
        target: target ? { name: target.name, environment: target.environment } : null,
        startedAt,
        finishedAt,
        valuesCaptured: false,
        reason: inconclusive ?? run?.stopped ?? null,
        planted,
        totals: { checks: checks.length, pass: count("pass"), drift: count("drift"), inconclusive: count("inconclusive"), excluded: count("excluded"), requests: run?.requests ?? 0 },
        cleanup: run?.marker ?? null,
        coverage,
        steps: run?.steps ?? [],
    };
}

const fmt = (v) => (Array.isArray(v) ? v.join(" or ") : v === undefined ? "" : String(v));

export function renderMarkdown(report) {
    const lines = [];
    lines.push(`# Clockify drift report: ${report.verdict.toUpperCase()}`, "");
    lines.push(`- Mode: ${report.mode}${report.target ? ` (${report.target.name}, ${report.target.environment})` : ""}`);
    lines.push(`- Window: ${report.startedAt} to ${report.finishedAt}`);
    const t = report.totals;
    lines.push(`- Checks: ${t.checks} (pass ${t.pass}, drift ${t.drift}, inconclusive ${t.inconclusive}${t.excluded ? `, excluded ${t.excluded}` : ""}); requests ${t.requests}`);
    if (report.reason) lines.push(`- Inconclusive because: ${report.reason}`);
    if (report.planted.length) lines.push(`- Planted expectations: ${report.planted.join(", ")}`);
    if (report.cleanup) {
        lines.push(`- Own marked objects cleaned up: ${report.cleanup.cleanedUp ? "yes" : "NO"}; stale leftovers removed: ${report.cleanup.sweptLeftovers}`);
    }
    const section = (title, result) => {
        const rows = report.steps.flatMap((s) => s.checks.filter((c) => c.result === result).map((c) => ({ s, c })));
        if (!rows.length) return;
        lines.push("", `## ${title}`, "", "| Operation | Check | Field | Expected (model) | Observed | Claim | Note |", "|---|---|---|---|---|---|---|");
        for (const { s, c } of rows) {
            lines.push(`| ${s.action} | ${c.check} | ${c.field ?? ""} | ${fmt(c.expected)} | ${fmt(c.observed)}${c.observedCode === undefined ? "" : ` (code ${c.observedCode})`} | ${c.claim ? `${c.claim} (${c.label})` : ""} | ${[c.reason, c.observedMessage === undefined ? undefined : `Clockify said: ${c.observedMessage.replace(/[|\n\r]/g, " ")}`].filter(Boolean).join(". ")} |`);
        }
    };
    section("Drift: the API no longer behaves as the model says", "drift");
    section("Inconclusive: evidence missing, nothing judged", "inconclusive");
    section("Excluded: known twin divergences from the model, not judged", "excluded");
    if (report.coverage) renderCoverage(lines, report.coverage);
    lines.push("", "## Probes", "", "| Operation | Status | Checks passed |", "|---|---|---|");
    for (const s of report.steps) {
        const passed = s.checks.filter((c) => c.result === "pass").length;
        lines.push(`| ${s.action} | ${s.abstained ? "twin abstained" : (s.status ?? s.failure)} | ${passed}/${s.checks.length} |`);
    }
    return `${lines.join("\n")}\n`;
}

function renderCoverage(lines, coverage) {
    const t = coverage.totals;
    lines.push("", "## SDK assumptions", "", "| Assumption | Basis in the model | Result | Checks | Why unchecked |", "|---|---|---|---|---|");
    for (const a of coverage.assumptions) {
        lines.push(`| ${a.id}: ${a.statement} | ${a.basis} (${a.source}) | ${a.status} | ${a.checks} | ${a.reason ?? ""} |`);
    }
    lines.push(
        "",
        "## Model coverage",
        "",
        `${t.checked} of ${t.claims} model claims were checked, over ${coverage.operationsProbed} of ${coverage.operationsInModel} operations. ` +
            "The JSON report lists every checked claim ID (`coverage.checkedClaims`).",
        "",
        "| Claim kind | Checked | Context differs | Operation not probed | No comparator | No checkable value |",
        "|---|---|---|---|---|---|",
    );
    for (const [subject, c] of Object.entries(coverage.bySubject).sort(([a], [b]) => a.localeCompare(b))) {
        lines.push(`| ${subject} | ${c.checked} | ${c["context-differs"]} | ${c["not-probed"]} | ${c["no-comparator"]} | ${c["no-value"]} |`);
    }
    lines.push(`| **all** | ${t.checked} | ${t["context-differs"]} | ${t["not-probed"]} | ${t["no-comparator"]} | ${t["no-value"]} |`);
    lines.push("", `Headers seen: ${coverage.headersSeen.length ? coverage.headersSeen.join(", ") : "none of Last-Page, Retry-After or X-RateLimit-*"}.`);
}
