import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";

import { compareTagDelivery, compareTimeEntryDelivery, loadRecording, recordingInventory } from "../emulator-agreement.mjs";
import pinned from "./baseline-inputs.json" with { type: "json" };

const hash = data => createHash("sha256").update(data).digest("hex");
const root = new URL("../../", import.meta.url);
const read = path => readFileSync(new URL(path, root));
const scopeFile = "spec/evidence/recordings/addon-scopes.json";
// Measured developer-workspace rows decide the model's invoice unit claims only; the twin does not replay them.
const measuredFiles = ["spec/evidence/recordings/input-limits.json", "spec/evidence/recordings/input-limits-more.json",
    ...["admin", "member", "project-manager", "team-manager"].flatMap(role =>
        [`spec/evidence/recordings/input-limits-${role}.json`, `spec/evidence/recordings/input-limits-${role}-more.json`]),
    "spec/evidence/recordings/input-limits-repeats.json", "spec/evidence/recordings/input-limits-repeats-admin.json",
    "spec/evidence/recordings/invoice-units.json", "spec/evidence/recordings/malformed-ids.json",
    "spec/evidence/recordings/replace-updates.json", "spec/evidence/recordings/unknown-ids.json", "spec/evidence/recordings/webhook-redelivery.json",
    "spec/evidence/recordings/write-errors-admin.json", "spec/evidence/recordings/write-errors-member.json",
    "spec/evidence/recordings/write-errors-project-manager.json", "spec/evidence/recordings/write-errors-team-manager.json",
    ...["admin", "member", "owner", "project-manager", "team-manager"].map(role => `spec/evidence/recordings/write-errors-repeat-${role}.json`),
    "spec/evidence/recordings/write-errors.json"];
const matrix = "spec/evidence/role-access-matrix.json";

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

// The ledger pins all elevation inputs. Pin the ledger itself and the additional
// files here so the before and after scores always refer to the same evidence.
export function baselineSources() {
    const { records, legacy, actionFor, deliveries } = recordingInventory();
    const paths = [matrix, "spec/evidence/live-probe-ledger.json"];
    for (const dir of ["spec/evidence/recordings/", "spec/evidence/fixtures/",
        "spec/evidence/cassettes/", "wrapper/tests/fixtures/webhook-events/"]) {
        for (const name of readdirSync(new URL(dir, root))) {
            if (name.startsWith(".")) continue;
            if (dir + name !== "spec/evidence/cassettes/elevation") paths.push(dir + name);
        }
    }
    const actual = paths.sort().map(file => [file, hash(read(file))]);
    checkInputs(Object.entries(pinned), actual);
    const synthetic = paths.filter(path => ![scopeFile, matrix, "spec/evidence/live-probe-ledger.json", ...measuredFiles].includes(path)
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
