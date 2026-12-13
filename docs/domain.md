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

The supported kinds are `workspace`, `project`, `user`, `client`, `tag`, `task`, `timeEntry`, `customField`, `currency`, `addon`, `assignment`, `balanceAssignment`, `category`, `expense`, `file`, `holiday`, `invoice`, `policy`, `request` and `webhook`. Append `Id` for the constructor and capitalize its first letter for the type. `requestId` is a time-off request. The [currency probe](../spec/evidence/cassettes/elevation/reports-rates-20261213035604129.json) supplies the workspace currency IDs. The other names follow the corrected path parameters. Payment and approval request examples include nonhex values. Group, template and shared report IDs lack a verified example for this validator. Keep those values as strings.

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

With the pinned sandbox configured, run `node scripts/live/elevation-domain.mjs` followed by `node scripts/live/elevation-evidence.mjs --register`. The guarded run uses a temporary priced project and one time entry. It checks the returned duration, monetary fields and independent entry scan, then removes both records. The testkit can replay the entire confirmation offline.
