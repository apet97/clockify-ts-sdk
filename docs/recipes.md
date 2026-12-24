# Integration recipes

Four jobs, from an empty directory to a working integration. Each TypeScript block is a slice of a compiled example in
[`wrapper/examples`](../wrapper/examples/README.md). Keys come from the environment or the OS keychain. Try each recipe
in a sandbox workspace first.

## Receive webhooks

Create the webhook, then receive its deliveries on your machine. Clockify delivers to public `https://` URLs only, so
put your own tunnel in front of the port.

```sh
clk115 webhooks events
clk115 webhooks create --name "New entries" --url https://hooks.example.com/clockify --event NEW_TIME_ENTRY
clk115 webhooks listen --webhook 64c777ddd3fcab07cfbb210c --forward http://localhost:3000/clockify
```

The handler checks the signing secret before it reads the body. Use `receiver.node` or `receiver.fetch` in any server.

```ts sdk-include=webhook-express.ts
export const receiver = createWebhookReceiver({
    expectedToken: token,
    handlers: {
        NEW_TIME_ENTRY: (entry) => console.log("new entry:", entry.id, entry.timeInterval.start),
        TIMER_STOPPED: (entry) => console.log("timer stopped:", entry.id),
    },
    onUnhandled: ({ event }) => console.log("no handler for", event),
    onError: (error) => console.error("delivery failed:", error),
});
```

Test it without Clockify, and recover after an outage:

```sh
clk115 webhooks trigger NEW_TAG --webhook 64c777ddd3fcab07cfbb210c --data '{"id":"t1","name":"focus"}' --url http://localhost:3000/clockify
clk115 webhooks recover 64c777ddd3fcab07cfbb210c --forward http://localhost:3000/clockify --json
```

- Clockify sends a delivery again if the answer is not 2xx, with a different `Idempotency-Key`. The key names an
  attempt, so identify a repeated record by its ID.
- Clockify documents four repeats: 12 seconds after the failure, then 10 minutes, 30 minutes and 72 hours later. After an
  outage of more than about 40 minutes, do not wait three days: run `recover --status RETRYING`.
- Without `--status`, `recover` lists only the deliveries that Clockify gave up (`FAILED`). Clockify keeps its delivery log
  for 7 days, so run `recover` for both states within that time.

## Export every night

The export holds the entries of everybody whose time the key may see, not only those of the key's owner. An owner and an
admin see everybody. For another role, the setting "Whose time and expenses can this role see" can narrow it.

From the shell, one CSV file per day. One page holds at most 1,000 entries, and a warning says when it is full:

```sh
clk115 reports detailed --period yesterday --page-size 1000 --output csv > entries.csv
```

From code, every page of yesterday's detailed report as NDJSON:

```ts sdk-include=nightly-export.ts
// "Yesterday" is the day before today in the account's time zone, as for clk115. resolvePeriod counts days in UTC.
const { settings } = await client.users.getCurrentUser();
const timeZone = settings?.timeZone ?? "UTC";
const range = resolvePeriod(new Date(`${dayIn(new Date(), timeZone)}T12:00:00Z`), "yesterday");
let exported = 0;
for (let page = 1; ; page += 1) {
    const report = await client.reports.detailed({
        workspaceId,
        ...range,
        timeZone,
        detailedFilter: detailedFilter({ page, pageSize: PAGE_SIZE }),
    });
    const entries = detailedEntries(report);
    for (const entry of entries) console.log(JSON.stringify(entry));
    exported += entries.length;
    if (entries.length < PAGE_SIZE) break;
}
```

- The reports host reads a date range as wall-clock time in `timeZone`, or else in the time zone of the user.
- A role that may not see amounts gets a 403. `runTimeReport` from `@apet97/clockify115-sdk/reports` then asks again without
  them, as the CLI does.
- A Free workspace has 30 requests an hour. Keep pages large and run one export at a time.
- On a schedule, keep the key in the scheduler's secret store and pass it as `CLOCKIFY_API_KEY`.

## Import in bulk

Give one JSON object per line. The CLI checks each line before the first request. It sends a line again only if a rate
limit refused it, which changed nothing. Give `"billable":true` for time that you invoice: without it, the entry is not
billable, also on a billable project.

```sh
echo '{"id":"row-1","operation":"timeEntries.create","body":{"start":"2026-01-05T09:00:00Z","end":"2026-01-05T10:00:00Z","description":"Planning"}}' > rows.ndjson
clk115 operations show timeEntries.create --json
clk115 batch @rows.ndjson --dry-run
clk115 batch @rows.ndjson --on-error continue > results.ndjson
```

After an `unknown` outcome the entry can exist: look for it before you send the row again. The compiled example
[`bulk-import.ts`](../wrapper/examples/bulk-import.ts) reads the existing entries and skips them, so you can run it again
after a failure. Rows with the same start, end and description count as one entry. Clockify keeps whole seconds, so the
example compares whole seconds. A row whose end was corrected after the import is not sent, because its hours would count
twice: the example prints the end that the entry has, and you correct the entry in Clockify. A row with another start or
description is a new entry.

```ts sdk-include=bulk-import.ts
// Clockify reads the bounds of this list in the time zone of the key's owner. These bounds hold the rows in every time zone.
const range = entryListBounds({
    start: new Date(Math.min(...times)).toISOString(),
    end: new Date(Math.max(...times)).toISOString(),
});
const { id: userId } = await client.users.getCurrentUser();
const listEntries = client.timeEntries.listForUser.bind(client.timeEntries);
// The ends of the entries with the same start and description. A row whose end was corrected finds its old entry here.
const ends = new Map<string, string[]>();
const add = (key: string, end: string) => ends.set(key, [...(ends.get(key) ?? []), end]);
for await (const { timeInterval, description } of iterAll(listEntries, { workspaceId, userId, ...range })) {
    if (timeInterval.end) add(work(timeInterval.start, description), timeInterval.end);
}
```

## Connect an agent

Put the key in the OS keychain one time. No host configuration holds it.

```sh
npm install -g @apet97/clockify115-cli @apet97/clockify115-mcp
clk115 auth login
claude mcp add clockify -- clk115 auth exec -- clockify115-mcp
clk115 skill install
```

Until 1.0.0 is released, npm has SDK 0.14.0, CLI 0.2.0 and MCP 0.2.0, while this page describes `main`: to install `main`, run `npm ci && make sdk-codegen && npm run build && npm pack -w wrapper -w cli -w mcp` in a checkout, then `npm install` the `.tgz` files (with `-g` for the CLI or MCP server, together with the SDK file).

- Give an agent that only reports a server that cannot write: set `CLOCKIFY_MCP_READ_ONLY=true`.
- Routine writes run in one call: for example logging or fixing time, and changes to projects, tasks, tags, clients, group
  members and a person's working hours. Other writes, such as money, approvals, time off, schedules, webhooks, roles and
  deletes, need a preview and a confirmation token. The agent gets the token, so the token does not prove that a person
  agreed.
- Before a delete or a privileged write, such as a role change, a host that can show a question asks you. Claude Code can.
  Nothing is sent unless you accept. For the other writes, and in a host that cannot ask, the permission prompt of the
  host is the only control: do not allow `clockify_tools_write` permanently.
- For Claude Code, one plugin takes the place of the last two lines of the block: it has the skills and starts the server
  that you installed. In Claude Code, run `/plugin install clockify115 --marketplace apet97/clockify-ts-sdk`.
- Other hosts: [host compatibility](./mcp-host-compatibility.md). Self-hosted HTTP: [remote operations](./mcp-remote-operations.md).
