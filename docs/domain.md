# Domain types

`@apet97/clockify115-sdk/domain` validates values and gives them distinct TypeScript types. It adds no runtime dependency. The values are numbers and strings, so serialization loses nothing; after you parse JSON, validate again. The 175 generated operations keep their own types.

Run `node examples/domain.mjs` from a built checkout. It rounds 4,050 seconds to a quarter hour, logs 4,500 seconds to a local testkit workspace and calculates a quote of USD 15.43.

## Money

```ts
import {
    majorToMinor, minorToMajor, minorUnits, parseMajorUnits, reportedMinorUnits, roundMinorUnits,
} from "@apet97/clockify115-sdk/domain";

const major = parseMajorUnits("12.34");
const rate = majorToMinor(major);                        // MinorUnits, 1234
const subtotal = reportedMinorUnits(rate * 4500 / 3600); // ReportedMinorUnits, 1542.5
const quote = minorToMajor(roundMinorUnits(subtotal));    // MajorUnits, 15.43
console.log(quote, minorToMajor(minorUnits(1234)));
```

- `minorUnits` accepts signed safe integers. `parseMinorUnits` also accepts integer text.
- `majorUnits` accepts a finite amount whose conversion is safe. `parseMajorUnits` accepts a number or decimal text and rejects lost digits. Pass the original string if precision matters: a JavaScript number has already lost the digits.
- Amount text is base ten, with an optional minus sign and no padding, whitespace, exponent, grouping or currency symbol. A fraction needs digits on both sides of the point.
- `majorToMinor` converts to hundredths and rounds half away from zero. It throws for an ambiguous half-cent or an unsafe integer. `minorToMajor` rejects a value that would lose a cent on the way back. Use these helpers only for fields with that scale.
- `reportedMinorUnits` keeps a fraction. `roundMinorUnits` rounds half away from zero. Cost, earned amount and profit are different measures. Keep the currency code with each value.

For 75 minutes at USD 1,234 minor units per hour with time rounding off, the report's TOTAL per currency was 1,542.5 and EARNED was 1,543 ([first probe](../spec/evidence/cassettes/elevation/domain-verify-20261213041224797.json), [confirmation](../spec/evidence/cassettes/elevation/domain-verify-20261213041422811.json)). [Reconciliation](./report-query.md#investigate-differences) returns `money: "different"`, the delta 0.5 and `matches-rounded-minor-units` for this case. This shows no general rounding policy of Clockify.

A safe hourly rate alone does not give a precise result: the SDK checks that adjacent rate-second products and fractional differences stay distinct. If precision is lost, it reports `unsafe-amount` and leaves the comparison unknown. In a multi-currency workspace, the [client and tag filter](../spec/evidence/cassettes/elevation/reports-rates-20261213035604129.json) returned only EUR 16,000 minor units; a matching entry scan confirms an amount per currency.

## Durations

`durationSeconds(90)` accepts non-negative safe whole seconds. `parseDuration` accepts numbers and text with units, such as `1d 2h`, `1h 30m`, `1.5h` or `PT1H30M`. A day is 86,400 elapsed seconds. Give each unit one time, in descending order. A fraction in the last part must give whole seconds. A total can be zero; a work log needs a positive duration.

```ts
import { durationSeconds, parseDuration, roundDuration } from "@apet97/clockify115-sdk/domain";

const seconds = parseDuration("PT1H7M30S");
const step = durationSeconds(900);
console.log(roundDuration(seconds, step));         // 4500
console.log(roundDuration(seconds, step, "down")); // 3600
```

`roundDuration` takes a positive increment and `nearest`, `down` or `up`. A nearest tie goes up. An unsafe result throws. This rounding is local, not the rounding switch of the reports.

## IDs and workspace operations

Use `projectId(text)` or `parseId("project", unknownValue)`. The check needs exactly 24 hexadecimal characters and keeps the case. It does not show that the record exists, that you can see it, or which kind a string names. A constructor takes unbranded input; an unknown-input parser is for a data boundary.

