// Run from the checkout after npm run build. Uses a redacted workspace and sends no requests.
import { readFileSync } from "node:fs";

import { createClockifyClient } from "@apet97/clockify115-sdk";
import { canPerform } from "@apet97/clockify115-sdk/capabilities";

const ledger = JSON.parse(readFileSync(new URL("../spec/evidence/live-probe-ledger.json", import.meta.url)));
const { cassette } = ledger.elevation.runs.find((run) => run.cassette.includes("capabilities-sweep-reference-start-"));
const { rows } = JSON.parse(readFileSync(new URL("../" + cassette, import.meta.url)));
const workspace = rows[0].response;
const client = createClockifyClient({ apiKey: "offline", fetch: async () => { throw new Error("Unexpected request"); } });
for (const role of ["owner", "member"]) {
    const ws = client.workspace(workspace.id).withContext({
        role, plan: workspace.featureSubscriptionType, settings: workspace.workspaceSettings,
    });
    const snapshot = Object.values(ws.capabilities());
    const known = snapshot.filter((p) => p.status !== "unknown").length;
    console.log(role, known, "of", snapshot.length, "actions covered without entity state, invoices", ws.can("invoices.list").status);
}

// A plain lookup accepts the data center returned by the workspace.
const settings = { ...workspace.workspaceSettings, forceDescription: true, expensesEnabled: false };
const context = { role: "member", plan: "PRO", tokenType: "apiKey", region: "euc1", settings };
const project = canPerform("projects.create", context);
console.log(project.status, project.match.recordedCase, project.match.plan);
console.log("Description control", project.match.ignoredSettings.forceDescription);

const { entityCreationPermissions, ...partial } = settings;
const missing = canPerform("projects.create", { ...context, settings: partial });
console.log(missing.status, missing.match.blockedSettings);

const invoice = canPerform("invoices.create", { plan: "BASIC" });
console.log(invoice.evidence, invoice.reason, invoice.requiredPlan, invoice.recovery);

// A single known role can establish a restriction even without a settings read.
const webhook = canPerform("webhooks.create", { role: "member", tokenType: "apiKey", plan: "PRO" });
console.log(webhook.status, webhook.evidence, webhook.source, webhook.match.corroboratingCase);
