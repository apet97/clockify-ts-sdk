const number = n => n.toLocaleString("en-US");
const share = (part, all) => number(part) + " (" + (100 * part / all).toFixed(2) + "%)";
const rows = records => records.map(values => "| " + values.join(" | ") + " |").join("\n");

const roleNames = { admin: "Admin", "project_manager+team_manager": "Team manager and project manager" };

const ruleNames = { "disabled-module": "disabled feature", "refused-role": "refused role", "required-field": "required field",
    "entry-policy": "entry policy" };
const derivedHeaders = Object.values(ruleNames).map((name) => "Derived: " + name);
function ruleCounts(derivedByRule, derived) {
    const counts = Object.keys(ruleNames).map((rule) => derivedByRule[rule]);
    if (Object.keys(derivedByRule).length !== counts.length || counts.reduce((a, b) => a + b, 0) !== derived) {
        throw new Error("Incomplete counts by derived rule");
    }
    return counts;
}

function coverageTable({ coverage: { recorded, heldOut, original } }) {
    const table = [
        ["Questions", "Plan", "Region", "Before", "Observed", ...derivedHeaders, "Documented", "Inferred", "Unknown",
            "Unknown: not applicable", "Unknown: addressable"],
        ["---", "---", "---", ...Array(7 + derivedHeaders.length).fill("---:")],
    ];
    for (const [name, cohort] of [["Original", original], ["Recorded", recorded], ["Held out", heldOut]]) {
        const groups = new Map();
        for (const { region, plan, ...counts } of cohort.rows) {
            const { before, observed, derived, derivedByRule, documented, inferred, unknown, inapplicableUnknown, addressableUnknown } = counts;
            if (inapplicableUnknown + addressableUnknown !== unknown || observed + derived + documented + inferred + unknown !== cohort.total) {
                throw new Error("Incomplete evidence counts for " + region + "/" + plan);
            }
            const cells = [before, observed, ...ruleCounts(derivedByRule, derived), documented, inferred, unknown, inapplicableUnknown, addressableUnknown];
            const key = JSON.stringify([plan, cells]);
            if (!groups.has(key)) groups.set(key, { plan, cells, regions: [] });
            groups.get(key).regions.push(region);
        }
        const plans = [...new Set(cohort.rows.map((row) => row.plan))];
        const ordered = [...groups.values()].sort((a, b) => plans.indexOf(a.plan) - plans.indexOf(b.plan));
        for (const { plan, cells, regions } of ordered) {
            table.push([name, plan, regions.join(", "), ...cells.map((count) => share(count, cohort.total))]);
        }
    }
    return rows(table);
}

function actorTable(runs) {
    return rows([
        ["Caller", "Profile", "Changes from nearest profile", "API requests", "Measured requests", "Observed", "Derived", "Documented", "Inferred", "Unknown", "Mismatches"],
        ["---", "---", ...Array(9).fill("---:")],
        ...runs.map((r) => [roleNames[r.actor], "[" + r.label + "](../" + r.source + ")",
            ...[r.distance, r.requests, r.probes, r.observed, r.derived, r.documented, r.inferred, r.unknown, r.errors].map(number)]),
    ]);
}

function comparisonNotes({ observedActions, withoutCurrentEvidence, paths }) {
    const pending = [];
    const classified = [];
    for (const [path, { relevant, irrelevant, untested }] of Object.entries(paths)) {
        const name = "`" + path + "`";
        if (untested === observedActions) pending.push(name);
        else classified.push([name, relevant, irrelevant, untested]);
    }
    return [
        "### Settings comparisons",
        "Each row counts actions among the " + observedActions + " with current role observations. The other " +
            withoutCurrentEvidence.length + " catalog actions lack a controlled settings comparison. " +
            "The [action table](../spec/evidence/capability-settings.json) links each classification to its evidence.",
        rows([["Setting", "Relevant", "Irrelevant", "Untested"], ["---", "---:", "---:", "---:"], ...classified]),
        ...(pending.length ? ["The following " + pending.length + " paths remain untested for every action. " +
            "See [limits of the comparisons](./workspace-evidence.md#limits-of-the-settings-comparisons) for the reasons.",
        pending.join(", ") + "."] : []),
    ];
}