The kinds are `workspace`, `project`, `user`, `client`, `tag`, `task`, `timeEntry`, `customField`, `currency`, `addon`, `assignment`, `balanceAssignment`, `category`, `expense`, `file`, `holiday`, `invoice`, `policy`, `request`, `webhook`, `group`, `template`, `sharedReport` and `approvalRequest`. The constructor adds `Id`, and the type starts with a capital letter. `requestId` is for time off. `approvalRequestId` is for an approval record such as the [linked approval](../spec/evidence/cassettes/elevation/capabilities-approved-entry-20261213052620101.json). The corrected route for a typed submission also names its parameter `approvalRequestId` and takes the literal `TIMESHEET` or `EXPENSE`; pass the literal there.

The ID formats of [currencies](../spec/evidence/cassettes/elevation/reports-rates-20261213035604129.json), [groups](../spec/evidence/cassettes/elevation/capabilities-crud-named-20261213052700462.json), [templates](../spec/evidence/cassettes/elevation/capabilities-templates-project-20261213054042069.json) and [private shared reports](../spec/evidence/cassettes/elevation/capabilities-calendar-reports-20261213054612296.json) were checked live.

For a payment on an invoice, use `paymentId(text)` or `parsePaymentId(value)`. A `PaymentId` is 24 ASCII letters or digits, with its case kept, because the corrected OpenAPI has both a [non-hex path example](../spec/corrected/clockify.corrected.openapi.yaml#L13926) and a [hex response example](../spec/corrected/clockify.corrected.openapi.yaml#L14479). The [workspace check](../spec/evidence/cassettes/elevation/domain-payment-ids-20261213080907690.json) found no paid or partly paid invoice, so the format that this workspace issues is unknown. The generated operations accept raw strings.

For an expense receipt, `receiptFileId(text)` or `parseReceiptFileId(value)` checks a dotted identifier of 39 characters; each segment has only ASCII letters, digits, underscores and hyphens. This is the format of the [recorded attachment](../spec/evidence/cassettes/elevation/capabilities-receipt-20261213055921395.json), which `fileId` does not accept. It says nothing about the file contents or about other formats.

```ts
import { projectId, userId } from "@apet97/clockify115-sdk/domain";

const project = projectId(rawProjectId);
const actor = userId(rawUserId);
const bound = ws.withContext({ userId: actor, role, settings, plan });
const outcome = bound.can("timeEntries.create", {
    entity: { userId: actor, mode: "manual", project: false, approved: false, locked: false },
});
console.log(outcome.status);
await bound.work.log({ project: { id: project }, date, timeZone: "UTC", duration: seconds });
```

- With a target user, a capability lookup needs the caller ID to decide self or other. A contradictory subject, a malformed ID or an ID that differs only in case gives unknown.
- In work intents, a string is a name. Pass an ID in an object.
- Plans check resource paths, request IDs and money rates, and leave your custom JSON alone.
- Sync storage accepts plain JSON and checks the branded IDs of each collection. The testkit keeps the workspace and user brands you supply.
- Reports check each filter dimension, return elapsed seconds and keep fractional amounts until you round them.

The [type tests](../wrapper/tests/types/domain.test-d.ts) show the accepted and rejected calls: a `MajorUnits` value in `minorToMajor`, a `UserId` in a project filter or a duration in a millisecond interval does not compile. Ordinary numbers and strings stay accepted elsewhere. A cast, or a change of a checked number to `number`, loses the guarantee.

## Projects in a detailed list

`projectCurrency` and `projectTasks` come from `@apet97/clockify115-sdk/domain`. `projectCurrency` checks the currency of the project and of the hourly rate: it rejects a disagreement and returns undefined if both are absent. `projectTasks` needs the tasks in the project response; it validates each task and rejects a repeated ID.

## Repeat the live check

With the pinned sandbox configured, run `node scripts/live/elevation-domain.mjs`, then `node scripts/live/elevation-evidence.mjs --register <pool>`. The run makes a temporary priced project and one time entry, checks the duration, the money fields and an independent entry scan, and removes both records. The testkit can replay the confirmation offline. The pools are in [Report queries](./report-query.md#register-a-recording).
