import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";

import { compareTagDelivery, compareTimeEntryDelivery, loadRecording, recordingInventory } from "../emulator-agreement.mjs";
import pinned from "./baseline-inputs.json" with { type: "json" };

const hash = data => createHash("sha256").update(data).digest("hex");
const root = new URL("../../", import.meta.url);
const read = path => readFileSync(new URL(path, root));
const scopeFile = "spec/evidence/recordings/addon-scopes.json";
const partialScopeFile = "spec/evidence/recordings/addon-scopes-partial.json";
const tokenFiles = ["addon-installation-token", "addon-token", "addon-tokens-approvals", "addon-tokens-expenses", "addon-user-tokens", "addon-user-tokens-closed", "addon-user-tokens-expenses"].map(name => `spec/evidence/recordings/${name}.json`);
// Measured developer-workspace rows decide model claims (invoice units, outcomes, clears, paging, nulls, repeats, settings, write errors, input limits, reports); the twin does not replay them.
const measuredFiles = ["spec/evidence/recordings/input-limits.json", "spec/evidence/recordings/input-limits-more.json",
    "spec/evidence/recordings/clears-admin.json", "spec/evidence/recordings/clears-approvals.json",
    "spec/evidence/recordings/clears-memberships-set.json", "spec/evidence/recordings/clears-owner.json",
    "spec/evidence/recordings/clears-project-manager.json", "spec/evidence/recordings/clears-roles-member.json",
    "spec/evidence/recordings/clears-r13-effect.json",
    "spec/evidence/recordings/clears-roles-project-manager.json", "spec/evidence/recordings/clears-roles-team-manager.json",
    ...["admin", "member", "project-manager", "team-manager"].flatMap(role =>
        [`spec/evidence/recordings/input-limits-${role}.json`, `spec/evidence/recordings/input-limits-${role}-more.json`]),
    "spec/evidence/recordings/input-limits-repeats.json", "spec/evidence/recordings/input-limits-repeats-admin.json",
    "spec/evidence/recordings/invoice-units.json", "spec/evidence/recordings/malformed-ids.json",
    "spec/evidence/recordings/omit-defaults.json", "spec/evidence/recordings/omit-defaults-roles.json",
    "spec/evidence/recordings/replace-updates.json", "spec/evidence/recordings/reports.json", "spec/evidence/recordings/unknown-ids.json", "spec/evidence/recordings/webhook-redelivery.json",
    "spec/evidence/recordings/reads-paging.json", "spec/evidence/recordings/reads-holidays-paging.json", "spec/evidence/recordings/reads-sweep-paging.json",
    "spec/evidence/recordings/reads-nulls.json", "spec/evidence/recordings/reads-sweep-nulls.json", "spec/evidence/recordings/reads-writes.json",
    // scripts/live/entry-rules-probe.mjs: the twin's own test replays it (testkit/test/emulator-entry-rules.test.mjs).
    "spec/evidence/recordings/entry-rules-2026-12-22.json",
    "spec/evidence/recordings/settings-variation.json", "spec/evidence/recordings/write-errors.json",
    "spec/evidence/recordings/write-errors-admin.json", "spec/evidence/recordings/write-errors-member.json",
    "spec/evidence/recordings/write-errors-project-manager.json", "spec/evidence/recordings/write-errors-team-manager.json",
    ...["admin", "member", "owner", "project-manager", "team-manager"].map(role => `spec/evidence/recordings/write-errors-repeat-${role}.json`),
    ...["owner", "admin", "team-manager", "project-manager", "member"].flatMap(role =>
        ["paging", "nulls"].map(kind => `spec/evidence/recordings/reads-role-${role}-${kind}.json`)),
    ...["admin", "team-manager", "project-manager", "member"].map(role => `spec/evidence/recordings/reads-writes-${role}.json`),
    // scripts/live/admin-domain-probe.mjs: one recording per part. The twin's own test replays them (testkit/test/emulator-administration.test.mjs).
    ...["changes", "reads", "scheduling", "series", "webhooks"].map(part => `spec/evidence/recordings/admin-domain-${part}.json`),
    // scripts/live/reads-import.mjs: the raw-reads worker's GET answers and the raw-effect workers' write answers, one recording per role.
    // The raw-uncalled worker's answers for the eight operations no other worker called, and its report paging (--paging).
    "spec/evidence/recordings/reads-uncalled-paging-admin.json",
    // The r13-reads batch: lower-role paging of the shared report view and the expense report, and nulls and role answers.
    ...["team-manager", "project-manager", "member"].map(role => `spec/evidence/recordings/reads-r13-${role}-paging.json`),
    ...["owner", "admin", "team-manager", "project-manager", "member"].map(role => `spec/evidence/recordings/reads-r13-${role}.json`),
    ...["worker-r1", "effect-e1", "effect-e2", "effect-e3", "uncalled"].flatMap(batch => ["admin", "team-manager", "project-manager", "member"]
        .map(role => `spec/evidence/recordings/reads-${batch}-${role}.json`)),
    ...["approvals", "calendar", "config", "expenses", "expenses-roles", "invoices", "people", "timeoff"].map((area) => `spec/evidence/recordings/write-errors-${area}.json`),
    // scripts/live/write-refusals-probe.mjs --repeat 5: every send of each refused request.
    ...readdirSync(new URL("spec/evidence/samples/", root)).filter(name => /^write-refusals-repeat-[a-z]+(?:-10)?\.json$/.test(name)).sort().map(name => "spec/evidence/samples/" + name),
    // scripts/live/repeat-probe.mjs: one recording per batch; scripts/live/lag-probe.mjs: one recording per area and role.
    ...readdirSync(new URL("spec/evidence/recordings/", root)).filter(name => /^(?:repeats-[a-z0-9-]+|lag-[a-z_-]+)\.json$/.test(name)).map(name => "spec/evidence/recordings/" + name),
    // scripts/live/probe-queue.mjs: one recording per question file.
    ...readdirSync(new URL("spec/evidence/recordings/", root)).filter(name => /^probe-[a-z0-9-]+\.json$/.test(name)).map(name => "spec/evidence/recordings/" + name),
    // scripts/live/report-surface-probe.mjs: the filters, groups, sorts and pages of the reports.
    ...["attendance-expenses-shared", "detailed", "edges", "people", "summary-weekly"].map(part => `spec/evidence/recordings/report-surface-${part}.json`),
    // scripts/live/update-omission-probe.mjs (one recording per group and role) and the raw-effect workers (effects-*).
    ...readdirSync(new URL("spec/evidence/recordings/", root)).filter(name => /^(omissions|effects)-[a-z0-9_-]+\.json$/.test(name)).map(name => "spec/evidence/recordings/" + name),
    // scripts/live/directory-probe.mjs: clients, tags, user groups and custom fields.
    ...readdirSync(new URL("spec/evidence/recordings/", root)).filter(name => /^directory-[a-z-]+\.json$/.test(name)).map(name => "spec/evidence/recordings/" + name),
    // scripts/live/whole-reply-probe.mjs: one recording per topic, with whole replies.
    ...readdirSync(new URL("spec/evidence/recordings/", root)).filter(name => /^live-[a-z-]+\.json$/.test(name)).map(name => "spec/evidence/recordings/" + name),
    // scripts/live/money-probe.mjs: one recording per topic. testkit/test/money-recordings.test.mjs replays them.
    ...readdirSync(new URL("spec/evidence/recordings/", root)).filter(name => /^money-[a-z-]+\.json$/.test(name)).map(name => "spec/evidence/recordings/" + name)];
