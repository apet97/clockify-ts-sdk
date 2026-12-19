// Applies a reviewed plan with a durable SQLite journal. The crash test kills this process mid-write.
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

import { createClockifyClient } from "../../create-client.js";
import { createSQLitePlanJournal, type WorkspacePlan } from "../../plan.js";

const [baseUrl, workspaceId, userId, journalPath, planPath] = process.argv.slice(2) as [string, string, string, string, string];
const db = new DatabaseSync(journalPath);
db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA busy_timeout = 5000");
const client = createClockifyClient({ apiKey: "offline", baseUrl, retryPolicy: false });
const ws = client.workspace(workspaceId).withContext({ userId });
const plan = JSON.parse(readFileSync(planPath, "utf8")) as WorkspacePlan;
await ws.apply(plan, { budget: plan.counts.mutations, journal: createSQLitePlanJournal(db) });
process.stdout.write("finished\n");
