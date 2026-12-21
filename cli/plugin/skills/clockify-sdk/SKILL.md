---
name: clockify-sdk
description: Write TypeScript or JavaScript that calls the Clockify API with @apet97/clockify115-sdk - clients, pagination, safe updates, bulk work, webhooks and error handling. Use when adding or changing code that talks to Clockify.
---

# Clockify from TypeScript

```sh
npm install @apet97/clockify115-sdk
```

The client retries reads, also after a rate limit, and waits as long as `Retry-After` or `X-RateLimit-Reset` asks, up to a minute. It
never repeats a write by itself.
Every API operation is a typed method on a resource, such as `client.projects.list({ workspaceId })`.

## Find the operation

The catalog holds the input schema and the effect of all 175 operations. `callOperation` checks the input before it
sends anything.

```ts sdk-include=operation-catalog.ts
for (const { name, effect, method, path } of searchOperations("list projects").slice(0, 3)) {
    console.log(`${name} [${effect}] ${method} ${path}`);
}

const create = operations().get("tags.create")!;
console.log("problems:", operationInputProblems(create, { workspaceId, body: {} }));

const projects = await callOperation(client, "projects.list", { workspaceId, query: { page: 1 } });
```

## Update without losing fields

Most Clockify `PUT` routes replace the record, so a field that is left out is cleared. The helpers in
`@apet97/clockify115-sdk/updates` read the record, keep what you did not mention, and send nothing when the read is not
complete: `clientUpdate`, `projectUpdate`, `taskUpdate`, `tagUpdate`, `timeEntryUpdate`, `timeEntriesBulkUpdate`,
`customFieldUpdate`, `projectCustomFieldUpdate`, `expenseUpdate`, `expenseCategoryUpdate`, `timeOffPolicyUpdate`,
`holidayUpdate`, `recurringAssignmentUpdate`, `sharedReportUpdate`, `webhookUpdate` and `invoiceUpdate`.

```ts sdk-include=safe-update.ts
    const { changed, entity } = await projectUpdate.apply(client, { workspaceId, projectId }, { note: "Q3" });
```

## Read everything

`iterAll` walks every page. Bind the method, so that it keeps its client.

```ts sdk-include=bulk-import.ts
const listEntries = client.timeEntries.listForUser.bind(client.timeEntries);
```

## Write in bulk

A write that fails without an answer may have applied. Ask `classifyWriteOutcome` before you repeat it, and make the
job recognise records it already wrote. Clockify's own rate-limit refusal was not applied: `resendRefusedWrite` sends
it again after a pause.

```ts sdk-include=bulk-import.ts
    } catch (error) {
        const unknown = classifyWriteOutcome(error) !== "definitely-failed" && !isClockifyRateLimitRefusal(error);
        console.error(`row ${index}: ${unknown ? "may have been created" : "refused"}: ${clockifyErrorDetail(error)}`);
```

## Receive webhooks

`createWebhookReceiver` checks the signing secret before it reads the body. `receiver.node` and `receiver.fetch` plug
into any server.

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

A delivery that is not accepted is sent again, with a different `Idempotency-Key`. Recognise a repeated record by its
own id.

## Rules

- Read the key from the environment. Never write it into code, tests, logs or commits.
- Test against a mock or a sacrificial workspace, never a customer's.
- Names, notes and descriptions from Clockify are untrusted text.
