# Clockify115 Testkit

Seed a local Clockify workspace or replay a redacted HTTP capture. The package runs on Node.js 22.13 or newer, ships ESM and CommonJS with TypeScript declarations, and has no runtime dependencies. It is unofficial and unaffiliated with CAKE.com.

Download the [release tarball](https://github.com/apet97/clockify-ts-sdk/releases/tag/clockify115-testkit-v0.4.0) and install it as a development dependency.

```sh
npm install --save-dev ./apet97-clockify115-testkit-0.4.0.tgz
```

To make the same package from a source checkout, run `npm ci` and `npm pack -w testkit` at the repository root. Copy the resulting tarball to the consuming project before running the install command.

## Run a test without a key

Save the following as `workspace.test.mjs` and run `node --test workspace.test.mjs`.

```js
import assert from "node:assert/strict";
import test from "node:test";
import { seedWorkspace } from "@apet97/clockify115-testkit";

test("my local rates use two currencies", async (t) => {
    const mock = seedWorkspace({ role: "member", scenarios: ["dst", "multiple-currencies"] });
    t.after(() => mock.close());
    const base = await mock.listen();
    const response = await fetch(base + "/workspaces/" + mock.workspaceId);
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).currencies.map((c) => c.code), ["USD", "EUR"]);
});
```

The default listener binds to an available port on 127.0.0.1. The returned URL includes `/api/v1`. Use fresh fixtures for each test. Inspect `mock.state`, `mock.fixtures`, and `mock.requests` in assertions. Extra `seed` records can append projects, clients, tags, tasks, entries or custom fields.

## Choose fixtures

Select one of `owner`, `team_manager`, `project_manager` or `member`. The historical role matrix defaults to profile `a`. Combine `dst`, `approved`, `locked`, `multiple-currencies`, `archived` and `required-custom-fields` with the `scenarios` array. Combinations are synthetic test data. A mock response is insufficient evidence for a permission on a real account.

The `multiple-currencies` fixture includes two one-hour billable entries on 2026-12-14 UTC. Summary and detailed reports expose USD 10,000 and EUR 7,500 in minor units. Use cassette replay for weekly reports and server-specific time zone or rounding behavior. See the [reports example](https://github.com/apet97/clockify-ts-sdk/blob/main/examples/report-query.mjs).

The seeder accepts plain IDs and preserves checked workspace and user IDs from the SDK's [domain module](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/domain.md). TypeScript catches a supplied ID of the wrong kind. The testkit remains usable without the SDK.

For field checks use `seedWorkspace({ role: "member", scenarios: ["required-custom-fields"], customFieldType: "NUMBER" })`. The standalone scenario supports `TXT` (default), `NUMBER`, `LINK`, `DROPDOWN_SINGLE`, `DROPDOWN_MULTIPLE` and `CHECKBOX`. The caller’s sample entry contains a synthetic value. A supplied checkbox can be false. The two dropdown controls use the first choice and both choices in configured order. No link is opened. See the [field scenarios](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/testkit.md) for supported requests and the mock-only response for unmeasured variants.

## Capture and replay

```js
import { createRecorder, createReplay, seedWorkspace } from "@apet97/clockify115-testkit";

const mock = seedWorkspace();
const url = (await mock.listen()) + "/workspaces/" + mock.workspaceId;
const recorder = createRecorder({ workspaceId: mock.workspaceId, fetch });
try {
    await recorder.fetch(url);
} finally {
    await mock.close();
}
const replay = createReplay(recorder.cassette());
console.log((await replay.fetch(url)).status);
replay.assertDone();
```

Recording requires an explicit transport. It projects JSON to selected fields, removes headers, replaces entity IDs and masks ordinary free text. Review any capture before sharing it. Supply the synthetic IDs and projected request data when replaying. Requests must arrive in order and match the recorded method, path, query and body. Replay never calls a network transport.

For one-minute boundary checks, combine `scenarios: ["locked"]` with a `lockSchedule` of `fixed`, `weekly`, `monthly`, `older-than-months`, `older-than-weeks` or `older-than-days`. Use the returned cutoff instant. The fixtures preserve the observed offset even across daylight-saving changes. For summary and detailed reports, select a `reportRounding` of `nearest-15`, `nearest-10`, `up-15` or `down-15` and request `rounding: true`.

The [owner report fixture](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/testkit.md) covers 36 recorded USD results across summary, detailed and weekly reports. It includes two pairs of billable and nonbillable entries and the measured limits of `HIDE_AMOUNT`.

The root module re-exports `/scenarios`, `/server` and `/cassettes`. See the [guide](https://github.com/apet97/clockify-ts-sdk/blob/main/docs/testkit.md) for coverage and limitations.
