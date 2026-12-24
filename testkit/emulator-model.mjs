import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { entryReceipts, fieldReceipts, operationIndex, partition } from "../scripts/emulator-agreement-recordings.mjs";
import { isDeepStrictEqual } from "./entry-shapes.mjs";
import { compactSettingsKeys, entrySettings } from "./emulator-entry-controls.mjs";
import { parseReadAfterWrite } from "./emulator-timing.mjs";
import { parseTotalExperiment } from "./emulator-totals.mjs";

const currentSettingsKeys = 64;

const root = new URL("../", import.meta.url);
const digest = (file) => createHash("sha256").update(file).digest("hex");
/** The SHA-256 of each file that the model comes from. */
const used = new Map();
const read = (file) => {
    const bytes = readFileSync(new URL(file, root));
    used.set(file, digest(bytes));
    return bytes;
};
const baselines = new Map([
    ["spec/evidence/cassettes/elevation/capabilities-baseline-20261213022839566.json", "compact"],
    ["spec/evidence/cassettes/elevation/capabilities-sweep-full-baseline-20261214001756817.json", "current"],
]);

const sdkModules = ["wrapper/capabilities.ts", "wrapper/internal/capability-data.ts"];

/** The code that the model comes from: every module that this one reaches, and the probes whose lines scripts/twin/probe-writes.mjs reads. */
function modelCode() {
    const { buildSync } = createRequire(import.meta.url)("esbuild");
    const { metafile } = buildSync({ absWorkingDir: fileURLToPath(root), entryPoints: ["testkit/emulator-model.mjs", ...sdkModules],
        bundle: true, write: false, metafile: true, outdir: "unused", platform: "node", format: "esm", logLevel: "silent" });
    const probes = readdirSync(new URL("scripts/live/", root)).filter((name) => name.endsWith(".mjs"));
    return [...Object.keys(metafile.inputs), ...probes.map((name) => "scripts/live/" + name)];
}

function keptModel(kept) {
    try {
        const { files, data } = JSON.parse(readFileSync(kept, "utf8"));
        return Object.entries(files).every(([file, sha256]) => digest(readFileSync(new URL(file, root))) === sha256) ? data : undefined;
    } catch {
        return undefined; // Nothing is kept yet, or a file is gone.
    }
}

function keepModel(kept, data) {
    const own = new URL(kept.href + "." + process.pid);
    try {
        mkdirSync(new URL("./", kept), { recursive: true });
        writeFileSync(own, JSON.stringify({ files: Object.fromEntries(used), data }));
        renameSync(own, kept);
    } catch { /* Where nothing can be written, the next process derives the model again. */ }
}

/**
 * To derive the model takes seconds, and each test file runs in a process of its own. So the last model is kept with the
 * hash of each file that it comes from, and is derived again when one of them changed.
 */
export function loadEmulatorModel(kept = new URL("node_modules/.cache/twin-model.json", root)) {
    const { require: load } = createRequire(import.meta.url)("tsx/cjs/api");
    const [{ canPerform }, sdk] = sdkModules.map((file) => load("../" + file, import.meta.url));
    let data = keptModel(kept);
    if (!data) {
        used.clear();
        const code = modelCode();
        for (const file of code) read(file);
        data = deriveModel(sdk);
        // This process can hold the old text of a module that was edited since it started, under the hash of the new text.
        if (code.every((file) => statSync(new URL(file, root)).mtimeMs < performance.timeOrigin)) keepModel(kept, data);
    }
    return { canPerform, files: sdk.CAPABILITY_SOURCES, workspaceProfiles: sdk.CAPABILITY_PROFILES, data };
}

