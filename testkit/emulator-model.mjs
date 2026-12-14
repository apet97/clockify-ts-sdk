// Source checkout only. The package build bundles the SDK matcher with these
// status pairs. Consumers need neither a working tree nor a TypeScript loader.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { isDeepStrictEqual } from "node:util";
import { reportControl } from "./emulator-reports.mjs";
import { parseReadAfterWrite } from "./emulator-timing.mjs";

const read = (file) => readFileSync(new URL("../" + file, import.meta.url));
const digest = (file) => createHash("sha256").update(file).digest("hex");
const baselines = new Map([
    ["spec/evidence/cassettes/elevation/capabilities-baseline-20261213022839566.json", "compact"],
    ["spec/evidence/cassettes/elevation/capabilities-sweep-full-baseline-20261214001756817.json", "current"],
]);

export function loadEmulatorModel() {
    const { require: load } = createRequire(import.meta.url)("tsx/cjs/api");
    const { canPerform } = load("../wrapper/capabilities.ts", import.meta.url);
    const sdk = load("../wrapper/internal/capability-data.ts", import.meta.url);
    const { CAPABILITY_SOURCES: files, CAPABILITY_ROWS: cases, HISTORICAL_ROWS: historical } = sdk;
    const ledger = JSON.parse(read("spec/evidence/live-probe-ledger.json"));
    const registered = new Map(ledger.elevation.runs.map((run) => [run.cassette, run]));
    const matrix = "spec/evidence/role-access-matrix.json";
    const sources = [{ file: matrix, sha256: digest(read(matrix)) }];
    const catalog = JSON.parse(read("spec/surface/operation-parity.json"));
    const actions = Object.fromEntries(catalog.operations.map(({ sdk, operationId }) => [sdk.slice(7), operationId]));
    const routes = catalog.operations.map(({ method, path, sdk }) => [method, path, sdk.slice(7)]);
    // The 0.11 SDK has one row per case. Larger sets group observations
    // under a shared action, actor and entity. Keep this adapter build-only.
    const indices = files.map(() => []);
    for (const row of cases) {
        const [action, role] = row;
        const observations = Array.isArray(row[3]) ? row[3] : [[row[2], row[4], row[5], row[6]]];
        for (const [profile, verdict, file, offset] of observations) indices[file].push({ action, role, verdict, offset, profile });
    }
    const outcomes = files.map(() => []);
    const profiles = {};
    // Keep at most one parsed recording in memory during a build.
    for (const [index, file] of files.entries()) {
        const run = registered.get(file);
        if (!run || run.feature.includes("validation") || /-holdout-|reports-measures-subjects-verify-/.test(file)) {
            throw new Error("Unregistered or withheld emulator recording " + file);
        }
        const bytes = read(file);
        if (digest(bytes) !== run.sha256) throw new Error("Changed emulator recording " + file);
        sources.push({ file, sha256: run.sha256 });
        const { rows, settings } = JSON.parse(bytes);
        // Only ship unlocked defaults verified against a training workspace
        // receipt. Never fill additional fields from another settings run.
        const baseline = baselines.get(file);
        if (baseline) {
            const first = rows[0];
            const snapshot = settings[first.settings];
            const profile = sdk.CAPABILITY_PROFILES.find((p) => isDeepStrictEqual(p.settings, snapshot));
            if (first.role !== "owner" || first.status !== 200 || first.method !== "GET" ||
                first.path !== "/workspaces/{workspaceId}" || first.plan !== "TRIAL" ||
                !isDeepStrictEqual(first.response?.workspaceSettings, snapshot) ||
                !profile || snapshot.lockTimeEntries !== null || snapshot.automaticLock !== null ||
                Object.keys(snapshot).length !== (baseline === "compact" ? 30 : 64)) {
                throw new Error("Unverified emulator settings " + file);
            }
            profiles[baseline] = snapshot;
        }
        for (const { action, role, verdict, offset, profile } of indices[index]) {
            const row = rows[offset];
            if (row.role !== role || row.operationId !== actions[action] || !Number.isInteger(row.status) ||
                (verdict === "supported") !== (row.status >= 200 && row.status < 300) || row.status === 401) {
                throw new Error("Inconsistent emulator observation " + file + "#rows/" + offset);
            }
            const receipt = [offset, row.status, row.code ?? null];
            if (action.startsWith("reports.") && verdict === "supported" && run.feature === "capabilities") {
                const report = reportControl(action.slice(8), row, sdk.CAPABILITY_PROFILES[profile].settings);
                if (report) receipt.push({ report });
            }
            if (action === "projects.create" && verdict === "supported" && row.request.body?.isPublic === undefined) {
                // A permission match does not establish what an omitted
                // visibility flag produced. Keep both booleans from the
                // actual profile and the returned project on this receipt.
                const setting = settings[row.settings]?.isProjectPublicByDefault;
                if (typeof setting !== "boolean" || typeof row.response?.public !== "boolean") {
                    throw new Error("Unverified default visibility " + file + "#rows/" + offset);
                }
                receipt.push({ setting, public: row.response.public });
            }
            outcomes[index].push(receipt);
        }
    }
    if (!profiles.compact || (sdk.ADDITIONAL_SETTINGS && !profiles.current)) {
        throw new Error("Missing recorded emulator settings.");
    }
    const timing = [];
    for (const { cassette: file, feature, sha256 } of registered.values()) {
        if (feature !== "testkit-timing") continue;
        const bytes = read(file);
        if (digest(bytes) !== sha256) throw new Error("Changed visibility recording " + file);
        timing.push({ file, sha256, samples: parseReadAfterWrite(JSON.parse(bytes)) });
    }
    const count = outcomes.reduce((total, group) => total + group.length, 0);
    const evidence = { sources, timing, cases: count, historicalScenarios: historical.length };
    // In the newer panel the PUT probes check a full seed followed by each
    // possible omission. Its controls also distinguish tags on the timer.
    const entryControls = cases.some(([action, , third, fourth]) =>
        action === "timeEntries.update" && (Array.isArray(fourth) ? third : fourth).kiosk === false);
    return { canPerform, files, data: { routes, outcomes, evidence, entryControls, profiles } };
}
