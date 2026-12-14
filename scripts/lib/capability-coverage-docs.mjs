// Render the two cohorts side by side. The live score counts requests only
// once, even when they can answer several variants of the same question.
const number = n => n.toLocaleString("en-US");
const share = (part, all) => number(part) + " (" + (100 * part / all).toFixed(2) + "%)";
const rows = records => records.map(values => "| " + values.join(" | ") + " |").join("\n");

export function coverageTable({ coverage: { recorded, heldOut, original } }) {
    const table = [
        ["Region", "Plan", "Original before", "Original after", "Recorded before", "Recorded after", "Held out before", "Held out after"],
        ["---", "---", "---:", "---:", "---:", "---:", "---:", "---:"],
    ];
    for (const { region, plan } of recorded.rows) {
        const line = [region, plan];
        for (const cohort of [original, recorded, heldOut]) {
            const row = cohort.rows.find(r => r.plan === plan && r.region === region);
            if (!row) throw new Error("Missing comparison for " + region + "/" + plan);
            line.push(share(row.before, cohort.total), share(row.after, cohort.total));
        }
        table.push(line);
    }
    return rows(table);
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

export function coverageNotes(report) {
    const { coverage: { recorded, heldOut, original }, panel, validation } = report;
    const sum = key => validation.reduce((n, r) => n + r[key], 0);
    const questions = [
        ["Profile", "Changes from the reference", "Owner", "Team manager", "Project manager", "Member", "Caller only"],
        ["---", "---", "---:", "---:", "---:", "---:", "---:"],
        ...validation.map(({ label, changes, distinctPredictionsByRole: counts, callerOnly }) => [
            label.toUpperCase(), Object.entries(changes).map(([k, v]) => "`" + k + "=" + JSON.stringify(v) + "`").join(", "),
            ...[counts.owner, counts.team_manager, counts.project_manager, counts.member, callerOnly].map(number),
        ]),
    ];
    const table = [
        ["Profile", "Nearest training profile¹", "API requests", "Predicted requests", "Supported", "Restricted", "Mismatches"],
        ["---", "---:", "---:", "---:", "---:", "---:", "---:"],
        ...validation.map(r => ["[" + r.label.toUpperCase() + "](../" + r.primary + ")",
            ...[r.minimumActorDistance, r.requests, r.predicted, r.supported, r.restricted, r.errors].map(number)]),
        ["Total", "—", ...["requests", "predicted", "supported", "restricted", "errors"].map(k => number(sum(k)))],
    ];
    return [
        "The original " + number(original.total) + " questions use each recording’s own settings. The wider panel asks " +
            number(panel.questions) + " distinct action, role and target questions on every profile. It includes a question for every operation and role, even where the SDK has no observation.",
        "The recorded column covers " + recorded.profiles + " settings profiles (" + number(recorded.total) +
            " questions). The held-out column covers " + heldOut.profiles + " new profiles (" + number(heldOut.total) +
            " questions). Each cell shows the number and share of answers other than `unknown`. Before uses SDK 0.11.0 and after uses SDK 0.12.0.",
        coverageTable(report),
        "The live checks used the global Trial workspace. Other plans and regions in the table are offline comparisons of the same inputs. Enterprise loses the documented audit exclusion and has no observed audit permission.",
        rows(table),
        "¹ The minimum number of independent settings changes from any training profile, including the settings returned to each caller. Fields controlled by one switch count once, including the two flags for entry visibility.",
        "The completed runs checked " + number(sum("distinctPredictions")) + " distinct predictions using the owner’s settings across all four roles. " +
            "Each caller also used their own settings. This added " + number(sum("callerOnly")) + (sum("callerOnly") === 1 ? " question. " : " questions. ") +
            "Every predicted request counts once even when it also checks a role-only answer or a different caller view. " +
            "API requests include controls, setup, cleanup and calls where the SDK abstained. " +
            (sum("priorRequests") ? "An additional " + number(sum("priorRequests")) + " requests in earlier attempts are excluded from the table. Each interrupted section required a fresh comparison. " : "") +
            "See the [full results](../spec/evidence/capability-coverage.json) and [reproduction steps](./workspace-evidence.md#reproduce-the-coverage-comparison).",
        "The four role columns use the owner’s workspace settings. **Caller only** counts additional questions answered using the settings returned to the individual caller. " +
            "The changes use the owner’s [reference settings](../" + report.referenceProfile + ") and the owner’s response for each profile. " +
            "A single switch can change multiple fields.",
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
