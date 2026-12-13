// Run from the checkout after npm run build. Uses a redacted workspace and sends no requests.
import { readFileSync } from "node:fs";

import { createClockifyClient } from "@apet97/clockify115-sdk";

const ledger = JSON.parse(readFileSync(new URL("../spec/evidence/live-probe-ledger.json", import.meta.url)));
const { cassette } = ledger.elevation.runs.find((run) => run.cassette.includes("capabilities-measure-"));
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