function coverageNotes(report) {
    const { coverage: { recorded, heldOut, original }, panel, validation, actorValidation } = report;
    const admins = actorValidation.filter((r) => r.actor === "admin");
    const sum = key => validation.reduce((n, r) => n + r[key], 0);
    const evidence = (r) => [r.distinctObserved, ...ruleCounts(r.distinctDerivedByRule, r.distinctDerived), r.distinctDocumented, r.distinctInferred,
        r.unmeasuredDerived, r.impossiblePredictions, r.errors];
    const questions = [
        ["Profile", "Changes from the reference", "Owner", "Team manager", "Project manager", "Member", "Caller only"],
        ["---", "---", "---:", "---:", "---:", "---:", "---:"],
        ...validation.map(({ label, changes, distinctPredictionsByRole: counts, callerOnly }) => [
            label.toUpperCase(), Object.entries(changes).map(([k, v]) => "`" + k + "=" + JSON.stringify(v) + "`").join(", "),
            ...[counts.owner, counts.team_manager, counts.project_manager, counts.member, callerOnly].map(number),
        ]),
    ];
    const table = [
        ["Profile", "Changes from nearest profile¹", "API requests", "Predicted requests", "Supported", "Restricted", "Mismatches"],
        ["---", "---:", "---:", "---:", "---:", "---:", "---:"],
        ...validation.map(r => ["[" + r.label.toUpperCase() + "](../" + r.primary + ")",
            ...[r.minimumActorDistance, r.requests, r.predicted, r.supported, r.restricted, r.errors].map(number)]),
        ["Total", "—", ...["requests", "predicted", "supported", "restricted", "errors"].map(k => number(sum(k)))],
    ];
    return [
        "The original " + number(original.total) + " questions use their recorded settings. The panel asks " + number(panel.questions) +
            " questions per profile across all actions and the four base roles. Admins and combined roles have separate checks below.",
        rows([["Set", "Profiles", "Questions"], ["---", "---:", "---:"],
            ["Recorded", recorded.profiles, number(recorded.total)], ["Held out", heldOut.profiles, number(heldOut.total)]]),
        "**Before** counts all known answers in SDK 0.11.0. For current coverage, read **Observed** through **Unknown**. " +
            "Each question counts once. Only **Observed** matches a recording. The **Derived** columns count refusals by rule.",
        "**Unknown** splits into impossible inputs (conflicting Kiosk state or a locked entry without a lock) and addressable gaps. " +
            "Clockify measurements used global Trial. Other plans and regions replay the same inputs offline.",
        coverageTable(report),
        "### Held-out requests",
        rows(table),
        "¹ Count independent settings changes from the closest training profile, including caller views. The two entry visibility flags count as one switch.",
        "The runs checked " + number(sum("distinctPredictions")) + " distinct predictions using the owner’s settings across four roles. " +
            "Each caller also used their own settings. This added " + number(sum("callerOnly")) + (sum("callerOnly") === 1 ? " question." : " questions."),
        "One request can check several predictions. API totals include setup, controls, unknowns and cleanup." +
            (sum("priorRequests") ? " The table excludes " + number(sum("priorRequests")) + " requests in earlier attempts." : "") +
            " [Full results](../spec/evidence/capability-coverage.json) · [Reproduce offline](./workspace-evidence.md#reproduce-the-coverage-comparison)",
        "Each row counts distinct questions. **Unmeasured refusals** are derived answers outside the original checks. " +
            "**Impossible matches** are observations that would require a locked entry in an unlocked workspace.",
        rows([
            ["Profile", "Observed", ...derivedHeaders, "Documented", "Inferred", "Unmeasured refusals", "Impossible matches", "Mismatches"],
            ["---", ...Array(6 + derivedHeaders.length).fill("---:")],
            ...validation.map((r) => [r.label.toUpperCase(), ...evidence(r).map(number)]),
            ["Total", ...validation.map(evidence).reduce((total, counts) => total.map((n, i) => n + counts[i])).map(number)],
        ]),
        "### Admin and combined-role validation",
        "The admin matched the owner’s HTTP status on all " +
            number(admins.reduce((n, r) => n + r.ownerPairs, 0)) + " paired requests across " + admins.length +
            " runs. Each run checks the caller’s reference questions. Unknown answers make no prediction.",
        actorTable(actorValidation),
        "### Held-out questions by role",
        "The four roles use the owner’s settings. **Caller only** counts additional answers from each caller’s view. " +
            "Changes compare the owner’s view with the [reference settings](../" + report.referenceProfile + ").",
        rows(questions),
        ...comparisonNotes(report.settings),
    ].join("\n\n");
}

export function withCoverage(source, report) {
    const start = "<!-- capability-coverage:start -->", end = "<!-- capability-coverage:end -->";
    const parts = source.split(start);
    const tail = parts[1]?.split(end);
    if (parts.length !== 2 || tail?.length !== 2 || parts[0].includes(end)) throw new Error("Expected a single coverage section");
    return parts[0] + start + "\n\n" + coverageNotes(report) + "\n\n" + end + tail[1];
}