function deriveModel(sdk) {
    const { CAPABILITY_SOURCES: files, CAPABILITY_ROWS: single, COMBINED_ROWS: combined, HISTORICAL_ROWS: historical, OBSERVED_STATUSES: verdicts } = sdk;
    const ledger = JSON.parse(read("spec/evidence/live-probe-ledger.json"));
    const registered = new Map(ledger.elevation.runs.map((run) => [run.cassette, run]));
    const matrix = "spec/evidence/role-access-matrix.json";
    const sources = [{ file: matrix, sha256: digest(read(matrix)) }];
    const catalog = JSON.parse(read("spec/surface/operation-parity.json"));
    const actionFor = operationIndex(catalog.operations);
    const actions = Object.fromEntries(catalog.operations.map(({ sdk, operationId }) => [sdk.slice(7), operationId]));
    const routes = catalog.operations.map(({ method, path, sdk }) => [method, path, sdk.slice(7)]);
    const indices = files.map(() => []);
    for (const [action, role, , observations] of [...single, ...combined]) {
        for (const [, code, file, offset] of observations) indices[file].push({ action, role, verdict: verdicts[code], offset });
    }
    const outcomes = files.map(() => []);
    const { exceptions, recordedExceptions } = JSON.parse(read("spec/evidence/capability-roles.json")).admin;
    const refusals = files.map(() => new Map());
    for (const { action, recording, http } of [...exceptions, ...recordedExceptions]) {
        if (!recording) continue;
        const [file, offset] = recording.split("#rows/");
        const index = files.indexOf(file);
        if (index < 0) throw new Error("Unregistered admin exception " + recording);
        refusals[index].set(Number(offset), { action, http });
    }
    const profiles = {};
    const manualPosts = [];
    const projectBilling = {};
    const verifiedPosts = new Map();
    const verifiedDeletes = new Map();
    const verifiedFields = new Map();
    let runningRead;
    for (const [index, file] of files.entries()) {
        const run = registered.get(file);
        if (!run || partition(run) !== "training") {
            throw new Error("Unregistered or withheld emulator recording " + file);
        }
        const bytes = read(file);
        if (digest(bytes) !== run.sha256) throw new Error("Changed emulator recording " + file);
        sources.push({ file, sha256: run.sha256 });
        const recording = JSON.parse(bytes);
        const { rows, settings } = recording;
        const running = rows.findIndex(row => row.role === "owner" && row.operationId === actions["timeEntries.get"] &&
            row.status === 200 && row.response?.timeInterval?.end === null && row.response.timeInterval.duration === null);
        if (running >= 0) runningRead ??= [index, running];
        if (run.feature === "capabilities") {
            const bySettings = new Map();
            const profileOf = settings => {
                if (!bySettings.has(settings)) {
                    const measured = entrySettings(settings);
                    bySettings.set(settings, sdk.CAPABILITY_PROFILES.findIndex(p =>
                        p.plan === "TRIAL" && isDeepStrictEqual(p.settings, measured)));
                }
                return bySettings.get(settings);
            };
            for (const target of fieldReceipts(recording, actionFor)) {
                const profile = profileOf(target.settings);
                if (profile < 0) continue;
                const key = profile + "/" + target.shape;
                if (target.status === null) verifiedFields.set(key, null);
                else if (!verifiedFields.has(key)) {
                    verifiedFields.set(key, [profile, target.shape, index, target.index, target.status]);
                }
            }
            for (const target of entryReceipts(recording, actionFor)) {
                const profile = profileOf(target.settings);
                if (profile < 0) continue;
                if (target.action === "timeEntries.create") {
                    const { status, role, shape, billable } = target;
                    if (status === 403 && indices[index].some(r => r.offset === target.index && r.verdict === "restricted")) {
                        manualPosts.push([index, target.index, shape, role, profile]);
                    }
                    const key = [profile, role, shape].join("/");
                    const previous = verifiedPosts.get(key);
                    if (status !== 201 || billable === undefined || (previous && previous[5] !== billable)) verifiedPosts.set(key, null);
                    else if (!verifiedPosts.has(key)) {
                        verifiedPosts.set(key, [index, target.index, shape, role, profile, billable]);
                    }
                    continue;
                }
                if (!sdk.ADDITIONAL_SETTINGS) continue;
                const key = profile + "/" + target.shape;
                if (target.status !== 204) verifiedDeletes.set(key, null);
                else if (!verifiedDeletes.has(key)) {
                    verifiedDeletes.set(key, [profile, target.shape, index, target.index, target.prior]);
                }
            }
        }
        const baseline = baselines.get(file);
        if (baseline) {
            const first = rows[0];
            const snapshot = settings[first.settings];
            const profile = sdk.CAPABILITY_PROFILES.find((p) => isDeepStrictEqual(p.settings, snapshot));
            if (first.role !== "owner" || first.status !== 200 || first.method !== "GET" ||
                first.path !== "/workspaces/{workspaceId}" || first.plan !== "TRIAL" ||
                !isDeepStrictEqual(first.response?.workspaceSettings, snapshot) ||
                !profile || snapshot.lockTimeEntries !== null || snapshot.automaticLock !== null ||
                Object.keys(snapshot).length !== (baseline === "compact" ? compactSettingsKeys : currentSettingsKeys)) {
                throw new Error("Unverified emulator settings " + file);
            }
            profiles[baseline] = snapshot;
        }
        for (const { action, role, verdict, offset } of indices[index]) {
            const row = rows[offset];
            if (row.role.split("+").sort().join("+") !== role || row.operationId !== actions[action] || !Number.isInteger(row.status) ||
                (verdict === "supported") !== (row.status >= 200 && row.status < 300) || row.status === 401) {
                throw new Error("Inconsistent emulator observation " + file + "#rows/" + offset);
            }
            const receipt = [offset, row.status, row.code ?? null];
            if (action === "projects.create" && verdict === "supported" &&
                row.request.body?.billable === undefined && typeof row.response?.billable === "boolean") {
                const setting = settings[row.settings]?.defaultBillableProjects;
                const variant = row.request.body?.isPublic ?? "omitted";
                const key = [row.role, variant, setting ?? "compact"].join("/");
                if (Object.hasOwn(projectBilling, key) && projectBilling[key] !== row.response.billable) {
                    throw new Error("Conflicting project billability " + file + "#rows/" + offset);
                }
                projectBilling[key] = row.response.billable;
            }
            if (action === "projects.create" && verdict === "supported" && row.request.body?.isPublic === undefined) {
                const setting = settings[row.settings]?.isProjectPublicByDefault;
                if (typeof setting !== "boolean" || typeof row.response?.public !== "boolean") {
                    throw new Error("Unverified default visibility " + file + "#rows/" + offset);
                }
                receipt.push({ setting, public: row.response.public });
            }
            outcomes[index].push(receipt);
        }
        for (const [offset, { action, http }] of refusals[index]) {
            const row = rows[offset];
            if (row?.role !== "admin" || row.operationId !== actions[action] || row.status !== http.status || row.code !== http.code) {
                throw new Error("Inconsistent admin exception " + file + "#rows/" + offset);
            }
            if (!outcomes[index].some(([known]) => known === offset)) outcomes[index].push([offset, row.status, row.code]);
        }
    }
    if (!profiles.compact || (sdk.ADDITIONAL_SETTINGS && !profiles.current)) {
        throw new Error("Missing recorded emulator settings.");
    }
    if (!runningRead) throw new Error("Missing recorded read of a running entry.");
    const timing = [], totals = [];
    for (const { cassette: file, feature, sha256 } of registered.values()) {
        if (feature !== "testkit-timing" && feature !== "testkit-totals") continue;
        const bytes = read(file);
        if (digest(bytes) !== sha256) throw new Error("Changed visibility recording " + file);
        if (feature === "testkit-totals") totals.push({ file, sha256, ...parseTotalExperiment(JSON.parse(bytes)) });
        else timing.push({ file, sha256, samples: parseReadAfterWrite(JSON.parse(bytes)) });
    }
    const count = indices.reduce((total, group) => total + group.length, 0);
    const evidence = { sources, timing, totals, cases: count, historicalScenarios: historical.length };
    const entryControls = single.some(([action, , entity]) => action === "timeEntries.update" && entity.kiosk === false);
    for (const receipt of verifiedPosts.values()) if (receipt) manualPosts.push(receipt);
    const ownerDeletes = [...verifiedDeletes.values()].filter(Boolean);
    const fieldControls = [...verifiedFields.values()].filter(Boolean);
    return { routes, outcomes, evidence, entryControls, profiles, projectBilling, manualPosts, ownerDeletes, fieldControls, runningRead };
}