const matrix = "spec/evidence/role-access-matrix.json";
// The measured time windows of the entry list (scripts/model/windows.mjs). They decide model claims; the twin's own
// test replays them (testkit/test/emulator-list.test.mjs).
const windowFiles = ["spec/evidence/drift/time-entry-list-caller-zone-2026-12-21.json",
    "spec/evidence/drift/time-entry-list-bound-edges-2026-12-21.json"];

export function checkInputs(expected, actual) {
    const remaining = new Map(expected);
    for (const [file, digest] of actual) {
        if (!remaining.has(file) || remaining.get(file) !== digest) {
            throw new Error("Duplicate, changed or unregistered baseline input: " + file);
        }
        remaining.delete(file);
    }
    if (remaining.size) throw new Error("Missing baseline input: " + remaining.keys().next().value);
}

// Every file the pin in baseline-inputs.json must cover. spec/evidence/samples/ is listed because
// scripts/live/write-errors-claims.mjs pins the repeat samples there (scripts/model/recordings.mjs reads the same folders).
export function baselinePaths() {
    const paths = [matrix, "spec/evidence/live-probe-ledger.json", ...windowFiles];
    for (const dir of ["spec/evidence/recordings/", "spec/evidence/fixtures/", "spec/evidence/cassettes/",
        "spec/evidence/samples/", "wrapper/tests/fixtures/webhook-events/"]) {
        for (const name of readdirSync(new URL(dir, root))) {
            if (name.startsWith(".")) continue;
            if (dir + name !== "spec/evidence/cassettes/elevation") paths.push(dir + name);
        }
    }
    return paths.sort();
}

