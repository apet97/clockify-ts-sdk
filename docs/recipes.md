# Integration recipes

Four jobs, from an empty directory to a working integration. Every TypeScript block is a slice of a compiled example in
[`wrapper/examples`](../wrapper/examples/README.md), and a test resolves every command, operation, tool and variable
named on this page.

Keys come from the environment or from the OS keychain. Try each recipe in a sandbox workspace first.

## Receive webhooks

Create the webhook, then receive its deliveries on your machine. Clockify delivers to public `https://` URLs only, so
put your own tunnel in front of the port.

```sh
clk115 webhooks events
clk115 webhooks create --name "New entries" --url https://hooks.example.com/clockify --event NEW_TIME_ENTRY
clk115 webhooks listen --webhook 64c777ddd3fcab07cfbb210c --forward http://localhost:3000/clockify
```

The handler checks the signing secret before it reads the body. Plug `receiver.node` or `receiver.fetch` into any
server.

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

Exercise it without Clockify, and catch up after an outage:

```sh
clk115 webhooks trigger NEW_TAG --webhook 64c777ddd3fcab07cfbb210c --data '{"id":"t1","name":"focus"}' --url http://localhost:3000/clockify
clk115 webhooks recover 64c777ddd3fcab07cfbb210c --forward http://localhost:3000/clockify --json
```

- A delivery that is not answered with a 2xx status is sent again, with a different `Idempotency-Key`. The key names an
  attempt, so recognise a repeated record by its own id.
- Clockify keeps its delivery log for 7 days. `recover` reads it, so run it at least weekly.

## Export every night

From the shell, one CSV or NDJSON file per day. One page holds at most 1,000 entries, and a warning says when it is full:

```sh
clk115 reports detailed --from 2026-01-01 --to 2026-01-01 --page-size 1000 --output csv > entries.csv
clk115 reports detailed --from 2026-01-01 --to 2026-01-01 --page-size 1000 --output ndjson --select timeentries > entries.ndjson
```

From code, every page of yesterday's detailed report as NDJSON:

```ts sdk-include=nightly-export.ts
const range = resolvePeriod(new Date(), "yesterday");
let exported = 0;
for (let page = 1; ; page += 1) {
    const report = await client.reports.detailed({
        workspaceId,
        ...range,
        timeZone: "UTC",
        detailedFilter: detailedFilter({ page, pageSize: PAGE_SIZE }),
    });
    const entries = detailedEntries(report);
    for (const entry of entries) console.log(JSON.stringify(entry));
    exported += entries.length;
    if (entries.length < PAGE_SIZE) break;
}
```

- The reports host reads a date range as wall-clock time in `timeZone`, or else in the user's own time zone.
- Free workspaces have a small hourly quota. Keep pages large and run one export at a time.
- On a schedule, keep the key in the scheduler's secret store and pass it as `CLOCKIFY_API_KEY`.

## Import in bulk

One JSON object per line. Every line is checked before the first request. A line is sent again only when a rate limit
refused it, which changed nothing.

```sh
echo '{"id":"row-1","operation":"timeEntries.create","body":{"start":"2026-01-05T09:00:00Z","end":"2026-01-05T10:00:00Z","description":"Planning"}}' > rows.ndjson
clk115 operations show timeEntries.create --json
clk115 batch @rows.ndjson --dry-run
clk115 batch @rows.ndjson --on-error continue > results.ndjson
```

An `unknown` outcome means that the entry may exist. Look for it before you send the row again. The compiled example
[`bulk-import.ts`](../wrapper/examples/bulk-import.ts) does that for you: it reads what is already there, skips it, and
can be run again after any failure. Rows with the same start, end and description count as one entry.

```ts sdk-include=bulk-import.ts
const listEntries = client.timeEntries.listForUser.bind(client.timeEntries);
const present = new Set<string>();
for await (const { timeInterval, description } of iterAll(listEntries, { workspaceId, userId, ...range })) {
    present.add(key(timeInterval?.start, timeInterval?.end, description));
}
```

## Connect an agent

The key goes to the OS keychain once. No host configuration holds it.

```sh
npm install -g @apet97/clockify-cli-115 @apet97/clockify-mcp-115
clk115 auth login
claude mcp add clockify -- clk115 auth exec -- clockify115-mcp
clk115 skill install
```

- Give an agent that only reports a server that cannot write: set `CLOCKIFY_MCP_READ_ONLY=true`.
- Writes to business data, people and money need a preview and a confirmation token. The agent shows the preview; a
  person decides.
- In Claude Code the skills and the server also come as one plugin, from the marketplace file in this repository.
- Other hosts: [host compatibility](./mcp-host-compatibility.md). Self-hosted HTTP: [remote operations](./mcp-remote-operations.md).
