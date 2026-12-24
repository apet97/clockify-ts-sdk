import { readFileSync } from "node:fs";

import { createClockifyClient, iterAll } from "@apet97/clockify115-sdk";
import { entryListBounds } from "@apet97/clockify115-sdk/dates";
import { classifyWriteOutcome, clockifyErrorDetail, isClockifyRateLimitRefusal } from "@apet97/clockify115-sdk/errors";
import { resendRefusedWrite } from "@apet97/clockify115-sdk/write-outcome";

interface Row {
    readonly start: string;
    readonly end: string;
    readonly description: string;
    readonly projectId?: string;
    /**
     * Without it, Clockify saves the entry as not billable, also on a billable project. The exception is a member's own
     * entry where only administrators may change the flag: it takes the flag of the project.
     */
    readonly billable?: boolean;
}

const [file] = process.argv.slice(2).filter((argument) => !argument.startsWith("--"));
const apply = process.argv.includes("--apply");
const apiKey = process.env.CLOCKIFY_API_KEY;
const workspaceId = process.env.CLOCKIFY_WORKSPACE_ID;
if (!apiKey || !workspaceId || !file) {
    console.error("Set CLOCKIFY_API_KEY + CLOCKIFY_WORKSPACE_ID and pass an NDJSON file. Add --apply to write.");
    process.exit(1);
}
const environment = process.env.CLOCKIFY_BASE_URL;
const client = createClockifyClient({ apiKey, ...(environment && { environment }) });

const rows = readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as Row);
// Clockify cuts off the parts of a second, so a row matches its entry by whole seconds.
const seconds = (time: string | null | undefined) => Math.floor(Date.parse(time ?? "") / 1000);
const key = (start: string, end: string | null | undefined, description: string | null) =>
    JSON.stringify([seconds(start), seconds(end), description ?? ""]);

const times = rows.flatMap(({ start, end }) => [Date.parse(start), Date.parse(end)]);
// Clockify reads the bounds of this list in the time zone of the key's owner. These bounds hold the rows in every time zone.
const range = entryListBounds({
    start: new Date(Math.min(...times)).toISOString(),
    end: new Date(Math.max(...times)).toISOString(),
});
const { id: userId } = await client.users.getCurrentUser();
const listEntries = client.timeEntries.listForUser.bind(client.timeEntries);
const present = new Set<string>();
for await (const { timeInterval, description } of iterAll(listEntries, { workspaceId, userId, ...range })) {
    present.add(key(timeInterval.start, timeInterval.end, description));
}

for (const [index, row] of rows.entries()) {
    if (present.has(key(row.start, row.end, row.description))) {
        console.log(`row ${index}: already there`);
        continue;
    }
    if (!apply) {
        console.log(`row ${index}: would be created`);
        continue;
    }
    try {
        // Clockify's own rate-limit refusal is not applied, so it is sent again after a pause; nothing else is.
        const { id } = await resendRefusedWrite(() => client.timeEntries.create({ workspaceId, body: row }));
        present.add(key(row.start, row.end, row.description));
        console.log(`row ${index}: created ${id}`);
    } catch (error) {
        const unknown = classifyWriteOutcome(error) !== "definitely-failed" && !isClockifyRateLimitRefusal(error);
        console.error(`row ${index}: ${unknown ? "may have been created" : "refused"}: ${clockifyErrorDetail(error)}`);
        console.error("Run the same file again: rows that are already there are skipped.");
        process.exit(1);
    }
}