// The ledger pins all elevation inputs. Pin the ledger itself and the additional
// files here so the before and after scores always refer to the same evidence.
export function baselineSources() {
    const { records, legacy, actionFor, deliveries } = recordingInventory();
    const paths = baselinePaths();
    const actual = paths.map(file => [file, hash(read(file))]);
    checkInputs(Object.entries(pinned), actual);
    const synthetic = paths.filter(path => ![scopeFile, partialScopeFile, ...tokenFiles, matrix, "spec/evidence/live-probe-ledger.json", ...measuredFiles, ...windowFiles].includes(path)
        && !Object.hasOwn(deliveries, path));
    const scopes = [];
    const { answers } = JSON.parse(read(scopeFile));
    for (const [index, { operation, withoutScopes, granted }] of answers.entries()) {
        for (const [mode, item] of Object.entries({ withoutScopes, granted })) {
            if (!item) continue;
            if (!Number.isInteger(item.status)) throw new Error("Missing developer status at " + index);
            scopes.push({ file: scopeFile, index, operation, mode, status: item.status });
        }
    }
    const { operations } = JSON.parse(read("spec/surface/operation-parity.json"));
    for (const [sdk, operationId] of [["client.expenses.downloadReceipt", "downloadExpenseReceipt"],
        ["client.invoices.export", "exportInvoice"]]) {
        if (operations.find(op => op.sdk === sdk)?.operationId !== operationId) {
            throw new Error("Check the binary response projection for " + sdk);
        }
    }
    const fingerprint = hash(JSON.stringify([...actual, ["operations", hash(read("spec/surface/operation-parity.json"))]]));
    const projectionHashes = Object.fromEntries(["testkit/cassettes.mjs","scripts/live/capability-workspace.mjs",
        "scripts/twin/probe-writes.mjs","scripts/twin/projection.mjs","scripts/live/elevation-lists.mjs",
        "scripts/live/elevation-measures.mjs","scripts/live/recording-summaries.mjs"].map(file => [file,hash(read(file))]));
    return { fingerprint, projectionHashes, records, actionFor, scopes, synthetic, deliveries,
        load: record => loadRecording(record, legacy) };
}

export async function measureDeliveries(deliveries) {
    const results = [];
    for (const [file, fixture] of Object.entries(deliveries)) {
        let comparison;
        if (file.endsWith("/new-tag.json")) comparison = await compareTagDelivery(await import("../../testkit/emulator.mjs"), fixture);
        else if (file.endsWith("/new-time-entry.json")) comparison = await compareTimeEntryDelivery(await import("../../testkit/addon.mjs"), fixture);
        else throw new Error("Unhandled delivery fixture");
        const { checks, matched } = comparison;
        results.push({ file, checks, matched });
    }
    return results;
}
