# Domain types

The SDK's `/domain` entry point validates values and distinguishes them in TypeScript. It adds no runtime dependencies. Serialization strips no metadata because the values are numbers and strings. After parsing JSON, validate values again. The 175 generated operations keep their original types.

Run `node examples/domain.mjs` from a built checkout. The example logs 4,500 seconds to a local testkit workspace after rounding 4,050 seconds to a quarter hour. It calculates an illustrative quote of USD 15.43.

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
- `majorUnits` accepts finite amounts whose conversion is safe. `parseMajorUnits` accepts numbers and decimal text, rejecting lost digits. Supply the original string when decimal precision matters. JavaScript cannot recover digits already discarded when constructing a number.
- Amount text uses base ten, an optional minus sign and no padding, whitespace, exponent, grouping or currency symbol. A fraction requires digits on both sides of the decimal point.
- `majorToMinor` follows the existing SDK hundredths conversion and rounds half away from zero. An ambiguous half-cent conversion or unsafe integer throws. `minorToMajor` rejects values that would lose a cent when converted back. Use these helpers only for fields with that scale.
- `reportedMinorUnits` preserves a fraction. `roundMinorUnits` explicitly rounds half away from zero. Costs, earned amounts and profits are distinct measures. The type tracks the unit. Keep the currency code alongside each value.

The [first probe](../spec/evidence/cassettes/elevation/domain-verify-20261213041224797.json) and [confirmation](../spec/evidence/cassettes/elevation/domain-verify-20261213041422811.json) each logged 75 minutes at USD 1,234 minor units per hour. The report's per-currency TOTAL was 1,542.5 while EARNED was 1,543 with time rounding disabled. Reconciliation returns `money: "different"`, the 0.5 delta and `matches-rounded-minor-units` when the observed TOTAL equals the calculation and its explicit rounding equals EARNED. This arithmetic explains those values. It establishes no general Clockify rounding policy.

For [report reconciliation](./report-query.md), a safe hourly rate alone does not guarantee a precise result. The SDK checks whether adjacent rate-second products and fractional differences remain distinguishable. If precision is lost it reports `unsafe-amount` and leaves the affected comparison unknown. The [client and tag filter](../spec/evidence/cassettes/elevation/reports-rates-20261213035604129.json) returned only EUR 16,000 minor units in the multi-currency workspace. A matching entry scan can confirm that amount while keeping currencies separate.

## Durations

`durationSeconds(90)` validates nonnegative safe whole seconds. `parseDuration` accepts numbers and unit-bearing text like `1d 2h`, `1h 30m`, `1.5h` or `PT1H30M`. A day means 86,400 elapsed seconds. Specify units once in descending order. A fractional final component must yield whole seconds. Zero works for totals. A work log still requires a positive duration.

```ts
import { durationSeconds, parseDuration, roundDuration } from "@apet97/clockify115-sdk/domain";

const seconds = parseDuration("PT1H7M30S");
const step = durationSeconds(900);
console.log(roundDuration(seconds, step));         // 4500
console.log(roundDuration(seconds, step, "down")); // 3600
```

Rounding takes a positive increment and one of `nearest`, `down` or `up`. Nearest ties go up. An unsafe result throws. This is a local choice, independent of the reports endpoint's rounding switch.

## IDs and workspace operations

Use `projectId(text)` or `parseId("project", unknownValue)`. The check requires exactly 24 hexadecimal characters and preserves case. It cannot establish existence, ownership, visibility, or which kind an arbitrary string denotes. Constructors take unbranded input. The unknown-input parsers are intended for data boundaries.

The hex ID kinds are `workspace`, `project`, `user`, `client`, `tag`, `task`, `timeEntry`, `customField`, `currency`, `addon`, `assignment`, `balanceAssignment`, `category`, `expense`, `file`, `holiday`, `invoice`, `policy`, `request`, `webhook`, `group`, `template`, `sharedReport` and `approvalRequest`. Append `Id` for the constructor and capitalize the first letter for the type. `requestId` is for time off. `approvalRequestId` is for a record like the [linked approval](../spec/evidence/cassettes/elevation/capabilities-approved-entry-20261213052620101.json). The corrected typed submission route also uses the parameter name `approvalRequestId` for a literal `TIMESHEET` or `EXPENSE`. Pass that literal directly on that route.

The guarded runs checked [currencies](../spec/evidence/cassettes/elevation/reports-rates-20261213035604129.json), [groups](../spec/evidence/cassettes/elevation/capabilities-crud-named-20261213052700462.json), [templates](../spec/evidence/cassettes/elevation/capabilities-templates-project-20261213054042069.json) and [private shared reports](../spec/evidence/cassettes/elevation/capabilities-calendar-reports-20261213054612296.json) before replacing their IDs with synthetic values.

Use `paymentId(text)` or `parsePaymentId(value)` for a payment on an invoice. This separate `PaymentId` brand accepts 24 ASCII letters or digits and preserves case. That local check accommodates both the corrected OpenAPI’s [nonhex path example](../spec/corrected/clockify.corrected.openapi.yaml#L13926) and its [hex response example](../spec/corrected/clockify.corrected.openapi.yaml#L14479). The [read-only workspace check](../spec/evidence/cassettes/elevation/domain-payment-ids-20261213080907690.json) found no paid or partly paid invoice. The format of IDs issued by this workspace remains unknown. The generated operations continue to accept raw strings.

The [expense receipt probe](../scripts/live/elevation-receipt.mjs) accepted a different format from `fileId`. For that [recorded control](../spec/evidence/cassettes/elevation/capabilities-receipt-20261213055921395.json), `receiptFileId(text)` or `parseReceiptFileId(value)` checks a 39-character dotted identifier. Each segment must contain only ASCII letters, digits, underscores and hyphens. This covers the observed attachment format. It cannot validate a file's contents or prove that all other formats are invalid.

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

When a target user is supplied, capability lookup needs the caller ID to derive self or other. Contradictory subjects, malformed IDs and case-only differences are unknown. The other evidence dimensions still apply. Names are explicit strings in work intents. Pass IDs in an object. Plans check resource paths, request IDs and monetary rates while leaving caller-defined custom JSON alone. The testkit preserves supplied workspace and user brands without importing the SDK. Sync storage accepts plain JSON, with collection-specific checks on branded IDs. Reports check each filter dimension, return elapsed seconds and keep fractional amounts until explicit rounding.

The [type tests](../wrapper/tests/types/domain.test-d.ts) cover both accepted and rejected calls. Passing a `MajorUnits` value to `minorToMajor`, a `UserId` to a project filter or a duration to a millisecond interval fails compilation. Ordinary inputs remain supported where they were previously allowed. Widening a checked number to `number` or using a type assertion discards those guarantees.

## Repeat the live check

With the pinned sandbox configured, run `node scripts/live/elevation-domain.mjs` followed by `node scripts/live/elevation-evidence.mjs --register <pool>`. Choose the pool before recording. Use `derive` to build rules, `heldOut` for independent verification, `timing` for timed probes, `interrupted` for incomplete runs or `other` to keep a capture sealed. Register one pool at a time. The guarded run uses a temporary priced project and one time entry. It checks the returned duration, monetary fields and independent entry scan, then removes both records. The testkit can replay the entire confirmation offline.

## Projects in a detailed list

Import `projectCurrency` and `projectTasks` from `@apet97/clockify115-sdk/domain`.
The first checks the project and hourly rate currencies, rejects a disagreement
and returns undefined when both are absent. The second requires the project
response to include its tasks. It validates each task and rejects repeated IDs.
