const pools = {
    heldOut: "Held out", training: "Training", interrupted: "Interrupted training",
    historical: "Historical", timing: "Timing", other: "Other",
};
const labels = { http: "HTTP", support: "Access", code: "Error code", transport: "Fetch", fields: "Fields" };
const number = n => n.toLocaleString("en-US");
function percent(n, d) {
    if (!d) return "—";
    if (!n || n === d) return n ? "100%" : "0%";
    const rate = Number((100 * n / d).toFixed(2));
    if (rate === 100) return "&gt;99.99%";
    return rate === 0 ? "&lt;0.01%" : rate + "%";
}
function fraction(n, d) {
    return d ? `<strong>${percent(n, d)}</strong><small>${number(n)} / ${number(d)}</small>` :
        '<span class="muted" aria-label="No comparison">—</span>';
}
function results(scores) {
    const outcome = Object.entries(labels).map(([key,label]) => {
        const { compared, matched } = scores[key];
        const difference = compared > matched ? ' class="differs"' : "";
        return `<div${difference}><dt>${label}</dt><dd>${fraction(matched,compared)}</dd></div>`;
    });
    return `<dl class="scores"><div><dt>Coverage</dt><dd>${fraction(scores.http.compared,scores.rows)}</dd></div>${outcome.join("")}</dl>`;
}
export function operationResult(report, action) {
    if (!report) return "";
    const scores = Object.hasOwn(report.byAction, action) && report.byAction[action];
    return `<details class="local-model"><summary>Emulator agreement</summary>
${scores ? results(scores) : "<p>No recorded emulator comparison.</p>"}
<p>Coverage counts rows with an HTTP prediction. Each agreement rate counts exact matches among comparable rows.
<a href="../emulator/">Browse recordings and metric definitions</a></p></details>`;
}
export function comparisonPage(report, { html, source, filters, select }) {
    const { totals, recordings, base } = report;
    const menu = filters("Search recordings", select("pool", "All pools", pools) +
        select("result", "All results", {
            different: "Has differences", missing: "Some HTTP unscored", none: "No HTTP comparisons",
            complete: "All HTTP compared",
        }), "recording");
    const rows = recordings.toSorted((a,b) => b.differences.length - a.differences.length ||
        a.file.localeCompare(b.file, "en")).map(({ file, pool, scores, differences }) => {
        if (!Object.hasOwn(pools, pool)) throw new Error("Unknown recording pool");
        const name = file.split("/").at(-1).replace(/\.json$/, "");
        const flags = [differences.length && "different", !scores.http.compared && "none",
            scores.http.compared === scores.rows ? "complete" : "missing"].filter(Boolean);
        const links = differences.map(({ key, row }) =>
            `<a href="${source(row.url)}">${labels[key]} · row ${row.row}</a>`).join(" ");
        return `<article data-item data-pool="${pool}" data-result="${flags.join(" ")}" data-query="${html(file)}">
<div><span class="pool">${pools[pool]}</span><a class="capture" href="${source(base + file)}">${html(name)} ↗</a></div>
${results(scores)}${links ? `<div class="differences"><strong>Differences</strong> ${links}</div>` : ""}</article>`;
    });
    return `<a class="back" href="../">← All operations</a>
<h1>Emulator agreement</h1>
<p>Compare the local testkit with ${number(totals.rows)} rows from ${number(recordings.length)} Clockify recordings.
<strong>Coverage</strong> is the share of rows with an HTTP prediction. The other percentages show exact matches among comparisons for that metric. A dash means there was no comparison.</p>
<div class="overall">${results(totals)}</div>
${report.delivery ? `<p class="webhook-result"><strong>${report.delivery.matched ? "1" : "0"} / 1</strong> recorded
<a href="${source(report.delivery.url)}">NEW_TAG delivery ↗</a> matched the local webhook.
This comparison is separate from the HTTP rows.</p>` : ""}
<details class="metric-key"><summary>What the numbers measure</summary>
<ul><li><strong>HTTP</strong> compares the request predictor’s status with Clockify’s response.</li>
<li><strong>Access</strong> compares support or restriction for requests with permission evidence.</li>
<li><strong>Error code</strong> checks Clockify’s numeric error code when available.</li>
<li><strong>Fetch</strong> checks the status from an actual request to the in-memory emulator.</li>
<li><strong>Fields</strong> checks selected response values. Every compared field on that row must match.</li></ul>
<p>The held-out pool includes setup and cleanup requests. It covers more than the SDK permission check. Difference links open the redacted response at its zero-based row.
<a href="${source(base + "docs/emulator-agreement.md")}">Method and limitations ↗</a>
· <a href="${source(base + "spec/evidence/emulator-agreement.json")}">JSON report ↗</a></p></details>
<h2>Recordings</h2>${menu}<section class="recordings" aria-label="Recordings">${rows.join("\n")}</section>`;
}
