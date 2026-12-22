// Merges the plan answers of drift reports into spec/evidence/plan-free-20261222.json, the source of the FREE answers of
// the SDK's plan guard and the twin:  node scripts/drift/plan-evidence.mjs <drift-report.json>...
// Run node scripts/generate-capabilities.mjs after it. That stops where spec/model/plans.json contradicts a recording.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const EVIDENCE = new URL("../../spec/evidence/plan-free-20261222.json", import.meta.url);

/** refused: 403 on the owner's own request, or a sentence about the plan or a permission. The owner of a paid workspace gets neither. */
const outcomeOf = ({ status, message }) => status < 300 ? "answered" :
    status === 403 || status === 402 || /\b(?:plan|permission)\b/i.test(message ?? "") ? "refused" : "other";

/** The evidence with the answers of one report: a request that it already holds takes the newer answer in its place. */
export function mergeReport(evidence, report) {
    if (report.workspace?.plan !== evidence.context.featureSubscriptionType) {
        throw new Error(`the report is of plan ${report.workspace?.plan}, not ${evidence.context.featureSubscriptionType}`);
    }
    const rows = [...evidence.rows];
    for (const { action, condition, method, path, request, status, code, message } of report.planAnswers?.rows ?? []) {
        const when = condition && Object.fromEntries(condition.split(", ").map((part) => part.split(" = "))
            .map(([field, value]) => [field, value === "true" ? true : value]));
        const row = {
            case: action, ...(when && { when }), role: "owner", method, path, request, status,
            ...(status >= 400 && { response: { code, message } }), outcome: outcomeOf({ status, message }), at: report.startedAt,
        };
        const key = (each) => JSON.stringify([each.case, each.when]);
        const index = rows.findIndex((each) => key(each) === key(row));
        if (index < 0) rows.push(row);
        else if (rows[index].at < row.at) rows[index] = row;
    }
    return { ...evidence, ...(report.rateLimit && { rateLimit: report.rateLimit }), rows };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const before = JSON.parse(readFileSync(EVIDENCE, "utf8"));
    const after = process.argv.slice(2).map((file) => JSON.parse(readFileSync(file, "utf8"))).reduce(mergeReport, before);
    writeFileSync(EVIDENCE, JSON.stringify(after, null, 1) + "\n");
    console.log(`${before.rows.length} rows before, ${after.rows.length} after`);
}
