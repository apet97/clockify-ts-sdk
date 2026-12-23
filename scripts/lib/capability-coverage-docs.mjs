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

// One column for each set of plans and regions with the same counts.
function coverageTable({ coverage: { recorded, heldOut, original } }) {
    const columns = [];
    for (const [name, cohort] of [["Original", original], ["Recorded", recorded], ["Held out", heldOut]]) {
        const groups = new Map();
        for (const { region, plan, ...counts } of cohort.rows) {
            const { observed, derived, derivedByRule, documented, inferred, unknown, inapplicableUnknown, addressableUnknown } = counts;
            if (inapplicableUnknown + addressableUnknown !== unknown || observed + derived + documented + inferred + unknown !== cohort.total) {
                throw new Error("Incomplete evidence counts for " + region + "/" + plan);
            }
            const cells = [observed, ...ruleCounts(derivedByRule, derived), documented, inferred, unknown, inapplicableUnknown, addressableUnknown];
            const key = JSON.stringify(cells);
            if (!groups.has(key)) groups.set(key, { cells: cells.map((count) => share(count, cohort.total)), plans: new Set(), regions: new Set() });
            groups.get(key).plans.add(plan);
            groups.get(key).regions.add(region);
        }
        const regions = new Set(cohort.rows.map((row) => row.region)).size;
        for (const group of groups.values()) {
            const scope = [...group.plans].join(", ") + (group.regions.size === regions ? "" : " (" + [...group.regions].join(", ") + ")");
            columns.push({ head: name + ": " + scope, cells: group.cells });
        }
    }
    const kinds = ["Observed", ...derivedHeaders, "Documented", "Inferred", "Unknown", "Unknown: not applicable", "Unknown: addressable"];
    return rows([
        ["Evidence", ...columns.map((column) => column.head)],
        ["---", ...columns.map(() => "---:")],
        ...kinds.map((kind, i) => [kind, ...columns.map((column) => column.cells[i])]),
    ]);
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
        ...(pending.length ? [pending.length + (pending.length === 1 ? " other path has" : " other paths have") + " no comparison here for any action. " +
            "[The paths and the reasons](./workspace-evidence.md#limits-of-the-settings-comparisons)."] : []),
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
            " questions per profile, across all actions and the four base roles. Admins and combined roles have separate checks below.",
        rows([["Set", "Profiles", "Questions"], ["---", "---:", "---:"],
            ["Recorded", recorded.profiles, number(recorded.total)], ["Held out", heldOut.profiles, number(heldOut.total)]]),
        "Each question counts once. Only **Observed** matches a recording. The **Derived** rows count refusals by rule. " +
            "**Unknown: not applicable** is a locked entry without a lock, or a Kiosk state that contradicts the settings. " +
            "Clockify was measured on the global region with a Trial plan. Other plans and regions replay the same inputs offline. " +
            "A column without a region list holds for every region.",
        coverageTable(report),
        "### Held-out requests",
        rows(table),
        "¹ The number of independent settings changes from the closest training profile, caller views included. " +
            "The two entry visibility flags count as one switch.",
        "The runs checked " + number(sum("distinctPredictions")) + " distinct predictions with the owner’s settings across four roles. " +
            "Each caller’s own settings added " + number(sum("callerOnly")) + (sum("callerOnly") === 1 ? " question. " : " questions. ") +
            "One request can check several predictions. API requests include setup, controls, unknowns and cleanup." +
            (sum("priorRequests") ? " The table excludes " + number(sum("priorRequests")) + " requests of earlier attempts." : "") +
            " [Full results](../spec/evidence/capability-coverage.json) · [Reproduce offline](./workspace-evidence.md#reproduce-the-coverage-comparison)",
        "Each row below counts distinct questions. **Unmeasured refusals** are derived answers outside the original checks. " +
            "**Impossible matches** are observations that need a locked entry in an unlocked workspace.",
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
        "The four roles use the owner’s settings. **Caller only** counts the extra answers from each caller’s view. " +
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
