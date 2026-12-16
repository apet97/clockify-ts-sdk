import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { comparisonPage, operationResult } from "./emulator.mjs";

const github = "https://github.com/apet97/clockify-ts-sdk";
const roles = { owner: "Owner", team_manager: "Team manager", project_manager: "Project manager", member: "Member", admin: "Admin" };
const html = (text) => String(text ?? "").replaceAll("&", "&amp;").replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const count = (n, label) => `${n.toLocaleString("en-US")} ${label}${n === 1 ? "" : "s"}`;
const sorted = values => [...new Set(values)].sort();
const hex = value => html(JSON.stringify(value));
const method = op => `<b class="method ${html(op.method)}">${html(op.method)}</b>`;
function source(url) {
    const target = new URL(url);
    if (!target.href.startsWith(github + "/")) throw new Error("Expected a public recording in this repository");
    return html(target.href);
}
function segment(value) {
    if (!/^[a-z0-9_][a-z0-9_.-]*$/i.test(value)) throw new Error("Unexpected page name");
    return value;
}
function page(title, version, base, body) {
    return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="description" content="Explore recorded Clockify API behavior by operation, role and workspace settings. Review each redacted request and response.">
<title>${html(title)} · Clockify115</title>
<link href="${base}site.css" rel="stylesheet">
<script defer src="${base}filter.js"></script>
</head><body>
<a href="#main" class="skip">Skip to content</a>
<header><nav aria-label="Documentation">
<a href="${base}" class="brand"><svg width="30" height="30" viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="9" fill="currentColor"/><path d="M22 10a8.5 8.5 0 1 0 0 12M16 11v5l4 2" fill="none" stroke="white" stroke-width="2.5" stroke-linecap="round"/></svg>Clockify115</a>
<span class="version">SDK ${html(version)}</span>
<a href="${base}" class="current">Behavior</a>
<a href="${base}../">TypeScript<span class="wide"> API</span></a>
<a href="${github}">GitHub ↗</a>
</nav></header><main id="main">${body}</main>
<footer>Clockify115 is an unofficial SDK. <a href="${github}/blob/main/docs/workspace-evidence.md">How the measurements work ↗</a></footer>
</body></html>`;
}
function select(name, all, entries) {
    return `<select aria-label="${all}" name="${name}"><option value="">${all}</option>${Object.entries(entries)
        .map(([k,v]) => `<option value="${html(k)}">${html(v)}</option>`).join("")}</select>`;
}
function filters(placeholder, choices, unit) {
    return `<form hidden data-unit="${unit}" role="search">
<label class="search"><svg width="18" height="18" viewBox="0 0 20 20" aria-hidden="true"><circle cx="8" cy="8" r="6"/><path d="m13 13 5 5"/></svg>
<input name="q" type="search" aria-label="${placeholder}" placeholder="${placeholder}" autocomplete="off"></label>
${choices}<button type="reset">Reset</button></form>
<output aria-live="polite"></output><p class="empty" hidden>No matches. Clear the search or change a filter.</p>`;
}
function index({ version, operations, settings, emulator }) {
    const byAction = operations.toSorted((a,b) => a.action.localeCompare(b.action, "en"));
    const methods = sorted(operations.map(op => op.method));
    const measured = operations.filter(op => op.cases.length).length;
    const form = filters("Search by action, path or operation ID",
        select("method", "All methods", Object.fromEntries(methods.map(m => [m,m]))) +
        select("kind", "All evidence", { measured: "Recorded cases", historical: "Historical scenarios", quirk: "Known quirks", missing: "No full context" }), "operation");
    const rows = byAction.map(op => {
        const kinds = [op.cases.length ? "measured" : "missing", op.historical.length && "historical", op.quirks.length && "quirk"].filter(Boolean);
        const label = op.cases.length ? count(op.cases.length, "case") :
            op.planDenial ? "Plan limit" : op.historical.length ? "Historical only" : "No cases";
        return `<a data-item data-method="${html(op.method)}" data-kind="${kinds.join(" ")}" data-query="${html(op.operationId)}" class="line" href="./${segment(op.action)}/">
<span class="action">${html(op.action)}</span>${method(op)}<code>${html(op.path)}</code>
<span class="evidence${op.cases.length ? "" : " muted"}">${label}</span><span class="go" aria-hidden="true">→</span></a>`;
    }).join("\n");
    return page("API behavior", version, "./", `<section class="intro"><div><p class="eyebrow">Operation reference</p>
<h1>API behavior</h1><p>See who could call each operation, which settings were active and what Clockify returned. Every observation links to a redacted recording.${emulator ? ' <a href="./emulator/">Check emulator agreement</a>' : ""}</p></div>
<dl class="metrics"><div><dt>Operations</dt><dd>${operations.length}</dd></div><div><dt>With cases</dt><dd>${measured}</dd></div><div><dt>Profiles</dt><dd>${Object.keys(settings).length}</dd></div></dl></section>
${form}<div class="catalog"><div class="line headings"><span>SDK action</span><span>Method</span><span>API path</span><span>Evidence</span></div>${rows}</div>`);
}

function facts(value) {
    const fields = Object.entries(value);
    if (!fields.length) return '<span class="muted">No entity fields</span>';
    return `<dl class="facts">${fields.map(([key, fact]) =>
        `<div><dt>${html(key)}</dt><dd>${hex(fact)}</dd></div>`).join("")}</dl>`;
}
function renderCases(op, names) {
    if (!op.cases.length && op.planDenial) return "";
    if (!op.cases.length) return '<p class="notice">No recorded case with full workspace settings. This leaves the operation unverified for a specific workspace.</p>';
    const profiles = sorted(op.cases.map(c => c.settingsId));
    const toolbar = filters("Find a field, value or reason",
        select("role", "All roles", roles) +
        select("status", "All results", { supported: "Supported", restricted: "Restricted" }) +
        select("profile", "All profiles", Object.fromEntries(profiles.map(id => [id, names[id]]))), "case");
    const rows = op.cases.toSorted((a,b) => names[a.settingsId].localeCompare(names[b.settingsId]) ||
        JSON.stringify(a.entity).localeCompare(JSON.stringify(b.entity)) || a.role.localeCompare(b.role));
    const items = rows.map(c => `<tr data-item data-role="${html(c.role)}" data-status="${html(c.status)}" data-profile="${html(c.settingsId)}">
<td data-label="Role">${html(roles[c.role])}</td>
<td data-label="Workspace"><a href="../settings/${segment(c.settingsId)}/">${html(names[c.settingsId])}</a>
<small>${html(c.plan)} · ${html(c.region)}</small>
${c.caller ? `<small><a href="${source(c.caller.url)}">Caller settings ↗</a></small><small>Owner policy <code>${html(c.ownerPolicy)}</code></small>` : ""}</td>
<td data-label="Entity">${facts(c.entity)}</td>
<td data-label="Outcome"><a class="result ${html(c.status)}" href="${source(c.source.url)}" aria-label="${html(c.status)}, open recording row ${html(c.source.row)}">${html(c.status)} ↗</a><small>HTTP ${html(c.http)} · row ${html(c.source.row)}</small>
${c.reason ? `<small>${html(c.reason)}</small>` : ""}</td></tr>`).join("\n");
    return `<h2>Recorded cases</h2><p>Open a profile for the exact settings. Each result links to the request made with that role’s API key. Row numbers start at zero. A caller profile shows the same request with the settings that role could read. A successful call can still return a filtered view of the data.</p>
${toolbar}<table><thead><tr><th>Role</th><th>Settings</th><th>Entity facts</th><th>Recording</th></tr></thead><tbody>${items}</tbody></table>`;
}
function history(op) {
    if (!op.historical.length) return "";
    const groups = Map.groupBy(op.historical, c => JSON.stringify([c.profile, c.scenario]));
    return `<h2>Historical scenarios</h2><p>These older requests lack a full settings profile. Each HTTP status links to the original scenario. A blank cell means there was no result for that role.</p>
${[...groups.values()].map(group => {
        const row = group[0];
        return `<article class="history"><div><h3>${html(row.scenario)}</h3>
<p>${html(row.description)}</p><small>Profile ${html(row.profile)} · ${html(row.plan)}</small></div>
<dl>${Object.entries(roles).filter(([role]) => role !== "admin" || group.some(item => item.role === role)).map(([role,label]) => {
            const c = group.find(item => item.role === role);
            return `<div><dt>${html(label)}</dt><dd>${c ? `<a href="${source(c.source.url)}">${html(c.http)} ↗</a>` : "—"}</dd></div>`;
        }).join("")}</dl></article>`;
    }).join("")}`;
}
function creationControls(creation) {
    if (!creation) return "";
    const items = creation.controls.map(c =>
        `<li>${html(roles[c.role])} · <code>${html(c.policy)}</code> · <strong>${html(c.status)}</strong>
${facts(c.entity)}
<a href="${source(c.disabled.url)}">Grant off ↗</a> · <a href="${source(c.enabled.url)}">Grant on ↗</a></li>`).join("");
    return `<details><summary>Team manager creation grant</summary>
<p>For a team manager, check the separate creation grant when creation is restricted.
For the roles below both positions gave the same result under the measured conditions.
The <a href="${source(creation.url)}">creation rule ↗</a> also requires a matching observation.</p>
<ul class="controls">${items}</ul></details>`;
}
function comparisonPath(field, pairs) {
    const name = `<code>${html(field)}</code>`;
    if (!pairs) return name;
    const observation = ({ value, http, source: link, savedSeconds, locked }) => {
        const duration = savedSeconds === undefined ? "" : ` · saved ${html(savedSeconds)} s`;
        const side = locked === undefined ? "" : ` · ${locked ? "locked" : "unlocked"} entry`;
        return `<a href="${source(link.url)}">${hex(value)}${side} · HTTP ${html(http)}${duration} · row ${link.row} ↗</a>`;
    };
    const items = pairs.map(({ role, control, observations }) =>
        `<li><strong>${html(roles[role])}</strong>${control === "cutoff" ? " · lock cutoff comparison, same settings" : ""}${observations.map(observation).join("")}</li>`);
    return `<details class="pair"><summary>${name}</summary><ul>${items.join("")}</ul></details>`;
}
function rules({ requirement, planDenial, limits, comparison, creation }) {
    if (!requirement) return "";
    const features = row => row.features.map(f => html(f.replaceAll("-", " "))).join(", ");
    const minimum = requirement.plan === "FREE" ? "No paid minimum established" :
        requirement.plan === "ENTERPRISE" ? "ENTERPRISE only" : html(requirement.plan) + " or higher";
    const conditions = (requirement.when ?? []).map(c =>
        `<li><code>${html(c.field)} = ${hex(c.value)}</code> requires ${html(c.plan)} for ${features(c)}.</li>`).join("");
    const planResponses = planDenial ? `<p>Clockify refused these trial requests because the
<a href="${source(planDenial.url)}">audit log requires Enterprise ↗</a>.
Role access on Enterprise remains unverified.</p>
<ul>${planDenial.responses.map(({ role, plan, http, source: link }) =>
        `<li><a href="${source(link.url)}">${html(roles[role])} · ${html(plan)} · HTTP ${html(http)} ↗</a></li>`).join("")}</ul>` : "";
    const exclusions = limits ? `<p>The <a href="${source(limits.url)}">documented role rule ↗</a> restricts these roles${limits.subject === "other" ? " for another person’s time only" : ""} when they have no additional grants. Each link opens a recorded denial.</p>
<ul>${limits.roles.map(({ actor, source: receipt }) => `<li><a href="${source(receipt.url)}">${html(roles[actor])} · HTTP 403 ↗</a></li>`).join("")}</ul>
<p>${html(limits.recovery)}</p>` : "";
    const { relevant, irrelevant, untested } = comparison;
    const paths = (label, fields) => fields.length ? `<dt>${label}</dt>
<dd>${fields.map(field => comparisonPath(field, comparison.pairs?.[field])).join(" ")}</dd>` : "";
    return `<section class="rules"><h2>Plan and permissions</h2>
<p><strong>${minimum}</strong> for ${features(requirement)}. <a href="${source(requirement.url)}">Plan evidence ↗</a></p>
${conditions ? `<ul>${conditions}</ul>` : ""}
${planResponses}
<p>Meeting a plan requirement alone does not establish access. Trial includes Pro features. Region controls routing.</p>
${exclusions}
<details><summary>Settings · ${relevant.length} relevant · ${irrelevant.length} irrelevant · ${untested.length} untested</summary>
<p>These comparisons apply to the action across the four base roles. The SDK can also ignore a difference for one role when that role’s controls agree, or account for a cutoff using the entry’s known lock state. Open a tested setting to compare the two recorded requests for each role shown. <a href="${source(comparison.url)}">Comparison evidence ↗</a></p>
<dl>${paths("Relevant", relevant)}${paths("Irrelevant", irrelevant)}${paths("Untested", untested)}</dl>
</details>${creationControls(creation)}</section>`;
}
function detail(version, op, names, emulator) {
    const quirks = op.quirks.length ? `<aside><h2>Known quirks</h2><ul>${op.quirks.map(q =>
        `<li>${html(q.text)} <a href="${source(q.url)}">Recording ↗</a></li>`).join("")}</ul></aside>` : "";
    return page(op.action, version, "../", `<a class="back" href="../">← All operations</a>
<h1 class="op">${html(op.action)}</h1>
<div class="endpoint">${method(op)}<code>${html(op.path)}</code></div>
<p>${html(op.summary)}</p><p class="operation-id">Operation ID <code>${html(op.operationId)}</code></p>
${rules(op)}${quirks}${operationResult(emulator, op.action)}${renderCases(op,names)}${history(op)}
<p class="notice">For a workspace decision, check <a href="${github}/blob/main/docs/capabilities.md">ws.can</a> with the caller’s current settings. Missing evidence leaves a question open.</p>`);
}
function profilePage({version, settings, operations, recordedSettings}, id, reference, names) {
    const normal = settings[reference];
    const current = settings[id];
    const keys = sorted([...Object.keys(current), ...Object.keys(normal)]);
    const value = (object, key) => Object.hasOwn(object,key) ? `<code>${hex(object[key])}</code>` : '<span class="muted">Unrecorded</span>';
    const compare = id !== reference;
    const diff = key => JSON.stringify(normal[key]) !== JSON.stringify(current[key]);
    const rows = keys.toSorted((a,b) => Number(diff(b)) - Number(diff(a))).map(key =>
        `<tr data-item data-kind="${diff(key) ? "changed" : "same"}">
<td data-label="Setting"><code>${html(key)}</code></td><td data-label="Value">${value(current,key)}</td>
${compare ? `<td data-label="Reference">${value(normal,key)}</td>` : ""}</tr>`).join("\n");
    const measured = operations.filter(op => op.cases.some(c => c.settingsId === id));
    const links = measured.map(op => `<a href="../../${segment(op.action)}/?profile=${segment(id)}">${html(op.action)}</a>`);
    const lead = compare
        ? `Compare these settings with <a href="../${segment(reference)}/">${html(names[reference])}</a>, the most frequently recorded profile. Differences appear first.`
        : "This is the most frequently recorded settings profile. The other profiles use it for comparison.";
    return page(names[id],version,"../../",`<a class="back" href="../../">← All operations</a>
<h1>${html(names[id])}</h1><code>${html(id)}</code><p>${lead} An unrecorded setting has no known value for that profile.</p>
${recordedSettings?.[id] ? `<p class="notice">To replay this older recording, include <code>recordedSettings: "${html(recordedSettings[id])}"</code> in the lookup context. Omit this field for current workspaces.</p>` : ""}
<details><summary>${count(measured.length, "operation")} measured here</summary><div class="profile-actions">${links.join(" ")}</div></details>
${filters("Find a workspace setting", compare ? select("kind","All settings",{changed:"Differences only",same:"Same value"}) : "", "setting")}
<table class="settings"><thead><tr><th>Setting</th><th>${html(names[id])}</th>${compare ? `<th>${html(names[reference])}</th>` : ""}</tr></thead><tbody>${rows}</tbody></table>`);
}

export function writeSite(reference, root) {
    const { settings, operations, version } = reference;
    const total = new Map();
    for (const {cases} of operations) for (const c of cases) {
        if (!Object.hasOwn(settings, c.settingsId) || !Object.hasOwn(roles,c.role)) throw new Error("Missing context");
        total.set(c.settingsId, (total.get(c.settingsId) ?? 0) + 1);
    }
    const ids = Object.keys(settings).sort();
    const names = Object.fromEntries(ids.map((id,i) => [id, `Profile ${String(i+1).padStart(2,"0")}`]));
    const baseline = ids.toSorted((a,b) => (total.get(b) ?? 0) - (total.get(a) ?? 0))[0];
    const write = (path, content) => {
        mkdirSync(path, {recursive:true});
        writeFileSync(join(path, "index.html"), content + "\n");
    };
    write(root, index(reference));
    if (reference.emulator) write(join(root, "emulator"), page("Emulator agreement", version, "../",
        comparisonPage(reference.emulator, { html, source, filters, select })));
    for (const op of operations) write(join(root, segment(op.action)), detail(version, op, names, reference.emulator));
    for (const id of ids) write(join(root,"settings",segment(id)), profilePage(reference,id,baseline,names));
    for (const file of ["site.css", "filter.js"]) copyFileSync(new URL(file,import.meta.url), join(root,file));
}
